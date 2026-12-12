import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { db } from "../db.js";
import {
  anonymizeTexts,
  looksLikeInjection,
  maskEntities,
  maskSecrets,
  maskUnsupportedPii,
  restoreTokens,
  scanPii,
} from "../guard/presidio.js";
import { HttpError } from "../http.js";
import {
  answerWithoutContext,
  generateAnswer,
  NOT_FOUND_TEXT,
  type Source,
} from "../rag/answer.js";
import { retrieve, type SearchChunk } from "../rag/search.js";
import { loadVectors } from "../storage/vectors.js";

export const chatRouter = Router();

// Questions about the document as a whole ("what info does it have?", "summarise this") have no
// matching passage, so the similarity gate would always refuse them. They are answered from the
// opening sections of each document instead.
const OVERVIEW_PATTERNS: RegExp[] = [
  // Also catches common misspellings such as "sumarize" and "sumary".
  /\bsu[mn]{1,2}ar\w*/i,
  /\boverview\b/i,
  /\bwhat (is|does) (this|the|my|these) (docs?|documents?|files?|pdfs?|uploads?)( say| about| contain)?\b/i,
  /\b(what|which)\b[^.?!]*\b(info|information|contents?|contains?|inside|about|topics?|covers?|includes?|have|has)\b[^.?!]*\b(docs?|documents?|files?|pdfs?|uploads?)\b/i,
  /\b(what|which)\b[^.?!]*\b(docs?|documents?|files?|pdfs?|uploads?)\b[^.?!]*\b(about|contains?|covers?|includes?|has|have)\b/i,
  /\bwhat'?s\s+(in|inside)\s+(this|the|my|these|those)\b/i,
  /\btell me about (this|the|my) (docs?|documents?|files?|pdfs?)\b/i,
];

const OVERVIEW_PER_DOCUMENT = 3;
const OVERVIEW_MAX_CHUNKS = 12;

export function isOverviewQuestion(question: string): boolean {
  return OVERVIEW_PATTERNS.some((p) => p.test(question));
}

// Contact details often appear in the opening/header section of a resume. A low cosine score
// should not reject those direct lookups even when the rest of the resume is semantically distant.
const CONTACT_PATTERNS: RegExp[] = [
  /\b(phone|mobile|telephone|cell|contact)\b/i,
  /\b(e-?mail|email address)\b/i,
  /\b(what|give|tell|show|find|provide|list)\b[^.?!]*\b(number|digits?)\b/i,
];

export function isContactQuestion(question: string): boolean {
  return CONTACT_PATTERNS.some((p) => p.test(question));
}

/** The first few chunks of each document in scope, in document order. */
function openingSources(chunks: SearchChunk[]): Source[] {
  const perDoc = new Map<string, number>();
  const picked: SearchChunk[] = [];
  for (const c of chunks) {
    const n = perDoc.get(c.documentId) ?? 0;
    if (n < OVERVIEW_PER_DOCUMENT && picked.length < OVERVIEW_MAX_CHUNKS) {
      picked.push(c);
      perDoc.set(c.documentId, n + 1);
    }
  }
  return picked.map((c, i) => ({
    n: i + 1,
    documentId: c.documentId,
    documentName: c.documentName,
    documentUpdatedAt: c.documentUpdatedAt,
    page: c.page,
    text: c.text,
    similarity: null,
  }));
}

/** Passages shown to the user. Credentials are masked here too, since they must never be displayed. */
async function displaySources(sources: Source[]): Promise<Source[]> {
  return Promise.all(
    sources.map(async (s) => ({ ...s, text: await maskSecrets(s.text) })),
  );
}

// "Latest", "newest", "current" and similar words ask for the most recently updated document.
// "lastest" is a common misspelling, so it is included.
const RECENT_PATTERN =
  /\b(la[st]{1,2}est|newest|most recent|recent|current|up[- ]?to[- ]?date|updated)\b/i;

const TOP_K = 5;
const BLOCKED_TEXT =
  "This question looks like an attempt to change how the assistant works, so it was not sent. Please rephrase it as a question about your documents.";

const bodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, "Ask a question.")
    .max(1000, "Keep questions under 1000 characters."),
  documentIds: z.array(z.string().min(1).max(64)).max(50).optional(),
});

/** Loads the signed-in user's chunks and attaches each one's vector from the document's .npy file. */
function loadChunks(userId: string, documentIds?: string[]): SearchChunk[] {
  let sql = `
    SELECT c.id, c.document_id AS documentId, d.name AS documentName, d.updated_at AS documentUpdatedAt,
      c.page, c.text, c.position
    FROM chunks c
    JOIN documents d ON d.id = c.document_id AND d.user_id = c.user_id
    WHERE c.user_id = ?`;
  const params: string[] = [userId];
  if (documentIds && documentIds.length > 0) {
    sql += ` AND c.document_id IN (${documentIds.map(() => "?").join(",")})`;
    params.push(...documentIds);
  }
  sql += " ORDER BY c.document_id, c.position";

  const rows = db.prepare(sql).all(...params) as unknown as Array<
    Omit<SearchChunk, "vector"> & { position: number }
  >;

  const vectorsByDoc = new Map<string, Float32Array[] | null>();
  return rows.map((r) => {
    if (!vectorsByDoc.has(r.documentId))
      vectorsByDoc.set(r.documentId, loadVectors(userId, r.documentId));
    const vectors = vectorsByDoc.get(r.documentId);
    return {
      id: r.id,
      documentId: r.documentId,
      documentName: r.documentName,
      documentUpdatedAt: r.documentUpdatedAt,
      page: r.page,
      text: r.text,
      vector: vectors?.[r.position] ?? null,
    };
  });
}

