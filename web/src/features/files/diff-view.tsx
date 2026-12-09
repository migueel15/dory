import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { unifiedMergeView } from "@codemirror/merge";
import { loadLanguageForPath } from "../../lib/files/language";
import { useTheme } from "../../theme";
import { registerCodeSelectionSource } from "../chat/quote-selection";
import { doryEditorExtensions, doryLineNumbers, selectionCodeRef } from "./code-editor";

export type DiffViewProps = {
  path: string;
  original: string;
  value: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  onSave: () => void;
};

export default function DiffView({
  path,
  original,
  value,
  readOnly = false,
  onChange,
  onSave,
}: DiffViewProps) {
  const [dark] = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeComp = useRef(new Compartment());
  const roComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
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

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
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
