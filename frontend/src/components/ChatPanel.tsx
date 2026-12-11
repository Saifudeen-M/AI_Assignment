"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import type { ChatResponse } from "@/lib/types";
import { AnswerCard } from "./AnswerCard";

type Turn = { question: string; response: ChatResponse; scopeName: string };

const EXAMPLES = ["What does the document say about refunds?", "Summarise the key dates", "Who is responsible for approvals?"];

export function ChatPanel({
  hasDocs,
  scope,
  scopeOptions,
  onScopeChange,
  history,
  onAsk,
}: {
  hasDocs: boolean;
  scope: string;
  scopeOptions: Array<{ id: string; name: string }>;
  onScopeChange: (id: string) => void;
  history: Turn[];
  onAsk: (question: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  // The question being answered. It shows in the chat straight away, and the input is cleared at once.
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const asking = pending !== null;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [history.length, pending]);

  async function submit(q: string) {
    const text = q.trim();
    // The ref blocks a second submit from a quick double Enter, before React re-renders.
    if (!text || inFlight.current) return;
    inFlight.current = true;
    setQuestion("");
    setPending(text);
    setError(null);
    try {
      await onAsk(text);
    } catch (err) {
      // Give the question back so the user can edit or resend it.
      setQuestion((current) => (current === "" ? text : current));
      setError(err instanceof ApiError ? err.message : "Could not get an answer. Please try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  const canAsk = hasDocs && !asking && question.trim().length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2 text-sm">
        <label htmlFor="scope" className="text-slate-600">
          Search in
        </label>
        <select
          id="scope"
          value={scope}
          onChange={(e) => onScopeChange(e.target.value)}
          className="max-w-xs truncate rounded-md border border-slate-300 bg-white px-2 py-1"
        >
          <option value="all">All documents</option>
          {scopeOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-8">
          {history.length === 0 && pending === null && (
            <div className="rounded-xl bg-white p-6 text-center ring-1 ring-slate-200">
              <h2 className="text-lg font-semibold">{hasDocs ? "Ask a question" : "Upload a document to begin"}</h2>
              <p className="mt-1 text-sm text-slate-600">
                {hasDocs
                  ? "Answers are drawn only from your documents, and each one shows the passages it used."
                  : "Once a document is uploaded, you can ask questions about it here."}
              </p>
              {hasDocs && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {EXAMPLES.map((ex) => (
                    <button
                      key={ex}
                      onClick={() => setQuestion(ex)}
                      className="rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-100"
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {history.map((turn, i) => (
            <div key={i} className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">
                  {turn.question}
                </div>
              </div>
              <div className="text-xs text-slate-500">Searched: {turn.scopeName}</div>
              <AnswerCard response={turn.response} />
            </div>
          ))}

          {pending !== null && (
            <div className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">
                  {pending}
                </div>
              </div>
              <div className="text-sm text-slate-500">Searching your documents…</div>
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <form
        className="border-t border-slate-200 bg-white px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(question);
        }}
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit(question);
              }
            }}
            disabled={!hasDocs}
            rows={1}
            maxLength={1000}
            placeholder={hasDocs ? "Ask a question about your documents…" : "Upload a document first"}
            aria-label="Your question"
            className="max-h-40 min-h-[42px] flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={!canAsk}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Ask
          </button>
        </div>
        <p className="mx-auto mt-2 max-w-3xl text-xs text-slate-500">
          Check the cited passage before you rely on an answer. Enter sends, Shift+Enter adds a line.
        </p>
      </form>
    </div>
  );
}
