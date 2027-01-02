import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowBendUpLeft, ChatsCircle, Microphone, Plus, Quotes, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useLocalDictation } from "../composer/local-dictation";
import { useSpeechModel, useSpeechModels } from "../composer/speech-models";
import { autosizeTextarea } from "../composer/composer-styles";
import { DictationMic, DictationPreview } from "../composer/dictation-ui";
import { hasDictationPopupOutside, isTextInput, useDictationShortcut } from "../composer/dictation-shortcut";
import { ErrorText } from "../../components/ui";
import type { BlockMark } from "../../lib/block-mark";
import type { NormalizedRect } from "../../lib/zone-capture";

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
// Where a quote sits on its artifact, to keep its frame drawn while the message
// waits. Each kind uses what follows its content: the page of a PDF, the
// elements of a board, an element of the app or the text of the blocks.
export type QuoteMark = { artifact: string } & (
  | { kind: "page"; page: number; rect: NormalizedRect }
  | { kind: "board"; ids: string[] }
  | { kind: "app"; path: number[]; rect: NormalizedRect }
  | { kind: "doc"; blocks: BlockMark[] }
  | { kind: "code"; blocks: BlockMark[] }
);
export type DraftQuote = { id: string; text: string; reply: string; code?: CodeRef; artifact?: ArtifactQuoteRef; zone?: ZoneQuoteRef; mark?: QuoteMark;
  // origin identifies the source plan or conversation; side refers
  // to a whole side chat the agent can read by id.
  origin?: string; side?: { id: string; title: string } };
type Selection = { origin?: string; answer?: boolean; custom?: boolean; text: string; code?: CodeRef; artifact?: ArtifactQuoteRef; returnFocus?: HTMLElement | null; getRect: () => DOMRect | null };

export function cleanQuotePreview(text: string): string {
  return text
    .replace(/^```[\w-]*\s*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-+*]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-+*]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const codeSources = new WeakMap<HTMLElement, () => CodeRef | undefined>();

export function registerCodeSelectionSource(el: HTMLElement, getRef: () => CodeRef | undefined) {
  codeSources.set(el, getRef);
  return () => { codeSources.delete(el); };
}

export function emitCodeSelection(detail: { text: string; code: CodeRef; returnFocus?: HTMLElement | null; getRect: () => DOMRect | null }) {
  window.dispatchEvent(new CustomEvent("dory:code-selection", { detail }));
}

export function emitPlanSelection(detail: { text: string; origin: string; getRect: () => DOMRect | null }) {
  window.dispatchEvent(new CustomEvent("dory:code-selection", { detail }));
}

export function emitAddQuote(detail: { text: string; reply: string; origin?: string }) {
  window.dispatchEvent(new CustomEvent("dory:add-quote", { detail }));
}

const quoteAction = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white";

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
    const update = () => {
      if (pressed) return;
      const next = readSelection(scope, embedded);
      setSelection(prev => next ?? (prev?.custom ? prev : undefined));
    };
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && (event.target.closest("[data-quote-ui]") || event.target.closest("[data-plan-handle]"))) return;
      pressed = true;
      setSelection(undefined);
    };
    const up = () => {
      if (!pressed) return;
      pressed = false;
      const next = readSelection(scope, embedded);
      setSelection(prev => next ?? (prev?.custom ? prev : undefined));
    };
    const onCodeSelection = (event: Event) => {
      const detail = (event as CustomEvent<Selection>).detail;
      if (embedded) return;
      setSelection(detail?.text ? { ...detail, custom: true } : undefined);
    };
    const onAddQuote = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; reply: string; origin?: string }>).detail;
      if (detail?.text && !embedded) onQuote(detail.text, detail.reply.trim(), undefined, undefined, detail.origin);
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    window.addEventListener("dory:code-selection", onCodeSelection);
    window.addEventListener("dory:add-quote", onAddQuote);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      window.removeEventListener("dory:code-selection", onCodeSelection);
      window.removeEventListener("dory:add-quote", onAddQuote);
    };
  }, [editing, embedded, onQuote, scope]);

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
      const above = rect.top - height - margin;
      const below = rect.bottom + margin;
      const y = above >= margin ? above : below + height <= viewportHeight - margin ? below : Math.max(margin, viewportHeight - height - margin);
      popup.style.left = `${Math.max(margin, Math.min(x, viewportWidth - width - margin))}px`;
      popup.style.top = `${Math.max(margin, Math.min(y, viewportHeight - height - margin))}px`;
      popup.style.visibility = "visible";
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
        if (editing) setEditing(undefined);
        else dismiss();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selection, editing]);

  if (!selection) return null;
  return createPortal(
    <div ref={panel} data-quote-ui role={editing ? "dialog" : "group"} aria-label={editing ? "Responder a la cita" : "Acciones de la selección"}
      className={`popup fixed z-50 max-w-[calc(100vw-1rem)] ${editing ? "w-[min(24rem,calc(100vw-1rem))] p-1.5" : "flex items-center gap-0.5 p-1"}`}>
      {editing ? (
        <QuoteReply autoDictate={editing === "dictate"} onCancel={() => setEditing(undefined)} onAdd={append} />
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


function QuoteReply({ autoDictate, onCancel, onAdd }: { autoDictate: boolean; onCancel: () => void; onAdd: (reply: string) => void }) {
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
      <div className="flex items-end gap-1">
        {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className="min-w-0 flex-1 !max-h-36 !px-1.5 !py-1 !text-sm !leading-5" />}
        <textarea ref={input} autoFocus rows={1} value={dictation.value} readOnly={dictation.active} aria-label="Respuesta a la cita" placeholder="Responder…"
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.repeat && !event.nativeEvent.isComposing) {
              event.preventDefault();
              add();
            }
          }}
          className={showingDictation ? "sr-only" : "max-h-36 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2 py-1.5 text-sm leading-5 outline-none! focus-visible:outline-none!"} />
        <DictationMic round="phone" dictation={dictation} />
        <button type="submit" disabled={dictation.phase === "finishing"}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          title={dictation.active ? "Terminar el dictado y añadir" : "Añadir al mensaje"}>
          <Icon icon={Plus} className="size-3.5" />Añadir
        </button>
        <button type="button" onClick={onCancel} title="Volver a las acciones" aria-label="Volver a las acciones"
          className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white">
          <Icon icon={X} className="size-4" />
        </button>
      </div>
      <ErrorText error={dictation.error} />
    </form>
  );
}