/**
 * Question pipeline.
 *   1. Input guardrails: prompt-injection check; Presidio masks personal data in the question.
 *   2. Retrieve the top 5 passages. topSimilarity = best cosine similarity to any chunk in scope.
 *   3. If topSimilarity < RELEVANCE_THRESHOLD: the LLM is told no relevant passage was found.
 *   4. Otherwise: the passages are masked with Presidio before they go to the LLM. The answer's
 *      placeholders are then restored from the local mapping.
 *   5. Output guardrail: personal data in the answer must appear in a source passage, or it is masked.
 *
 * status:
 *   "answered"       the answer cites the sources
 *   "not_found"      nothing cleared the similarity threshold, or the model said the sources don't cover it
 *   "passages_only"  no Groq key configured; the top passages are returned without an answer
 *   "blocked"        the question was refused by an input guardrail
 */
chatRouter.post("/", async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { question, documentIds } = parsed.data;

  const chunks = loadChunks(req.userId!, documentIds);
  if (chunks.length === 0) {
    res.json({
      status: "not_found",
      answer:
        "You have no documents yet. Upload one to start asking questions.",
      citations: [],
      citedNumbers: [],
      topRelevance: null,
    });
    return;
  }

  // 1. Input guardrails
  if (looksLikeInjection(question)) {
    res.json({
      status: "blocked",
      answer: BLOCKED_TEXT,
      citations: [],
      citedNumbers: [],
      topRelevance: null,
    });
    return;
  }
  const questionPii = await scanPii(question);
  const maskedQuestion = maskEntities(question, questionPii);
  const notice =
    questionPii.length > 0
      ? `${questionPii.length} sensitive detail${questionPii.length === 1 ? "" : "s"} in your question ${questionPii.length === 1 ? "was" : "were"} masked before it was sent to the model.`
      : undefined;

  // 2. Retrieval (overview questions use the opening sections instead)
  const overview = isOverviewQuestion(question);
  const contact = isContactQuestion(question);
  let sources: Source[];
  let topSimilarity: number | null = null;
  let keywordCoverage = 0;
  if (overview || contact) {
    sources = openingSources(chunks);
  } else {
    // The embedding query uses natural labels, the same form the chunks were embedded with. Recency
    // words are dropped here: they describe which document to prefer, not what to look for.
    const topic = question
      .replace(new RegExp(RECENT_PATTERN.source, "gi"), "")
      .replace(/\s+/g, " ")
      .trim();
    const embeddingQuery = (await anonymizeTexts([topic || question], true))
      .texts[0];
    const retrieval = await retrieve(question, embeddingQuery, chunks, TOP_K);
    sources = retrieval.candidates.map((h, i) => ({
      n: i + 1,
      documentId: h.documentId,
      documentName: h.documentName,
      documentUpdatedAt: h.documentUpdatedAt,
      page: h.page,
      text: h.text,
      similarity: retrieval.similarity.get(h.id) ?? null,
    }));
    if (RECENT_PATTERN.test(question)) {
      // Newest document first; the stable sort keeps relevance order within each document.
      sources = [...sources]
        .sort((a, b) => b.documentUpdatedAt.localeCompare(a.documentUpdatedAt))
        .map((s, i) => ({ ...s, n: i + 1 }));
    }
    topSimilarity = retrieval.topSimilarity;
    keywordCoverage = retrieval.keywordCoverage;
  }

  if (!config.groqApiKey) {
    res.json({
      status: "passages_only",
      answer:
        "AI answers are off because GROQ_API_KEY is not set on the server. These are the passages from your documents that best match the question.",
      citations: await displaySources(sources.slice(0, 1)),
      citedNumbers: [],
      topRelevance: topSimilarity,
      notice,
    });
    return;
  }

  // 3-4. Threshold decision
  // A passage counts as relevant if its embedding is close enough, or if it contains at least half
  // of the question's content words (keyword match).
  const relevant =
    overview || contact
      ? sources.length > 0
      : (topSimilarity !== null &&
          topSimilarity >= config.relevanceThreshold) ||
        keywordCoverage >= 0.5;
  let answer: string;
  let guardedMasks = 0;

  if (relevant) {
    // Data safety: passages leave this server only with personal data replaced by tokens.
    const masked = await anonymizeTexts(sources.map((s) => s.text));
    const llmSources = sources.map((s, i) => ({ ...s, text: masked.texts[i] }));
    const raw = await generateAnswer(maskedQuestion, llmSources, overview);
    answer = restoreTokens(raw, masked.mapping);
  } else {
    answer = await answerWithoutContext(maskedQuestion);
  }

  // 5. Output guardrail: the answer may contain personal data only if it appears in a source passage.
  const answerPii = await scanPii(answer);
  const sourceTexts = relevant ? sources.map((s) => s.text) : [];
  const guarded = maskUnsupportedPii(answer, answerPii, sourceTexts);
  answer = guarded.text || NOT_FOUND_TEXT;
  guardedMasks = guarded.masked;

  // Only the top passage is shown as a source. The model still reads all sources for the answer.
  const shownSources = sources.slice(0, 1);
  const citedNumbers = relevant
    ? [
        ...new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))),
      ].filter((n) => n >= 1 && n <= shownSources.length)
    : [];

  const status =
    relevant && !answer.startsWith(NOT_FOUND_TEXT) ? "answered" : "not_found";

  const notes = [
    notice,
    guardedMasks > 0
      ? "Personal details in the answer that were not in your documents were masked."
      : undefined,
  ].filter(Boolean);

  res.json({
    status,
    answer,
    // When not relevant, the closest passage is still returned so the user can see what was checked.
    citations: await displaySources(shownSources),
    citedNumbers,
    topRelevance: topSimilarity,
    notice: notes.length > 0 ? notes.join(" ") : undefined,
  });
});
