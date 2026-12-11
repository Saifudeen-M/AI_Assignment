import crypto from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { config } from "../config.js";
import { db, tx } from "../db.js";
import { HttpError } from "../http.js";
import { anonymizeTexts } from "../guard/presidio.js";
import { chunkPages, type Chunk } from "../ingest/chunk.js";
import { parseDocument } from "../ingest/parse.js";
import { embedTexts } from "../rag/embed.js";
import { removeVectors, stageVectors } from "../storage/vectors.js";

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(), // Files are parsed in memory and never written to disk.
  limits: { fileSize: config.maxUploadBytes, files: config.maxFilesPerUpload },
});

interface DocumentRow {
  id: string;
  user_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  version: number;
  page_count: number;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

const toDto = (r: DocumentRow) => ({
  id: r.id,
  name: r.name,
  mimeType: r.mime_type,
  sizeBytes: r.size_bytes,
  version: r.version,
  pageCount: r.page_count,
  chunkCount: r.chunk_count,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const stmt = {
  listDocs: db.prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC"),
  getDoc: db.prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?"),
  findByHash: db.prepare("SELECT id, name FROM documents WHERE user_id = ? AND sha256 = ?"),
  insertDoc: db.prepare(`
    INSERT INTO documents (id, user_id, name, mime_type, size_bytes, sha256, version, page_count, chunk_count)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`),
  insertChunk: db.prepare("INSERT INTO chunks (document_id, user_id, page, position, text) VALUES (?, ?, ?, ?, ?)"),
  deleteChunks: db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?"),
  deleteDoc: db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?"),
  replaceDoc: db.prepare(`
    UPDATE documents
    SET name = ?, mime_type = ?, size_bytes = ?, sha256 = ?, version = version + 1,
        page_count = ?, chunk_count = ?, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?`),
};

/** Keeps only the file name, drops control characters, and limits the length. */
function cleanName(original: string): string {
  const base = path.basename(original).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "Untitled").slice(0, 200);
}

/**
 * Parses and chunks the file. Chunks are masked with Presidio, then embedded. Only the masked
 * text goes to the embedding service. The original text is stored locally. Nothing is written
 * to the database yet.
 */
async function prepareUpload(file: Express.Multer.File) {
  const name = cleanName(file.originalname);
  const parsed = await parseDocument(file.buffer, name);
  const chunks: Chunk[] = chunkPages(parsed.pages);
  if (chunks.length === 0) {
    throw new HttpError(
      422,
      "No text could be read from this file. Scanned pages (images) need OCR, which this version does not support.",
    );
  }
  // Natural labels ("phone number") keep the meaning for search while removing the values.
  const masked = await anonymizeTexts(
    chunks.map((c) => c.text),
    true,
  );
  const vectors = await embedTexts(masked.texts, "retrieval.passage");
  const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
  return {
    name,
    mimeType: parsed.mimeType,
    chunks,
    vectors,
    sha256,
    pageCount: parsed.pages.length,
    size: file.size,
  };
}

function insertChunks(docId: string, userId: string, chunks: Chunk[]) {
  chunks.forEach((c, i) => stmt.insertChunk.run(docId, userId, c.page, i, c.text));
}

/** Saves one new document: text in SQLite, vectors in a .npy file. Both succeed or neither does. */
async function saveNewDocument(userId: string, file: Express.Multer.File) {
  const prepared = await prepareUpload(file);

  const dup = stmt.findByHash.get(userId, prepared.sha256) as { id: string; name: string } | undefined;
  if (dup) throw new HttpError(409, `You already uploaded this exact file as "${dup.name}".`);

  const id = crypto.randomUUID();
  const staged = prepared.vectors ? stageVectors(userId, id, prepared.vectors) : null;
  try {
    tx(() => {
      stmt.insertDoc.run(
        id,
        userId,
        prepared.name,
        prepared.mimeType,
        prepared.size,
        prepared.sha256,
        prepared.pageCount,
        prepared.chunks.length,
      );
      insertChunks(id, userId, prepared.chunks);
    });
    staged?.commit();
  } catch (err) {
    staged?.rollback();
    throw err;
  }
  return toDto(stmt.getDoc.get(id, userId) as unknown as DocumentRow);
}

documentsRouter.get("/", (req, res) => {
  const rows = stmt.listDocs.all(req.userId!) as unknown as DocumentRow[];
  res.json({ documents: rows.map(toDto) });
});

/**
 * Uploads up to config.maxFilesPerUpload files in one request (field name "file").
 * Each file is handled on its own, so one failure does not stop the others.
 */
documentsRouter.post("/", upload.array("file", config.maxFilesPerUpload), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw new HttpError(400, "Choose at least one file to upload.");

  const userId = req.userId!;
  const documents = [];
  const errors: Array<{ name: string; error: string }> = [];

  for (const file of files) {
    try {
      documents.push(await saveNewDocument(userId, file));
    } catch (err) {
      if (err instanceof HttpError) {
        errors.push({ name: cleanName(file.originalname), error: err.message });
      } else {
        console.error("[upload]", err);
        errors.push({ name: cleanName(file.originalname), error: "Upload failed. Please try again." });
      }
    }
  }

  res.status(documents.length > 0 ? 201 : 422).json({ documents, errors });
});

/**
 * Uploads a new version of an existing document. The old chunks and vectors are replaced
 * together, so answers can never come from the old version.
 */
documentsRouter.post("/:id/versions", upload.single("file"), async (req, res) => {
  if (!req.file) throw new HttpError(400, "Choose a file to upload.");
  const userId = req.userId!;
  const id = String(req.params.id);
  const current = stmt.getDoc.get(id, userId) as unknown as DocumentRow | undefined;
  if (!current) throw new HttpError(404, "Document not found.");

  const prepared = await prepareUpload(req.file);
  if (prepared.sha256 === current.sha256) {
    throw new HttpError(409, "This file is identical to the current version. Nothing changed.");
  }

  const staged = prepared.vectors ? stageVectors(userId, id, prepared.vectors) : null;
  try {
    tx(() => {
      stmt.deleteChunks.run(id, userId);
      insertChunks(id, userId, prepared.chunks);
      stmt.replaceDoc.run(
        prepared.name,
        prepared.mimeType,
        prepared.size,
        prepared.sha256,
        prepared.pageCount,
        prepared.chunks.length,
        id,
        userId,
      );
    });
    staged?.commit();
  } catch (err) {
    staged?.rollback();
    throw err;
  }

  res.json({ document: toDto(stmt.getDoc.get(id, userId) as unknown as DocumentRow) });
});

/** Deletes the document's text and vectors. Both are removed, so nothing remains to answer from. */
documentsRouter.delete("/:id", (req, res) => {
  const userId = req.userId!;
  const id = String(req.params.id);
  const removed = tx(() => {
    stmt.deleteChunks.run(id, userId);
    return stmt.deleteDoc.run(id, userId).changes;
  });
  if (removed === 0) throw new HttpError(404, "Document not found.");
  removeVectors(userId, id);
  res.status(204).end();
});
