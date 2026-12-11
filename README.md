# Chat with your documents

Sign up, upload your own documents (PDF, DOCX, TXT, MD), and ask questions in plain language. Up to 10 files per upload, 20 MB each. Answers cite the page they came from, and you can see the passages they were built from. Your documents are visible only to your account.

Stack: TypeScript throughout. Next.js 16 (App Router) with Tailwind CSS 4 on the frontend, Express 5 on the backend, SQLite (built into Node) for text and metadata, local `.npy` files for vectors, and a local Python service running Microsoft Presidio for personal-data detection.

## Where your data goes

Personal data is masked before any text leaves the machine. What still leaves is the non-personal content of your documents and your questions.

| Step | What is sent | Where | Personal data handling |
| --- | --- | --- | --- |
| Upload | Chunk text | Jina AI (embeddings) | Masked with Presidio first |
| Ask a question | Question (as a query vector) | Jina AI (embeddings) | Masked with Presidio first |
| Answer | Question and top passages | Groq (LLM) | Masked with Presidio first; answer restored locally |
| Stored | Original chunk text | Your machine (SQLite) | Not masked |
| Stored | Vectors | Your machine (`.npy` files) | Computed from masked text |
| Privacy checks | Text | Local Presidio service (127.0.0.1) | Never leaves the machine |

**Jina AI and Groq are third-party services.** They receive masked text, not raw personal data, but they still receive the content of your documents. If your requirement is that document content never leaves your machine, Jina and Groq must be replaced with local models. That change is not made yet.

Presidio is open-source and runs locally. **It needs no API key.** The only keys are for Groq and Jina.

## Run it

Step-by-step setup for a new machine is in [SETUP.md](SETUP.md). The summary below is the short version.

Requirements:
- Node.js 22.13+ or 23.4+ (the backend uses the built-in `node:sqlite` module). Tested on Node 25.8.
- Python for the Presidio service. Tested on Python 3.14.

### One-time setup

Run these from the project root (`d:\task\AI_Assignment`):

```powershell
# 1. Node dependencies
npm run install:all

# 2. Python environment for Presidio (no API key needed)
python -m venv guardrails\.venv
guardrails\.venv\Scripts\python.exe -m pip install -r guardrails\requirements.txt
guardrails\.venv\Scripts\python.exe -m spacy download en_core_web_sm

# 3. Configuration
copy backend\.env.example backend\.env
# Edit backend\.env: set JWT_SECRET, GROQ_API_KEY and JINA_API_KEY
```

If Windows blocks network access to GitHub, `spacy download` may fail. Download the `en_core_web_sm` wheel from a source you can reach and install it with `pip install <file>.whl`.

### Calibrate the relevance threshold

The threshold is computed from labelled examples using cosine similarity. Run this once, and again whenever you change your documents or embedding model:

```powershell
cd guardrails
.venv\Scripts\python.exe calibrate.py                 # built-in example set
.venv\Scripts\python.exe calibrate.py my_set.json     # your own labelled set
cd ..
```

This writes `guardrails\calibration.json`, which the API reads at startup. The format of a labelled set is in `guardrails\calibration_set.json`.

### Start everything

```powershell
$env:NODE_OPTIONS="--use-system-ca"   # only on networks that intercept TLS
npm run dev
```

This starts three processes: the API on :4000, the web app on :3000 (or :3001 if 3000 is busy), and the Presidio service on :8765. Open the web address shown in the log.

On corporate networks that intercept TLS, calls to Groq and Jina fail with `SELF_SIGNED_CERT_IN_CHAIN` unless `NODE_OPTIONS=--use-system-ca` is set in the same terminal.

**Production:** `npm run build`, then start the three processes yourself. Set `JWT_SECRET` (required when `NODE_ENV=production`) and `BACKEND_URL` for the frontend if the API is not on `http://localhost:4000`.

