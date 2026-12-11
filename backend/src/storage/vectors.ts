import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { decodeNpy, encodeNpy } from "./npy.js";

/**
 * Per-document vectors live on local disk as <DATA_DIR>/vectors/<userId>/<docId>.npy.
 * Row i is the vector for the chunk with position i in that document.
 */

function dirFor(userId: string): string {
  return path.join(config.dataDir, "vectors", userId);
}

function fileFor(userId: string, docId: string): string {
  return path.join(dirFor(userId), `${docId}.npy`);
}

/**
 * Writes the vectors to a temporary file. Call commit() after the database change succeeds
 * and rollback() if it fails. This keeps database rows and vector files in step.
 */
export function stageVectors(userId: string, docId: string, vectors: Float32Array[]) {
  fs.mkdirSync(dirFor(userId), { recursive: true });
  const dim = vectors[0].length;
  const data = new Float32Array(vectors.length * dim);
  vectors.forEach((v, i) => data.set(v, i * dim));

  const finalPath = fileFor(userId, docId);
  const tmpPath = `${finalPath}.tmp`;
  fs.writeFileSync(tmpPath, encodeNpy(vectors.length, dim, data));

  return {
    commit() {
      fs.renameSync(tmpPath, finalPath); // Replaces the previous version's file, if any.
    },
    rollback() {
      fs.rmSync(tmpPath, { force: true });
    },
  };
}

export function loadVectors(userId: string, docId: string): Float32Array[] | null {
  const file = fileFor(userId, docId);
  if (!fs.existsSync(file)) return null;
  const { rows, dim, data } = decodeNpy(fs.readFileSync(file));
  return Array.from({ length: rows }, (_, i) => data.subarray(i * dim, (i + 1) * dim));
}

/** Overwrites the file with zeros before deleting it, so the vectors are not recoverable from disk. */
export function removeVectors(userId: string, docId: string) {
  const file = fileFor(userId, docId);
  if (!fs.existsSync(file)) return;
  const size = fs.statSync(file).size;
  fs.writeFileSync(file, Buffer.alloc(size));
  fs.rmSync(file, { force: true });
}
