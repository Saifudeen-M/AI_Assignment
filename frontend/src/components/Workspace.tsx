"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, postJson } from "@/lib/api";
import type { ChatResponse, DocumentInfo, User } from "@/lib/types";
import { ChatPanel } from "./ChatPanel";
import { DocumentList } from "./DocumentList";

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [docs, setDocs] = useState<DocumentInfo[] | null>(null);
  const [scope, setScope] = useState<string>("all");
  const [history, setHistory] = useState<Array<{ question: string; response: ChatResponse; scopeName: string }>>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadDocs = useCallback(async () => {
    const data = await api<{ documents: DocumentInfo[] }>("/documents");
    setDocs(data.documents);
    return data.documents;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ user: User }>("/auth/me");
        setUser(me.user);
        await loadDocs();
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setNotice({ kind: "error", text: "Could not load your workspace. Check that the API is running." });
        }
      }
    })();
  }, [loadDocs]);

  async function signOut() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    router.push("/login");
    router.refresh();
  }

  async function ask(question: string) {
    const documentIds = scope === "all" ? undefined : [scope];
    const response = await postJson<ChatResponse>("/chat", { question, documentIds });
    const scopeName = scope === "all" ? "All documents" : (docs?.find((d) => d.id === scope)?.name ?? "Selected document");
    setHistory((h) => [...h, { question, response, scopeName }]);
  }

  if (docs === null && !notice) {
    return <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">Loading…</div>;
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
        <div className="font-semibold">Chat with your documents</div>
        <div className="flex items-center gap-4 text-sm text-slate-600">
          <span className="hidden sm:inline">{user?.email}</span>
          <button onClick={signOut} className="rounded-md px-2 py-1 hover:bg-slate-100">
            Sign out
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="max-h-[40vh] overflow-y-auto border-b border-slate-200 bg-white p-4 md:max-h-none md:w-80 md:border-b-0 md:border-r">
          <DocumentList
            docs={docs ?? []}
            selectedId={scope}
            onSelect={setScope}
            onChanged={async (msg) => {
              setNotice(msg ? { kind: "ok", text: msg } : null);
              const list = await loadDocs();
              if (scope !== "all" && !list.some((d) => d.id === scope)) setScope("all");
            }}
            onError={(text) => setNotice({ kind: "error", text })}
          />
        </aside>

        <main className="flex min-h-0 flex-1 flex-col">
          {notice && (
            <div
              role={notice.kind === "error" ? "alert" : "status"}
              className={`mx-4 mt-4 rounded-lg px-3 py-2 text-sm ${
                notice.kind === "error" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800"
              }`}
            >
              {notice.text}
              <button onClick={() => setNotice(null)} className="ml-3 underline">
                Dismiss
              </button>
            </div>
          )}
          <ChatPanel
            hasDocs={(docs ?? []).length > 0}
            scope={scope}
            scopeOptions={(docs ?? []).map((d) => ({ id: d.id, name: d.name }))}
            onScopeChange={setScope}
            history={history}
            onAsk={ask}
          />
        </main>
      </div>
    </div>
  );
}