### Environment (`backend/.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `JWT_SECRET` | (random per run) | Signs session cookies. Required in production. |
| `GROQ_API_KEY` | none | LLM for answers. Without it, chat returns the matching passages without an answer. |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Groq model ID. |
| `JINA_API_KEY` | none | Embeddings for search. Without it, no similarity can be computed, so questions get "not found". |
| `JINA_EMBEDDING_MODEL` | `jina-embeddings-v3` | Embedding model ID. |
| `RELEVANCE_THRESHOLD` | from `calibration.json` | Minimum cosine similarity for the best passage. Set this only to override calibration. |
| `GUARD_URL` | `http://127.0.0.1:8765` | Presidio service. If it is unreachable, questions are refused (fail closed). |
| `MAX_FILES_PER_UPLOAD` | `10` | Files per upload request. There is no limit on total documents. |
| `MAX_UPLOAD_MB` | `20` | Per-file limit. |
| `DATA_DIR` | `data` | SQLite database and `.npy` vector files. |

## How it works

```
UPLOAD (up to 10 files per request)
  file ─► parse per page ─► chunk (≤900 chars, never crosses a page)
                 │
                 ├─► SQLite: original chunk text (local)
                 └─► Presidio masks personal data ─► Jina embeds masked text ─► data/vectors/<user>/<doc>.npy (local)

QUESTION
  question ─► [1] input guardrails
                  • prompt-injection phrases ─► refuse
                  • Presidio masks personal data in the question
              ─► [2] retrieve top 5: keyword (BM25, local) + vector (cosine) merged with RRF
              ─► [3] best cosine similarity to any chunk ≥ threshold (from calibration.json)?
                    no:  Groq is told no relevant passage was found and replies "not found"
                    yes: Presidio masks the 5 passages; Groq answers with placeholders;
                         placeholders are restored locally from the mapping
              ─► [4] output guardrail: any personal data in the answer must appear in a source
                     passage, otherwise it is masked
              ─► answer + sources (document, page, passage, similarity) to the UI
```

- **Parsing.** PDFs are read page by page with `pdfjs-dist`. Text on one line is joined, and wide gaps become ` | ` so simple tables stay readable. DOCX uses `mammoth`. Files are checked by their signature bytes, so a renamed file is rejected.
- **Storage.** The original file is never saved. Chunk text is stored in SQLite. Vectors are float32 `.npy` files that NumPy loads directly (`numpy.load`).
- **Uploads.** Up to 10 files per request. Each file is handled on its own, so one bad file does not block the others. The response lists the saved documents and any errors.
- **Versions.** "Upload new version" replaces the chunks and the `.npy` file together. Answers can't come from the old text afterwards. Re-uploading identical bytes is rejected.
- **Deletion.** Deleting removes the chunk rows and overwrites the `.npy` file with zeros before deleting it. SQLite runs with `secure_delete`.
- **Auth.** Email and password (bcrypt, cost 12). The session is a JWT in an `httpOnly`, `SameSite=Lax` cookie for 7 days. The frontend proxies `/api/*` to Express, so the browser never talks to the API directly.
- **Isolation.** Every query is filtered by the signed-in user's ID. Another user's document IDs return 404.

## Decisions and trade-offs

