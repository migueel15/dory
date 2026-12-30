import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowBendUpLeft, ChatsCircle, FileText, Microphone, Plus, Quotes, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useLocalDictation } from "../composer/local-dictation";
import { useSpeechModel, useSpeechModels } from "../composer/speech-models";
import { autosizeTextarea } from "../composer/composer-styles";
import { DictationMic, DictationPreview } from "../composer/dictation-ui";
import { hasDictationPopupOutside, isTextInput, useDictationShortcut } from "../composer/dictation-shortcut";
import { ErrorText } from "../../components/ui";

// A quote is a piece of the chat, lines of a file in the diff/files panel, text from an artifact, or a visual zone.
export type CodeRef = { path: string; start: number; end: number };
export type ArtifactQuoteRef = { id: string; title: string };
export type ZoneQuoteRef = {
  source: string;
  label: string;
  detail?: string;
  rect: { x: number; y: number; w: number; h: number };
  files: string[];
};
export type DraftQuote = { id: string; text: string; reply: string; code?: CodeRef; artifact?: ArtifactQuoteRef; zone?: ZoneQuoteRef;
  // origin identifies the source plan or conversation; side refers
  // to a whole side chat the agent can read by id.
  origin?: string; side?: { id: string; title: string } };
type Selection = { origin?: string; answer?: boolean; text: string; code?: CodeRef; artifact?: ArtifactQuoteRef; returnFocus?: HTMLElement | null; getRect: () => DOMRect | null };

const codeSources = new WeakMap<HTMLElement, () => CodeRef | undefined>();

export function registerCodeSelectionSource(el: HTMLElement, getRef: () => CodeRef | undefined) {
  codeSources.set(el, getRef);
  return () => { codeSources.delete(el); };
}

export function emitCodeSelection(detail: { text: string; code: CodeRef; returnFocus?: HTMLElement | null; getRect: () => DOMRect | null }) {
  window.dispatchEvent(new CustomEvent("dory:code-selection", { detail }));
}

const quoteAction = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised";

// A rendered selection can span several blocks. Keep the range of Markdown
// lines containing them, even when formatting hides part of the source.
function planOrigin(host: HTMLElement, range: Range) {
  function line(node: Node, offset: number, end: boolean) {
    const element = node instanceof Element ? node : node.parentElement;
    const block = element?.closest<HTMLElement>("[data-plan-start]");
    if (!block) return;
    const pre = element?.closest("pre");
    if (pre && block.dataset.planCode) {
      const prefix = document.createRange();
      prefix.selectNodeContents(pre);
      prefix.setEnd(node, offset);
      const text = prefix.toString();
      return Number(block.dataset.planCode) + (end ? text.trimEnd() : text).split("\n").length - 1;
    }
    return Number(end ? block.dataset.planEnd : block.dataset.planStart);
  }
  const start = line(range.startContainer, range.startOffset, false);
  const end = line(range.endContainer, range.endOffset, true);
  const label = `Plan · revisión ${host.dataset.planRevision}`;
  if (!start || !end) return label;
  return label + (start === end ? ` · línea ${start}` : ` · líneas ${start}–${end}`);
}

// Each chat on screen reads only its own selections; the main one also reads
// those outside any chat, such as the diff or a file in the side panel.
function readSelection(scope: string, embedded: boolean): Selection | undefined {
  const selected = document.getSelection();
  const text = selected?.toString().trim();
  const range = selected?.rangeCount ? selected.getRangeAt(0) : undefined;
  const source = range?.commonAncestorContainer;
  const element = source instanceof Element ? source : source?.parentElement;
  if (!text || !range || !element || element.closest("[data-quote-ui]")) return undefined;
  const owner = element.closest<HTMLElement>("[data-chat-scope]")?.dataset.chatScope;
  if (owner ? owner !== scope : embedded) return undefined;
  const cloned = range.cloneRange();
  const plan = element.closest<HTMLElement>("[data-plan-revision]");
  const origin = plan ? planOrigin(plan, range) : undefined;
  const fileHost = element.closest<HTMLElement>("[data-file-path]");
  const code = fileHost ? codeSources.get(fileHost)?.() : undefined;
  const artifactHost = element.closest<HTMLElement>("[data-artifact-id]");
  const artifactId = artifactHost?.dataset.artifactId;
  const artifactPage = artifactHost?.dataset.artifactPage ? Number(artifactHost.dataset.artifactPage) : undefined;
  const baseTitle = artifactHost?.dataset.artifactTitle?.trim() || "Sin título";
  const artifact = artifactId
    ? { id: artifactId, title: artifactPage ? `${baseTitle} · p. ${artifactPage}` : baseTitle }
    : undefined;
  const returnFocus = fileHost ? (fileHost.querySelector<HTMLElement>(".cm-content") ?? fileHost) : null;
  return { origin, answer: !!element.closest('[data-role="assistant"]'), text, code, artifact, returnFocus, getRect: () => cloned.getBoundingClientRect() };
}

