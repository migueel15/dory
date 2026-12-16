import { ArrowUp,ClipboardText,Code,FileText,ListBullets,Quotes,Stop,X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { api,usable,type ThreadView } from "../../api/client";
import { useMobile } from "../../lib/use-mobile";
import { MobileComposer,mobileSendButton } from "./mobile-composer";
import { autosizeTextarea,composerArea,composerFrame } from "./composer-styles";
export { composerArea,composerFrame };
import { useNodeProviders } from "../../api/queries/hooks";
import { useThreadArtifacts } from "../../api/queries/artifacts";
import { qk } from "../../api/queries/keys";
import { useAnswerQuestion,useAnswerSecret,useInterruptThread,useSendMessage,useSendText,useThreadSettings } from "../../api/queries/threads";
import { useCommand,useShortcuts } from "../../components/shortcuts";
import { ErrorText,iconButton,uuid } from "../../components/ui";
import { modelId as concreteModelId,explicitModels,findModel,modelEffort,rememberModel } from "../../effort";
import { autoMessage } from "../../lib/auto-message";
import { addDraftQuote } from "../../lib/draft-quotes";
import { events,useEmitter } from "../../lib/store";
import { clearThreadDraft,getThreadDraft,onThreadDraftCleared,saveThreadDraft } from "../../lib/thread-drafts";
import { modeFeatures,threadMode } from "../../thread-mode";
import { QuestionPanel,askAnswerText,openAsk,useQuestionFlow } from "../chat/question-card";
import type { DraftQuote } from "../chat/quote-selection";
import { SecretPanel } from "../chat/secret-card";
import { useComposerFiles, type DraftFile } from "./composer-files";
import { PdfComposerActions, PdfUploadBanner, WhiteboardComposerActions, useActiveBoard, useActivePdfContext } from "../artifacts/pdf-page-chip";
import { formatPdfPageContext, uploadPdfArtifact } from "../artifacts/pdf-utils";
import { formatDraftQuote,paintTokens,quoteLabel,tokenRanges,type Token,type Tokens } from "./composer-tokens";
import { formatChord } from "./dictation-shortcut";
import { DictationMic,DictationPreview } from "./dictation-ui";
import { ProviderIcon } from "./launch-picker";
import { useDictationInProgress,useLocalDictation } from "./local-dictation";
import { ModelPicker,ModelProvider } from "./model-picker";
import { useCodeTip } from "./queue";
import { threadSource,useSuggest } from "./suggest";

// The composer of a thread, kept from Dory v1: attachments, @ mentions of
// files, model, effort and permissions, and send, queue or stop.


function ComposerBase({ t, onSent, area, quotes, onRemoveQuotes, header }: {
  t: ThreadView;
  onSent: () => void;
  area: React.RefObject<HTMLTextAreaElement | null>;
  quotes: DraftQuote[];
  onRemoveQuotes: (ids: string[]) => void;
  header?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const getShortcut = useShortcuts();
  const key = qk.thread(t.id);
  const providers = useNodeProviders(t.node_id);
  const [text, setText] = useState(() => getThreadDraft(t.id)?.text ?? "");
  const mobile = useMobile();
  useEmitter(events.fillComposer, (d) => { if (d.threadId === t.id) { setText(d.text); area.current?.focus(); } });
  useEmitter(events.composerInsert, (d) => {
    if (d.thread !== t.id) return;
    if (d.file || d.snippet) {
      addDraftQuote(t.id, {
        id: uuid(),
        text: d.snippet ?? "",
        reply: d.reply ?? "",
        code: d.file ? { path: d.file, start: d.start ?? 1, end: d.end ?? d.start ?? 1 } : undefined,
      });
    }
    if (d.text) {
      setText((prev) => (prev ? `${prev}\n${d.text}` : d.text!));
    }
    area.current?.focus();
  });
  const dictation = useLocalDictation(text, setText, area, { panelShortcut: true, onEnter: (steer) => latestSubmit.current(steer) });
  const showingDictation = !!dictation.preview;
  const dictating = useDictationInProgress();
  const features = modeFeatures(threadMode(t));
  const chatMode = !features.workspace;
  const threadArtifacts = useThreadArtifacts(t.id).data;
  const activePdf = useActivePdfContext(t.id);
  const activeBoard = useActiveBoard(t.id);
  // Each file uploads as soon as it is added; the message carries the results.
  // While a question is on the box, its files are the answer's.
  const askingRef = useRef(false);
  const attach = useComposerFiles((file) => api.upload(t.id, file), {
    keepPdf: () => askingRef.current,
    initial: getThreadDraft(t.id)?.files,
    previewUrl: (a) => api.attachmentUrl(t.id, a.id),
    round: chatMode,
    onPdfDrop: (file) => {
      void uploadPdfArtifact({ file, threadId: t.id, projectId: t.project_id ?? null })
        .then(() => qc.invalidateQueries({ queryKey: qk.artifacts() }))
        .catch(() => {});
    },
  });
  const files = attach.files;
  const uploadedFiles = useMemo(() => files.flatMap((f) => (f.done ? [f.done] : [])), [files]);
  const quoteList = useRef<HTMLUListElement>(null);
  const codeTip = useCodeTip();
  const latestQuote = quotes.at(-1)?.id;
  useLayoutEffect(() => {
    const list = quoteList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [latestQuote]);
  const uploading = attach.uploading;
  useLayoutEffect(() => { const el = area.current; if (el && !showingDictation) autosizeTextarea(el, 240); }, [dictation.value, showingDictation]);
  // Picked /commands, $skills and @files are tokens in the draft text.
  // The token reference preserves the full path of a selected file.
  const [tokens, setTokens] = useState<Tokens>(() => getThreadDraft(t.id)?.tokens ?? {});
  const draftText = dictation.value;
  const draftRef = useRef({ text: draftText, tokens, files: uploadedFiles });
  draftRef.current = { text: draftText, tokens, files: uploadedFiles };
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
    saveThreadDraft(t.id, draftRef.current);
  };
  useEffect(() => {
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
      saveThreadDraft(t.id, draftRef.current);
    }, 300);
  }, [t.id, draftText, tokens, uploadedFiles]);
  useEffect(() => {
    const onHide = () => flushDraft();
    const onVisibility = () => { if (document.visibilityState === "hidden") flushDraft(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    const offClear = onThreadDraftCleared((id) => {
      if (id !== t.id) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      setText("");
      setTokens({});
      clearAttachRef.current();
    });
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      offClear();
      flushDraft();
    };
  }, [t.id]);
  const addToken = (insert: string, tk: Token) => {
    // Two files with the same name: the second one is written with its path.
    const k = tk.kind === "path" && tokens[insert] && tokens[insert].value !== tk.value ? `@${tk.value}` : insert;
    setTokens((ts) => ({ ...ts, [k]: tk }));
    return k;
  };
  const ranges = useMemo(() => (Object.keys(tokens).length ? tokenRanges(text, tokens) : []), [text, tokens]);
  // The harness receives full file paths and each quote with its own reply.
  const payload = (draft: string) => {
    const draftRanges = draft === text ? ranges : tokenRanges(draft, tokens);
    const outgoingText = draftRanges.reduceRight((value, range) => {
      const token = tokens[range.text];
      return token.kind === "path" ? `${value.slice(0, range.start)}@${token.value}${value.slice(range.end)}` : value;
    }, draft).trim();
    const hasPdfQuote = activePdf && quotes.some((q) => q.artifact?.id === activePdf.id || q.zone?.source === `pdf:${activePdf.id}`);
    return [
      !!header && activePdf && !hasPdfQuote ? formatPdfPageContext(activePdf) : "",
      ...quotes.map(formatDraftQuote),
      outgoingText,
    ].filter(Boolean).join("\n\n");
  };
  // Cheap emptiness check for the send controls: payload() rebuilds the full
  // message and is only computed when actually sending.
  const hasDraft = text.trim().length > 0 || quotes.length > 0 || (!!header && !!activePdf);
  const paint = useRef<HTMLDivElement>(null);
  // A selection never splits a token: an edge inside one grows to cover it,
  // and a caret inside one jumps past it in the direction it was moving.
  const lastCaret = useRef(0);
  const snapSelection = () => {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s0, selectionEnd: e0, selectionDirection: dir } = el;
    let a = s0, b = e0;
    for (const r of ranges) {
      if (s0 === e0) {
        if (s0 > r.start && s0 < r.end) {
          const prev = lastCaret.current;
          a = b = prev <= r.start ? r.end : prev >= r.end ? r.start : s0 - r.start < r.end - s0 ? r.start : r.end;
        }
      } else {
        if (a > r.start && a < r.end) a = r.start;
        if (b > r.start && b < r.end) b = r.end;
      }
    }
    if (a !== s0 || b !== e0) el.setSelectionRange(a, b, dir ?? undefined);
    lastCaret.current = a === b ? a : dir === "backward" ? a : b;
  };
  // A token deletes as a whole: Backspace at its end or inside, Delete at its start or inside.
  const deleteToken = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if ((e.key !== "Backspace" && e.key !== "Delete") || el.selectionStart !== el.selectionEnd) return false;
    const at = el.selectionStart;
    const word = e.ctrlKey || e.altKey || e.metaKey;
    const reach = (r: { start: number; end: number }) => e.key === "Backspace"
      ? (at > r.start && at <= r.end) || (word && at > r.end && !text.slice(r.end, at).trim())
      : (at >= r.start && at < r.end) || (word && at < r.start && !text.slice(at, r.start).trim());
    const hit = ranges.find(reach);
    if (!hit) return false;
    e.preventDefault();
    const from = e.key === "Backspace" ? hit.start : Math.min(at, hit.start);
    const to = e.key === "Backspace" ? Math.max(at, hit.end) : hit.end;
    setText(text.slice(0, from) + text.slice(to));
    requestAnimationFrame(() => el.setSelectionRange(from, from));
    return true;
  };
  const availableProviders = useMemo(() => (providers.data ?? []).filter(usable), [providers.data]);
  const currentProvider = availableProviders.find((p) => p.id === t.provider);
  const currentModel = findModel(currentProvider?.models ?? [], t.model);
  const selectedModel = currentModel ? concreteModelId(currentModel) : t.model;
  const selectedModelValue = useMemo(() => JSON.stringify([t.provider, selectedModel]), [t.provider, selectedModel]);
  const modelOptions = useMemo(() => availableProviders.flatMap((provider) => explicitModels(provider.models).map((model) => ({
    value: JSON.stringify([provider.id, concreteModelId(model)]),
    modelId: concreteModelId(model),
    label: model.name,
    provider: provider.id,
    icon: <ProviderIcon driver={provider.id} model={model.slug} />,
    model,
  }))), [availableProviders]);
  const pickerProviders: ModelProvider[] = useMemo(() => availableProviders.map((p) => ({
    id: p.id, name: p.name, disabled: t.running && p.id !== t.provider,
  })), [availableProviders, t.running, t.provider]);
  // The box is cleared as soon as the message is sent, keeping a snapshot to
  // give the draft back if sending fails. Text typed meanwhile is preserved.
  const sentDraft = useRef<{ text: string; tokens: Tokens } | null>(null);
  const send = useSendMessage<{ message: string; fileIds: string[]; quoteIds: string[]; steer?: boolean }>(t.id, {
    onSuccess: (_, { quoteIds }) => {
      sentDraft.current = null;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      clearThreadDraft(t.id);
      onRemoveQuotes(quoteIds);
      attach.clear();
      onSent();
      qc.invalidateQueries({ queryKey: key });
    },
    onError: () => {
      const snapshot = sentDraft.current;
      sentDraft.current = null;
      if (!snapshot) return;
      setText((current) => current || snapshot.text);
      setTokens((current) => (Object.keys(current).length ? current : snapshot.tokens));
    },
  });
  const planning = useSendText(t.id, autoMessage("plan", { thread: t.id },
    "Planifica lo conversado sin implementar código. Usa ensure_thread_task para reutilizar la tarea vinculada o crearla y vincularla; después lee el plan con plan_read y crea o modifica el documento con plan_write o plan_edit. Haz las preguntas necesarias y usa el contexto de este hilo y su entorno. Solo el usuario acepta el plan.",
    "Planifica lo que hemos hablado en este hilo."), {
    onSuccess: () => { onSent(); return qc.invalidateQueries({ queryKey: key }); },
  }, "plan");
  const stop = useInterruptThread(t.id);
  // A question the agent waits for sits on top of the box; the box writes the
  // free answer of the current question instead of a new message. A harness
  // question resolves its tool call; an ask_user one is answered by message.
  const native = t.requests?.find((r) => r.questions?.length);
  const ask = native ? undefined : openAsk(t.messages);
  const question = native ?? ask;
  // Files stay with the question they were added to while the user moves
  // between the questions of a request.
  const stepFiles = useRef(new Map<number, DraftFile[]>());
  const shown = useRef({ id: "", step: 0 });
  const filesRef = useRef(files);
  filesRef.current = files;
  const reply = useAnswerQuestion(t.id, native?.id, (answers) => askAnswerText(ask!.questions, answers), {
    onSuccess: () => {
      stepFiles.current.clear();
      attach.clear();
      onSent();
      return qc.invalidateQueries({ queryKey: key });
    },
    // A request that is gone leaves the box; other failures can be retried.
    onError: (e) => {
      if ((e as { code?: string }).code === "no_request") {
        reply.reset();
        return qc.invalidateQueries({ queryKey: key });
      }
    },
  });
  useEffect(() => { reply.reset(); }, [question?.id]);
  const flow = useQuestionFlow(question?.id ?? "", question?.questions ?? [], (answers, cancelled) => reply.mutate({
    answers: cancelled ? [] : answers,
    files: answers.map((_, i) => cancelled ? [] : (i === shown.current.step ? filesRef.current : stepFiles.current.get(i) ?? []).flatMap((f) => (f.done ? [f.done.id] : []))),
  }));
  const replaceFiles = attach.replace;
  useLayoutEffect(() => {
    const id = question?.id ?? "";
    const prev = shown.current;
    if (prev.id !== id) stepFiles.current.clear();
    else if (prev.step !== flow.step) {
      stepFiles.current.set(prev.step, filesRef.current);
      replaceFiles(stepFiles.current.get(flow.step) ?? []);
    }
    shown.current = { id, step: flow.step };
  }, [question?.id, flow.step, replaceFiles]);
  const secret = t.requests?.find((r) => r.kind === "secret" && r.secret);
  const answerSecret = useAnswerSecret(t.id, secret?.id, {
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const asking = !!question && !!flow.q;
  askingRef.current = asking;
  const planQueued = t.queue.some((item) => item.text.includes(`<dory-context kind="plan" thread="${t.id}">`));
  const canPlan = features.tasks && t.local && !asking && !dictating && !planning.isPending && !send.isPending && !planQueued;
  useCommand("plan", () => { if (canPlan) planning.mutate(); }, canPlan);
  const settings = useThreadSettings(t.id, {
    scope: { id: `thread-settings:${t.id}` },
    onSuccess: (updated, change) => {
      if (change.model) rememberModel(updated);
      qc.setQueryData<ThreadView>(key, (current) => current && {
        ...current, provider: updated.provider, model: updated.model, effort: updated.effort, runtime_mode: updated.runtime_mode,
        reported_settings: current.provider === updated.provider && current.model === updated.model && current.effort === updated.effort
          ? current.reported_settings : {},
      });
      return qc.invalidateQueries({ queryKey: key });
    },
  });
  const suggestSource = useMemo(() => threadSource(t.id, t.provider), [t.id, t.provider]);
  const modelEffortsOf = useCallback((value: string) => {
    const option = modelOptions.find((model) => model.value === value);
    const efforts = option?.model.efforts;
    return option && efforts?.length ? { values: efforts, initial: modelEffort(option.provider, option.model) } : undefined;
  }, [modelOptions]);
  const suggest = useSuggest({
    models: modelOptions, providers: availableProviders, effortsOf: modelEffortsOf, tokens,
  }, suggestSource, text, area, setText, addToken, threadArtifacts);
  const focusArea = useCallback(() => { area.current?.focus(); }, [area]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key.length !== 1) return;
      const el = area.current;
      if (!el || el.disabled || document.activeElement === el) return;
      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const tag = active.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active.isContentEditable) return;
        if (e.key === " " && (tag === "BUTTON" || tag === "A" || tag === "SUMMARY")) return;
      }
      const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>(
          'dialog[open], [aria-modal="true"], [role="dialog"]:not([popover]), [role="dialog"]:popover-open',
        ),
      );
      const modal = dialogs.at(-1);
      if (modal) {
        const modalInput = modal.querySelector<HTMLElement>(
          'textarea:not(:disabled), input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not(:disabled), [contenteditable="true"]',
        );
        if (modalInput && document.activeElement !== modalInput) modalInput.focus();
        return;
      }
      if (active?.closest('[role="dialog"], [role="menu"], [role="listbox"], .xterm, .excalidraw, .cm-editor')) return;
      el.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [area]);
  const settingsRef = useRef({ settings, provider: t.provider, model: t.model, effort: t.effort });
  settingsRef.current = { settings, provider: t.provider, model: t.model, effort: t.effort };
  const handleModelChange = useCallback((value: string, effort: string) => {
    const option = modelOptions.find((model) => model.value === value);
    if (!option) return;
    const choice = { provider: option.provider, model: option.modelId, effort };
    const cur = settingsRef.current;
    if (cur.settings.isPending || choice.provider !== cur.provider || choice.model !== cur.model || effort !== cur.effort) cur.settings.mutate(choice);
    else rememberModel(choice);
  }, [modelOptions]);
  const readyToSend = !uploading && !send.isPending && !settings.isPending;
  // While this box is dictating, sending finishes the dictation first and then sends it.
  const canSend = (hasDraft || files.some((file) => file.done) || dictation.active) && readyToSend && (!dictating || dictation.active) && dictation.phase !== "finishing";
  // answerDraft gives what the box holds (typed, dictated, files) as the free
  // answer of the current question; submitting empty leaves it unanswered.
  const answerDraft = (draft: string) => {
    const answer = draft.trim();
    if (reply.isPending || uploading) return;
    const attached = files.some((file) => file.done);
    if (!answer) {
      // Files alone keep the chosen options, if any.
      flow.answer(attached && !flow.picked.length ? "(ver adjuntos)" : flow.multi || attached ? flow.picked : []);
      return;
    }
    flow.answer(answer);
    setText("");
    setTokens({});
  };
  const sendDraft = (draft: string, steer = false) => {
    if (asking) { answerDraft(draft); return; }
    const message = payload(draft);
    const zoneFileIds = quotes.flatMap((q) => q.zone?.files ?? []);
    const fileIds = [...files.flatMap((file) => (file.done ? [file.done.id] : [])), ...zoneFileIds];
    if (readyToSend && (message || fileIds.length)) {
      sentDraft.current = { text, tokens };
      setText("");
      setTokens({});
      send.mutate({ message, fileIds, quoteIds: quotes.map(({ id }) => id), steer });
    }
  };
  const latestSendDraft = useRef(sendDraft);
  useLayoutEffect(() => { latestSendDraft.current = sendDraft; });
  // submit is the one way out of the box: dictating, it finishes the dictation
  // first and then sends what it left, queued or steering alike.
  const submit = (steer = false) => {
    if (dictation.active) { dictation.finishAndSubmit((draft) => latestSendDraft.current(draft, steer)); return; }
    if (asking) { answerDraft(text); return; }
    if (canSend) sendDraft(text, steer);
  };
  const latestSubmit = useRef(submit);
  useLayoutEffect(() => { latestSubmit.current = submit; });
  if (!t.local) return null;
  const busy = t.running;
  const formProps = {
    "data-quote-ui": true, "data-dictation-panel": true,
    "data-unsaved-draft": !!text.trim() || files.length > 0 || quotes.length > 0 || dictation.active,
    onSubmit: (e: React.FormEvent) => { e.preventDefault(); submit(); },
    ...attach.formProps,
  };
  const errors = Boolean(send.error || planning.error || settings.error || stop.error || dictation.error) && <div className="px-4 pb-2"><ErrorText error={send.error ?? planning.error ?? settings.error ?? stop.error ?? dictation.error} /></div>;
  const quoteTray = quotes.length > 0 && (
    <ul ref={quoteList} aria-label="Citas del mensaje" className="mx-2 mt-2 max-h-44 space-y-1.5 overflow-y-auto overscroll-contain px-1 py-1">
      {quotes.map((quote) => (
        <li key={quote.id} title={quote.code ? undefined : quote.reply ? `${quote.text}\n\n${quote.reply}` : quote.text}
          className="flex min-w-0 items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-sm dark:bg-raised">
          <div
            onPointerEnter={quote.code ? (e) => codeTip.show(e.currentTarget, quote) : undefined}
            onPointerLeave={quote.code ? codeTip.hide : undefined}
            className="flex min-w-0 flex-1 items-center gap-2">
            {quote.code ? <>
              <Code weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{quote.code.path.split("/").pop()}<span className="text-slate-500 dark:text-muted">:{quote.code.start === quote.code.end ? quote.code.start : `${quote.code.start}-${quote.code.end}`}</span>{quote.reply && <span className="ml-2 font-sans text-sm">{quote.reply}</span>}</span>
            </> : quote.zone ? <>
              {quote.zone.files[0] && (
                <img
                  src={api.attachmentUrl(t.id, quote.zone.files[0])}
                  alt={quote.zone.label}
                  className="size-7 shrink-0 rounded border border-slate-200 object-cover dark:border-border"
                />
              )}
              <span className="max-w-[40%] shrink-0 truncate text-xs font-medium text-slate-600 dark:text-text-secondary" title={quote.zone.detail ? `${quote.zone.label} (${quote.zone.detail})` : quote.zone.label}>
                {quote.zone.label}
              </span>
              {quote.reply && <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted">{quote.reply}</span>}
            </> : quote.artifact ? <>
              <FileText weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
              <span className="max-w-[40%] shrink-0 truncate text-xs font-medium text-slate-600 dark:text-text-secondary" title={quote.artifact.title}>{quote.artifact.title}</span>
              <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted">{quote.text}</span>
              {quote.reply && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">Con respuesta</span>}
            </> : <>
              <Quotes weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
              <span className="min-w-0 flex-1 truncate">{quote.text}</span>
              {quote.reply && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">Con respuesta</span>}
            </>}
          </div>
          <button type="button" onPointerEnter={quote.code ? codeTip.close : undefined} onClick={() => { codeTip.close(); onRemoveQuotes([quote.id]); }} aria-label={quote.code ? `Quitar referencia ${quote.code.path}` : quote.zone ? `Quitar zona de ${quote.zone.label}` : quote.artifact ? `Quitar cita de ${quote.artifact.title}` : `Quitar cita ${quoteLabel(quote.text)}`}
            className="grid size-6 shrink-0 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
            <X weight="regular" className="size-4" />
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="relative mx-auto w-full max-w-[55.2rem] px-3 pb-4 pt-2 sm:px-6">
      <PdfUploadBanner threadId={t.id} />
      {mobile ? (
        <MobileComposer form={formProps} active={dictation.active || !!text} left={chatMode ? attach.attachButton : undefined} top={<>
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : asking && <QuestionPanel flow={flow} busy={reply.isPending || uploading} error={reply.error} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {quoteTray}
        {attach.tray}
        </>} field={<>

          {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} />}
          {/* Tokens show as objects: this layer paints the text under a see-through textarea, glyph for glyph, so the caret stays aligned. */}
          {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[0.9375rem] leading-6 ${mobile ? "px-1 py-1.5" : "px-4 pb-1 pt-3.5"}`}>
            {paintTokens(text, tokens, ranges)}{"\u200b"}
          </div>}
          <textarea ref={area} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} onClick={(e) => { if (!dictation.active && !suggest.editModel(e)) suggest.track(); }} aria-label="Mensaje"
            onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
            placeholder={dictation.active ? "" : asking ? (flow.q?.options?.length ? "Escribe otra respuesta…" : "Escribe tu respuesta…") : t.status === "waiting" ? "Escribe tu respuesta…" : "Escribe al hilo…"}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (dictation.active) {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                }
                return;
              }
              if (suggest.onKeyDown(e) || deleteToken(e)) return;
              if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 640px)").matches) {
                e.preventDefault();
                if (!e.repeat) submit(e.ctrlKey || e.metaKey);
              }
            }}
            className={showingDictation ? "sr-only" : `${composerArea} ${mobile ? "!px-1 !py-1.5 !text-base" : ""} ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`} />
                </>} actions={<>
            <ModelPicker compact={mobile} models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
          {!mobile && !!header && activePdf && <PdfComposerActions activePdf={activePdf} />}
          {!!header && activeBoard && <WhiteboardComposerActions board={activeBoard} />}
          {!mobile && features.tasks && <button type="button" onClick={() => planning.mutate()} disabled={!canPlan} title={planQueued ? "Planificación en cola" : `Planificar esta conversación (${formatChord(getShortcut("plan"))})`} aria-label="Planificar esta conversación" className={iconButton}>
            <ClipboardText weight="regular" className="size-4" />
          </button>}
          <DictationMic round={mobile} dictation={dictation} disabled={send.isPending} />
          {busy && !asking && !hasDraft && !files.length && !dictation.active ? (
            <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
              className={mobile ? mobileSendButton : iconButton}>
              <Stop weight="fill" className="size-3.5" />
            </button>
          ) : (
            <button type="submit" disabled={asking ? reply.isPending || uploading || (dictating && !dictation.active) || dictation.phase === "finishing" : !canSend} title={asking ? "Responder (Enter)" : busy ? "Encolar (Enter) · Mandar ya (Ctrl+Enter)" : "Enviar (Enter)"} aria-label={asking ? "Responder" : "Enviar"}
              className={mobile ? mobileSendButton : iconButton}>
              {send.isPending || reply.isPending ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : busy && !asking ? <ListBullets weight="regular" className="block size-4" /> : <ArrowUp weight="regular" className="block size-4" />}
            </button>
          )}
        </>} below={errors}
          extras={(close) => <>
            {attach.attachButton}
            {features.tasks && <button type="button" onClick={() => { close(); planning.mutate(); }} disabled={!canPlan}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-slate-200 px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-border dark:text-text-secondary dark:hover:bg-raised">
              <ClipboardText className="size-4" />{planQueued ? "Planificación en cola" : "Planificar"}
            </button>}
          </>} />
      ) : chatMode ? (
      <form {...formProps} className={`${composerFrame} !rounded-[28px]`}>
        {header}
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : asking && <QuestionPanel flow={flow} busy={reply.isPending || uploading} error={reply.error} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {quoteTray}
        {attach.tray}
        <div className="flex items-end gap-1.5 px-2.5 py-2">
          {attach.attachButton}
          <div className="relative min-w-0 flex-1">
            {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} className="!px-1.5 !py-1.5" />}
            {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-1.5 py-1.5 text-[0.9375rem] leading-6">
              {paintTokens(text, tokens, ranges)}{"\u200b"}
            </div>}
            <textarea ref={area} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} onClick={(e) => { if (!dictation.active && !suggest.editModel(e)) suggest.track(); }} aria-label="Mensaje"
              onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
              placeholder={dictation.active ? "" : asking ? (flow.q?.options?.length ? "Escribe otra respuesta…" : "Escribe tu respuesta…") : t.status === "waiting" ? "Escribe tu respuesta…" : "Escribe un mensaje…"}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (dictation.active) {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                  }
                  return;
                }
                if (suggest.onKeyDown(e) || deleteToken(e)) return;
                if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 640px)").matches) {
                  e.preventDefault();
                  if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                }
              }}
              className={showingDictation ? "sr-only" : `${composerArea} !px-1.5 !py-1.5 ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!!header && activePdf && <PdfComposerActions activePdf={activePdf} />}
            {!!header && activeBoard && <WhiteboardComposerActions board={activeBoard} />}
            <ModelPicker iconOnly align="right" models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
            <DictationMic round dictation={dictation} disabled={send.isPending} />
            {busy && !asking && !hasDraft && !files.length && !dictation.active ? (
              <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
                className={mobileSendButton}>
                <Stop weight="fill" className="size-3.5" />
              </button>
            ) : (
              <button type="submit" disabled={asking ? reply.isPending || uploading || (dictating && !dictation.active) || dictation.phase === "finishing" : !canSend} title={asking ? "Responder (Enter)" : busy ? "Encolar (Enter) · Mandar ya (Ctrl+Enter)" : "Enviar (Enter)"} aria-label={asking ? "Responder" : "Enviar"}
                className={mobileSendButton}>
                {send.isPending || reply.isPending ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : busy && !asking ? <ListBullets weight="regular" className="block size-4" /> : <ArrowUp weight="bold" className="block size-4" />}
              </button>
            )}
          </div>
        </div>
        {errors}
      </form>
      ) : (
      <form {...formProps} className={composerFrame}>
        {header}
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : asking && <QuestionPanel flow={flow} busy={reply.isPending || uploading} error={reply.error} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {quoteTray}
        {attach.tray}
        <div className="relative">

          {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} />}
          {/* Tokens show as objects: this layer paints the text under a see-through textarea, glyph for glyph, so the caret stays aligned. */}
          {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[0.9375rem] leading-6 ${mobile ? "px-1 py-1.5" : "px-4 pb-1 pt-3.5"}`}>
            {paintTokens(text, tokens, ranges)}{"\u200b"}
          </div>}
          <textarea ref={area} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} onClick={(e) => { if (!dictation.active && !suggest.editModel(e)) suggest.track(); }} aria-label="Mensaje"
            onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
            placeholder={dictation.active ? "" : asking ? (flow.q?.options?.length ? "Escribe otra respuesta…" : "Escribe tu respuesta…") : t.status === "waiting" ? "Escribe tu respuesta…" : "Escribe al hilo…"}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (dictation.active) {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                }
                return;
              }
              if (suggest.onKeyDown(e) || deleteToken(e)) return;
              if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 640px)").matches) {
                e.preventDefault();
                if (!e.repeat) submit(e.ctrlKey || e.metaKey);
              }
            }}
            className={showingDictation ? "sr-only" : `${composerArea} ${mobile ? "!px-1 !py-1.5 !text-base" : ""} ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`} />
                </div>
        <div className="flex items-center gap-0.5 px-2 pb-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
            {attach.attachButton}
            <ModelPicker compact={mobile} models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
          </div>
          {!mobile && !!header && activePdf && <PdfComposerActions activePdf={activePdf} />}
          {!!header && activeBoard && <WhiteboardComposerActions board={activeBoard} />}
          {!mobile && features.tasks && <button type="button" onClick={() => planning.mutate()} disabled={!canPlan} title={planQueued ? "Planificación en cola" : `Planificar esta conversación (${formatChord(getShortcut("plan"))})`} aria-label="Planificar esta conversación" className={iconButton}>
            <ClipboardText weight="regular" className="size-4" />
          </button>}
          <DictationMic round={mobile} dictation={dictation} disabled={send.isPending} />
          {busy && !asking && !hasDraft && !files.length && !dictation.active ? (
            <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
              className={mobile ? mobileSendButton : iconButton}>
              <Stop weight="fill" className="size-3.5" />
            </button>
          ) : (
            <button type="submit" disabled={asking ? reply.isPending || uploading || (dictating && !dictation.active) || dictation.phase === "finishing" : !canSend} title={asking ? "Responder (Enter)" : busy ? "Encolar (Enter) · Mandar ya (Ctrl+Enter)" : "Enviar (Enter)"} aria-label={asking ? "Responder" : "Enviar"}
              className={mobile ? mobileSendButton : iconButton}>
              {send.isPending || reply.isPending ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : busy && !asking ? <ListBullets weight="regular" className="block size-4" /> : <ArrowUp weight="regular" className="block size-4" />}
            </button>
          )}
        </div>
        {errors}
      </form>
      )}
    </div>
  );
}

// A thread stream replaces t with every agent token, including t.messages,
// which this box only reads for Dory's own pending question. Comparing the
// fields it actually uses keeps the composer from rerendering on each token.
const sameThreadView = (a: ThreadView, b: ThreadView) =>
  a === b ||
  (a.id === b.id &&
    a.node_id === b.node_id &&
    a.project_id === b.project_id &&
    a.local === b.local &&
    a.running === b.running &&
    a.status === b.status &&
    a.mode === b.mode &&
    a.queue === b.queue &&
    a.requests === b.requests &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.reported_settings === b.reported_settings);

export const Composer = memo(ComposerBase, (prev, next) =>
  sameThreadView(prev.t, next.t) &&
  prev.onSent === next.onSent &&
  prev.area === next.area &&
  prev.quotes === next.quotes &&
  prev.onRemoveQuotes === next.onRemoveQuotes &&
  prev.header === next.header,
);
