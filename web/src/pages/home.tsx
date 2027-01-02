import type { BoxDraft,TargetBox } from "../features/artifacts/artifact-target";
import { linkArtifacts } from "../features/artifacts/link-artifacts";
import { ArrowUp,At,CaretDown,ChatCircle,ClipboardText,Code,Desktop,FolderOpen,GitBranch,GitFork,Lightning,X } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useMutation,useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { api } from "../api/client";
import { clientSnapshot } from "../api/client-capture";
import { useProjects } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useProjectWorktrees } from "../api/queries/threads";
import { assignThreadToGroup,groupColor,GroupIcon,useThreadGroups } from "../features/thread/named-groups";
import { useCommand,useShortcuts } from "../components/shortcuts";
import { ErrorText,iconButton } from "../components/ui";
import { autosizeTextarea,composerArea,composerFrame,compactArea } from "../features/composer/composer-styles";
import { ComposerMenuItem,ComposerMenuSection } from "../features/composer/composer-menu";
import { ZoneCommentBox, startOf } from "../components/zone-comment";
import { useFirstArtifactComment,useFirstComments,type FirstComment } from "../features/artifacts/artifact-actions";
import { ArtifactComposer,artifactPlaceholder } from "../features/artifacts/artifact-composer";
import { MobileComposer,mobileSendButton } from "../features/composer/mobile-composer";
import { useComposerFiles } from "../features/composer/composer-files";
import { DictationRecovery } from "../features/composer/dictation-recovery";
import { splitMessage } from "../features/composer/dictation-records";
import { formatChord } from "../features/composer/dictation-shortcut";
import { homeTarget } from "../features/composer/dictation-store";
import { DictationMic,DictationPreview } from "../features/composer/dictation-ui";
import { launchModels,useLaunchBranch,useLaunchForm } from "../features/composer/launch-picker";
import { useLocalDictation,type DictationOptions } from "../features/composer/local-dictation";
import { paintTokens, threadLabel, threadText } from "../features/composer/composer-tokens";
import { caretOffsetAtPoint } from "../features/composer/caret-at-point";
import { mentionedArtifacts, outgoing, tokenKey, tokenRanges, type Tokens } from "../features/composer/token-text";
import { useProjectRefs } from "../features/github/project-refs";
import { useTokenCaret } from "../features/composer/use-token-caret";
import { Chip,ModelPicker } from "../features/composer/model-picker";
import { useSuggest } from "../features/composer/suggest";
import { planMessage } from "../lib/auto-message";
import { events,useEmitter } from "../lib/store";
import { clearNewThreadDraft,getNewThreadDraft,joinDraft,onNewThreadDraftCleared,saveNewThreadDraft } from "../lib/thread-drafts";
import { ProjectChip } from "../features/composer/project-chip";
import { storage,storageKeys } from "../lib/storage";
import { useProject,useProjectList } from "../project";
import { type ThreadMode } from "../thread-mode";
import { useMobile } from "../lib/use-mobile";


// NewThread is the chat box of the start screen (requirement 13.2): the
// title names the project, the box holds the model, and below it go the
// environment (node) and the project the thread works in. With the plan
// toggle on, the chat defines a task instead.
// artifact turns the box into the one that starts a thread on an artifact: in
// its project, without the title or the draft of the home screen.
export type ArtifactThread = { project: string; draft?: BoxDraft; target: (box: TargetBox) => React.ReactNode; message: (text: string) => string; link: (threadId: string) => Promise<void> };

