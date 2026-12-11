import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { clearSessionCookie, requireAuth, setSessionCookie } from "../auth.js";
import { db } from "../db.js";
import { HttpError } from "../http.js";

export const authRouter = Router();

const email = z.string().trim().toLowerCase().max(254).pipe(z.email({ message: "Enter a valid email address." }));

const signupSchema = z.object({
  email,
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password.").max(200),
});

let dummyHash: string | undefined;
/** Used when the email is unknown, so login takes about the same time either way. */
function getDummyHash(): string {
  dummyHash ??= bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);
  return dummyHash;
}

authRouter.post("/signup", async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { email: addr, password } = parsed.data;

  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(addr);
  if (existing) throw new HttpError(409, "An account with this email already exists. Try signing in.");

  const id = crypto.randomUUID();
  const hash = await bcrypt.hash(password, 12);
  db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)").run(id, addr, hash);

  setSessionCookie(res, id);
  res.status(201).json({ user: { id, email: addr } });
});

authRouter.post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { email: addr, password } = parsed.data;

  const user = db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(addr) as
    | { id: string; email: string; password_hash: string }
    | undefined;

  const ok = await bcrypt.compare(password, user?.password_hash ?? getDummyHash());
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.");

  setSessionCookie(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(req.userId!) as {
    id: string;
    email: string;
  };
  res.json({ user });
});
