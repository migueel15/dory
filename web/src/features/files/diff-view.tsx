import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { unifiedMergeView } from "@codemirror/merge";
import { vim } from "@replit/codemirror-vim";
import { loadLanguageForPath } from "../../lib/files/language";
import { useTheme } from "../../theme";
import { registerCodeSelectionSource } from "../chat/quote-selection";
import { doryEditorExtensions, doryLineNumbers, readVimMode, selectionCodeRef } from "./code-editor";

export type DiffViewProps = {
  path: string;
  original: string;
  value: string;
  readOnly?: boolean;
  vimEnabled?: boolean;
  wordWrap?: boolean;
  onChange: (next: string) => void;
  onSave: () => void;
  onVimModeChange?: (mode: string) => void;
};

export default function DiffView({
  path,
  original,
  value,
  readOnly = false,
  vimEnabled = false,
  wordWrap = false,
  onChange,
  onSave,
  onVimModeChange,
}: DiffViewProps) {
  const [dark] = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeComp = useRef(new Compartment());
  const roComp = useRef(new Compartment());
  const vimComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onVimModeRef = useRef(onVimModeChange);
  const vimEnabledRef = useRef(vimEnabled);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onVimModeRef.current = onVimModeChange;
  vimEnabledRef.current = vimEnabled;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const langComp = new Compartment();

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

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          vimComp.current.of(vimEnabled ? vim() : []),
          wrapComp.current.of(wordWrap ? EditorView.lineWrapping : []),
          langComp.of([]),
          doryLineNumbers(path),
          themeComp.current.of(doryEditorExtensions(dark)),
          roComp.current.of(EditorState.readOnly.of(readOnly)),
          saveKeymap,
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          unifiedMergeView({ original }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            if (vimEnabledRef.current) onVimModeRef.current?.(readVimMode(u.view));
          }),
        ],
      }),
    });
    viewRef.current = view;

    const unregisterCodeSource = registerCodeSelectionSource(host, () => selectionCodeRef(view, path));

    let cancelled = false;
    void loadLanguageForPath(path).then((lang) => {
      if (!cancelled && lang) {
        view.dispatch({ effects: langComp.reconfigure(lang) });
      }
    });

    return () => {
      cancelled = true;
      unregisterCodeSource();
      view.destroy();
      viewRef.current = null;
    };
    // Only rebuild when the file or its baseline changes; theme and read-only
    // are swapped through compartments below without destroying the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, original]);

  // Toggle theme dynamically.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(doryEditorExtensions(dark)),
    });
  }, [dark]);

  // Toggle read-only dynamically.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: roComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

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
    viewRef.current?.dispatch({
      effects: wrapComp.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  return (
    <div
      ref={hostRef}
      data-file-path={path}
      onKeyDown={(e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() === "s") {
          e.stopPropagation();
        }
      }}
      className="h-full w-full overflow-hidden"
    />
  );
}
