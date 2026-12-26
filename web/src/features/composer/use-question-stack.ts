import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type ThreadView } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useAnswerQuestion } from "../../api/queries/threads";
import { getThreadDraft, onThreadDraftCleared, saveThreadDraft } from "../../lib/thread-drafts";
import { packAnswers, type AnswerProgress as Progress } from "../chat/answer-drafts";
import { askAnswerText, draftFromAnswer } from "../chat/ask";
import { arrivedGroup, boxAnswers, currentGroup, joinDrafts, opensFolded, pendingGroups, questionsKey, stepAnswer, type QuestionGroup } from "../chat/question-stack";
import { revokePreview, type DraftFile } from "./composer-files";
import { outgoing, type Tokens } from "./token-text";

// The stack of pending questions on top of the composer. The text box writes
// the answer of the one on screen, whatever its kind, unless a message was
// already being written or the user chose the chat.
// Each target keeps its own text and files, swapped when the target changes.

export type Box = { text: string; tokens: Tokens; files: DraftFile[] };
type Stack = {
  current: string;
  folded: string[] | null;
  progress: Map<string, Progress>;
  // writing holds the questions whose answer the user chose or began to write.
  writing: Set<string>;
  // chat holds the questions there were when the user chose to write to the
  // chat: it lasts until they go back to answering or another one arrives.
  chat: string[] | null;
  boxes: Map<string, Box>;
  // sent is the text of each answer sent, so that only the rest is rescued.
  sent: Map<string, string>;
};

const MESSAGE = "message";
const emptyBox: Box = { text: "", tokens: {}, files: [] };
const hasContent = (b: Box) => !!b.text.trim() || b.files.length > 0;
const boxKey = (group: string, step: number) => `${group}:${step}`;

const groupOf = (key: string) => key.slice(0, key.lastIndexOf(":"));
const draftFile = (thread: string, done: NonNullable<DraftFile["done"]>): DraftFile =>
  ({ key: done.id, name: done.name, mime: done.mime, preview: api.attachmentUrl(thread, done.id), done });

// Half-written answers outlive the composer, since changing thread unmounts
// it, and the page: the draft of the thread stores them.
const stacks = new Map<string, Stack>();
onThreadDraftCleared((thread) => stacks.delete(thread));
function stackOf(thread: string): Stack {
  let s = stacks.get(thread);
  if (!s) {
    const kept = getThreadDraft(thread)?.answers;
    stacks.set(thread, s = {
      current: kept?.current ?? "", folded: null, progress: new Map(kept?.progress), writing: new Set(kept?.writing), chat: null, sent: new Map(),
      boxes: new Map(kept?.boxes.map(([key, b]) => [key, { text: b.text, tokens: b.tokens as Tokens, files: b.files.map((f) => draftFile(thread, f)) }])),
    });
  }
  return s;
}

export type QuestionStack = ReturnType<typeof useQuestionStack>;

