import type { PageText } from "./parse.js";

export interface Chunk {
  page: number;
  text: string;
}

const TARGET_CHARS = 900;
const OVERLAP_CHARS = 150;

/**
 * Splits each page into overlapping pieces of about 900 characters. Chunks never cross
 * a page boundary, so every citation maps to one page. Cuts prefer a line break or a
 * space so words are not split.
 */
export function chunkPages(pages: PageText[]): Chunk[] {
  const out: Chunk[] = [];
  for (const { page, text } of pages) {
    const clean = text
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!clean) continue;

    let start = 0;
    while (start < clean.length) {
      let end = Math.min(start + TARGET_CHARS, clean.length);
      if (end < clean.length) {
        const window = clean.slice(start, end);
        const nl = window.lastIndexOf("\n");
        const sp = window.lastIndexOf(" ");
        const cut = nl > TARGET_CHARS * 0.5 ? nl : sp > TARGET_CHARS * 0.5 ? sp : -1;
        if (cut > 0) end = start + cut;
      }
      const piece = clean.slice(start, end).trim();
      if (piece) out.push({ page, text: piece });
      if (end >= clean.length) break;
      start = Math.max(end - OVERLAP_CHARS, start + 1);
    }
  }
  return out;
}