- **Cosine similarity with a calibrated threshold.** The threshold is the value that gives the best F1 on a labelled set, computed in Python by `guardrails/calibrate.py` with NumPy. The 0.7 value was not usable: on this embedding model, correct paraphrases score about 0.4 to 0.9, so 0.7 rejects most of them. The calibrated value on the built-in set is 0.602.
- **One LLM call per answerable question, one call when nothing is relevant.** The earlier design used an extra LLM call to rate passages. The cosine gate removes that call.
- **Masking happens before outbound calls, not only on questions.** Document chunks are masked before embedding, and passages are masked before the LLM sees them. The answer's placeholders are restored locally, so you see real names in answers.
- **Presidio masks personal identifiers only.** Names, emails, phone numbers, card numbers, IBANs, IPs, and national IDs are masked. Dates, URLs and places are not, because masking "48 hours" or a deadline would break document questions.
- **Name masking is extended and propagated.** The small English model often tags only the first word of a name. A name's following capitalised words are masked too, and once a name is detected in a batch, every other occurrence of it in that batch is masked. Over-masking is safer than leaking a surname.
- **Output guardrail.** Personal data is allowed in an answer only if it appears in a source passage. Anything else is masked.
- **Fail closed.** If the Presidio service is down, questions are refused with a 503 error.
- **Injection check is a phrase list.** It catches common phrases such as "ignore previous instructions" and "reveal your system prompt". It is not a complete defence.
- **"Not found" still shows the closest passages**, with their similarity, so you can see what was checked.

## What I chose not to build (and why)

- **Fully local LLM and embeddings.** Needed if document content must never leave the machine. Not built yet. It would use Ollama and needs your hardware details to choose a model.
- **OCR for scanned pages.** Scanned PDFs return a clear error.
- **Whole-document summaries.** The LLM sees only the top 5 passages, so "summarise the whole document" won't work.
- **Chat history and streaming.** Each question stands alone.
- **Password reset, email verification, account deletion, rate limiting.** These need email delivery and more work than this version covers.

## Biggest risks

1. **Third-party processing of document content.** Masked text still goes to Jina and Groq. Personal data is masked, but other sensitive content is not.
2. **Threshold misses.** At the calibrated 0.602, recall on the built-in set is 0.79. A question with a true answer can score below 0.60 and get "not found". The contract question in testing scored 0.57 and was refused. The threshold was set from 36 examples and needs calibrating on your own documents.
3. **Masking misses and false positives.** Presidio's small NER model misses some names and mislabels some numbers (a US phone number was tagged as a UK NHS number). Unmasked personal data can still reach Groq or Jina.
4. **Chunk length changes the scores.** Calibration used short passages. Real chunks are up to 900 characters, which shifts cosine scores. Recalibrate with chunk-sized passages from your own documents.
5. **Table errors.** Wrapped multi-line table cells can interleave with neighbouring rows, so a wrong column can produce a confident wrong number.
6. **Versions that co-exist.** A newer file uploaded as a *new* document leaves both versions searchable, and answers can blend them.
7. **Data at rest.** Chunk text sits in plain SQLite and vectors in plain `.npy` files. Neither is encrypted.
8. **Account enumeration and no brute-force protection.** Sign-up reveals whether an email is registered, and login has no rate limit.
9. **Latency.** Each question makes an embedding call, a Presidio call, and one or two LLM calls.
10. **Scale.** SQLite on one process and `.npy` files loaded per question. Fine for a pilot.

## What was verified

- **Calibration:** `calibrate.py` runs on the built-in set of 36 labelled questions (19 answerable, 17 not) and writes a threshold of 0.602 (precision 0.94, recall 0.79, F1 0.86).
- **Privacy masking:** `anonymize` replaces an email and a two-word name with tokens, uses the same token for the same name across texts, and the mapping restores them.
- **Answer path:** two paraphrased questions with similarity 0.62 were answered and cited. Nothing was answered when similarity was below the threshold.
- **Upload limits:** 3 files in one request saved as 3 documents. 11 files in one request was refused. A 21 MB file was refused. 13 documents were saved across three requests, so there is no total cap.
- **Injection:** a prompt-injection question was refused before reaching the model.
- **Known failures in the last test run:** the contract question (similarity 0.57) was refused, which is the threshold rejecting an answerable question. The paraphrase "How much time do I have to finish the take-home?" scored 0.39 and is also refused.
- **Not verified:** that the outbound Groq and Jina payloads contain no personal data. This is established by the masking tests and the code path, not by capturing the network traffic. The web UI was not run in a browser for these changes.