export function NewThread({ onCreated, centered = false, artifact, initialGroup, initialProject, onClearGroup }: {
  onCreated: (threadId: string) => void;
  centered?: boolean;
  artifact?: ArtifactThread;
  initialGroup?: string;
  initialProject?: string;
  onClearGroup?: () => void;
}) {
  const qc = useQueryClient();
  const current = useProject();
  const getShortcut = useShortcuts();
  const initialDraft = useRef(artifact ? undefined : getNewThreadDraft()).current;
  const [project, setProject] = useState(() => (artifact ? artifact.project : initialProject !== undefined ? initialProject : initialDraft ? initialDraft.project : current));
  const [text, setText] = useState(() => artifact?.draft?.text ?? initialDraft?.text ?? "");
  const [plan, setPlan] = useState(() => initialDraft?.plan ?? false);
  // The last chosen mode is remembered per browser. An artifact thread is
  // always a coding session.
  const [threadModeChoice, setThreadModeChoice] = useState<ThreadMode>(() => !artifact && !initialProject && storage.get(storageKeys.newThreadMode) === "chat" ? "chat" : "code");
  const chat = !artifact && threadModeChoice === "chat";
  const chooseMode = (next: ThreadMode) => {
    setThreadModeChoice(next);
    storage.set(storageKeys.newThreadMode, next);
  };
  const groups = useThreadGroups();
  const targetGroup = !artifact && initialGroup ? groups.data?.find((g) => g.id === initialGroup) : undefined;
  const lastGroupRef = useRef(targetGroup);
  if (targetGroup) lastGroupRef.current = targetGroup;
  const shownGroup = targetGroup ?? lastGroupRef.current;
  const assignGroup = async (threadId: string) => {
    if (artifact || !initialGroup) return;
    await assignThreadToGroup(initialGroup, threadId).catch(() => undefined);
    qc.invalidateQueries({ queryKey: qk.threadGroups() });
  };
  const mobile = useMobile();
  // Phones and full screen artifacts have the one-line box.
  const line = mobile || !!artifact;
  const LineComposer = artifact ? ArtifactComposer : MobileComposer;
  // Files wait in the box until the thread exists: then they are uploaded to
  // it and go out with the first message.
  const attach = useComposerFiles(undefined, { initialFiles: initialDraft?.files, round: chat });
  const files = attach.files;
  const [comments, setComments] = useFirstComments();
  const [editing, setEditing] = useState<{ comment: FirstComment; anchor: DOMRect } | null>(null);
  const rawFiles = useMemo(() => files.flatMap((f) => (f.file ? [f.file] : [])), [files]);
  const box = useRef<HTMLTextAreaElement>(null);
  useCommand("plan", () => { if (!box.current?.getClientRects().length) return false; setPlan((value) => !value); });
  // What the command palette sends goes after what was already written.
  useEmitter(events.newThreadText, (more) => {
    if (artifact) return;
    setText((now) => joinDraft(now, more));
    requestAnimationFrame(() => box.current?.focus());
  });
  const outboundRef = useRef<DictationOptions["outbound"]>(undefined);
  const deliveredRef = useRef<DictationOptions["onSent"]>(undefined);
  const dictation = useLocalDictation(text, setText, box, {
    panelShortcut: true, onEnter: () => latestSubmit.current(),
    // The box of an artifact keeps no draft to come back to.
    target: artifact ? undefined : homeTarget,
    place: () => ({ title: "Nuevo hilo" }),
    outbound: (id, draft, steer) => outboundRef.current?.(id, draft, steer),
    onSent: (record) => deliveredRef.current?.(record),
  });
  const showingDictation = !!dictation.preview;
  const projects = useProjects();
  const projectList = useProjectList();
  const form = useLaunchForm({
    section: chat ? "chat" : "home",
    mode: threadModeChoice,
    project: chat ? null : project,
    initial: initialDraft ? { node: initialDraft.node, provider: initialDraft.provider, model: initialDraft.model, effort: initialDraft.effort } : undefined,
  });
  const [pickedMode, setMode] = useState<"checkout" | "worktree" | "existing" | undefined>(() => initialDraft?.mode);
  const mode = pickedMode ?? form.defaultWorkspace;
  const worktree = mode === "worktree";
  const [existing, setExisting] = useState(() => initialDraft?.existing ?? "");
  const worktreeList = useProjectWorktrees(form.value.node, project, { enabled: !chat && !!project && mode === "existing", retry: false });
  const chosen = worktreeList.data?.find((w) => w.path === existing) ?? worktreeList.data?.[0];
  const [base, setBase] = useState(() => initialDraft?.base ?? "");
  const { branchList, branch } = useLaunchBranch(form.value.node, chat ? undefined : project, worktree, base);
  // workspace is where the first message starts the thread: the checkout,
  // switched to branch, or a new worktree with its own branch made from it.
  const workspace = !project || !branchList.data?.branches.length ? {} : mode === "existing" ? (chosen ? { worktree_path: chosen.path } : {}) : !branch ? {} : worktree ? { worktree: true, base_branch: branch } : { branch, worktree: false };
  const [tokens, setTokens] = useState<Tokens>(() => artifact?.draft?.tokens ?? initialDraft?.tokens ?? {});
  // The live text of a dictation is not part of the draft: it is added when it ends.
  const draftText = text;
  const draftRef = useRef({
    text: draftText,
    tokens,
    files: rawFiles,
    project,
    node: form.value.node,
    provider: form.value.provider,
    model: form.value.model,
    effort: form.value.effort,
    mode: pickedMode,
    base,
    existing,
    plan,
  });
  draftRef.current = {
    text: draftText,
    tokens,
    files: rawFiles,
    project,
    node: form.value.node,
    provider: form.value.provider,
    model: form.value.model,
    effort: form.value.effort,
    mode: pickedMode,
    base,
    existing,
    plan,
  };
  const dirtyRef = useRef(false);
  const mountedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const clearAttachRef = useRef(attach.clear);
  clearAttachRef.current = attach.clear;
  const flushDraft = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    saveNewThreadDraft(draftRef.current);
  };
  // Only the home screen keeps a draft.
  const keepsDraft = !artifact;
  useEffect(() => {
    if (!keepsDraft) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    dirtyRef.current = true;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      saveNewThreadDraft(draftRef.current);
    }, 300);
  }, [draftText, tokens, rawFiles, project, form.value.node, form.value.provider, form.value.model, form.value.effort, pickedMode, base, existing, plan]);
  useEffect(() => {
    if (!keepsDraft) return;
    const onHide = () => flushDraft();
    const onVisibility = () => { if (document.visibilityState === "hidden") flushDraft(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    const offClear = onNewThreadDraftCleared(() => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      setText("");
      clearAttachRef.current();
    });
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      offClear();
      flushDraft();
    };
  }, []);
  useEffect(() => {
    if (artifact || initialProject === undefined) return;
    setProject(initialProject);
    setBase("");
    if (initialProject) chooseMode("code");
    box.current?.focus();
  }, [artifact, initialProject, initialGroup]);
  useLayoutEffect(() => { const el = box.current; if (el && !showingDictation) autosizeTextarea(el, 240); }, [dictation.value, showingDictation, chat]);
  // A chat has no project, repository, worktree or branch.
  const threadPlace = (): Omit<Parameters<typeof api.createThread>[0], "title" | "text"> =>
    chat ? { ...form.value, mode: "chat" } : { ...form.value, ...workspace, project_id: project || null };
  const onStarted = (threadId: string) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    dirtyRef.current = false;
    if (keepsDraft) clearNewThreadDraft();
    setText("");
    attach.clear();
    setComments([]);
    onCreated(threadId);
  };
  const linkMentions = (threadId: string, mentions: string[]) => {
    if (mentions.length) void linkArtifacts(threadId, mentions).then(() => qc.invalidateQueries({ queryKey: qk.artifacts() }));
  };
  const start = useMutation({
    mutationFn: async ({ draft, skipSync, notes = comments }: { draft: string; skipSync?: boolean; notes?: FirstComment[]; mentions?: string[] }) => {
      form.remember();
      const body = [...notes.map((note) => note.message(note.reply)), draft.trim()].filter(Boolean).join("\n\n");
      const title = body ? undefined : files.length > 1 ? `${files.length} adjuntos` : files[0]?.name;
      let thread: Parameters<typeof api.createThread>[0] = { ...threadPlace(), title, text: body, ...(skipSync ? { skip_sync: true } : {}) };
      if (plan && !chat) {
        const task = await api.tasks.create({ project_id: project || null, title: body.split("\n")[0].slice(0, 80) || title || "Nueva tarea", description: body });
        thread = { ...thread, task_id: task.id, kind: "plan", title: `Definir: ${task.title}`, text: planMessage({ id: task.id, title: task.title }, body) };
      }
      if (artifact) thread = { ...thread, text: artifact.message(thread.text ?? "") };
      if (!files.length && !artifact) {
        const r = await api.createThread(thread);
        await assignGroup(r.thread_id);
        return r;
      }
      // With files or an artifact, defer the first turn until uploads and links finish
      // while keeping the same title, branch naming and worktree flow.
      const r = await api.createThread({ ...thread, defer_start: true });
      await assignGroup(r.thread_id);
      await artifact?.link(r.thread_id);
      const uploads = [...notes.flatMap((note) => note.files), ...rawFiles];
      const uploaded = await Promise.all(uploads.map((file) => api.upload(r.thread_id, file)));
      await api.send(r.thread_id, thread.text ?? "", uploaded.map((u) => u.id));
      return r;
    },
    onSuccess: (r, { mentions = [] }) => { linkMentions(r.thread_id, mentions); onStarted(r.thread_id); },
  });
  useFirstArtifactComment(async (mode, note) => {
    if (start.isPending) throw new Error("Se está creando el hilo.");
    if (mode === "send") {
      if (!form.ready) throw new Error("Elige el entorno y el modelo para iniciar el hilo.");
      if (text.trim() || comments.length || files.length || dictation.active) {
        throw new Error("Ya hay un mensaje empezado. Usa «Añadir al mensaje» para conservarlo.");
      }
      // Keep the comment in the box for a retry if starting the thread fails.
      setComments([note]);
      start.mutate({ draft: "", notes: [note] });
    } else {
      setComments((previous) => [...previous, note]);
      box.current?.focus({ preventScroll: true });
    }
  });
  const sendDraft = (draft: string, skipSync = false) => {
    if ((draft.trim() || files.length || comments.length) && form.ready && !start.isPending) start.mutate({ draft: outgoing(draft, tokens), skipSync, mentions: mentionedArtifacts(draft, tokens) });
  };
  // What starts the thread of a dictation without this page: only when it
  // takes a single request, so not with files, a plan or an artifact.
  outboundRef.current = (id, draft) => {
    if (artifact || files.length || (plan && !chat) || !form.ready || start.isPending) return undefined;
    const { node, ...body } = threadPlace();
    return {
      ...splitMessage(draft, (value) => outgoing(value, tokens).trim()),
      path: `/api/nodes/${encodeURIComponent(node || "local")}/threads`, url: `/threads/${id}`,
      body: { ...body, capture_client: clientSnapshot(), thread_id: id },
    };
  };
  deliveredRef.current = (record) => {
    // Sent late, when the box already holds something else: leave it alone.
    if (record.draft?.source !== text) return;
    form.remember();
    void assignGroup(record.id);
    linkMentions(record.id, mentionedArtifacts(record.draft.source, tokens));
    onStarted(record.id);
  };
  const latestSendDraft = useRef(sendDraft);
  useLayoutEffect(() => { latestSendDraft.current = sendDraft; });
  const submit = () => {
    if (dictation.active) dictation.finishAndSubmit((draft) => latestSendDraft.current(draft));
    else sendDraft(text);
  };
  const latestSubmit = useRef(submit);
  useLayoutEffect(() => { latestSubmit.current = submit; });
  const provider = form.value.provider ?? "";
  const { models, effortsOf } = launchModels(form);
  const paint = useRef<HTMLDivElement>(null);
  const ranges = tokenRanges(text, tokens);
  const { snapSelection, deleteToken } = useTokenCaret(box, text, ranges, setText);
  const areaStyle = line ? compactArea : chat ? "min-h-9 !px-1.5 !py-1.5" : "min-h-14 !px-2 !py-1.5";
  const areaClass = showingDictation ? "sr-only" : `${composerArea} ${areaStyle} ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`;
  const layer = !showingDictation && ranges.length > 0 && (
    <div ref={paint} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[1rem] leading-6 ${areaStyle}`}>
      {paintTokens(text, tokens, ranges)}{"\u200b"}
    </div>
  );
  const suggest = useSuggest({ models, providers: form.providers, effortsOf, tokens, refs: useProjectRefs(chat ? null : project) }, { key: ["new", form.value.node, provider, project], commands: () => api.nodeCommands(form.value.node, provider, chat ? undefined : project || undefined) }, text, box, setText, (insert, token) => {
    const key = tokenKey(tokens, insert, token);
    setTokens((prev) => ({ ...prev, [key]: token }));
    return key;
  }, { project: chat ? null : project || null });
  const insertThreadRef = useRef<(id: string, title: string, clientX?: number, clientY?: number) => void>(() => {});
  insertThreadRef.current = (id: string, title: string, clientX?: number, clientY?: number) => {
    const label = threadLabel(title);
    const send = `@${threadText(title, id)}`;
    const tk = { kind: "thread" as const, value: id, label, send };
    const k = tokenKey(tokens, send, tk);
    setTokens((prev) => ({ ...prev, [k]: tk }));
    const el = box.current;
    const pos = el && clientX !== undefined && clientY !== undefined
      ? caretOffsetAtPoint(el, clientX, clientY, ranges)
      : el && document.activeElement === el ? (el.selectionStart ?? text.length) : text.length;
    const end = el && clientX !== undefined && clientY !== undefined
      ? pos
      : el && document.activeElement === el ? (el.selectionEnd ?? pos) : pos;
    const before = text.slice(0, pos);
    const after = text.slice(end);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const trail = !after || !/^\s/.test(after) ? " " : "";
    const next = `${before}${lead}${k}${trail}${after}`;
    const caret = before.length + lead.length + k.length + trail.length;
    setText(next);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(caret, caret);
    });
  };
  const dragOverRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  dragOverRef.current = (clientX: number, clientY: number) => {
    const el = box.current;
    if (!el) return;
    const offset = caretOffsetAtPoint(el, clientX, clientY, ranges);
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    if (el.selectionStart !== offset || el.selectionEnd !== offset) {
      el.setSelectionRange(offset, offset);
    }
  };
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const el = formRef.current;
    if (!el) return;
    const onThreadDragOver = (e: Event) => {
      const detail = (e as CustomEvent<{ clientX?: number; clientY?: number }>).detail;
      if (detail?.clientX !== undefined && detail?.clientY !== undefined) {
        dragOverRef.current(detail.clientX, detail.clientY);
      }
    };
    const onThreadDrop = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; title?: string; clientX?: number; clientY?: number }>).detail;
      if (detail?.id) insertThreadRef.current(detail.id, detail.title ?? "", detail.clientX, detail.clientY);
    };
    el.addEventListener("dory-thread-drag-over", onThreadDragOver);
    el.addEventListener("dory-thread-drop", onThreadDrop);
    return () => {
      el.removeEventListener("dory-thread-drag-over", onThreadDragOver);
      el.removeEventListener("dory-thread-drop", onThreadDrop);
    };
  }, []);
  const projectName = project && projectList?.find((p) => p.id === project)?.name;
  const projectChip = (variant?: "pill" | "text") => <ProjectChip variant={variant} value={project} initialNode={form.value.node}
    onChange={(id, node) => { if (node) form.setNode(node); setProject(id); setBase(""); }} />;
  const modelPicker = (
    <ModelPicker compact={mobile} iconOnly={(chat || line) && !mobile} at={chat || line ? "top-left" : "top-right"} models={models} providers={form.providers} modelId={form.value.model} selected={form.value.provider ? JSON.stringify([form.value.provider, form.value.model]) : ""} effort={form.value.effort}
      effortsOf={effortsOf}
      onSelectClose={() => box.current?.focus()}
      onChange={(value, effort) => {
        const model = models.find((m) => m.value === value);
        if (model) form.selectModel(model.provider, model.model, effort);
      }} />
  );
  const planToggle = !chat && (
    <button type="button" title={`Modo plan (${formatChord(getShortcut("plan"))})`} aria-pressed={plan} onClick={() => setPlan(!plan)}
      className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised">
      <Icon icon={ClipboardText} className="size-4" />Modo plan
    </button>
  );
  const modeToggle = (
    <div role="tablist" aria-label="Modo del hilo" className="relative inline-grid grid-cols-2 items-center rounded-full border border-slate-200 bg-white p-1 text-sm shadow-sm dark:border-border dark:bg-surface">
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-slate-100 shadow-xs transition-transform duration-200 ease-out dark:bg-raised ${threadModeChoice === "chat" ? "translate-x-full" : "translate-x-0"}`}
      />
      {([
        { value: "code" as const, label: "Código", icon: <Icon icon={Code} className="size-4" /> },
        { value: "chat" as const, label: "Chat", icon: <Icon icon={ChatCircle} className="size-4" /> },
      ]).map((option) => (
        <button key={option.value} type="button" role="tab" aria-selected={threadModeChoice === option.value} onClick={() => chooseMode(option.value)}
          className={`relative z-10 inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-4 font-medium transition-colors duration-200 ${threadModeChoice === option.value ? "text-slate-900 dark:text-white" : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white"}`}>
          {option.icon}{option.label}
        </button>
      ))}
    </div>
  );
  const sendButton = (
    <button type="submit" className={line || chat ? mobileSendButton : iconButton} title="Enviar" aria-label="Enviar" disabled={(!dictation.active && !dictation.value.trim() && !files.length && !comments.length) || dictation.phase === "finishing" || !form.ready || start.isPending}>
      {start.isPending ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Icon icon={ArrowUp} className="size-4" weight={line || chat ? "bold" : "regular"} />}
    </button>
  );
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!dictation.active && (suggest.onKeyDown(e) || deleteToken(e))) return;
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    if (dictation.active || window.matchMedia("(min-width: 640px)").matches) {
      e.preventDefault();
      if (e.repeat) return;
      submit();
    }
  };
  const chipVariant = line ? "row" : "chip";
  const chipAt = line ? "right-up" : "bottom-right";
  const workspaceChips = (
    <>
      {(!mobile || artifact) && <Chip variant={chipVariant} at={chipAt} title="Entorno" prefix={artifact ? "Entorno" : undefined} icon={<Icon icon={Desktop} className="size-4 shrink-0" />} value={form.value.node} onChange={form.setNode} options={form.nodes} />}
      {!line && !chat && <span aria-hidden="true" className="h-4 w-px bg-slate-200 dark:bg-border" />}
      {!line && !chat && projectChip()}
      {!chat && project && !!branchList.data?.branches.length && (
        <>
          <Chip variant={chipVariant} at={chipAt} title="Espacio de trabajo" icon={mode !== "checkout" ? <Icon icon={GitFork} className="size-4 shrink-0" /> : <Icon icon={FolderOpen} className="size-4 shrink-0" />}
            value={mode} onChange={(v) => { setMode(v as typeof mode); setBase(""); }}
            options={[{ value: "checkout", label: "Checkout actual" }, { value: "worktree", label: "Nuevo worktree" }, { value: "existing", label: "Worktree existente" }]} />
          {!line && <span className="ml-auto" />}
          {mode === "existing" && (worktreeList.data?.length ? (
            <Chip variant={chipVariant} at={line ? chipAt : "bottom-left"} title="Worktree" icon={<Icon icon={GitBranch} className="size-4 shrink-0" />} value={chosen?.path ?? ""} onChange={setExisting}
              options={worktreeList.data.map((w) => ({ value: w.path, label: `${w.branch || "(sin rama)"} · ${w.path.split(/[/\\]/).pop()}${w.working ? " · en marcha" : w.threads ? ` · ${w.threads} hilo${w.threads > 1 ? "s" : ""}` : ""}` }))} />
          ) : worktreeList.isSuccess && <span className={line ? "block px-3 py-2 text-sm text-slate-500 sm:px-2 sm:py-1.5 dark:text-muted" : undefined}>No hay worktrees</span>)}
          {mode !== "existing" && !!branchList.data?.branches.length && (
            <Chip variant={chipVariant} at={line ? chipAt : "bottom-left"} shortcutBranch prefix={worktree ? "Desde" : undefined} title={worktree ? "Rama de la que sale el worktree" : "Rama del checkout"} icon={<Icon icon={GitBranch} className="size-4 shrink-0" />} value={branch} onChange={setBase}
              options={branchList.data.branches.map((b) => ({ value: b, label: b }))} />
          )}
        </>
      )}
    </>
  );
  const recovery = <DictationRecovery dictation={dictation} />;
  const isSyncFailed = start.error && typeof start.error === "object" && "code" in start.error && (start.error as { code?: string }).code === "sync_failed";
  const error = isSyncFailed ? (
    <div role="region" aria-label="Error de sincronización con origin" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-text">
      <div className="min-w-0 flex-1">
        <ErrorText error={start.error} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={start.isPending} onClick={() => sendDraft(text, false)} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-warning-text px-3 text-xs font-medium text-white transition-colors hover:bg-warning-text/90 disabled:opacity-50 dark:text-canvas">
          Reintentar
        </button>
        <button type="button" disabled={start.isPending} onClick={() => sendDraft(text, true)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-warning-border bg-white/80 px-3 text-xs font-medium text-warning-text transition-colors hover:bg-warning-subtle disabled:opacity-50 dark:bg-transparent dark:hover:bg-warning/15">
          Continuar sin sincronizar
        </button>
      </div>
    </div>
  ) : <ErrorText error={start.error ?? dictation.error ?? form.error ?? projects.error ?? branchList.error} />;
  const editBox = editing && (
    <ZoneCommentBox key={editing.comment.id} anchor={editing.anchor} contextLine={editing.comment.label} onCancel={() => setEditing(null)}
      edit={{
        comment: editing.comment.reply,
        onSave: (reply) => { setComments((all) => all.map((c) => (c.id === editing.comment.id ? { ...c, reply } : c))); setEditing(null); },
        onRemove: () => { setComments((all) => all.filter((c) => c.id !== editing.comment.id)); setEditing(null); },
      }} />
  );
  const lineBox = line && (
      <LineComposer active={dictation.active || !!text}
        target={artifact?.target({ locked: dictation.active || start.isPending || files.length > 0 || comments.length > 0, take: () => ({ text, tokens }) })}
        hasBranch={!!project && mode !== "existing" && !!branchList.data?.branches.length}
        form={{ ref: formRef, "data-composer-drop": true, "data-dictation-panel": true, "data-unsaved-draft": !!artifact && (!!text.trim() || files.length > 0 || comments.length > 0 || dictation.active), onSubmit: (e) => { e.preventDefault(); submit(); }, ...attach.formProps }}
        menu={(close) => <>
          <ComposerMenuSection>{attach.attachItems(close)}</ComposerMenuSection>
          <ComposerMenuSection>
            <ComposerMenuItem icon={Lightning} label="Skills" disabled={dictation.active} onClick={() => { close(); suggest.start("$"); }} />
            <ComposerMenuItem icon={At} label="Referencias" disabled={dictation.active} onClick={() => { close(); suggest.start("@"); }} />
            {!chat && !artifact && <ComposerMenuItem icon={ClipboardText} label="Modo plan" checked={plan} onClick={() => setPlan(!plan)} />}
          </ComposerMenuSection>
          <ComposerMenuSection>{workspaceChips}</ComposerMenuSection>
        </>}
        top={<>
          {!dictation.active && suggest.menu}
          {comments.length > 0 && (
            <div className="flex shrink-0 gap-2 overflow-x-auto px-3 pt-2">
              {comments.map((note) => (
                <div key={note.id} className="flex max-w-full shrink-0 items-center rounded-full bg-accent-subtle text-xs text-accent-text">
                  <button type="button" disabled={start.isPending} title="Editar comentario"
                    aria-label={`Editar comentario: ${note.reply || note.label}`} onClick={(e) => setEditing({ comment: note, anchor: startOf(e.currentTarget) })}
                    className="flex min-w-0 items-center gap-1.5 py-1 pl-3 max-sm:min-h-11">
                    <Icon icon={ChatCircle} className="size-4 shrink-0" />
                    <span className="truncate">{note.reply || note.label}</span>
                  </button>
                  <button type="button" disabled={start.isPending} title="Quitar comentario"
                    aria-label={`Quitar comentario: ${note.reply || note.label}`} onClick={() => setComments((all) => all.filter((c) => c.id !== note.id))}
                    className="grid shrink-0 place-items-center self-stretch pl-1.5 pr-3 max-sm:min-w-11 max-sm:pl-0 max-sm:pr-0">
                    <Icon icon={X} className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {attach.tray}
        </>}
        field={<>
          {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className={compactArea} />}
          {layer}
          <textarea ref={box} spellCheck={false} {...suggest.hover} onClick={suggest.openToken} onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }} data-dictation-disabled={start.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} aria-label="Mensaje"
            autoFocus={!mobile}
            placeholder={dictation.active ? "" : artifact ? artifactPlaceholder : plan ? "Describe la tarea…" : "Escribe aquí…"} onKeyDown={onKeyDown}
            className={areaClass} />
        </>}
        model={modelPicker} actions={<><DictationMic round="phone" dictation={dictation} disabled={start.isPending} />{sendButton}</>}
        below={artifact && <div className="space-y-2 px-4 pb-2 empty:hidden">{recovery}{error}</div>} />
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const projectLabelRef = useRef<HTMLSpanElement>(null);
  const headingKind = chat ? "chat" : projectName ? "project" : "none";
  const prevHeading = useRef({ kind: headingKind, project: projectName || "" });
  useLayoutEffect(() => {
    const prev = prevHeading.current;
    const next = { kind: headingKind, project: projectName || "" };
    prevHeading.current = next;
    if (prev.kind === next.kind && prev.project === next.project) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = prev.kind === "project" && next.kind === "project" ? projectLabelRef.current : headingRef.current;
    target?.animate(
      [{ opacity: 0.55, transform: "translateY(3px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 160, easing: "ease-out" },
    );
  }, [headingKind, projectName]);
  const groupTab = (
    <div
      aria-hidden={!targetGroup || undefined}
      className={`pointer-events-none absolute bottom-full left-0 z-20 -mb-px overflow-hidden pr-5 transition-opacity duration-200 ease-out motion-reduce:transition-none ${targetGroup ? "opacity-100" : "opacity-0"}`}
    >
      {shownGroup && (
        <div className={`relative inline-flex items-center gap-1.5 rounded-tl-3xl rounded-tr-2xl border border-b-0 border-slate-200 bg-white py-2 pl-4 pr-3.5 text-xs font-medium text-slate-700 transition-transform duration-200 ease-out motion-reduce:transition-none dark:border-raised dark:bg-surface dark:text-text-secondary ${targetGroup ? "pointer-events-auto translate-y-0" : "translate-y-full"}`}>
          <span style={{ color: groupColor(shownGroup.color) }} className="flex shrink-0 items-center">
            <GroupIcon group={shownGroup} className="size-3.5" />
          </span>
          <span className="max-w-48 truncate">{shownGroup.name}</span>
          {onClearGroup && (
            <button type="button" tabIndex={targetGroup ? 0 : -1} onClick={onClearGroup} title="Quitar grupo" aria-label="Quitar grupo"
              className="ml-0.5 rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-muted dark:hover:bg-raised dark:hover:text-text">
              <Icon icon={X} className="size-3" />
            </button>
          )}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="pointer-events-none absolute -right-[16px] bottom-0">
            <path d="M 0 0 A 16 16 0 0 0 16 16 L 0 16 Z" className="fill-white dark:fill-surface" />
            <path d="M 0 0 A 16 16 0 0 0 16 15.5" fill="none" strokeWidth="1" className="stroke-slate-200 dark:stroke-raised" />
          </svg>
        </div>
      )}
    </div>
  );
  if (artifact) return <>{lineBox}{editBox}</>;
  if (lineBox) {
    // On phones the box is one line pinned to the bottom; the project is
    // picked from the title and the rest hides behind the + button.
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Leave room for one line, the actions and bottom padding even when
            the project controls wrap on a short screen. Raised 1px so the
            mode toggle is centred with the sidebar button. */}
        <div className="-mt-px flex max-h-[calc(100%-6.25rem)] shrink-0 grow flex-col overflow-y-auto">
          <div className="flex justify-center">{modeToggle}</div>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <h1 ref={headingRef} className="text-3xl font-light tracking-tight">
              {chat ? "¿En qué te ayudo?" : projectName ? <>¿Qué construimos en {projectChip("text")}?</> : "¿Qué hacemos hoy?"}
            </h1>
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
              {!chat && !projectName && projectChip("pill")}
              <Chip at="bottom-right" variant="pill" title="Entorno" icon={<Icon icon={Desktop} className="size-4 shrink-0" />} value={form.value.node} onChange={form.setNode} options={form.nodes} />
            </div>
            <div
              aria-hidden={chat || !projectName || undefined}
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${!chat && projectName ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"}`}
            >
              <div className="overflow-hidden">
                <button type="button" tabIndex={!chat && projectName ? 0 : -1} onClick={() => setProject("")} className="text-sm font-medium text-slate-500 dark:text-muted">o empieza sin proyecto</button>
              </div>
            </div>
          </div>
        </div>
        <div className="mt-auto flex min-h-0 flex-col px-2 pb-1">
          <div className="relative flex min-h-0 flex-col">
            {groupTab}
            {lineBox}
          </div>
        </div>
        {recovery}
        {error}
      </div>
    );
  }
  return (
    <>
      <div className={centered ? "absolute inset-x-0 top-4 flex justify-center" : "mb-4 flex justify-center"}>
        {modeToggle}
      </div>
      <div className={centered ? "sm:absolute sm:inset-x-0 sm:top-[calc(50%-1.75rem)]" : "space-y-2"}>
      <div className={centered ? "relative" : "space-y-2"}>
      <div className={`mb-6 text-center ${centered ? "absolute inset-x-0 bottom-full" : ""}`}>
        <h1 ref={headingRef} className="text-3xl font-light tracking-tight">
          {chat ? "¿En qué te ayudo?" : projectName ? <>¿Qué construimos en <span ref={projectLabelRef} className="inline-block font-semibold">{projectName}</span>?</> : "¿Qué hacemos hoy?"}
        </h1>
        <div
          aria-hidden={chat || !projectName || undefined}
          className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out motion-reduce:transition-none ${!chat && projectName ? "mt-2 grid-rows-[1fr] opacity-100" : "pointer-events-none mt-0 grid-rows-[0fr] opacity-0"}`}
        >
          <div className="overflow-hidden">
            <button type="button" tabIndex={!chat && projectName ? 0 : -1} onClick={() => setProject("")} className="text-sm font-medium text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-text">
              o empieza sin proyecto
            </button>
          </div>
        </div>
      </div>
      {groupTab}
      <form ref={formRef} data-composer-drop data-dictation-panel
        className={`${composerFrame} transition-[border-radius] duration-200 ease-out motion-reduce:transition-none ${chat ? "!rounded-[28px]" : ""} ${targetGroup ? "!rounded-tl-none" : ""}`}
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        {...attach.formProps}>
        {!dictation.active && suggest.menu}
        {attach.tray}
        <div className="flex flex-col p-2">
          <div
            style={{
              marginBottom: chat ? -36 : 8,
              marginLeft: chat ? 44 : 0,
              marginRight: chat ? 124 : 0,
            }}
            className="relative min-w-0 transition-[margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          >
            {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className={chat ? "!px-1.5 !py-1.5" : "!px-2 !py-1.5 min-h-14"} />}
            {layer}
            <textarea ref={box} spellCheck={false} {...suggest.hover} onClick={suggest.openToken} onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }} data-dictation-disabled={start.isPending || undefined} rows={1} autoFocus value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} aria-label="Mensaje"
              placeholder={dictation.active ? "" : plan ? "Describe la tarea que quieres definir…" : chat ? "Escribe un mensaje…" : "¿En qué trabajamos?"}
              onKeyDown={onKeyDown}
              className={areaClass} />
          </div>
          <div className="pointer-events-none flex h-9 items-center justify-between gap-1">
            <div className="pointer-events-auto flex min-w-0 items-center gap-0.5">
              {attach.attachButton}
              <div className={`flex items-center gap-0.5 transition-opacity duration-200 ease-out ${chat ? "pointer-events-none opacity-0" : "opacity-100"}`}>
                {!chat && modelPicker}
                {planToggle}
              </div>
            </div>
            <div className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1">
              <div className={`transition-opacity duration-200 ease-out ${chat ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                {chat && modelPicker}
              </div>
              <DictationMic round={chat} dictation={dictation} disabled={start.isPending} />
              {sendButton}
            </div>
          </div>
        </div>
      </form>
      <div className={centered ? "absolute inset-x-0 top-full space-y-2 pt-2" : "space-y-2"}>
      <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${chat ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"}`}>
        <div className={chat ? "overflow-hidden" : ""}>
          <div className="flex flex-wrap items-center gap-1 px-2 text-xs text-slate-500 dark:text-muted">
            {workspaceChips}
          </div>
        </div>
      </div>
      {recovery}
      {error}
      </div>
      </div>
      </div>
    </>
  );
}

// Home is the start screen: only the chat box, centred on the page.
export function Home() {
  const navigate = useNavigate();
  return (
    <div className="keyboard-follow relative mx-auto flex h-[calc(100dvh_-_var(--page-chrome)_-_var(--tabbar))] max-w-3xl flex-col justify-center">
      <NewThread centered onCreated={(id) => navigate({ to: "/threads/$threadId", params: { threadId: id } })} />
    </div>
  );
}
