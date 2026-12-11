import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { config } from "./config.js";
import "./db.js"; // Opens the database and creates tables on startup.
import { errorHandler, notFound } from "./http.js";
import { requireAuth } from "./auth.js";
import { authRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter } from "./routes/documents.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, llm: Boolean(config.groqApiKey), semantic: Boolean(config.jinaApiKey) });
});

app.use("/api/auth", authRouter);
app.use("/api/documents", requireAuth, documentsRouter);
app.use("/api/chat", requireAuth, chatRouter);

app.use("/api", notFound);
app.use(errorHandler);

app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
  if (!config.groqApiKey) console.log("GROQ_API_KEY not set: chat returns passages without a generated answer.");
});