export function QuoteSelection({ scope, embedded = false, onAskSide, onQuote }: { scope: string; embedded?: boolean; onAskSide?: (text: string) => void; onQuote: (text: string, reply: string, code?: CodeRef, artifact?: ArtifactQuoteRef, origin?: string) => void }) {
  const [selection, setSelection] = useState<Selection>();
  const [editing, setEditing] = useState<"manual" | "dictate">();
  const catalog = useSpeechModels();
  const model = useSpeechModel(catalog.data);
  const panel = useRef<HTMLDivElement>(null);

  const dismiss = () => {
    const target = selection?.returnFocus;
    document.getSelection()?.removeAllRanges();
    setSelection(undefined);
    setEditing(undefined);
    if (target?.isConnected) target.focus({ preventScroll: true });
  };
  const append = (note: string) => {
    if (!selection) return;
    const { text, code, artifact } = selection;
    dismiss();
    onQuote(text, note.trim(), code, artifact, selection.origin);
  };

  useEffect(() => {
    if (editing) return;
    // While the mouse button is held down the selection is still being dragged:
    // the actions appear only once it is released.
    let pressed = false;
    const update = () => { if (!pressed) setSelection(readSelection(scope, embedded)); };
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-quote-ui]")) return;
      pressed = true;
      setSelection(undefined);
    };
    const up = () => {
      if (!pressed) return;
      pressed = false;
      setSelection(readSelection(scope, embedded));
    };
    const onCodeSelection = (event: Event) => {
      const detail = (event as CustomEvent<Selection>).detail;
      if (detail?.text && !embedded) setSelection(detail);
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    window.addEventListener("dory:code-selection", onCodeSelection);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      window.removeEventListener("dory:code-selection", onCodeSelection);
    };
  }, [editing]);

  useDictationShortcut((event, context) => {
    const inQuotableEditor = event.target instanceof Element && !!event.target.closest("[data-file-path], [data-doc-editor]");
    if (context !== "selection" || editing || !model || !(event.target instanceof Element) ||
      (isTextInput(event.target) && !inQuotableEditor) || hasDictationPopupOutside()) return false;
    const quote = selection ?? readSelection(scope, embedded);
    if (!quote) return false;
    setSelection(quote);
    setEditing("dictate");
    return true;
  });

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!selection || !popup) return;
    const place = () => {
      const rect = selection.getRect();
      if (!rect) return;
      const margin = 8;
      const { offsetWidth: width, offsetHeight: height } = popup;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const x = rect.left + (rect.width - width) / 2;
      const y = rect.top - height - margin >= margin ? rect.top - height - margin : rect.bottom + margin;
      popup.style.left = `${Math.max(margin, Math.min(x, viewportWidth - width - margin))}px`;
      popup.style.top = `${Math.max(margin, Math.min(y, viewportHeight - height - margin))}px`;
      popup.style.visibility = editing || (rect.bottom > 0 && rect.top < viewportHeight) ? "visible" : "hidden";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popup);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [selection, editing]);

  useEffect(() => {
    if (!selection) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        dismiss();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selection]);

  if (!selection) return null;
  return createPortal(
    <div ref={panel} data-quote-ui role={editing ? "dialog" : "group"} aria-label={editing ? "Responder a la cita" : "Acciones de la selección"}
      className={`fixed z-50 max-w-[calc(100vw-1rem)] rounded-xl border border-slate-200 bg-white shadow-lg dark:border-border-strong dark:bg-surface ${editing ? "w-[min(26rem,calc(100vw-1rem))] p-3" : "flex gap-0.5 p-1"}`}>
      {editing ? (
        <QuoteReply autoDictate={editing === "dictate"} text={selection.text} origin={selection.origin} code={selection.code} artifact={selection.artifact} onCancel={dismiss} onAdd={append} />
      ) : (
        <>
          <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => append("")} className={quoteAction}>
            <Icon icon={Quotes} className="size-4" />Citar
          </button>
          <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditing("manual")} className={quoteAction}>
            <Icon icon={ArrowBendUpLeft} className="size-4" />Responder
          </button>
          {onAskSide && selection.answer && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { const { text } = selection; dismiss(); onAskSide(text); }} className={quoteAction}>
            <Icon icon={ChatsCircle} className="size-4" />Preguntar en chat lateral
          </button>}
          {model && <button type="button" title="Responder dictando" aria-label="Responder dictando" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditing("dictate")} className={`${quoteAction} !px-2`}>
            <Icon icon={Microphone} className="size-4" />
          </button>}
        </>
      )}
    </div>,
    document.body,
  );
}


