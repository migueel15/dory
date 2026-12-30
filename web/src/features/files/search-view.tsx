import { useEffect, useState } from "react";
import { MagnifyingGlass, X } from "@phosphor-icons/react";
import { FileIcon } from "../../components/file-icon";
import { Icon } from "../../components/icon";
import type { FsSearchResult } from "../../api/types.gen";
import { filesApi } from "../../lib/files/client";

type SearchViewProps = {
  threadId: string;
  onJump: (path: string, line: number, col: number) => void;
};

export function SearchView({ threadId, onJump }: SearchViewProps) {
  const [query, setQuery] = useState("");
  const [include, setInclude] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [word, setWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [ignored, setIgnored] = useState(false);
  const [result, setResult] = useState<FsSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      filesApi
        .search(
          threadId,
          { q, regex, caseSensitive, word, include: include.trim() || undefined, ignored },
          ctrl.signal,
        )
        .then((res) => {
          setResult(res);
          setLoading(false);
        })
        .catch((err) => {
          if (ctrl.signal.aborted) return;
          setError(err instanceof Error ? err.message : "Error en la búsqueda");
          setLoading(false);
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [threadId, query, include, caseSensitive, word, regex, ignored]);

  const totalMatches = result?.files.reduce((acc, f) => acc + f.matches.length, 0) ?? 0;

  return (
    <div className="flex h-full flex-col overflow-hidden text-xs">
      <div className="space-y-1.5 border-b border-slate-200 p-2 dark:border-border">
        <div className="relative">
          <Icon icon={MagnifyingGlass} className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-400 dark:text-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar en el proyecto..."
            autoFocus
            className="w-full rounded bg-slate-100 py-1 pl-7 pr-6 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:ring-1 focus:ring-accent dark:bg-raised dark:text-text dark:placeholder:text-muted"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:text-muted dark:hover:text-text"
            >
              <Icon icon={X} className="size-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <input
            type="text"
            value={include}
            onChange={(e) => setInclude(e.target.value)}
            placeholder="Archivos (ej. *.go)"
            className="min-w-0 flex-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-800 outline-none placeholder:text-slate-400 focus:ring-1 focus:ring-accent dark:bg-raised dark:text-text dark:placeholder:text-muted"
          />
          <ToggleBtn active={caseSensitive} onClick={() => setCaseSensitive((v) => !v)} title="Mayúsculas/minúsculas">
            Aa
          </ToggleBtn>
          <ToggleBtn active={word} onClick={() => setWord((v) => !v)} title="Palabra completa">
            ab
          </ToggleBtn>
          <ToggleBtn active={regex} onClick={() => setRegex((v) => !v)} title="Expresión regular">
            .*
          </ToggleBtn>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-500 dark:text-muted">
          <input
            type="checkbox"
            checked={ignored}
            onChange={(e) => setIgnored(e.target.checked)}
            className="rounded border-slate-300"
          />
          Incluir archivos ignorados
        </label>
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {loading && (
          <div className="px-3 py-4 text-center text-slate-400 dark:text-muted">Buscando...</div>
        )}
        {error && (
          <div className="px-3 py-4 text-center text-danger-text">{error}</div>
        )}
        {!loading && !error && result && result.files.length === 0 && (
          <div className="px-3 py-6 text-center text-slate-400 dark:text-muted">
            Sin resultados
          </div>
        )}
        {!loading && !error && result && result.files.length > 0 && (
          <>
            <div className="px-2.5 py-1 text-[11px] text-slate-400 dark:text-muted">
              {totalMatches} coincidencia{totalMatches === 1 ? "" : "s"} en {result.files.length} archivo{result.files.length === 1 ? "" : "s"}
              {result.truncated ? " (truncado)" : ""}
            </div>
            {result.files.map((f) => (
              <div key={f.path} className="mb-1">
                <div className="flex items-center justify-between gap-1.5 px-2.5 py-1 font-medium text-slate-700 dark:text-text">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FileIcon path={f.path} className="size-3.5" />
                    <span className="truncate" title={f.path}>{f.path}</span>
                  </span>
                  <span className="ml-2 shrink-0 rounded bg-slate-200/80 px-1.5 text-[10px] text-slate-600 dark:bg-raised dark:text-muted">
                    {f.matches.length}
                  </span>
                </div>
                {f.matches.map((m, idx) => (
                  <button
                    key={`${m.line}:${m.col}:${idx}`}
                    type="button"
                    onClick={() => onJump(f.path, m.line, m.col)}
                    className="flex w-full items-baseline gap-2 px-3 py-0.5 text-left font-mono text-[11px] text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
                  >
                    <span className="w-7 shrink-0 text-right text-slate-400 dark:text-muted">
                      {m.line}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {renderHighlighted(m.text, m.col - 1, m.len)}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function ToggleBtn({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
        active
          ? "bg-accent/20 text-accent dark:bg-accent-subtle dark:text-accent-text"
          : "text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
      }`}
    >
      {children}
    </button>
  );
}

function renderHighlighted(text: string, start: number, len: number) {
  if (start < 0 || len <= 0 || start >= text.length) return text;
  const before = text.slice(0, start);
  const match = text.slice(start, start + len);
  const after = text.slice(start + len);
  return (
    <>
      {before}
      <mark className="rounded bg-amber-300/60 px-0.5 text-inherit dark:bg-amber-500/35">
        {match}
      </mark>
      {after}
    </>
  );
}
