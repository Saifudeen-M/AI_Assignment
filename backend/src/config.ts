import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load backend/.env if present (Node built-in; no dotenv dependency).
const envFile = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

/** Reads the threshold written by guardrails/calibrate.py. Falls back to 0.6 if it hasn't been run. */
function readCalibratedThreshold(): number {
  const file = fileURLToPath(new URL("../../guardrails/calibration.json", import.meta.url));
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as { threshold: number };
    return data.threshold;
  } catch {
    console.warn("[config] guardrails/calibration.json not found. Using relevance threshold 0.6. Run calibrate.py.");
    return 0.6;
  }
}

const isProd = process.env.NODE_ENV === "production";

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  if (isProd) throw new Error("JWT_SECRET must be set in production.");
  jwtSecret = crypto.randomBytes(32).toString("hex");
  console.warn("[config] JWT_SECRET not set. Using a random secret; sessions reset on restart.");
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  isProd,
  jwtSecret,
  dataDir: path.resolve(process.cwd(), process.env.DATA_DIR ?? "data"),
  // Optional. Without it the app still works and returns the matching passages without a generated answer.
  groqApiKey: process.env.GROQ_API_KEY || undefined,
  groqModel: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
  // Optional. Without a key, search is keyword-only.
  jinaApiKey: process.env.JINA_API_KEY || undefined,
  jinaModel: process.env.JINA_EMBEDDING_MODEL || "jina-embeddings-v3",
  // Local Presidio PII service (guardrails/service.py). Questions and answers are checked here.
  guardUrl: process.env.GUARD_URL || "http://127.0.0.1:8765",
  // Files per upload request. There is no limit on the total number of documents.
  maxFilesPerUpload: Number(process.env.MAX_FILES_PER_UPLOAD ?? 10),
  // Best cosine similarity between the question and any chunk must reach this for an answer to be generated.
  // Set by guardrails/calibrate.py (written to guardrails/calibration.json) unless RELEVANCE_THRESHOLD is set.
  relevanceThreshold: process.env.RELEVANCE_THRESHOLD
    ? Number(process.env.RELEVANCE_THRESHOLD)
    : readCalibratedThreshold(),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 20) * 1024 * 1024,
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:3000",
};