export function useQuestionStack(t: ThreadView, { box, load, held, dictating, locked, hidden, onAnswered }: {
  box: Box;
  load: (box: Box) => void;
  // held says the message has more than its box: quotes, or it is being sent.
  held: boolean;
  // dictating freezes the box, since the dictation ends by writing in it.
  dictating: boolean;
  // locked keeps the target: files still uploading or a dictation.
  locked: boolean;
  hidden: boolean;
  onAnswered: () => void;
}) {
  const qc = useQueryClient();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const s = stackOf(t.id);
  const answered = useRef(new Set<string>());
  const shown = useRef(MESSAGE);
  const boxRef = useRef(box);
  boxRef.current = box;

  const groups = pendingGroups(t.requests, t.messages, answered.current);
  const arrived = arrivedGroup(groups, s.chat);
  const group = hidden ? undefined : arrived ?? currentGroup(groups, s.current, s.folded);
  const folded = !!s.folded && !opensFolded(groups, s.folded);
  // A failed answer starts from what was sent, so it can be retried as it was.
  const progressOf = (g: QuestionGroup): Progress => s.progress.get(g.id) ?? { step: 0, picked: g.questions.map((q) => draftFromAnswer(q).picked) };
  const progress = group ? progressOf(group) : { step: 0, picked: [] };
  const { step } = progress;
  const q = group?.questions[step];
  const picked = progress.picked[step] ?? [];

  const boxAt = (g: QuestionGroup, i: number): Box => {
    const key = boxKey(g.id, i);
    if (key === shown.current) return boxRef.current;
    const kept = s.boxes.get(key);
    if (kept) return kept;
    const sent = draftFromAnswer(g.questions[i]);
    return { text: sent.text, tokens: {}, files: (sent.files ?? []).map((done) => draftFile(t.id, done)) };
  };
  const message = () => (shown.current === MESSAGE ? boxRef.current : s.boxes.get(MESSAGE) ?? emptyBox);

  const answers = !!group && !folded && boxAnswers({
    chat: !!s.chat && !arrived,
    started: [...s.writing].some((key) => groupOf(key) === group.id) || hasContent(boxAt(group, step))
      || (dictating && shown.current === boxKey(group.id, step)),
    held: held || hasContent(message()),
  });
  const wanted = group && answers ? boxKey(group.id, step) : MESSAGE;
  const target = dictating ? shown.current : wanted;
  const answering = target !== MESSAGE && target === wanted;

  const setBox = (key: string, next: Box) => { if (key === shown.current) load(next); else s.boxes.set(key, next); };

  useLayoutEffect(() => {
    if (group) {
      s.current = group.id;
      if (!folded) s.folded = null;
      if (arrived) s.chat = null;
    }
    let onBox = boxRef.current;
    if (shown.current !== target) {
      onBox = group && answering ? boxAt(group, step) : message();
      s.boxes.set(shown.current, boxRef.current);
      shown.current = target;
      load(onBox);
    }
    // Once begun, the answer keeps the box even if its text is erased.
    if (answering && hasContent(onBox)) s.writing.add(target);
    // After a reload the cached thread may lack questions that are still open:
    // only an answer of the node of this visit says that one is gone.
    const query = qc.getQueryState(qk.thread(t.id));
    if (!query || query.fetchStatus !== "idle" || query.dataUpdatedAt < performance.timeOrigin) return;
    const pending = new Set(groups.map((g) => g.id));
    // What was being written for a question that is gone goes to the message.
    const rescued: Box[] = [];
    for (const [key, kept] of s.boxes) {
      if (key === MESSAGE || key === shown.current || pending.has(groupOf(key))) continue;
      if (hasContent(kept) && s.sent.get(key) !== kept.text) rescued.push(kept);
      else kept.files.forEach((f) => revokePreview(f.preview));
      s.boxes.delete(key);
    }
    if (rescued.length) {
      setBox(MESSAGE, joinDrafts(shown.current === MESSAGE ? onBox : message(), ...rescued));
      redraw();
    }
    for (const key of s.sent.keys()) if (!pending.has(groupOf(key))) s.sent.delete(key);
    for (const id of s.progress.keys()) if (!pending.has(id)) s.progress.delete(id);
    for (const key of s.writing) if (!pending.has(groupOf(key))) s.writing.delete(key);
  });
  useLayoutEffect(() => () => { s.boxes.set(shown.current, boxRef.current); }, [s]);

  const stored = useRef(JSON.stringify(getThreadDraft(t.id)?.answers ?? null));
  const store = useRef(() => {});
  store.current = () => {
    const boxes = new Map(s.boxes).set(shown.current, boxRef.current);
    boxes.delete(MESSAGE);
    const answers = packAnswers(s.current, s.progress, s.writing, [...boxes].map(([key, b]): [string, { text: string; tokens: Tokens; files: NonNullable<DraftFile["done"]>[] }] =>
      [key, { text: b.text, tokens: b.tokens, files: b.files.flatMap((f) => (f.done ? [f.done] : [])) }]));
    const json = JSON.stringify(answers);
    if (json === stored.current) return;
    stored.current = json;
    saveThreadDraft(t.id, { answers });
  };
  useEffect(() => {
    const timer = window.setTimeout(() => store.current(), 300);
    return () => window.clearTimeout(timer);
  });
  useEffect(() => {
    const flush = () => store.current();
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  const reply = useAnswerQuestion(t.id, group?.kind === "message" ? undefined : group?.id, (answers) => askAnswerText(group!.questions, answers), {
    onSuccess: onAnswered,
    onError: () => s.sent.clear(),
    // A conflict or an expired question shows its real state.
    onSettled: () => qc.invalidateQueries({ queryKey: qk.thread(t.id) }),
  });

  const save = (g: QuestionGroup, next: Progress) => { s.progress.set(g.id, next); redraw(); };
  const send = (g: QuestionGroup, answers: string[][], files: string[][], cancel?: boolean) => {
    if (g.kind === "request") answered.current.add(questionsKey(g.questions));
    reply.mutate({ answers, files, cancel });
  };
  // advance stores the answer of the current question and goes to the next
  // one; the last sends them all. An asynchronous group needs every answer.
  const advance = (nextPicked: string[], nextBox: Box) => {
    if (!group || reply.isPending) return;
    const all = group.questions.map((_, i) => (i === step ? nextPicked : progress.picked[i] ?? []));
    setBox(boxKey(group.id, step), nextBox);
    if (step < group.questions.length - 1) { save(group, { step: step + 1, picked: all }); return; }
    const boxes = group.questions.map((_, i) => (i === step ? nextBox : boxAt(group, i)));
    const files = boxes.map((b) => b.files.flatMap((f) => (f.done ? [f.done.id] : [])));
    const answers = group.questions.map((x, i) => stepAnswer(x, all[i], outgoing(boxes[i].text, boxes[i].tokens), files[i].length > 0));
    const missing = group.kind === "async" ? answers.findIndex((a) => !a.length) : -1;
    save(group, { step: missing < 0 ? step : missing, picked: all });
    if (missing >= 0) return;
    boxes.forEach((b, i) => s.sent.set(boxKey(group.id, i), b.text));
    send(group, answers, files);
  };
  const current = group && boxAt(group, step);
  const leave = (g: QuestionGroup) => {
    s.chat = groups.map((x) => x.id);
    for (const key of s.writing) if (groupOf(key) === g.id) s.writing.delete(key);
  };
  const go = (to: number) => { if (group && to >= 0 && to < group.questions.length) save(group, { ...progress, step: to }); };

  return {
    groups, group, folded, answering, q, step, picked,
    total: group?.questions.length ?? 0,
    last: !!group && step === group.questions.length - 1,
    hasAnswer: !!q && !!current && stepAnswer(q, picked, current.text, current.files.some((f) => f.done)).length > 0,
    busy: reply.isPending || (answering && locked),
    // The target cannot change under a dictation or an upload.
    locked: reply.isPending || locked,
    sending: reply.isPending,
    error: reply.error,
    back: () => go(step - 1),
    forward: () => go(step + 1),
    select: (id: string) => { s.current = id; s.folded = null; reply.reset(); redraw(); },
    fold: (on: boolean) => { s.folded = on ? groups.map((g) => g.id) : null; redraw(); },
    // answer keeps the message aside; chat takes the answer written along.
    answer: () => {
      if (!group) return;
      s.chat = null;
      s.writing.add(boxKey(group.id, step));
      redraw();
    },
    chat: () => {
      if (!group || !answering) return;
      const next = joinDrafts(message(), boxRef.current);
      s.boxes.set(shown.current, emptyBox);
      shown.current = MESSAGE;
      leave(group);
      load(next);
      redraw();
    },
    // kept says there is a message aside, and useMessage answers with it.
    kept: answering && hasContent(message()),
    useMessage: () => {
      if (!answering) return;
      const next = joinDrafts(boxRef.current, message());
      s.boxes.set(MESSAGE, emptyBox);
      load(next);
      redraw();
    },
    // showMessage goes to the chat leaving the answer where it was.
    showMessage: () => { if (group) leave(group); redraw(); },
    choose: (label: string) => {
      if (!group || !q || !current) return;
      // With something written, a choice waits for it: both are sent together.
      if (!q.multi_select && !hasContent(current)) advance([label], current);
      else if (!q.multi_select) save(group, { step, picked: group.questions.map((_, i) => (i !== step ? progress.picked[i] ?? [] : picked.includes(label) ? [] : [label])) });
      else save(group, { step, picked: progress.picked.map((p, i) => (i !== step ? p : p.includes(label) ? p.filter((x) => x !== label) : [...p, label])) });
    },
    skip: () => advance([], emptyBox),
    confirm: () => { if (current) advance(picked, current); },
    // submit answers with what the box holds; draft may come from a dictation.
    submit: (draft: string) => {
      if (!q || !current || current.files.some((f) => !f.done && !f.error)) return;
      if (!stepAnswer(q, picked, draft, current.files.some((f) => f.done)).length) return;
      advance(picked, { ...current, text: draft });
    },
    cancel: () => { if (group && !reply.isPending) send(group, group.questions.map(() => []), group.questions.map(() => []), true); },
    // The message being written, also while the box holds an answer.
    showsMessage: () => shown.current === MESSAGE,
    message,
    setMessage: (next: Box) => setBox(MESSAGE, next),
    // discard drops every half-written answer, with the draft of the thread.
    discard: () => {
      if (shown.current !== MESSAGE) load(s.boxes.get(MESSAGE) ?? emptyBox);
      shown.current = MESSAGE;
      const message = s.boxes.get(MESSAGE);
      s.boxes.clear();
      if (message) s.boxes.set(MESSAGE, message);
      s.progress.clear();
      s.writing.clear();
      s.chat = null;
      stored.current = "null";
      redraw();
    },
  };
}
