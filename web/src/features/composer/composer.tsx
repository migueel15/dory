import { linkArtifacts } from "../artifacts/link-artifacts";
import type { TargetBox } from "../artifacts/artifact-target";
import { formatArtifactRef } from "../chat/message-quotes";
import { ArrowUp,At,Check,ClipboardText,FileText,Lightning,ListBullets,Quotes,Stop,X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { api,usable,type Artifact,type ThreadView } from "../../api/client";
import { clientSnapshot } from "../../api/client-capture";
import { useMobile } from "../../lib/use-mobile";
import { ComposerMenuItem,ComposerMenuSection } from "./composer-menu";
import { ArtifactComposer,artifactPlaceholder,type ArtifactAnswer } from "../artifacts/artifact-composer";
import { MobileComposer,mobileSendButton } from "./mobile-composer";
import { autosizeTextarea,composerArea,composerFrame,compactArea } from "./composer-styles";
export { composerArea,composerFrame };
import { useNodeProviders } from "../../api/queries/hooks";
import { useThreadArtifacts } from "../../api/queries/artifacts";
import { qk } from "../../api/queries/keys";
import { useThreadSides } from "../../api/queries/threads";
import { runSideCommand,sideCommand } from "../../lib/side-chats";
import { useAnswerSecret,useInterruptThread,useSendMessage,useSendText,useThreadAction,useThreadSettings } from "../../api/queries/threads";
import { useCommand,useShortcuts } from "../../components/shortcuts";
import { FileIcon } from "../../components/file-icon";
import { ErrorText,iconButton,uuid } from "../../components/ui";
import { modelId as concreteModelId,explicitModels,findModel,modelEffort,rememberModel } from "../../effort";
import { autoMessage } from "../../lib/auto-message";
import { ZoneCommentBox, startOf } from "../../components/zone-comment";
import { addDraftQuote, editDraftQuote } from "../../lib/draft-quotes";
import { events,useEmitter } from "../../lib/store";
import { clearSentMessage,getThreadDraft,onThreadDraftCleared,saveThreadDraft } from "../../lib/thread-drafts";
import { modeFeatures,threadMode } from "../../thread-mode";
import { QuestionPanel } from "../chat/question-card";
import { isBlocking,sameAsyncQuestions } from "../chat/question-stack";
import { cleanQuotePreview, type DraftQuote } from "../chat/quote-selection";
import { SecretPanel } from "../chat/secret-card";
import { useProjectRefs } from "../github/project-refs";
import { revokePreview,useComposerFiles } from "./composer-files";
import { useQuestionStack,type Box,type QuestionStack } from "./use-question-stack";
import { PdfComposerActions, PdfUploadBanner, type ActivePdfContext } from "../artifacts/pdf-page-chip";
import { formatPdfPageContext } from "../artifacts/pdf-utils";
import { useOpenPdfAttachment } from "../artifacts/use-open-pdf";
import { formatDraftQuote,paintTokens,quoteLabel,threadLabel,threadText } from "./composer-tokens";
import { caretOffsetAtPoint } from "./caret-at-point";
import { DictationRecovery } from "./dictation-recovery";
import { splitMessage } from "./dictation-records";
import { formatChord } from "./dictation-shortcut";
import { threadTarget } from "./dictation-store";
import { DictationMic,DictationPreview } from "./dictation-ui";
import { ProviderIcon } from "./launch-picker";
import { useDictationInProgress,useLocalDictation,type DictationOptions } from "./local-dictation";
import { ModelPicker,ModelProvider } from "./model-picker";
import { useCodeTip } from "./queue";
import { usePromptSuggestion } from "./prompt-suggestion";
import { threadSource,useSuggest } from "./suggest";
import { mentionedArtifacts,outgoing,tokenKey,tokenRanges,type Token,type Tokens } from "./token-text";
import { useTokenCaret } from "./use-token-caret";

// The composer of a thread, kept from Dory v1: attachments, @ mentions of
// files, model, effort and permissions, and send, queue or stop.


function ComposerBase({ t, onSent, area, quotes, onRemoveQuotes, artifact }: {
  t: ThreadView;
  onSent: () => void;
  area: React.RefObject<HTMLTextAreaElement | null>;
  quotes: DraftQuote[];
  onRemoveQuotes: (ids: string[]) => void;
  // Over an artifact, the message is always about the artifact, with the page of a PDF.
  artifact?: { ref: Artifact; pdf: ActivePdfContext | null; response: React.ReactNode; answer?: ArtifactAnswer; target: (box: TargetBox) => React.ReactNode };
}) {
  const qc = useQueryClient();
  const getShortcut = useShortcuts();
  const key = qk.thread(t.id);
  const providers = useNodeProviders(t.node_id);
  const [text, setText] = useState(() => getThreadDraft(t.id)?.text ?? "");
  const mobile = useMobile();
  const line = mobile || !!artifact;
  const LineComposer = artifact ? ArtifactComposer : MobileComposer;
  const [editingQuote, setEditingQuote] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const stackRef = useRef<QuestionStack | null>(null);
  useEmitter(events.fillComposer, (d) => {
    if (d.threadId !== t.id) return;
    const stack = stackRef.current!;
    stack.setMessage({ ...stack.message(), text: d.text });
    stack.showMessage();
    area.current?.focus();
  });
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
  const outboundRef = useRef<DictationOptions["outbound"]>(undefined);
  const deliveredRef = useRef<DictationOptions["onSent"]>(undefined);
  const dictation = useLocalDictation(text, setText, area, {
    panelShortcut: true, onEnter: (steer) => latestSubmit.current(steer),
    target: threadTarget(t.id),
    // An answer to a question is not the message of the thread.
    place: () => (!stackRef.current!.showsMessage() ? undefined : { title: t.title, quotes: quotes.map((quote) => quote.id) }),
    // While the box holds an answer, the message waits aside.
    aside: () => {
      const stack = stackRef.current!;
      return stack.showsMessage() ? undefined : { text: stack.message().text, setText: (value) => stack.setMessage({ ...stack.message(), text: value }) };
    },
    outbound: (id, draft, steer) => outboundRef.current?.(id, draft, steer),
    onSent: (record) => deliveredRef.current?.(record),
  });
  const showingDictation = !!dictation.preview;
  const dictating = useDictationInProgress();
  const features = modeFeatures(threadMode(t));
  const chatMode = !features.workspace;
  const threadArtifacts = useThreadArtifacts(t.id).data;
  const activePdf = artifact?.pdf;
  const openPdf = useOpenPdfAttachment(t.id);
  // Each file uploads as soon as it is added; the message carries the results.
  // While a question is on the box, its files are the answer's.
  const attach = useComposerFiles((file) => api.upload(t.id, file), {
    initial: getThreadDraft(t.id)?.files,
    previewUrl: (a) => api.attachmentUrl(t.id, a.id),
    round: chatMode,
    openPdf,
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
  // The live text of a dictation is not part of the draft: it is added when it ends.
  const draftText = text;
  const draftRef = useRef({ text: draftText, tokens, files: uploadedFiles });
  const dirtyRef = useRef(false);
  const mountedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const clearMessage = useRef(() => {
    stackRef.current?.message().files.forEach((f) => revokePreview(f.preview));
    stackRef.current?.setMessage({ text: "", tokens: {}, files: [] });
  });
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
      stackRef.current?.discard();
      clearMessage.current();
    });
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      offClear();
      flushDraft();
    };
  }, [t.id]);
  const addToken = (insert: string, tk: Token) => {
    const k = tokenKey(tokens, insert, tk);
    setTokens((ts) => ({ ...ts, [k]: tk }));
    return k;
  };
  const insertThreadRef = useRef<(id: string, title: string, clientX?: number, clientY?: number) => void>(() => {});
  insertThreadRef.current = (id: string, title: string, clientX?: number, clientY?: number) => {
    const label = threadLabel(title);
    const send = `@${threadText(title, id)}`;
    const k = addToken(send, { kind: "thread", value: id, label, send });
    const el = area.current;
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
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  };
  const dragOverRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  dragOverRef.current = (clientX: number, clientY: number) => {
    const el = area.current;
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
  const ranges = useMemo(() => (Object.keys(tokens).length ? tokenRanges(text, tokens) : []), [text, tokens]);
  // The harness receives full file paths and each quote with its own reply.
  const payload = (draft: string) => {
    const outgoingText = outgoing(draft, tokens).trim();
    const quoted = quotes.map(formatDraftQuote);
    const about = !artifact || quoted.some((quote) => quote.includes(`(id: ${artifact.ref.id}`)) ? ""
      : activePdf ? formatPdfPageContext(activePdf) : formatArtifactRef(artifact.ref);
    // A command only works at the start, and those of the session take nothing else.
    const command = !quoted.length && outgoingText.startsWith("/");
    const parts = !command ? [about, ...quoted, outgoingText] : /^\/(clear|compact)\b/.test(outgoingText) ? [outgoingText] : [outgoingText, about];
    return parts.filter(Boolean).join("\n\n");
  };
  // Cheap emptiness check for the send controls: payload() rebuilds the full
  // message and is only computed when actually sending.
  const hasDraft = text.trim().length > 0 || quotes.length > 0;
  const paint = useRef<HTMLDivElement>(null);
  const { snapSelection, deleteToken } = useTokenCaret(area, text, ranges, setText);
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
    id: p.id, name: p.name, disabled: false,
  })), [availableProviders]);
  const pendingModelLabel = useMemo(() => {
    const ps = t.pending_settings;
    if (!t.running || !ps?.provider) return null;
    const prov = availableProviders.find((p) => p.id === ps.provider);
    const mod = ps.model ? findModel(prov?.models ?? [], ps.model) : undefined;
    const name = mod?.name ?? ps.model ?? prov?.name ?? ps.provider;
    return ps.effort ? `${name} (${ps.effort})` : name;
  }, [t.running, t.pending_settings, availableProviders]);
  // The box is cleared as soon as the message is sent, keeping a snapshot to
  // give the draft back if sending fails. Text typed meanwhile is preserved.
  const sentDraft = useRef<{ text: string; tokens: Tokens } | null>(null);
  const onMessageSent = (quoteIds: string[]) => {
    sentDraft.current = null;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    dirtyRef.current = false;
    clearSentMessage(t.id);
    clearMessage.current();
    onRemoveQuotes(quoteIds);
    onSent();
    qc.invalidateQueries({ queryKey: key });
  };
  // What the message refers to stays with the thread.
  const linkReferences = (ids: string[]) => {
    const missing = ids.filter((id) => !threadArtifacts?.some((a) => a.id === id));
    if (missing.length) void linkArtifacts(t.id, missing).then(() => qc.invalidateQueries({ queryKey: qk.artifacts() }));
  };
  const references = (draft: string) => [...(artifact ? [artifact.ref.id] : []), ...mentionedArtifacts(draft, tokens)];
  const send = useSendMessage<{ message: string; fileIds: string[]; quoteIds: string[]; artifacts: string[]; steer?: boolean }>(t.id, {
    onSuccess: (_, { quoteIds, artifacts }) => { linkReferences(artifacts); onMessageSent(quoteIds); },
    onError: () => {
      const snapshot = sentDraft.current;
      sentDraft.current = null;
      if (!snapshot) return;
      const stack = stackRef.current!;
      const current = stack.message();
      stack.setMessage({ ...current, text: current.text || snapshot.text, tokens: Object.keys(current.tokens).length ? current.tokens : snapshot.tokens });
    },
  });
  const planning = useSendText(t.id, autoMessage("plan", { thread: t.id },
    "Planifica lo conversado sin implementar código. Usa ensure_thread_task para reutilizar la tarea vinculada o crearla y vincularla; después lee el plan con plan_read y crea o modifica el documento con plan_write o plan_edit. Haz las preguntas necesarias y usa el contexto de este hilo y su entorno. Solo el usuario acepta el plan.",
    "Planifica lo que hemos hablado en este hilo."), {
    onSuccess: () => { onSent(); return qc.invalidateQueries({ queryKey: key }); },
  }, "plan");
  const stop = useInterruptThread(t.id);
  const secret = t.requests?.find((r) => r.kind === "secret" && r.secret);
  const answerSecret = useAnswerSecret(t.id, secret?.id, {
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  // The pending questions sit on top of the box, which writes the message or
  // the free answer of the question on screen.
  const replaceFiles = attach.replace;
  const load = useCallback((box: Box) => { setText(box.text); setTokens(box.tokens); replaceFiles(box.files); }, [replaceFiles]);
  const stack = useQuestionStack(t, {
    box: { text: draftText, tokens, files }, load,
    held: quotes.length > 0 || send.isPending || !!sentDraft.current,
    dictating: dictation.active,
    locked: uploading || dictation.active,
    hidden: !!secret,
    onAnswered: onSent,
  });
  stackRef.current = stack;
  const { answering } = stack;
  const message = stack.message();
  draftRef.current = { text: message.text, tokens: message.tokens, files: message.files.flatMap((f) => (f.done ? [f.done] : [])) };
  const archived = Boolean(t.archived_at);
  const unarchive = useThreadAction(t.id, {
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: qk.threads() });
      qc.invalidateQueries({ queryKey: qk.threads("archived") });
    },
  });
  const planQueued = t.queue.some((item) => item.text.includes(`<dory-context kind="plan" thread="${t.id}">`));
  const canPlan = !archived && features.tasks && !t.side_of && t.local && !(answering && stack.hasAnswer) && !stack.groups.some(isBlocking) && !dictating && !planning.isPending && !send.isPending && !planQueued;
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
  const sides = useThreadSides(t.id, { enabled: !t.side_of && !t.parent_id }).data;
  const [sideError, setSideError] = useState<Error | null>(null);
  const suggestSource = useMemo(() => threadSource(t.id, t.provider), [t.id, t.provider]);
  const modelEffortsOf = useCallback((value: string) => {
    const option = modelOptions.find((model) => model.value === value);
    const efforts = option?.model.efforts;
    return option && efforts?.length ? { values: efforts, initial: modelEffort(option.provider, option.model) } : undefined;
  }, [modelOptions]);
  const suggest = useSuggest({
    models: modelOptions, providers: availableProviders, effortsOf: modelEffortsOf, tokens, refs: useProjectRefs(t.project_id), sides,
  }, suggestSource, text, area, setText, addToken, { project: t.project_id ?? null, linked: threadArtifacts });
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
      // With several chats on screen, keys go to the one in use; the panel's
      // never takes what was typed elsewhere.
      const scope = el.closest("[data-chat-scope]");
      const used = active?.closest("[data-chat-scope]");
      if ((used && used !== scope) || (el.closest("aside") && used !== scope)) return;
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
  const readyToSend = !archived && !uploading && !send.isPending && !settings.isPending;
  // While this box is dictating, sending finishes the dictation first and then sends it.
  const canSend = (hasDraft || files.some((file) => file.done) || dictation.active) && readyToSend && (!dictating || dictation.active) && dictation.phase !== "finishing";
  const messageFiles = () => [...files.flatMap((file) => (file.done ? [file.done.id] : [])), ...quotes.flatMap((q) => q.zone?.files ?? [])];
  const draftSideCommand = (draft: string) => sideCommand(outgoing(draft, tokens).trim());
  // The target is the one the draft had when it was sent, not after a dictation.
  const sendDraft = (draft: string, steer = false, toQuestion = answering) => {
    if (archived) return;
    if (toQuestion) { if (answering) stack.submit(draft); return; }
    // /btw and /side never reach this thread: they open a side chat, and the
    // quotes and files of this box stay where they are.
    const command = draftSideCommand(draft);
    if (command !== undefined) {
      if (t.side_of || t.parent_id) { setSideError(new Error("Un chat lateral o un subagente no puede abrir otro chat lateral.")); return; }
      setSideError(null);
      setText("");
      setTokens({});
      runSideCommand(t.id, command)
        .then(() => qc.invalidateQueries({ queryKey: qk.threads() }))
        .catch((error: Error) => { setSideError(error); setText((current) => current || text); setTokens(tokens); });
      return;
    }
    const message = payload(draft);
    const fileIds = messageFiles();
    if (readyToSend && (message || fileIds.length)) {
      sentDraft.current = { text, tokens };
      setText("");
      setTokens({});
      send.mutate({ message, fileIds, quoteIds: quotes.map(({ id }) => id), artifacts: references(draft), steer });
    }
  };
  const latestSendDraft = useRef(sendDraft);
  useLayoutEffect(() => { latestSendDraft.current = sendDraft; });
  // What sends a dictated message without this page: the same request, with a
  // gap for the speech.
  outboundRef.current = (id, draft, steer) => {
    if (!stack.showsMessage() || !readyToSend || draftSideCommand(draft.source) !== undefined) return undefined;
    return {
      ...splitMessage(draft, payload), path: `/api/threads/${encodeURIComponent(t.id)}/messages`, url: `/threads/${t.id}`,
      body: { capture_client: clientSnapshot(), files: messageFiles(), steer, message_id: id },
    };
  };
  deliveredRef.current = (record) => {
    // Sent late, when the box already holds something else: leave it alone.
    if (record.draft?.source === stack.message().text) {
      linkReferences(references(record.draft.source));
      onMessageSent(record.draft.quotes ?? []);
    } else qc.invalidateQueries({ queryKey: key });
  };
  // submit is the one way out of the box: dictating, it finishes the dictation
  // first and then sends what it left, queued or steering alike.
  const submit = (steer = false) => {
    if (archived) return;
    if (dictation.active) {
      const toQuestion = !stack.showsMessage();
      dictation.finishAndSubmit((draft) => latestSendDraft.current(draft, steer, toQuestion), steer);
      return;
    }
    if (answering) { stack.submit(text); return; }
    if (canSend) sendDraft(text, steer);
  };
  const latestSubmit = useRef(submit);
  useLayoutEffect(() => { latestSubmit.current = submit; });
  if (!t.local) return null;
  // A turn waiting for the user is still a turn: what is sent meanwhile queues.
  const busy = t.running || t.status === "waiting";
  const promptSuggestion = usePromptSuggestion(t.id, busy);
  const activeSuggestion = !answering && !dictation.active && !text ? promptSuggestion.suggestion : null;
  // What the box says and offers for its target, the same in every layout.
  const boxEmpty = !dictation.active && !files.length && (answering ? !stack.hasAnswer : !hasDraft);
  const submitDisabled = answering
    ? boxEmpty || stack.sending || uploading || (dictating && !dictation.active) || dictation.phase === "finishing"
    : !canSend;
  const asked = stack.groups.length > 0 && !secret;
  const submitLabel = answering ? (stack.last ? "Responder" : "Siguiente") : "Enviar";
  const submitTitle = answering ? `${submitLabel} (Enter)` : busy ? "Encolar (Enter) · Mandar ya (Ctrl+Enter)" : "Enviar (Enter)";
  const boxLabel = answering ? "Tu respuesta" : "Mensaje";
  const placeholderFor = (fallback: string) => {
    if (dictation.active) return "";
    if (answering) return stack.q?.options?.length ? "Escribe otra respuesta…" : "Tu respuesta…";
    if (activeSuggestion && (line || !chatMode)) return `${activeSuggestion} (Tab)`;
    return asked ? (busy ? "Mensaje al chat, irá a la cola…" : "Mensaje al chat…") : fallback;
  };
  const targetBox: TargetBox = {
    locked: answering || dictation.active || send.isPending || files.length > 0 || quotes.length > 0,
    take: () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      dirtyRef.current = false;
      saveThreadDraft(t.id, { text: "", tokens: {} });
      return { text, tokens };
    },
  };
  // Tapping an option on a phone must not open its keyboard.
  const focusAnswer = () => { if (!mobile) focusArea(); };
  const formProps = {
    ref: formRef,
    "data-composer-drop": true,
    "data-quote-ui": true, "data-dictation-panel": true,
    onSubmit: (e: React.FormEvent) => { e.preventDefault(); submit(); },
    ...attach.formProps,
  };
  const errors = Boolean(sideError || send.error || planning.error || settings.error || stop.error || dictation.error || unarchive.error) && <div className="px-4 pb-2"><ErrorText error={sideError ?? send.error ?? planning.error ?? settings.error ?? stop.error ?? dictation.error ?? unarchive.error} /></div>;
  const recovery = <DictationRecovery dictation={dictation} />;
  const archivedBanner = archived && (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning-subtle px-3.5 py-2 text-sm text-warning-text">
      <span>Este hilo está archivado. Restáuralo para volver a enviar; tu borrador se conservará.</span>
      <button type="button" onClick={() => unarchive.mutate({ action: "unarchive" })} disabled={unarchive.isPending}
        className="inline-flex h-7 shrink-0 items-center rounded-lg bg-warning-text px-3 text-xs font-medium text-white hover:bg-warning-text/90 disabled:opacity-50 dark:text-canvas">
        {unarchive.isPending ? "Restaurando…" : "Restaurar hilo"}
      </button>
    </div>
  );
  const editedQuote = quotes.find((q) => q.id === editingQuote?.id);
  const quoteTray = quotes.length > 0 && (
    <ul ref={quoteList} aria-label="Citas del mensaje"
      // Over an artifact the phone keeps the page in view: the comments are marked on it.
      className={`mx-2 mt-2 max-h-44 space-y-1.5 overflow-y-auto overscroll-contain px-1 py-1 ${artifact ? "max-sm:max-h-30" : ""}`}>
      {quotes.map((quote) => (
        <li key={quote.id} title={quote.code ? undefined : quote.reply ? `${quote.text}\n\n${quote.reply}` : quote.text}
          className="flex min-w-0 items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-sm dark:bg-raised">
          <button type="button" disabled={!!quote.side} aria-label={quote.side ? undefined : `Editar comentario: ${quote.reply || quoteLabel(quote.text)}`}
            onClick={(e) => { codeTip.close(); setEditingQuote({ id: quote.id, anchor: startOf(e.currentTarget) }); }}
            onPointerEnter={quote.code ? (e) => codeTip.show(e.currentTarget, quote) : undefined}
            onPointerLeave={quote.code ? codeTip.hide : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 text-left enabled:cursor-pointer max-sm:min-h-8">
            {quote.code ? <>
              <FileIcon path={quote.code.path} />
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
              <Icon icon={FileText} aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
              <span className="max-w-[40%] shrink-0 truncate text-xs font-medium text-slate-600 dark:text-text-secondary" title={quote.artifact.title}>{quote.artifact.title}</span>
              <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted">{quote.reply || quote.text}</span>
            </> : <>
              <Icon icon={Quotes} aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
              {quote.origin && <span className="max-w-[45%] shrink-0 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-raised dark:text-text-secondary" title={quote.origin}>{quote.origin}</span>}
              <span className="min-w-0 flex-1 truncate text-slate-600 dark:text-text-secondary">{quote.reply || cleanQuotePreview(quote.text) || quote.text}</span>
            </>}
          </button>
          <button type="button" onPointerEnter={quote.code ? codeTip.close : undefined} onClick={() => { codeTip.close(); onRemoveQuotes([quote.id]); }} aria-label={quote.code ? `Quitar referencia ${quote.code.path}` : quote.zone ? `Quitar zona de ${quote.zone.label}` : quote.artifact ? `Quitar cita de ${quote.artifact.title}` : `Quitar cita ${quoteLabel(quote.text)}`}
            className="grid size-6 shrink-0 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
            <Icon icon={X} className="size-4" />
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className={`relative mx-auto w-full max-sm:flex max-sm:min-h-0 max-sm:flex-col ${artifact ? "" : "max-w-[55.2rem] px-2 pb-1 pt-2 sm:px-6 sm:pb-4"}`}>
      <PdfUploadBanner threadId={t.id} />
      {archivedBanner}
      {editedQuote && editingQuote && (
        <ZoneCommentBox key={editedQuote.id} anchor={editingQuote.anchor} contextLine={editedQuote.zone?.label ?? quoteLabel(editedQuote.text, 80)} onCancel={() => setEditingQuote(null)}
          edit={{ comment: editedQuote.reply, onSave: (reply) => { editDraftQuote(t.id, editedQuote.id, reply); setEditingQuote(null); }, onRemove: () => onRemoveQuotes([editedQuote.id]) }} />
      )}
      {line ? (
        <LineComposer form={formProps} response={artifact?.response} answer={artifact?.answer} target={artifact?.target(targetBox)} active={dictation.active || !!text} top={<>
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : <QuestionPanel stack={stack} quoted={quotes.length > 0} onWrite={focusArea} onChoose={focusAnswer} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {!answering && quoteTray}
        {attach.tray}
        {pendingModelLabel && (
          <div className="flex items-center px-3 pt-2">
            <span title={`Al terminar el turno cambiará a ${pendingModelLabel}`} className="inline-flex max-w-full items-center truncate rounded-full bg-warning-subtle px-2 py-0.5 text-[11px] font-medium text-warning-text">
              → {pendingModelLabel}
            </span>
          </div>
        )}
        </>} field={<>

          {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} className={compactArea} />}
          {/* Tokens show as objects: this layer paints the text under a see-through textarea, glyph for glyph, so the caret stays aligned. */}
          {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[1rem] leading-6 ${compactArea}`}>
            {paintTokens(text, tokens, ranges)}{"\u200b"}
          </div>}
          <textarea ref={area} spellCheck={false} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} {...suggest.hover} onClick={(e) => { if (!dictation.active && !suggest.openToken(e)) suggest.track(); }} aria-label={boxLabel}
            onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
            placeholder={placeholderFor(artifact ? artifactPlaceholder : "Escribe al hilo…")}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (dictation.active) {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                }
                return;
              }
              if (activeSuggestion && e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                setText(activeSuggestion);
                promptSuggestion.dismiss();
                return;
              }
              if (activeSuggestion && e.key === "Escape") {
                e.preventDefault();
                promptSuggestion.dismiss();
                return;
              }
              if (suggest.onKeyDown(e) || deleteToken(e)) return;
              if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 640px)").matches) {
                e.preventDefault();
                if (!e.repeat) submit(e.ctrlKey || e.metaKey);
              }
            }}
            className={showingDictation ? "sr-only" : `${composerArea} ${compactArea} ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`} />
        </>} model={
            <ModelPicker compact={mobile} iconOnly={!mobile} at="top-left" models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
        } actions={<>
          <DictationMic round="phone" dictation={dictation} disabled={send.isPending} />
          {busy && boxEmpty ? (
            <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
              className={mobileSendButton}>
              <Icon icon={Stop} weight="fill" className="size-3.5" />
            </button>
          ) : (
            <button type="submit" disabled={submitDisabled} title={submitTitle} aria-label={submitLabel}
              className={mobileSendButton}>
              {send.isPending || (answering && stack.sending) ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : answering ? <Icon icon={Check} className="block size-4" /> : busy ? <Icon icon={ListBullets} className="block size-4" /> : <Icon icon={ArrowUp} className="block size-4" />}
            </button>
          )}
        </>} below={<>{recovery}{errors}</>}
          menu={(close) => <>
            <ComposerMenuSection>{attach.attachItems(close)}</ComposerMenuSection>
            {activePdf && <PdfComposerActions pdf={activePdf} close={close} />}
            <ComposerMenuSection>
              <ComposerMenuItem icon={Lightning} label="Skills" disabled={dictation.active || answering} onClick={() => { close(); suggest.start("$"); }} />
              <ComposerMenuItem icon={At} label="Referencias" disabled={dictation.active || answering} onClick={() => { close(); suggest.start("@"); }} />
              {!chatMode && features.tasks && <ComposerMenuItem icon={ClipboardText} label={planQueued ? "Plan en cola" : "Planificar"} disabled={!canPlan} onClick={() => { close(); planning.mutate(); }} />}
            </ComposerMenuSection>
          </>} />
      ) : chatMode ? (
      <form {...formProps} className={`${composerFrame} !rounded-[28px]`}>
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : <QuestionPanel stack={stack} quoted={quotes.length > 0} onWrite={focusArea} onChoose={focusAnswer} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {!answering && quoteTray}
        {attach.tray}
        <div className="flex items-end gap-1.5 px-2.5 py-2">
          {attach.attachButton}
          <div className="relative min-w-0 flex-1">
            {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} className="!px-1.5 !py-1.5" />}
            {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-1.5 py-1.5 text-[1rem] leading-6">
              {paintTokens(text, tokens, ranges)}{"\u200b"}
            </div>}
            <textarea ref={area} spellCheck={false} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} {...suggest.hover} onClick={(e) => { if (!dictation.active && !suggest.openToken(e)) suggest.track(); }} aria-label={boxLabel}
              onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
              placeholder={placeholderFor("Escribe un mensaje…")}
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
            <ModelPicker iconOnly at="top-left" models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
            <DictationMic round dictation={dictation} disabled={send.isPending} />
            {busy && boxEmpty ? (
              <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
                className={mobileSendButton}>
                <Icon icon={Stop} weight="fill" className="size-3.5" />
              </button>
            ) : (
              <button type="submit" disabled={submitDisabled} title={submitTitle} aria-label={submitLabel}
                className={mobileSendButton}>
                {send.isPending || (answering && stack.sending) ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : answering ? <Icon icon={Check} className="block size-4" /> : busy ? <Icon icon={ListBullets} className="block size-4" /> : <Icon icon={ArrowUp} className="block size-4" />}
              </button>
            )}
          </div>
        </div>
        {recovery}
        {errors}
      </form>
      ) : (
      <form {...formProps} className={composerFrame}>
        {secret ? <SecretPanel key={secret.id} request={secret} busy={answerSecret.isPending} error={answerSecret.error}
          onSend={(values) => answerSecret.mutate({ values })} onDecline={() => answerSecret.mutate({ decline: true })} />
          : <QuestionPanel stack={stack} quoted={quotes.length > 0} onWrite={focusArea} onChoose={focusAnswer} />}
        {!dictation.active && suggest.menu}
        {codeTip.card}
        {!answering && quoteTray}
        {attach.tray}
        <div className="relative">

          {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} format={(part) => paintTokens(part, tokens)} />}
          {/* Tokens show as objects: this layer paints the text under a see-through textarea, glyph for glyph, so the caret stays aligned. */}
          {!showingDictation && ranges.length > 0 && <div ref={paint} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[1rem] leading-6 px-4 pb-1 pt-3.5`}>
            {paintTokens(text, tokens, ranges)}{"\u200b"}
          </div>}
          <textarea ref={area} spellCheck={false} data-dictation-disabled={send.isPending || undefined} rows={1} value={dictation.value} readOnly={dictation.active} onChange={(e) => setText(e.target.value)} onSelect={() => { if (!dictation.active) { snapSelection(); suggest.track(); } }} {...suggest.hover} onClick={(e) => { if (!dictation.active && !suggest.openToken(e)) suggest.track(); }} aria-label={boxLabel}
            onScroll={(e) => { if (paint.current) paint.current.scrollTop = e.currentTarget.scrollTop; }}
            placeholder={placeholderFor("Escribe al hilo…")}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (dictation.active) {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!e.repeat) submit(e.ctrlKey || e.metaKey);
                }
                return;
              }
              if (activeSuggestion && e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                setText(activeSuggestion);
                promptSuggestion.dismiss();
                return;
              }
              if (activeSuggestion && e.key === "Escape") {
                e.preventDefault();
                promptSuggestion.dismiss();
                return;
              }
              if (suggest.onKeyDown(e) || deleteToken(e)) return;
              if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 640px)").matches) {
                e.preventDefault();
                if (!e.repeat) submit(e.ctrlKey || e.metaKey);
              }
            }}
            className={showingDictation ? "sr-only" : `${composerArea} ${ranges.length ? "text-transparent caret-slate-900 dark:caret-white" : ""}`} />
                </div>
        <div className="flex items-center gap-0.5 px-2 pb-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
            {attach.attachButton}
            <ModelPicker models={modelOptions} providers={pickerProviders} selected={selectedModelValue} effort={t.effort}
              modelId={t.reported_settings?.model ?? selectedModel} reportedEffort={t.reported_settings?.effort}
              effortsOf={modelEffortsOf}
              onSelectClose={focusArea}
              onChange={handleModelChange} />
            {pendingModelLabel && (
              <span title={`Al terminar el turno cambiará a ${pendingModelLabel}`} className="inline-flex max-w-[14rem] items-center truncate rounded-full bg-warning-subtle px-2 py-0.5 text-[11px] font-medium text-warning-text">
                → {pendingModelLabel}
              </span>
            )}
          </div>
          {features.tasks && <button type="button" onClick={() => planning.mutate()} disabled={!canPlan} title={planQueued ? "Planificación en cola" : `Planificar esta conversación (${formatChord(getShortcut("plan"))})`} aria-label="Planificar esta conversación" className={iconButton}>
            <Icon icon={ClipboardText} className="size-4" />
          </button>}
          <DictationMic dictation={dictation} disabled={send.isPending} />
          {busy && boxEmpty ? (
            <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending} title="Parar el turno en curso" aria-label="Parar"
              className={iconButton}>
              <Icon icon={Stop} weight="fill" className="size-3.5" />
            </button>
          ) : (
            <button type="submit" disabled={submitDisabled} title={submitTitle} aria-label={submitLabel}
              className={iconButton}>
              {send.isPending || (answering && stack.sending) ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : answering ? <Icon icon={Check} className="block size-4" /> : busy ? <Icon icon={ListBullets} className="block size-4" /> : <Icon icon={ArrowUp} className="block size-4" />}
            </button>
          )}
        </div>
        {recovery}
        {errors}
      </form>
      )}
    </div>
  );
}

// A thread stream replaces t with every agent token, including t.messages,
// which this box only reads for the pending questions. Comparing the
// fields it actually uses keeps the composer from rerendering on each token.
const sameThreadView = (a: ThreadView, b: ThreadView) =>
  a === b ||
  (a.id === b.id &&
    a.node_id === b.node_id &&
    a.project_id === b.project_id &&
    a.archived_at === b.archived_at &&
    a.local === b.local &&
    a.running === b.running &&
    a.status === b.status &&
    a.mode === b.mode &&
    a.queue === b.queue &&
    a.requests === b.requests &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.reported_settings === b.reported_settings &&
    a.pending_settings === b.pending_settings &&
    a.blocked_reason === b.blocked_reason &&
    sameAsyncQuestions(a.messages, b.messages));

export const Composer = memo(ComposerBase, (prev, next) =>
  sameThreadView(prev.t, next.t) &&
  prev.onSent === next.onSent &&
  prev.area === next.area &&
  prev.quotes === next.quotes &&
  prev.onRemoveQuotes === next.onRemoveQuotes &&
  prev.artifact === next.artifact,
);
