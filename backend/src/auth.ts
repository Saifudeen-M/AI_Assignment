import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "./config.js";
import { db } from "./db.js";

export const SESSION_COOKIE = "vl_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function setSessionCookie(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { algorithm: "HS256", expiresIn: "7d" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProd,
    maxAge: SESSION_TTL_MS,
    path: "/",
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/" });
}

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

/** Requires a valid session cookie and confirms the user still exists. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token || typeof token !== "string") {
    res.status(401).json({ error: "Please sign in." });
    return;
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as { sub?: string };
    const row = db.prepare("SELECT id FROM users WHERE id = ?").get(payload.sub ?? "") as { id: string } | undefined;
    if (!row) {
      res.status(401).json({ error: "Please sign in." });
      return;
    }
    req.userId = row.id;
    next();
  } catch {
    res.status(401).json({ error: "Your session has expired. Please sign in again." });
  }
}
