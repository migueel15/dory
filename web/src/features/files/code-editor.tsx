import { useEffect, useRef, useState } from "react";
import { Compartment, EditorSelection, EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField, Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  GutterMarker,
  type DecorationSet,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { Chunk } from "@codemirror/merge";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
  HighlightStyle,
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Vim, getCM, vim } from "@replit/codemirror-vim";
import { loadLanguageForPath } from "../../lib/files/language";
import type { FileCursor } from "../../lib/files/buffers";
import { useTheme } from "../../theme";
import { emitCodeSelection, registerCodeSelectionSource, type CodeRef } from "../chat/quote-selection";

export type CursorInfo = {
  line: number;
  col: number;
  selected: number;
};

export type CodeEditorProps = {
  path: string;
  value: string;
  readOnly?: boolean;
  vimEnabled: boolean;
  wordWrap?: boolean;
  gitOriginal?: string;
  cursor?: FileCursor;
  onCursorReached?: (cursor: FileCursor) => void;
  onCursorInfoChange?: (info: CursorInfo) => void;
  onChange: (next: string) => void;
  onSave: () => void;
  onClose?: () => void;
  onVimModeChange?: (mode: string) => void;
};

class GitGutterMarker extends GutterMarker {
  constructor(private readonly kind: "added" | "modified" | "deleted") {
    super();
  }
  eq(other: GitGutterMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-gitGutter-bar cm-gitGutter-${this.kind}`;
    return el;
  }
}

const gitAddedMarker = new GitGutterMarker("added");
const gitModifiedMarker = new GitGutterMarker("modified");
const gitDeletedMarker = new GitGutterMarker("deleted");

function computeGitGutterMarkers(originalText: Text, doc: Text): RangeSet<GutterMarker> {
  const chunks = Chunk.build(originalText, doc);
  const lineKinds = new Map<number, "added" | "modified" | "deleted">();
  for (const ch of chunks) {
    const hasA = ch.fromA < ch.toA;
    const hasB = ch.fromB < ch.toB;
    if (!hasA && hasB) {
      const startLine = doc.lineAt(ch.fromB).number;
      const endPos = ch.toB > ch.fromB && doc.lineAt(ch.toB).from === ch.toB ? ch.toB - 1 : ch.toB;
      const endLine = doc.lineAt(endPos).number;
      for (let n = startLine; n <= endLine; n++) lineKinds.set(n, "added");
    } else if (hasA && !hasB) {
      const targetLine = ch.fromB > 0 ? doc.lineAt(ch.fromB - 1).number : 1;
      if (!lineKinds.has(targetLine)) lineKinds.set(targetLine, "deleted");
    } else if (hasA && hasB) {
      const startLine = doc.lineAt(ch.fromB).number;
      const endPos = ch.toB > ch.fromB && doc.lineAt(ch.toB).from === ch.toB ? ch.toB - 1 : ch.toB;
      const endLine = doc.lineAt(endPos).number;
      for (let n = startLine; n <= endLine; n++) lineKinds.set(n, "modified");
    }
  }
  const builder = new RangeSetBuilder<GutterMarker>();
  const sortedLines = [...lineKinds.keys()].sort((a, b) => a - b);
  for (const n of sortedLines) {
    const kind = lineKinds.get(n)!;
    const marker = kind === "added" ? gitAddedMarker : kind === "modified" ? gitModifiedMarker : gitDeletedMarker;
    builder.add(doc.line(n).from, doc.line(n).from, marker);
  }
  return builder.finish();
}

function gitGutterExtension(original: string) {
  const originalText = Text.of(original.split(/\r?\n/));
  const field = StateField.define<RangeSet<GutterMarker>>({
    create(state) {
      return computeGitGutterMarkers(originalText, state.doc);
    },
    update(markers, tr) {
      return tr.docChanged ? computeGitGutterMarkers(originalText, tr.state.doc) : markers;
    },
  });
  return [
    field,
    gutter({
      class: "cm-gitGutter",
      markers: (view) => view.state.field(field),
    }),
    EditorView.baseTheme({
      ".cm-gitGutter": {
        width: "4px",
        marginRight: "0",
      },
      ".cm-gitGutter .cm-gutterElement": {
        position: "relative",
        padding: "0",
        display: "flex",
        alignItems: "stretch",
        justifyContent: "flex-end",
      },
      ".cm-gitGutter-bar": {
        width: "2px",
        height: "100%",
        borderRadius: "0",
      },
      ".cm-gitGutter-added": {
        backgroundColor: "#22c55e",
      },
      ".cm-gitGutter-modified": {
        backgroundColor: "#38bdf8",
      },
      ".cm-gitGutter-deleted": {
        position: "absolute",
        bottom: "-3px",
        right: "0",
        width: "0",
        height: "0",
        borderRadius: "0",
        borderTop: "3px solid transparent",
        borderBottom: "3px solid transparent",
        borderLeft: "4px solid #f43f5e",
      },
    }),
  ];
}

// The lines a reference points to stay marked until the user moves or types.
// They are not selected: a key would replace them.
const markLines = StateEffect.define<{ from: number; to: number }>();
const markedLine = Decoration.line({ class: "cm-markedLine" });
const markedLines = [
  StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, tr) {
      for (const effect of tr.effects) {
        if (!effect.is(markLines)) continue;
        const lines = [];
        for (let n = effect.value.from; n <= effect.value.to; n++) lines.push(markedLine.range(tr.state.doc.line(n).from));
        return Decoration.set(lines);
      }
      return tr.docChanged || tr.selection ? Decoration.none : marks;
    },
    provide: (field) => EditorView.decorations.from(field),
  }),
  EditorView.baseTheme({ ".cm-line.cm-markedLine": { backgroundColor: "rgba(234, 179, 8, 0.18)" } }),
];

const doryLightTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      fontSize: "13px",
      backgroundColor: "transparent",
      color: "#0f172a",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)",
      lineHeight: "1.5",
    },
    ".cm-gutters": {
      backgroundColor: "#ffffff",
      borderRight: "1px solid #e2e8f0",
      color: "#64748b",
      zIndex: "2",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      cursor: "pointer",
      userSelect: "none",
      padding: "0 4px 0 8px",
      minWidth: "28px",
    },
    ".cm-foldGutter": {
      width: "12px",
    },
    ".cm-lineNumbers .cm-gutterElement:hover": {
      color: "#0f172a",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(148, 163, 184, 0.14)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(148, 163, 184, 0.08)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#0f172a",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(94, 106, 210, 0.2)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(94, 106, 210, 0.15)",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(245, 158, 11, 0.25)",
      outline: "1px solid rgba(217, 119, 6, 0.45)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(245, 158, 11, 0.45)",
    },
    ".cm-foldPlaceholder": {
      backgroundColor: "#f1f5f9",
      border: "1px solid #cbd5e1",
      color: "#64748b",
    },
    ".cm-panels": {
      backgroundColor: "#f8fafc",
      color: "#0f172a",
      borderColor: "#e2e8f0",
    },
    ".cm-panels.cm-panels-top": {
      borderBottom: "1px solid #e2e8f0",
    },
    ".cm-panels.cm-panels-bottom": {
      borderTop: "1px solid #e2e8f0",
    },
    ".cm-panel input, .cm-panel button, .cm-panel select": {
      backgroundColor: "#ffffff",
      color: "#0f172a",
      border: "1px solid #cbd5e1",
      borderRadius: "4px",
    },
    ".cm-panel button:hover": {
      backgroundColor: "#f1f5f9",
    },
    ".cm-vim-panel": {
      padding: "2px 8px",
      fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)",
      fontSize: "12px",
    },
    ".cm-vim-panel input": {
      border: "none",
      backgroundColor: "transparent",
      outline: "none",
      fontFamily: "inherit",
      fontSize: "inherit",
    },
    ".cm-tooltip": {
      backgroundColor: "#ffffff",
      border: "1px solid #cbd5e1",
      color: "#0f172a",
    },
    ".cm-deletedChunk": {
      backgroundColor: "transparent",
      paddingLeft: "0",
    },
    ".cm-deletedChunk .cm-deletedLine": {
      backgroundColor: "rgba(244, 63, 94, 0.12)",
      paddingLeft: "6px",
    },
    ".cm-deletedChunk .cm-chunkButtons": {
      position: "sticky",
      right: "8px",
      insetInlineEnd: "8px",
      display: "flex",
      justifyContent: "flex-end",
      alignItems: "flex-end",
      gap: "6px",
      width: "fit-content",
      height: "0",
      overflow: "visible",
      marginLeft: "auto",
      padding: "0",
      transform: "translateY(-2px)",
      zIndex: "1",
    },
    ".cm-deletedChunk .cm-chunkButtons button": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "2px 10px",
      margin: "0",
      fontSize: "11px",
      fontWeight: "500",
      lineHeight: "1.4",
      borderRadius: "5px",
      border: "none",
      cursor: "pointer",
      color: "#ffffff",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=accept]": {
      backgroundColor: "#16a34a",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=accept]:hover": {
      backgroundColor: "#15803d",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=reject]": {
      backgroundColor: "#dc2626",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=reject]:hover": {
      backgroundColor: "#b91c1c",
    },
    "&.cm-focused": {
      outline: "none",
    },
  },
  { dark: false },
);

const doryDarkTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      fontSize: "13px",
      backgroundColor: "transparent",
      color: "var(--color-text, #e6e6e8)",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)",
      lineHeight: "1.5",
    },
    ".cm-gutters": {
      backgroundColor: "var(--color-canvas, #0f0f11)",
      borderRight: "1px solid var(--color-border, #1d1d21)",
      color: "var(--color-muted, #9898a2)",
      zIndex: "2",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      cursor: "pointer",
      userSelect: "none",
      padding: "0 4px 0 8px",
      minWidth: "28px",
    },
    ".cm-foldGutter": {
      width: "12px",
    },
    ".cm-lineNumbers .cm-gutterElement:hover": {
      color: "var(--color-text, #e6e6e8)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--color-raised, #1d1d21)",
      color: "var(--color-text-secondary, #b4b4bd)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255, 255, 255, 0.035)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--color-text, #e6e6e8)",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(94, 106, 210, 0.34)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(94, 106, 210, 0.22)",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(245, 158, 11, 0.28)",
      outline: "1px solid rgba(245, 158, 11, 0.5)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(245, 158, 11, 0.45)",
    },
    ".cm-foldPlaceholder": {
      backgroundColor: "var(--color-raised, #1d1d21)",
      border: "1px solid var(--color-border-strong, #414149)",
      color: "var(--color-muted, #9898a2)",
    },
    ".cm-panels": {
      backgroundColor: "var(--color-surface, #17171a)",
      color: "var(--color-text, #e6e6e8)",
      borderColor: "var(--color-border, #1d1d21)",
    },
    ".cm-panels.cm-panels-top": {
      borderBottom: "1px solid var(--color-border, #1d1d21)",
    },
    ".cm-panels.cm-panels-bottom": {
      borderTop: "1px solid var(--color-border, #1d1d21)",
    },
    ".cm-panel input, .cm-panel button, .cm-panel select": {
      backgroundColor: "var(--color-raised, #1d1d21)",
      color: "var(--color-text, #e6e6e8)",
      border: "1px solid var(--color-border-strong, #414149)",
      borderRadius: "4px",
    },
    ".cm-panel button:hover": {
      backgroundColor: "var(--color-hover, #26262b)",
    },
    ".cm-vim-panel": {
      padding: "2px 8px",
      fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)",
      fontSize: "12px",
    },
    ".cm-vim-panel input": {
      border: "none",
      backgroundColor: "transparent",
      outline: "none",
      fontFamily: "inherit",
      fontSize: "inherit",
    },
    ".cm-tooltip": {
      backgroundColor: "var(--color-surface, #17171a)",
      border: "1px solid var(--color-border-strong, #414149)",
      color: "var(--color-text, #e6e6e8)",
    },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
      backgroundColor: "var(--color-accent-subtle, #24243d)",
      color: "var(--color-text, #e6e6e8)",
    },
    ".cm-changedLine": {
      backgroundColor: "rgba(16, 185, 129, 0.12)",
    },
    ".cm-changedText": {
      backgroundColor: "rgba(16, 185, 129, 0.25)",
    },
    ".cm-deletedChunk": {
      backgroundColor: "transparent",
      paddingLeft: "0",
    },
    ".cm-deletedChunk .cm-deletedLine": {
      backgroundColor: "rgba(244, 63, 94, 0.12)",
      paddingLeft: "6px",
    },
    ".cm-deletedChunk del": {
      backgroundColor: "transparent",
      textDecoration: "none",
    },
    ".cm-deletedChunk .cm-chunkButtons": {
      position: "sticky",
      right: "8px",
      insetInlineEnd: "8px",
      display: "flex",
      justifyContent: "flex-end",
      alignItems: "flex-end",
      gap: "6px",
      width: "fit-content",
      height: "0",
      overflow: "visible",
      marginLeft: "auto",
      padding: "0",
      transform: "translateY(-2px)",
      zIndex: "1",
    },
    ".cm-deletedChunk .cm-chunkButtons button": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "2px 10px",
      margin: "0",
      fontSize: "11px",
      fontWeight: "500",
      lineHeight: "1.4",
      borderRadius: "5px",
      border: "none",
      cursor: "pointer",
      color: "#ffffff",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=accept]": {
      backgroundColor: "#15803d",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=accept]:hover": {
      backgroundColor: "#166534",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=reject]": {
      backgroundColor: "#be123c",
    },
    ".cm-deletedChunk .cm-chunkButtons button[name=reject]:hover": {
      backgroundColor: "#9f1239",
    },
    "&.cm-focused": {
      outline: "none",
    },
  },
  { dark: true },
);

const doryDarkHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#c586c0" },
  { tag: [t.controlKeyword, t.moduleKeyword], color: "#c586c0" },
  { tag: [t.definitionKeyword, t.self, t.null, t.bool], color: "#569cd6" },
  { tag: [t.typeName, t.className, t.namespace], color: "#4ec9b0" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#dcdcaa" },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: "#9cdcfe" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#ce9178" },
  { tag: [t.number, t.integer, t.float], color: "#b5cea8" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#6a9955", fontStyle: "italic" },
  { tag: [t.operator, t.punctuation, t.bracket], color: "#b4b4bd" },
  { tag: [t.tagName], color: "#569cd6" },
  { tag: [t.heading], color: "#a5acf5", fontWeight: "bold" },
  { tag: [t.link], color: "#a5acf5", textDecoration: "underline" },
  { tag: [t.invalid], color: "#f43f5e" },
]);

const doryLightHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#af00db" },
  { tag: [t.controlKeyword, t.moduleKeyword], color: "#af00db" },
  { tag: [t.definitionKeyword, t.self, t.null, t.bool], color: "#0000ff" },
  { tag: [t.typeName, t.className, t.namespace], color: "#267f99" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#795e26" },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: "#001080" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#a31515" },
  { tag: [t.number, t.integer, t.float], color: "#098658" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#008000", fontStyle: "italic" },
  { tag: [t.operator, t.punctuation, t.bracket], color: "#475569" },
  { tag: [t.tagName], color: "#800000" },
  { tag: [t.heading], color: "#4f46e5", fontWeight: "bold" },
  { tag: [t.link], color: "#4f46e5", textDecoration: "underline" },
  { tag: [t.invalid], color: "#e11d48" },
]);

export function readVimMode(view: EditorView): string {
  const vimState = getCM(view)?.state?.vim;
  if (!vimState) return "NORMAL";
  if (vimState.insertMode) return "INSERT";
  if (vimState.visualBlock) return "V-BLOCK";
  if (vimState.visualLine) return "V-LINE";
  if (vimState.visualMode) return "VISUAL";
  return "NORMAL";
}

export function doryEditorExtensions(dark: boolean) {
  return dark
    ? [doryDarkTheme, syntaxHighlighting(doryDarkHighlightStyle, { fallback: true })]
    : [doryLightTheme, syntaxHighlighting(doryLightHighlightStyle, { fallback: true }), syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
}

export function selectionCodeRef(view: EditorView, path: string): CodeRef | undefined {
  const { from, to } = view.state.selection.main;
  if (from === to) return undefined;
  const start = view.state.doc.lineAt(from).number;
  const endPos = to > from && view.state.doc.lineAt(to).from === to ? to - 1 : to;
  const end = view.state.doc.lineAt(endPos).number;
  return { path, start, end };
}

export function doryLineNumbers(path: string) {
  return lineNumbers({
    domEventHandlers: {
      mousedown(view, line, rawEvent) {
        const event = rawEvent as MouseEvent;
        if (event.button !== 0) return false;

        event.preventDefault();
        view.focus();

        const lineAtY = (clientY: number) => {
          const block = view.lineBlockAtHeight(clientY - view.documentTop);
          return view.state.doc.lineAt(block.from).number;
        };

        const clicked = view.state.doc.lineAt(line.from).number;
        const current = view.state.selection.main;
        const anchorLine =
          event.shiftKey && current.from !== current.to
            ? view.state.doc.lineAt(current.anchor).number
            : clicked;

        const selectLines = (a: number, b: number) => {
          const start = Math.min(a, b);
          const end = Math.max(a, b);
          const from = view.state.doc.line(start).from;
          const to = view.state.doc.line(end).to;
          view.dispatch({ selection: { anchor: from, head: to } });
          return { start, end, from, to };
        };

        let range = selectLines(anchorLine, clicked);

        const onMove = (ev: MouseEvent) => {
          range = selectLines(anchorLine, lineAtY(ev.clientY));
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          const text = view.state.doc.sliceString(range.from, range.to).trim();
          if (!text) return;
          const fromPos = range.from;
          const toPos = range.to;
          const code = { path, start: range.start, end: range.end };
          requestAnimationFrame(() => {
            emitCodeSelection({
              text,
              code,
              returnFocus: view.contentDOM,
              getRect: () => {
                const a = view.coordsAtPos(fromPos);
                const b = view.coordsAtPos(toPos);
                if (!a && !b) return null;
                const top = Math.min(a?.top ?? b!.top, b?.top ?? a!.top);
                const bottom = Math.max(a?.bottom ?? b!.bottom, b?.bottom ?? a!.bottom);
                const left = Math.min(a?.left ?? b!.left, b?.left ?? a!.left);
                const right = Math.max(a?.right ?? b!.right, b?.right ?? a!.right, left + 120);
                return new DOMRect(left, top, right - left, bottom - top);
              },
            });
          });
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return true;
      },
    },
  });
}

function computeMinimalChange(prev: string, next: string) {
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return { from: start, to: prevEnd, insert: next.slice(start, nextEnd) };
}

let vimExRegistered = false;
const vimCallbacks = new WeakMap<EditorView, { onSave: () => void; onClose?: () => void }>();

function ensureVimExCommands() {
  if (vimExRegistered) return;
  vimExRegistered = true;
  Vim.defineEx("write", "w", (cm) => {
    const view = cm.cm6 as EditorView | undefined;
    if (view) vimCallbacks.get(view)?.onSave();
  });
  Vim.defineEx("quit", "q", (cm) => {
    const view = cm.cm6 as EditorView | undefined;
    if (view) vimCallbacks.get(view)?.onClose?.();
  });
  Vim.defineEx("wq", "wq", (cm) => {
    const view = cm.cm6 as EditorView | undefined;
    if (view) {
      const cb = vimCallbacks.get(view);
      cb?.onSave();
      cb?.onClose?.();
    }
  });
}

export default function CodeEditor({
  path,
  value,
  readOnly = false,
  vimEnabled,
  wordWrap = false,
  gitOriginal,
  cursor,
  onCursorReached,
  onCursorInfoChange,
  onChange,
  onSave,
  onClose,
  onVimModeChange,
}: CodeEditorProps) {
  const [dark] = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langComp = useRef(new Compartment());
  const vimComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const gitComp = useRef(new Compartment());
  const roComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCloseRef = useRef(onClose);
  const onVimModeRef = useRef(onVimModeChange);
  const onCursorReachedRef = useRef(onCursorReached);
  const onCursorInfoRef = useRef(onCursorInfoChange);
  const vimEnabledRef = useRef(vimEnabled);
  const lastEmittedRef = useRef(value);
  const viewStateRef = useRef(
    new Map<string, { anchor: number; head: number; scrollTop: number }>(),
  );
  const [, setReady] = useState(false);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCloseRef.current = onClose;
  onVimModeRef.current = onVimModeChange;
  onCursorReachedRef.current = onCursorReached;
  onCursorInfoRef.current = onCursorInfoChange;
  vimEnabledRef.current = vimEnabled;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    ensureVimExCommands();

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    // A line to go to wins over the place where the file was left.
    const savedViewState = cursor ? undefined : viewStateRef.current.get(path);
    const restoredSelection = savedViewState
      ? EditorSelection.single(
          Math.min(savedViewState.anchor, value.length),
          Math.min(savedViewState.head, value.length),
        )
      : undefined;

    const state = EditorState.create({
      doc: value,
      selection: restoredSelection,
      extensions: [
        vimComp.current.of(vimEnabled ? vim() : []),
        wrapComp.current.of(wordWrap ? EditorView.lineWrapping : []),
        roComp.current.of(EditorState.readOnly.of(readOnly)),
        langComp.current.of([]),
        doryLineNumbers(path),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        markedLines,
        history(),
        foldGutter(),
        gitComp.current.of(gitOriginal !== undefined ? gitGutterExtension(gitOriginal) : []),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        themeComp.current.of(doryEditorExtensions(dark)),
        saveKeymap,
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.contentAttributes.of({ "data-panel-focus": "true" }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const next = u.state.doc.toString();
            lastEmittedRef.current = next;
            onChangeRef.current(next);
          }
          if (u.selectionSet || u.docChanged) {
            const sel = u.state.selection.main;
            const line = u.state.doc.lineAt(sel.head);
            onCursorInfoRef.current?.({
              line: line.number,
              col: sel.head - line.from + 1,
              selected: Math.abs(sel.to - sel.from),
            });
          }
          if (vimEnabledRef.current) {
            onVimModeRef.current?.(readVimMode(u.view));
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    lastEmittedRef.current = value;
    const initSel = view.state.selection.main;
    const initLine = view.state.doc.lineAt(initSel.head);
    onCursorInfoRef.current?.({
      line: initLine.number,
      col: initSel.head - initLine.from + 1,
      selected: Math.abs(initSel.to - initSel.from),
    });
    if (savedViewState) {
      view.scrollDOM.scrollTop = savedViewState.scrollTop;
      // CodeMirror measures on the next frame; reapply after layout to keep it.
      requestAnimationFrame(() => {
        if (viewRef.current === view) view.scrollDOM.scrollTop = savedViewState.scrollTop;
      });
    }
    const unregisterCodeSource = registerCodeSelectionSource(host, () => selectionCodeRef(view, path));
    vimCallbacks.set(view, {
      onSave: () => onSaveRef.current(),
      onClose: () => onCloseRef.current?.(),
    });
    setReady(true);

    return () => {
      const selection = view.state.selection.main;
      viewStateRef.current.set(path, {
        anchor: selection.anchor,
        head: selection.head,
        scrollTop: view.scrollDOM.scrollTop,
      });
      unregisterCodeSource();
      vimCallbacks.delete(view);
      view.destroy();
      viewRef.current = null;
    };
    // Recreate editor when switching file path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Load language support lazily for the current path.
  useEffect(() => {
    let cancelled = false;
    void loadLanguageForPath(path).then((lang) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langComp.current.reconfigure(lang ?? []),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [path]);

  // Toggle Vim dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: vimComp.current.reconfigure(vimEnabled ? vim() : []),
    });
    if (!vimEnabled) onVimModeRef.current?.("");
    else onVimModeRef.current?.("NORMAL");
  }, [vimEnabled]);

  // Toggle word wrap dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapComp.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // Update git gutter baseline dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: gitComp.current.reconfigure(
        gitOriginal !== undefined ? gitGutterExtension(gitOriginal) : [],
      ),
    });
  }, [gitOriginal]);

  // Toggle theme dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeComp.current.reconfigure(doryEditorExtensions(dark)),
    });
  }, [dark]);

  // Toggle readOnly dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: roComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  // Apply external value updates minimally to keep cursor and scroll.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (value === lastEmittedRef.current) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    const change = computeMinimalChange(current, value);
    view.dispatch({ changes: change });
  }, [value]);

  // Go to a line when requested, from a reference or the search. The request ends
  // on the next frame, if this editor is still there: in development React
  // mounts it twice, and the second one has to go too.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !cursor) return;
    const lineCount = view.state.doc.lines;
    const targetLine = Math.max(1, Math.min(cursor.line, lineCount));
    const line = view.state.doc.line(targetLine);
    const pos = Math.min(line.from + Math.max(0, cursor.col - 1), line.to);
    view.dispatch({
      selection: { anchor: pos },
      effects: [
        EditorView.scrollIntoView(pos, { y: "center" }),
        markLines.of({ from: targetLine, to: Math.max(targetLine, Math.min(cursor.end ?? targetLine, lineCount)) }),
      ],
    });
    view.focus();
    const frame = requestAnimationFrame(() => {
      if (viewRef.current === view) onCursorReachedRef.current?.(cursor);
    });
    return () => cancelAnimationFrame(frame);
  }, [cursor]);

  return (
    <div
      ref={hostRef}
      data-file-path={path}
      onKeyDown={(e) => {
        // Keep Dory's global shortcuts from firing while typing in the editor.
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() === "s") {
          e.stopPropagation();
        }
      }}
      className="h-full w-full overflow-hidden"
    />
  );
}
