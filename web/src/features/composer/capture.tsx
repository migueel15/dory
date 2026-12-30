import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useLayoutEffect,useRef,useState } from "react";
import { useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useCreateIdea } from "../../api/queries/tasks";
import { Button,ErrorText,Modal,Select,Textarea,uuid } from "../../components/ui";
import { ProjectIcon } from "../../components/project-icon";
import { useProject } from "../../project";
import { useComposerFiles } from "./composer-files";
import { autosizeTextarea } from "./composer-styles";
import { DictationMic,DictationPreview,useEnterFinishesDictation } from "./dictation-ui";
import { useDictationInProgress,useLocalDictation } from "./local-dictation";

// IdeaCapture is the quick way to drop ideas in the inbox (requirement RF-29): a large text box, the project and two save actions.
export function IdeaCapture({ onDone, focusOnSlash = false, autoFocus = false, projectId }: { onDone?: () => void; focusOnSlash?: boolean; autoFocus?: boolean; projectId?: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const current = useProject();
  const [text, setText] = useState("");
  const [keepOpen, setKeepOpen] = useState(false);
  const focusAfterSave = useRef(false);
  const [project, setProject] = useState(projectId || current);
  // Follow the global filter when it changes; a manual pick only affects this entry.
  useEffect(() => { setProject(projectId || current); }, [projectId, current]);
  const box = useRef<HTMLTextAreaElement>(null);
  const attach = useComposerFiles();
  const dictation = useLocalDictation(text, setText, box);
  useEnterFinishesDictation(dictation, box);
  const dictating = useDictationInProgress();
  const showingDictation = !!dictation.preview;
  const picker = useRef<HTMLButtonElement>(null);
  const projects = useProjects();
  const save = useCreateIdea<{ id: string; raw: string; files: File[]; define: boolean }>(project, {
    onSuccess: (item, { define }) => {
      setText("");
      attach.clear();
      qc.invalidateQueries({ queryKey: qk.board() });
      if (define || !keepOpen) onDone?.();
      else focusAfterSave.current = true;
      if (define) navigate({ to: "/tasks", search: { task: item.id } as never });
    },
  });
  useEffect(() => {
    if (!save.isPending && focusAfterSave.current) {
      focusAfterSave.current = false;
      box.current?.focus();
    }
  }, [save.isPending]);
  const canSubmit = Boolean((text.trim() || attach.files.length > 0) && !save.isPending && !dictating);
  const submit = (define: boolean) => { if (canSubmit) save.mutate({ id: uuid(), raw: text.trim(), files: attach.files.flatMap((f) => (f.file ? [f.file] : [])), define }); };
  // Grow with the content.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !showingDictation) autosizeTextarea(el);
  }, [dictation.value, showingDictation]);
  useEffect(() => {
    if (!focusOnSlash) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]");
      if (e.key === "/" && !typing) { e.preventDefault(); box.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusOnSlash]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(e.shiftKey); }
    // Alt+P opens the project list; picking one returns to the text.
    else if (e.altKey && e.code === "KeyP") { e.preventDefault(); picker.current?.focus(); picker.current?.click(); }
  };
  return (
    <div data-dictation-panel className="space-y-3" {...attach.formProps}>
      {attach.tray}
      {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className="min-h-40 !px-0 !pt-0 !text-base" />}
      <Textarea bare ref={box} autoFocus={autoFocus} rows={4} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} disabled={save.isPending} aria-label="Nueva idea"
        placeholder="Apunta una idea; queda en el inbox de tareas."
        className={showingDictation ? "sr-only" : "max-h-[60vh] min-h-40 resize-none rounded-sm !text-base focus-visible:!outline-2 focus-visible:!outline-offset-2 focus-visible:!outline-slate-400 dark:focus-visible:!outline-border-strong"} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-slate-200 pt-3 dark:border-border">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <div className="min-w-0" title={`Seleccionar proyecto (${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌥+P" : "Alt+P"})`}>
            <Select plain buttonRef={picker} className="min-w-0 max-w-48 [&>button]:max-w-full" value={project} onChange={(v) => { setProject(v); box.current?.focus(); }} options={[{ value: "", label: "Sin proyecto" }, ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name, icon: <ProjectIcon project={p} /> }))]} />
          </div>
          <label className="ml-2 inline-flex min-h-11 cursor-pointer items-center gap-2 whitespace-nowrap text-sm text-slate-500 dark:text-muted sm:min-h-0">
            <input type="checkbox" checked={keepOpen} disabled={save.isPending} onChange={(e) => setKeepOpen(e.target.checked)} className="size-4 accent-slate-900 dark:accent-accent" />
            Crear más
          </label>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <div className="flex items-center gap-2">
            {attach.attachButton}
            <DictationMic round="phone" dictation={dictation} disabled={save.isPending} />
            <Button type="button" disabled={!canSubmit} onClick={() => submit(false)} title="Guardar en inbox">Guardar en inbox<Kbd inverse>Ctrl ↵</Kbd></Button>
          </div>
          <Button type="button" variant="ghost" disabled={!canSubmit} onClick={() => submit(true)} title="Guardar y definir">Guardar y definir<Kbd>Ctrl ⇧ ↵</Kbd></Button>
        </div>
      </div>
      <ErrorText error={save.error ?? dictation.error} />
    </div>
  );
}

// Kbd shows a shortcut next to the control it triggers; phones have no keyboard, so it hides there.
function Kbd({ children, inverse = false }: { children: string; inverse?: boolean }) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <kbd className={`ml-1 hidden font-sans text-[0.625rem] font-normal sm:inline ${inverse ? "text-white/70" : "text-slate-400 dark:text-muted"}`}>
      {mac ? children.replace("Ctrl", "⌘").replace("Alt", "⌥") : children}
    </kbd>
  );
}

// IdeaModal shows IdeaCapture in a modal.
export function IdeaModal({ onClose, projectId }: { onClose: () => void; projectId?: string }) {
  return (
    <Modal title="Nueva idea" onClose={onClose} wide>
      <IdeaCapture autoFocus onDone={onClose} projectId={projectId} />
    </Modal>
  );
}
