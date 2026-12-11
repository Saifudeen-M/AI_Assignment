import { config } from "../config.js";
import { HttpError } from "../http.js";

export type EmbedTask = "retrieval.passage" | "retrieval.query";

const BATCH_SIZE = 64;

/**
 * Returns one embedding per input text, or null when no Jina key is configured
 * (search then uses keyword matching only). Throws HttpError if the service fails,
 * so an upload is never saved with missing vectors.
 */
export async function embedTexts(texts: string[], task: EmbedTask): Promise<Float32Array[] | null> {
  if (!config.jinaApiKey) return null;

  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const res = await fetch("https://api.jina.ai/v1/embeddings", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.jinaApiKey}`,
      },
      body: JSON.stringify({ model: config.jinaModel, input: batch, task }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      // Log the status only. Never log the text being embedded.
      console.error(`[embed] Jina API returned ${res.status}`);
      throw new HttpError(502, "Could not index this text right now. Please try again.");
    }
    const data = (await res.json()) as { data: Array<{ index: number; embedding: number[] }> };
    const sorted = [...data.data].sort((a, b) => a.index - b.index);
    if (sorted.length !== batch.length) {
      throw new HttpError(502, "Could not index this text right now. Please try again.");
    }
    for (const d of sorted) out.push(Float32Array.from(d.embedding));
  }
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
