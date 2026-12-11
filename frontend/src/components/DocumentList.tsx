"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { MAX_FILE_MB, MAX_FILES_PER_UPLOAD, type DocumentInfo } from "@/lib/types";

export const ACCEPT = ".pdf,.docx,.txt,.md";

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function DocumentList({
  docs,
  selectedId,
  onSelect,
  onChanged,
  onError,
}: {
  docs: DocumentInfo[];
  selectedId: string;
  onSelect: (id: string) => void;
  onChanged: (message: string | null) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  /** One request for the whole selection. The server saves each file as its own document. */
  async function handleNewFiles(files: File[]) {
    if (files.length > MAX_FILES_PER_UPLOAD) {
      onError(`Select up to ${MAX_FILES_PER_UPLOAD} files at a time. You selected ${files.length}.`);
      return;
    }
    const tooBig = files.filter((f) => f.size > MAX_FILE_MB * 1024 * 1024);
    if (tooBig.length > 0) {
      onError(`${tooBig.map((f) => f.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} over ${MAX_FILE_MB} MB.`);
      return;
    }

    setBusy("new");
    try {
      const form = new FormData();
      for (const f of files) form.append("file", f);
      const data = await api<{ documents: DocumentInfo[]; errors: Array<{ name: string; error: string }> }>(
        "/documents",
        { method: "POST", body: form },
      );
      const added = data.documents.length;
      await onChanged(added > 0 ? `${added} document${added === 1 ? "" : "s"} added and ready to ask about.` : null);
      if (data.errors.length > 0) {
        onError(data.errors.map((e) => `${e.name}: ${e.error}`).join(" "));
      }
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Upload failed. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function handleNewVersion(file: File, doc: DocumentInfo) {
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      onError(`${file.name} is over ${MAX_FILE_MB} MB.`);
      return;
    }
    setBusy(doc.id);
    try {
      const form = new FormData();
      form.append("file", file);
      const data = await api<{ document: DocumentInfo }>(`/documents/${doc.id}/versions`, {
        method: "POST",
        body: form,
      });
      await onChanged(
        `"${data.document.name}" updated to version ${data.document.version}. Answers now use only this version.`,
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Upload failed. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete(doc: DocumentInfo) {
    const ok = window.confirm(
      `Delete "${doc.name}"?\n\nIts text and vectors are removed from this app's storage. This cannot be undone.`,
    );
    if (!ok) return;
    setBusy(doc.id);
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      await onChanged(`"${doc.name}" was deleted.`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Delete failed. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <label
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 px-4 py-6 text-center hover:border-indigo-400 hover:bg-indigo-50/40 ${
            busy === "new" ? "pointer-events-none opacity-60" : ""
          }`}
        >
          <span className="text-sm font-medium text-slate-800">
            {busy === "new" ? "Uploading…" : "Upload documents"}
          </span>
          <span className="mt-1 text-xs text-slate-500">
            PDF, DOCX, TXT or MD · up to {MAX_FILES_PER_UPLOAD} files per upload · {MAX_FILE_MB} MB each
          </span>
          <input
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length > 0) void handleNewFiles(files);
            }}
          />
        </label>
        <p className="mt-2 text-xs text-slate-500">
          Each file becomes its own document. Only the extracted text is stored, never the original file.
        </p>
      </div>

      <div>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Your documents ({docs.length})
        </h2>
        {docs.length === 0 && <p className="text-sm text-slate-500">No documents yet.</p>}

        <ul className="space-y-2">
          {docs.map((doc) => {
            const selected = selectedId === doc.id;
            const working = busy === doc.id;
            return (
              <li
                key={doc.id}
                className={`rounded-lg border p-3 text-sm ${selected ? "border-indigo-400 bg-indigo-50/50" : "border-slate-200"}`}
              >
                <button onClick={() => onSelect(selected ? "all" : doc.id)} className="block w-full text-left">
                  <span className="block truncate font-medium text-slate-900" title={doc.name}>
                    {doc.name}
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    v{doc.version} · {doc.pageCount} {doc.pageCount === 1 ? "page" : "pages"} · {formatBytes(doc.sizeBytes)}
                  </span>
                  {selected && (
                    <span className="mt-1 block text-xs font-medium text-indigo-700">Only searching this document</span>
                  )}
                </button>

                <div className="mt-2 flex gap-3 text-xs">
                  <label className={`cursor-pointer font-medium text-indigo-700 hover:underline ${working ? "pointer-events-none opacity-50" : ""}`}>
                    {working ? "Working…" : "Upload new version"}
                    <input
                      type="file"
                      accept={ACCEPT}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void handleNewVersion(file, doc);
                      }}
                    />
                  </label>
                  <button
                    onClick={() => handleDelete(doc)}
                    disabled={working}
                    className="font-medium text-red-700 hover:underline disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
