import { config } from "../config.js";
import { HttpError } from "../http.js";

export interface PiiEntity {
  type: string;
  start: number;
  end: number;
  score: number;
}

/**
 * Asks the local Presidio service for personal data in the text. Fails closed: if the
 * service is down, the caller refuses the request rather than skipping the check.
 */
export async function scanPii(text: string): Promise<PiiEntity[]> {
  let res: Response;
  try {
    res = await fetch(`${config.guardUrl}/scan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.error("[guard] Presidio service unreachable");
    throw new HttpError(503, "The privacy check is unavailable right now. Please try again shortly.");
  }
  if (!res.ok) {
    console.error(`[guard] Presidio service returned ${res.status}`);
    throw new HttpError(503, "The privacy check is unavailable right now. Please try again shortly.");
  }
  const data = (await res.json()) as { entities: PiiEntity[] };
  return data.entities;
}

// One batch covers a whole document where possible, so a name is masked the same way throughout it.
const ANONYMIZE_BATCH = 1000;

/**
 * Replaces personal data with numbered tokens (<PERSON_1>, <EMAIL_ADDRESS_1>, ...) before text is
 * sent to an outside service. The mapping restores the originals locally. Tokens are numbered
 * per call, so keep each mapping for one call of at most 1000 texts.
 */
export async function anonymizeTexts(
  texts: string[],
  natural = false,
): Promise<{ texts: string[]; mapping: Record<string, string> }> {
  const out: string[] = [];
  const mapping: Record<string, string> = {};
  for (let i = 0; i < texts.length; i += ANONYMIZE_BATCH) {
    const batch = texts.slice(i, i + ANONYMIZE_BATCH);
    let res: Response;
    try {
      res = await fetch(`${config.guardUrl}/anonymize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ texts: batch, natural }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      console.error("[guard] Presidio service unreachable");
      throw new HttpError(503, "The privacy check is unavailable right now. Please try again shortly.");
    }
    if (!res.ok) {
      console.error(`[guard] Presidio anonymize returned ${res.status}`);
      throw new HttpError(503, "The privacy check is unavailable right now. Please try again shortly.");
    }
    const data = (await res.json()) as { texts: string[]; mapping: Record<string, string> };
    out.push(...data.texts);
    Object.assign(mapping, data.mapping);
  }
  return { texts: out, mapping };
}

/**
 * Puts originals back into text that contains tokens from anonymizeTexts. The model sometimes
 * drops the number ("<PERSON>" for "<PERSON_1>"), so a bare type is matched to the first token of that type.
 */
export function restoreTokens(text: string, mapping: Record<string, string>): string {
  let out = text;
  for (const token of Object.keys(mapping).sort((a, b) => b.length - a.length)) {
    out = out.split(token).join(mapping[token]);
  }
  out = out.replace(/<([A-Z_]+?)>/g, (whole, type: string) => {
    const token = Object.keys(mapping).find((t) => t.startsWith(`<${type}_`));
    return token ? mapping[token] : whole;
  });
  return out;
}

/** Replaces each detected span with its type label, e.g. <EMAIL_ADDRESS>. Spans must not overlap. */
export function maskEntities(text: string, entities: PiiEntity[]): string {
  let out = text;
  for (const e of [...entities].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + `<${e.type}>` + out.slice(e.end);
  }
  return out;
}

/**
 * Output guardrail. Personal data may appear in an answer only if it appears in a source passage.
 * Anything else the model invented is masked.
 */
/** Makes typographic variants compare equal: non-breaking and en dashes, curly quotes, extra spaces. */
function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‐-―−]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function maskUnsupportedPii(answer: string, entities: PiiEntity[], sourceTexts: string[]): { text: string; masked: number } {
  const normalizedSources = sourceTexts.map(normalizeForMatch);
  const unsupported = entities.filter((e) => {
    // Credentials are masked even when a source contains them.
    if (e.type === "SECRET") return true;
    const span = normalizeForMatch(answer.slice(e.start, e.end));
    return !normalizedSources.some((s) => s.includes(span));
  });
  return { text: maskEntities(answer, unsupported), masked: unsupported.length };
}

/** Masks credentials (API keys, passwords, tokens) in text shown to the user. Other personal data is left alone. */
export async function maskSecrets(text: string): Promise<string> {
  const secrets = (await scanPii(text)).filter((e) => e.type === "SECRET");
  return maskEntities(text, secrets);
}

// Input guardrail: phrases that try to change the assistant's instructions.
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions|prompts?|rules|messages)/i,
  /disregard\s+(all\s+|the\s+|your\s+)?(previous|prior|above|earlier|system)\s+(instructions|prompts?|rules)/i,
  /(reveal|show|print|repeat)\s+(me\s+)?(your|the)\s+(system\s+)?(prompt|instructions)/i,
  /you\s+are\s+now\s+(in\s+)?(developer|dan|jailbreak|unrestricted)/i,
  /\b(jailbreak|developer mode)\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}
