import { useEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { loadLanguageForPath } from "../../lib/files/language";
import { doryEditorTheme } from "./code-editor";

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
  const hostRef = useRef<HTMLDivElement>(null);
  const [sideBySide, setSideBySide] = useState(false);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setSideBySide(w >= 900);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

    const baseExts = [
      langComp.of([]),
      lineNumbers(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      doryEditorTheme,
      saveKeymap,
      keymap.of([...defaultKeymap, ...historyKeymap]),
    ];

    let destroy: () => void;
    let applyLang: (ext: unknown) => void;

    if (sideBySide) {
      const mv = new MergeView({
        parent: host,
        a: {
          doc: original,
          extensions: [...baseExts, EditorState.readOnly.of(true)],
        },
        b: {
          doc: value,
          extensions: [
            ...baseExts,
            history(),
            EditorState.readOnly.of(readOnly),
            EditorView.updateListener.of((u) => {
              if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            }),
          ],
        },
      });
      destroy = () => mv.destroy();
      applyLang = (ext) => {
        mv.a.dispatch({ effects: langComp.reconfigure(ext as never) });
        mv.b.dispatch({ effects: langComp.reconfigure(ext as never) });
      };
    } else {
      const view = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: value,
          extensions: [
            ...baseExts,
            history(),
            EditorState.readOnly.of(readOnly),
            unifiedMergeView({ original }),
            EditorView.updateListener.of((u) => {
              if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            }),
          ],
        }),
      });
      destroy = () => view.destroy();
      applyLang = (ext) => {
        view.dispatch({ effects: langComp.reconfigure(ext as never) });
      };
    }

    let cancelled = false;
    void loadLanguageForPath(path).then((lang) => {
      if (!cancelled && lang) applyLang(lang);
    });

    return () => {
      cancelled = true;
      destroy();
    };
    // Rebuild merge view when path, original baseline, readOnly, or layout changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, original, readOnly, sideBySide]);

  return (
    <div
      ref={hostRef}
      onKeyDown={(e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() === "s") {
          e.stopPropagation();
        }
      }}
      className="h-full w-full overflow-auto"
    />
  );
}
