# Setup: run Chat with your documents locally

This guide gets the app running on your own machine. It takes about 15 minutes, most of it downloads.
The steps are written for Windows (PowerShell). macOS and Linux differences are marked **(mac/Linux)**.

The app has three parts that run together:

| Part | Folder | Port | What it does |
|---|---|---|---|
| Web app | `frontend/` | 3000 | The chat screen (Next.js) |
| API | `backend/` | 4000 | Accounts, uploads, search, answers (Express) |
| Privacy service | `guardrails/` | 8765 | Finds personal data before text leaves your machine (Presidio, Python) |

---

## 1. Check the prerequisites

You need:

- **Node.js 22.13 or newer (or 23.4 or newer).** The API uses Node's built-in SQLite. Check with:
  ```powershell
  node --version
  ```
- **Python 3.11 or newer.** It was tested with Python 3.14. Check with:
  ```powershell
  python --version
  ```
  **(mac/Linux)** use `python3 --version`.
- **npm**, which comes with Node.
- **Optional keys.** The app runs without them, with reduced features:
  - `GROQ_API_KEY` (console.groq.com): writes the answers. Without it, you see the matching passages only.
  - `JINA_API_KEY` (jina.ai): semantic search. Without it, search uses keywords only.

## 2. Get the code

Open a terminal in the folder that contains `package.json`, `backend/`, `frontend/` and `guardrails/`.

```powershell
cd d:\task\AI_Assignment
```

## 3. Install the Node packages

```powershell
npm install
npm run install:all
```

`npm install` installs the root tool (`concurrently`). `install:all` installs the packages for `backend/` and `frontend/`.

## 4. Set up the privacy service (Python)

```powershell
cd guardrails
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe -m spacy download en_core_web_sm
cd ..
```

**(mac/Linux)** use `python3 -m venv .venv`, `.venv/bin/python -m pip install -r requirements.txt` and `.venv/bin/python -m spacy download en_core_web_sm`.

If the spaCy download fails (common on corporate networks), install the model from a wheel file you can reach and run `pip install <that file>` with the same `.venv` Python. The model must be `en_core_web_sm`.

If pip fails with a certificate error, install with the Windows certificate store:
```powershell
guardrails\.venv\Scripts\python.exe -m pip install --use-feature=truststore -r guardrails\requirements.txt
```

## 5. Configure the API

Copy the example file and fill it in:

```powershell
copy backend\.env.example backend\.env
```

Open `backend\.env` and set:

1. **`JWT_SECRET`**: a long random value. Generate one with:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   Paste the output after `JWT_SECRET=`.
2. **`GROQ_API_KEY`** and **`JINA_API_KEY`**: paste your keys, or leave them empty to run without them.

Keep `backend\.env` private. It is listed in `.gitignore`, so Git will not commit it. Do not paste keys into chat, tickets or screenshots.

## 6. Run the app

From the project root:

```powershell
npm run dev
```

This starts all three parts. Wait until you see the API listening on port 4000 and Next.js reporting it is ready on port 3000.

Then open **http://localhost:3000** in your browser.

**(mac/Linux)** the `dev` script uses a Windows path for the privacy service. Run these three commands in three terminals instead:

```bash
npm --prefix backend run dev
npm --prefix frontend run dev
cd guardrails && .venv/bin/uvicorn service:app --host 127.0.0.1 --port 8765
```

## 7. Check that everything is connected

Open these in the browser or run them in a second terminal:

- http://localhost:4000/api/health should show `{"ok":true,"llm":true,"semantic":true}`. `llm` is false without `GROQ_API_KEY`. `semantic` is false without `JINA_API_KEY`.
- http://127.0.0.1:8765/health should show `{"ok":true}`.

## 8. Try it

1. Click **Sign up** and create an account. The password must be at least 8 characters.
2. Upload one or more documents. You can select up to **10 files** per upload, each up to **20 MB**. Supported types are PDF, DOCX, TXT and MD.
3. Ask a question in the box and press **Enter**. Enter sends, Shift+Enter adds a new line.
4. Check the source passage shown under each answer before you rely on it.

Upload a newer version of a file with the version option in the document list, or delete a document there.

---

## Optional: choose the relevance threshold for your documents

The app only answers when a passage is close enough to the question. The threshold is in `guardrails/calibration.json`, and it comes from a small labelled test set. The default set is synthetic. For better results with your own documents:

1. Write a JSON file with `passages` (about 900 characters each, taken from your documents) and `questions`, where each question has `question` and `answerable` (true or false). Use `guardrails/calibration_set.json` as the template.
2. Run it from the `guardrails` folder (this needs `JINA_API_KEY` in `backend\.env`):
   ```powershell
   cd guardrails
   .venv\Scripts\python.exe calibrate.py path\to\your_set.json
   cd ..
   ```
3. Restart the API so it reads the new value.

Without `JINA_API_KEY`, calibration cannot run, and keyword search is used instead.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `npm install` fails with `SELF_SIGNED_CERT_IN_CHAIN` | Your network inspects HTTPS. Run `$env:NODE_OPTIONS="--use-system-ca"` in the same terminal, then retry. Do not turn off certificate checks. |
| The API cannot reach Groq or Jina (certificate error in the API log) | Start the API with `$env:NODE_OPTIONS="--use-system-ca"` set first. |
| Answers say the privacy check is unavailable (HTTP 503) | The privacy service is not running. Check http://127.0.0.1:8765/health. Start it as in step 6. The app refuses requests rather than skipping the check. |
| Port 3000 is busy | Next.js uses 3001. Open that address. |
| Port 4000 or 8765 is busy | Stop the other program, or change `PORT` in `backend\.env`. For the privacy service, also set `GUARD_URL` in `backend\.env` to match. |
| Windows says port 5001 is blocked (error 10013) | Some Windows setups reserve port ranges. Use 8765, as in this guide. |
| Chat says the model is not found, or answers fail with a 404 | Set `GROQ_MODEL` to a model your Groq account lists, for example `openai/gpt-oss-120b`. |
| Upload says "file too large" | Files over 20 MB are refused. Raise `MAX_UPLOAD_MB` in `backend\.env` if you need more, and restart. |
| Every question says "I couldn't find this" | The relevance threshold may be too strict for your documents. See the calibration section above. |
| A question with a name or a number gets a masked answer | The privacy check masks personal data before it leaves your machine. This is expected. |

## Where your data lives

- Accounts and uploaded text: `backend\data\app.db` (SQLite).
- Vectors (numbers that represent passages): `backend\data\vectors\`.
- Both are in `backend\data\`, which Git ignores.

To reset the app, stop it, delete `backend\data\`, and start it again. Everyone is signed out and all documents are removed.

## Security notes

- Never commit `backend\.env` or share your keys. If a key was pasted somewhere it could be seen, rotate it in the provider's console.
- Text sent to Groq and Jina has personal data and secrets masked first, but document content still leaves your machine. See the README, "Where your data goes".
