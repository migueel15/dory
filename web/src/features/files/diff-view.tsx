import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { unifiedMergeView } from "@codemirror/merge";
import { useEditorZoom } from "../../lib/files/editor-settings";
import { loadLanguageForPath } from "../../lib/files/language";
import { useTheme } from "../../theme";
import { registerCodeSelectionSource } from "../chat/quote-selection";
import {
  doryEditorExtensions,
  doryLineNumbers,
  selectionCodeRef,
  selectionInfo,
  type FileSelection,
} from "./code-editor";

export type DiffViewProps = {
  path: string;
  original: string;
  value: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  onSelectionChange?: (sel: FileSelection | null) => void;
  onSave: () => void;
};

export default function DiffView({
  path,
  original,
  value,
  readOnly = false,
  onChange,
  onSelectionChange,
  onSave,
}: DiffViewProps) {
  const [dark] = useTheme();
  const [editorZoom] = useEditorZoom();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeComp = useRef(new Compartment());
  const roComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onSaveRef = useRef(onSave);
  const lastSelectionKeyRef = useRef<string | null>(null);
  onChangeRef.current = onChange;
  onSelectionChangeRef.current = onSelectionChange;
  onSaveRef.current = onSave;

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

    const notifySelection = (view: EditorView) => {
      const selection = selectionInfo(view, path);
      const { from, to } = view.state.selection.main;
      const key = `${path}:${from}:${to}:${selection?.text.length ?? 0}`;
      if (key === lastSelectionKeyRef.current) return;
      lastSelectionKeyRef.current = key;
      onSelectionChangeRef.current?.(selection);
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          langComp.of([]),
          doryLineNumbers(path),
          themeComp.current.of(doryEditorExtensions(dark, editorZoom)),
          roComp.current.of(EditorState.readOnly.of(readOnly)),
          saveKeymap,
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          unifiedMergeView({ original }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            if (u.selectionSet || u.docChanged) notifySelection(u.view);
          }),
        ],
      }),
    });
    viewRef.current = view;
    notifySelection(view);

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

  // Toggle theme and editor zoom (Ajustes → Editor) dynamically.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(doryEditorExtensions(dark, editorZoom)),
    });
  }, [dark, editorZoom]);

  // Toggle read-only dynamically.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: roComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);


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
