import path from "node:path";
import mammoth from "mammoth";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { HttpError } from "../http.js";

export interface PageText {
  page: number;
  text: string;
}

export interface ParsedDocument {
  mimeType: string;
  pages: PageText[];
}

type PdfTextItem = { str: string; transform: number[]; width: number };

/**
 * Turns PDF text items back into lines. Items on the same baseline are joined in
 * left-to-right order. A wide horizontal gap becomes " | ", which keeps table columns
 * visible to the model instead of running them together.
 */
function layoutPdfItems(items: unknown[]): string {
  const rows: { y: number; parts: PdfTextItem[] }[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !("str" in item)) continue;
    const it = item as PdfTextItem;
    if (!it.str.trim()) continue;
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) < 3);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push(it);
  }
  rows.sort((a, b) => b.y - a.y); // PDF y grows upward; sort top to bottom

  return rows
    .map((row) => {
      row.parts.sort((a, b) => a.transform[4] - b.transform[4]);
      let line = "";
      let prevEnd: number | null = null;
      for (const part of row.parts) {
        const x = part.transform[4];
        if (prevEnd !== null) {
          const gap = x - prevEnd;
          line += gap > 20 ? " | " : gap > 1 ? " " : "";
        }
        line += part.str;
        prevEnd = x + part.width;
      }
      return line.trimEnd();
    })
    .join("\n");
}

async function parsePdf(buf: Buffer): Promise<PageText[]> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: true,
    verbosity: 0,
  });

  const pages: PageText[] = [];
  try {
    const pdf = await task.promise;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push({ page: i, text: layoutPdfItems(content.items) });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

/**
 * Parses an uploaded file into text, page by page. Checks the file's signature bytes,
 * not just its extension, so a renamed file is rejected.
 */
export async function parseDocument(buf: Buffer, filename: string): Promise<ParsedDocument> {
  const ext = path.extname(filename).toLowerCase();

  if (ext === ".pdf") {
    if (!buf.subarray(0, 5).toString("latin1").startsWith("%PDF-")) {
      throw new HttpError(415, "This file is named .pdf but is not a valid PDF.");
    }
    const pages = await parsePdf(buf);
    return { mimeType: "application/pdf", pages };
  }

  if (ext === ".docx") {
    if (buf.subarray(0, 2).toString("latin1") !== "PK") {
      throw new HttpError(415, "This file is named .docx but is not a valid Word document.");
    }
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return {
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      pages: [{ page: 1, text: value }],
    };
  }

  if (ext === ".txt" || ext === ".md") {
    if (buf.includes(0)) throw new HttpError(415, "This text file contains binary data.");
    return {
      mimeType: ext === ".md" ? "text/markdown" : "text/plain",
      pages: [{ page: 1, text: buf.toString("utf8") }],
    };
  }

  throw new HttpError(415, "Unsupported file type. Upload a PDF, DOCX, TXT or MD file.");
}
