import { useEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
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
import { useTheme } from "../../theme";

export type CodeEditorProps = {
  path: string;
  value: string;
  readOnly?: boolean;
  vimEnabled: boolean;
  cursor?: { line: number; col: number; seq: number };
  onChange: (next: string) => void;
  onSave: () => void;
  onClose?: () => void;
  onVimModeChange?: (mode: string) => void;
};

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
      backgroundColor: "transparent",
      borderRight: "1px solid #e2e8f0",
      color: "#64748b",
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
      backgroundColor: "transparent",
      borderRight: "1px solid var(--color-border, #1d1d21)",
      color: "var(--color-muted, #9898a2)",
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
      backgroundColor: "rgba(244, 63, 94, 0.12)",
    },
    ".cm-deletedChunk del": {
      backgroundColor: "rgba(244, 63, 94, 0.25)",
      textDecoration: "none",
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

export function doryEditorExtensions(dark: boolean) {
  return dark
    ? [doryDarkTheme, syntaxHighlighting(doryDarkHighlightStyle, { fallback: true })]
    : [doryLightTheme, syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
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
  cursor,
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
  const roComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCloseRef = useRef(onClose);
  const onVimModeRef = useRef(onVimModeChange);
  const [, setReady] = useState(false);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCloseRef.current = onClose;
  onVimModeRef.current = onVimModeChange;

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

    const state = EditorState.create({
      doc: value,
      extensions: [
        vimComp.current.of(vimEnabled ? vim() : []),
        roComp.current.of(EditorState.readOnly.of(readOnly)),
        langComp.current.of([]),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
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
            onChangeRef.current(u.state.doc.toString());
          }
          if (vimEnabled) {
            const cm = getCM(u.view);
            const mode = cm?.state?.vim?.insertMode
              ? "INSERT"
              : cm?.state?.vim?.visualMode
                ? "VISUAL"
                : "NORMAL";
            onVimModeRef.current?.(mode);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    vimCallbacks.set(view, {
      onSave: () => onSaveRef.current(),
      onClose: () => onCloseRef.current?.(),
    });
    setReady(true);

    return () => {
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
    const current = view.state.doc.toString();
    if (current === value) return;
    const change = computeMinimalChange(current, value);
    view.dispatch({ changes: change });
  }, [value]);

  // Jump to line/col when requested (e.g. from global search).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !cursor) return;
    const lineCount = view.state.doc.lines;
    const targetLine = Math.max(1, Math.min(cursor.line, lineCount));
    const line = view.state.doc.line(targetLine);
    const pos = Math.min(line.from + Math.max(0, cursor.col - 1), line.to);
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
    view.focus();
  }, [cursor]);

  return (
    <div
      ref={hostRef}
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
