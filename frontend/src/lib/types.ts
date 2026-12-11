export const MAX_FILES_PER_UPLOAD = 10;
export const MAX_FILE_MB = 20;

export interface User {
  id: string;
  email: string;
}

export interface DocumentInfo {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  pageCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  n: number;
  documentId: string;
  documentName: string;
  page: number;
  text: string;
  /** Cosine similarity between the question and this passage, 0 to 1. Null if not computed. */
  similarity: number | null;
}

export type ChatStatus = "answered" | "not_found" | "passages_only" | "blocked";

export interface ChatResponse {
  status: ChatStatus;
  answer: string;
  citations: Citation[];
  citedNumbers: number[];
  topRelevance: number | null;
  notice?: string;
}
