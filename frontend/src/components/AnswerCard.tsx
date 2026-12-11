import type { ChatResponse, Citation } from "@/lib/types";

const STATUS_STYLE: Record<ChatResponse["status"], { label: string; cls: string }> = {
  answered: { label: "Answer from your documents", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  not_found: { label: "No relevant answer in your documents", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
  passages_only: { label: "Matching passages (AI answer is off)", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
  blocked: { label: "Question not sent", cls: "bg-red-50 text-red-800 ring-red-200" },
};

/** Splits "text [1][2] more" into parts so each [n] can be shown as a marker. */
function renderAnswer(text: string) {
  return text.split(/(\[\d+\])/g).map((part, i) =>
    /^\[\d+\]$/.test(part) ? (
      <sup key={i} className="mx-0.5 rounded bg-indigo-100 px-1 text-[11px] font-semibold text-indigo-700">
        {part.slice(1, -1)}
      </sup>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

function SourceCard({ c, cited }: { c: Citation; cited: boolean }) {
  return (
    <li
      id={`source-${c.n}`}
      className={`rounded-lg border p-3 ${cited ? "border-indigo-300 bg-white" : "border-slate-200 bg-slate-50"}`}
    >
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="min-w-0 truncate font-medium text-slate-800">
          <span className="mr-1.5 font-semibold text-indigo-700">[{c.n}]</span>
          {c.documentName}
        </span>
        <span className="flex shrink-0 gap-2 text-slate-500">
          {c.similarity !== null && <span title="Cosine similarity between the question and this passage">similarity {c.similarity.toFixed(2)}</span>}
          <span>page {c.page}</span>
        </span>
      </div>
      <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-slate-700">
        {c.text}
      </p>
    </li>
  );
}

export function AnswerCard({ response }: { response: ChatResponse }) {
  const style = STATUS_STYLE[response.status];
  const cited = new Set(response.citedNumbers);
  const hasSources = response.citations.length > 0;

  return (
    <article className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${style.cls}`}>
          {style.label}
        </span>
        {response.topRelevance !== null && response.status !== "blocked" && (
          <span className="text-xs text-slate-500">best similarity {response.topRelevance.toFixed(2)}</span>
        )}
      </div>

      <p className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-slate-900">
        {renderAnswer(response.answer)}
      </p>

      {response.notice && <p className="mt-2 text-xs text-slate-500">{response.notice}</p>}

      {hasSources && response.status === "not_found" && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm text-slate-600 hover:text-slate-900">
            Closest passages that were checked ({response.citations.length})
          </summary>
          <ul className="mt-3 space-y-2">
            {response.citations.map((c) => (
              <SourceCard key={c.n} c={c} cited={false} />
            ))}
          </ul>
        </details>
      )}

      {hasSources && (response.status === "answered" || response.status === "passages_only") && (
        <div className="mt-4 border-t border-slate-100 pt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Sources</h3>
          <ul className="space-y-2">
            {response.citations.map((c) => (
              <SourceCard key={c.n} c={c} cited={cited.has(c.n) || response.status === "passages_only"} />
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
