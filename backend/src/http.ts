import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";

/** An error with an HTTP status and a message that is safe to show to the user. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ error: "Not found." });
}

// Express 5 forwards rejected promises here. Never send stack traces to the client.
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const code = (err as { code?: string })?.code;
  if (code === "LIMIT_FILE_SIZE") {
    res
      .status(413)
      .json({ error: `File is too large. The limit is ${Math.round(config.maxUploadBytes / 1048576)} MB.` });
    return;
  }
  if (code === "LIMIT_FILE_COUNT") {
    res.status(400).json({ error: `You can upload up to ${config.maxFilesPerUpload} files at a time.` });
    return;
  }
  if (code === "LIMIT_UNEXPECTED_FILE") {
    res.status(400).json({ error: "Unexpected upload field. Send one file in the 'file' field." });
    return;
  }
  console.error("[error]", err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
