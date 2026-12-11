// Lexical retrieval (BM25). It is used instead of embeddings so v1 needs no second API key.
// Trade-off: it finds exact and near-exact words, but misses paraphrases. See the README.

const STOPWORDS = new Set(
  (
    "a an and are as at be been by for from has have had in is it its of on or that the this to was were " +
    "will with what which who whom how when where why do does did can could should would i me my we our you " +
    "your they their them there these those not no if into about than then so such any all " +
    "he she him her his tell give list show latest lastest newest recent current updated"
  ).split(" "),
);

/** Very light suffix stripping, so "fees" matches "fee" and "payments" matches "payment". */
function stem(t: string): string {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("ed")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => (t.length > 1 || /\d/.test(t)) && !STOPWORDS.has(t))
    .map(stem);
}

// Words that mean the same thing in a question and a document. A question word matches any word in its group.
const SYNONYM_GROUPS: string[][] = [
  ["qualification", "education", "degree"],
  ["contact", "phone", "email", "address"],
  ["job", "role", "position", "title"],
  ["skill", "technology", "tool"],
];
const STEMMED_GROUPS = SYNONYM_GROUPS.map((g) => [...new Set(g.flatMap((w) => tokenize(w)))]);

/** The question's content words, each with its synonyms. */
export function queryGroups(query: string): string[][] {
  return [...new Set(tokenize(query))].map((t) => STEMMED_GROUPS.find((g) => g.includes(t)) ?? [t]);
}

export interface Scored<T> {
  item: T;
  score: number;
}

export function bm25Search<T extends { text: string }>(query: string, items: T[], topK: number): Scored<T>[] {
  const queryTerms = [...new Set(queryGroups(query).flat())];
  if (queryTerms.length === 0 || items.length === 0) return [];

  const k1 = 1.2;
  const b = 0.75;

  const docs = items.map((item) => {
    const tokens = tokenize(item.text);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { item, tf, length: tokens.length };
  });

  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / docs.length || 1;
  const N = docs.length;

  const df = new Map<string, number>();
  for (const term of queryTerms) {
    df.set(term, docs.reduce((n, d) => n + (d.tf.has(term) ? 1 : 0), 0));
  }

  const scored: Scored<T>[] = [];
  for (const d of docs) {
    let score = 0;
    for (const term of queryTerms) {
      const f = d.tf.get(term);
      if (!f) continue;
      const n = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgLength));
    }
    if (score > 0) scored.push({ item: d.item, score });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}
