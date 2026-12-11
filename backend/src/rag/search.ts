import { config } from "../config.js";
import { bm25Search, queryGroups, tokenize } from "./bm25.js";
import { cosine, embedTexts } from "./embed.js";

export interface SearchChunk {
  id: number;
  documentId: string;
  documentName: string;
  /** When the document was last uploaded or versioned (SQLite datetime, UTC). */
  documentUpdatedAt: string;
  page: number;
  text: string;
  /** The chunk's vector from its document's .npy file, or null if the document has no vectors. */
  vector: Float32Array | null;
}

export interface Retrieval {
  /** Top-k chunks after merging the keyword and vector rankings. */
  candidates: SearchChunk[];
  /** Cosine similarity of the question to each candidate that has a vector. */
  similarity: Map<number, number>;
  /** Highest cosine similarity between the question and any chunk in scope. Null if no vectors could be compared. */
  topSimilarity: number | null;
  /** Largest share of the question's content words found in one chunk (0 to 1). */
  keywordCoverage: number;
}

const CANDIDATES = 20;
const RRF_K = 60;

// A question word can also be matched by the shape of the text, for example a phone number for
// "phone", because the passage may hold the value without the label.
const SHAPE_PATTERNS: Array<{ words: string[]; test: RegExp }> = [
  { words: ["phone"], test: /\+\d[\d\s-]{8,}\d|\b\d{10}\b/ },
  { words: ["email", "address"], test: /[\w.+-]+@[\w-]+\.[\w.]+/ },
];

function patternMatches(group: string[], text: string): boolean {
  return SHAPE_PATTERNS.some((p) => p.words.some((w) => group.includes(w)) && p.test.test(text));
}

/**
 * Retrieval. The question is embedded in masked form (personal data already replaced by tokens),
 * because the embedding service is an outside service. Keyword search runs locally on the
 * original question. The relevance decision is made on topSimilarity by the caller.
 */
export async function retrieve(
  question: string,
  maskedQuestion: string,
  chunks: SearchChunk[],
  k: number,
): Promise<Retrieval> {
  const lexical = bm25Search(question, chunks, CANDIDATES).map((h) => h.item);

  const similarity = new Map<number, number>();
  let topSimilarity: number | null = null;
  let semantic: SearchChunk[] = [];

  if (config.jinaApiKey && chunks.some((c) => c.vector)) {
    try {
      const [queryVec] = (await embedTexts([maskedQuestion], "retrieval.query")) ?? [];
      if (queryVec) {
        const scored = chunks
          .filter((c) => c.vector)
          .map((c) => ({ c, sim: cosine(queryVec, c.vector!) }))
          .sort((a, b) => b.sim - a.sim);
        for (const { c, sim } of scored) similarity.set(c.id, sim);
        topSimilarity = scored.length > 0 ? scored[0].sim : null;
        semantic = scored.slice(0, CANDIDATES).map((x) => x.c);
      }
    } catch (err) {
      // Keep going with keyword matches if the embedding service is down.
      console.error("[search] vector search unavailable", (err as Error).message);
    }
  }

  // Keyword coverage: how many of the question's content words one chunk contains. This lets
  // short questions such as "what project did he do?" pass when the document uses the same word.
  const groups = queryGroups(question);
  let keywordCoverage = 0;
  if (groups.length > 0) {
    for (const c of chunks) {
      const words = new Set(tokenize(c.text));
      const hits = groups.filter((g) => g.some((t) => words.has(t)) || patternMatches(g, c.text)).length;
      keywordCoverage = Math.max(keywordCoverage, hits / groups.length);
    }
  }

  const fused = new Map<number, { chunk: SearchChunk; score: number }>();
  for (const list of [lexical, semantic]) {
    list.forEach((chunk, rank) => {
      const entry = fused.get(chunk.id) ?? { chunk, score: 0 };
      entry.score += 1 / (RRF_K + rank + 1);
      fused.set(chunk.id, entry);
    });
  }

  const candidates = [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((e) => e.chunk);

  return { candidates, similarity, topSimilarity, keywordCoverage };
}