function QuoteReply({ autoDictate, text, origin, code, artifact, onCancel, onAdd }: { autoDictate: boolean; text: string; origin?: string; code?: CodeRef; artifact?: ArtifactQuoteRef; onCancel: () => void; onAdd: (reply: string) => void }) {
  const [reply, setReply] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const dictation = useLocalDictation(reply, setReply, input);
  const showingDictation = !!dictation.preview;

  useEffect(() => {
    if (!autoDictate) return;
    const scheduled = window.setTimeout(() => void dictation.start(), 0);
    return () => window.clearTimeout(scheduled);
  }, [autoDictate]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const area = input.current;
    if (!area || showingDictation) return;
    const resize = () => autosizeTextarea(area);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [reply, showingDictation]);

  const add = () => {
    if (dictation.active) dictation.finishAndSubmit(onAdd);
    else onAdd(reply);
  };
  return (
    <form data-dictation-panel onSubmit={(event) => { event.preventDefault(); add(); }}>
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {origin && <div className="mb-1 text-xs text-slate-500 dark:text-muted">{origin}</div>}
          {code && (
            <div className="mb-1 truncate font-mono text-[11px] text-slate-500 dark:text-muted" title={code.path}>
              {code.path}:{code.start === code.end ? code.start : `${code.start}-${code.end}`}
            </div>
          )}
          {!code && artifact && (
            <div className="mb-1 flex items-center gap-1 truncate text-[11px] text-slate-500 dark:text-muted" title={artifact.title}>
              <Icon icon={FileText} aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{artifact.title}</span>
            </div>
          )}
          <blockquote className="line-clamp-2 border-l-2 border-slate-300 pl-2 text-sm text-slate-600 dark:border-border-strong dark:text-muted">{text}</blockquote>
        </div>
        <button type="button" onClick={onCancel} title="Cancelar respuesta" aria-label="Cancelar respuesta" className="grid size-8 shrink-0 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
          <Icon icon={X} className="size-4" />
        </button>
      </div>
      <div className="flex items-end gap-2">
        {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className="min-w-0 flex-1 !max-h-36 !px-1 !py-1.5 !text-sm !leading-5" />}
        <textarea ref={input} autoFocus rows={1} value={dictation.value} readOnly={dictation.active} aria-label="Respuesta a la cita" placeholder="Responder a la cita…"
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.repeat && !event.nativeEvent.isComposing) {
              event.preventDefault();
              add();
            }
          }}
          className={showingDictation ? "sr-only" : "max-h-36 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1.5 text-sm leading-5 outline-none! focus-visible:outline-none!"} />
        <DictationMic round="phone" dictation={dictation} />
        <button type="submit" disabled={dictation.phase === "finishing"} className={`${quoteAction} disabled:opacity-40`} title={dictation.active ? "Terminar el dictado y añadir" : "Añadir al mensaje"}>
          <Icon icon={Plus} className="size-4" />Añadir
        </button>
      </div>
      <ErrorText error={dictation.error} />
    </form>
  );
}
