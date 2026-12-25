import { useEffect, useRef } from "react";
import { CaretDown, CaretLeft, CaretRight, CaretUp, ChatCircle, Check, Clock, Pause, PencilSimple, Question as QuestionIcon } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { type Message, type Question } from "../../api/client";
import { ErrorText } from "../../components/ui";
import { askQuestions, isAsk } from "./ask";
import { AnswerValue } from "./answer-value";
import { isBlocking, type QuestionGroup } from "./question-stack";
import type { QuestionStack } from "../composer/use-question-stack";

// The agent's questions are answered from the composer: QuestionPanel sits
// inside it with every pending call, one question at a time, and its text box
// writes the free answer unless the user is writing to the chat.
// A question the harness asks natively (Claude's AskUserQuestion, Codex's
// requestUserInput) pauses the turn and the answers resolve its tool call.
// An asynchronous one (ask_user_async) does not, and travels on its own.
// The chat only shows the questions read-only, with their answers.

const primary = "inline-flex h-8 items-center rounded-full bg-slate-900 px-4 text-sm font-medium text-white transition hover:bg-slate-700 disabled:bg-slate-200 disabled:text-slate-400 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 dark:disabled:bg-raised dark:disabled:text-muted";
const ghost = "inline-flex h-8 items-center rounded-full px-3 text-sm text-slate-600 transition hover:bg-slate-100 disabled:opacity-50 dark:text-text-secondary dark:hover:bg-raised";
const card = "rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-border dark:bg-surface";

const freeFormPrefix = /^optional free-form answer to:\s*/i;
export const cleanQuestionText = (text: string) => text.replace(freeFormPrefix, "").trim();

function Mark({ multi, on }: { multi: boolean; on: boolean }) {
  const b = "grid size-4 shrink-0 place-items-center border transition-colors";
  if (multi) return <span className={`${b} rounded ${on ? "border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-900" : "border-slate-300 dark:border-border-strong"}`}>{on && <Icon icon={Check} className="size-3" />}</span>;
  return <span className={`${b} rounded-full ${on ? "border-slate-900 dark:border-white" : "border-slate-300 dark:border-border-strong"}`}>{on && <span className="size-2 rounded-full bg-slate-900 dark:bg-white" />}</span>;
}

function Header({ text, q, step, total }: { text: string; q?: Question; step?: number; total?: number }) {
  return (
    <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-muted">
      <Icon icon={QuestionIcon} className="size-4" />{text}
      {q?.header && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] dark:bg-raised">{q.header}</span>}
      {total !== undefined && total > 1 && <span className="ml-auto tabular-nums">{(step ?? 0) + 1}/{total}</span>}
    </div>
  );
}

// AnsweredQuestions lists the questions with the answers given, if any.
export function AnsweredQuestions({ questions, waiting, done, threadId }: { questions: Question[]; waiting?: boolean; done?: boolean; threadId?: string }) {
  return (
    <ul className="space-y-2 text-sm">
      {questions.map((x, i) => (
        <li key={i}>
          <p className="text-slate-700 dark:text-text-secondary">{cleanQuestionText(x.question)}</p>
          {x.answer?.length ? <AnswerValue answer={x.answer} threadId={threadId} />
            : waiting ? <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">Esperando tu respuesta</p>
              : done && <p className="mt-0.5 text-xs italic text-slate-500 dark:text-muted">Sin respuesta</p>}
        </li>
      ))}
    </ul>
  );
}

// NativeQuestionCard is a question the harness asked as a tool: the chat
// shows it read-only, with the answers once they are in.
export function NativeQuestionCard({ m }: { m: Message }) {
  const questions = m.tool?.questions ?? [];
  const answered = questions.some((q) => q.answer?.length);
  const waiting = !answered && (m.status === "running" || m.status === "waiting");
  return (
    <div className={card}>
      <Header text="Pregunta del agente" q={questions.length === 1 ? questions[0] : undefined} />
      <AnsweredQuestions questions={questions} waiting={waiting} done={m.status === "done"} threadId={m.thread_id} />
    </div>
  );
}

// KindIcon tells the questions that stop the agent from those that do not.
function KindIcon({ blocking }: { blocking: boolean }) {
  const label = blocking ? "Bloquea" : "No bloquea";
  return (
    <span role="img" aria-label={label} title={label} className="grid size-4 shrink-0 place-items-center">
      {blocking ? <Icon icon={Pause} weight="fill" className="size-3.5 text-amber-500" /> : <Icon icon={Clock} className="size-3.5" />}
    </span>
  );
}

const groupLabel = (g: QuestionGroup) => g.questions[0].header || cleanQuestionText(g.questions[0].question);

// TargetSwitch says where the text box goes, right above it, and changes it.
// A dot marks a message kept aside while the box answers.
function TargetSwitch({ stack, quoted, onWrite }: { stack: QuestionStack; quoted: boolean; onWrite: () => void }) {
  const { answering, locked } = stack;
  const kept = answering && (stack.kept || quoted);
  const option = (on: boolean) => `inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition disabled:opacity-50 ${on
    ? "bg-white text-slate-900 shadow-sm dark:bg-white/15 dark:text-white" : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white"}`;
  return (
    <div role="radiogroup" aria-label="Destino de lo que escribes" className="inline-flex shrink-0 rounded-full bg-slate-100 p-0.5 dark:bg-raised">
      <button type="button" role="radio" aria-checked={answering} disabled={locked} className={option(answering)}
        onClick={() => { if (!answering) stack.answer(); onWrite(); }}>
        <Icon icon={PencilSimple} className="size-3.5" />Responder
      </button>
      <button type="button" role="radio" aria-checked={!answering} disabled={locked} className={option(!answering)}
        title={kept ? "Tienes un mensaje a medias" : undefined}
        onClick={() => { stack.chat(); onWrite(); }}>
        <Icon icon={ChatCircle} className="size-3.5" />Chat
        {kept && <span role="img" aria-label="Mensaje a medias" className="size-1.5 rounded-full bg-amber-500" />}
      </button>
    </div>
  );
}

// QuestionPanel shows the pending questions on top of the composer, joined to
// it: one group at a time, with a tab for each when there are several. Options
// answer on click (or with their number), or wait for the text when there is
// some. Every kind of question works the same; only its icon changes.
export function QuestionPanel({ stack, quoted, onWrite, onChoose }: {
  stack: QuestionStack;
  // quoted says the message aside has quotes.
  quoted: boolean;
  onWrite: () => void;
  onChoose: () => void;
}) {
  const { groups, group, q, step, total, picked, last, busy, locked, answering } = stack;
  // The tab on screen stays in sight on phones, where they do not all fit.
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => { tabs.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [group?.id]);
  if (!group || !q) return null;
  const multi = !!q.multi_select;
  const later = group.kind === "async";
  if (stack.folded) return (
    <button type="button" aria-expanded={false} aria-label="Mostrar preguntas" onClick={() => stack.fold(false)}
      className="flex w-full items-center gap-2 rounded-t-3xl border-b border-slate-200 px-4 py-2.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 dark:border-border dark:text-muted dark:hover:bg-raised">
      <KindIcon blocking={groups.some(isBlocking)} />{groups.length === 1 ? "1 pregunta" : `${groups.length} preguntas`}
      <Icon icon={CaretUp} className="ml-auto size-4" />
    </button>
  );
  const nav = "grid size-7 place-items-center rounded-full text-slate-500 transition hover:bg-slate-100 disabled:opacity-30 dark:text-muted dark:hover:bg-raised";
  return (
    <div className="border-b border-slate-200 dark:border-border">
      <div className="flex items-center gap-2 pl-4 pr-3 pt-3">
        {groups.length > 1 ? (
          <div ref={tabs} role="tablist" aria-label="Preguntas pendientes" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
            {groups.map((g) => {
              const on = g.id === group.id;
              return (
                <button key={g.id} type="button" role="tab" aria-selected={on} disabled={busy} onClick={() => stack.select(g.id)}
                  className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition disabled:opacity-50 ${on ? "border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-900" : "border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-border dark:text-text-secondary dark:hover:bg-raised"}`}>
                  <KindIcon blocking={isBlocking(g)} />
                  <span className="max-w-40 truncate">{(on && q.header) || groupLabel(g)}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-muted">
            <KindIcon blocking={!later} /><span className="truncate">{q.header || group.questions[0].header || "Pregunta"}</span>
          </div>
        )}
        <button type="button" className={`${nav} shrink-0`} aria-label="Plegar" title="Plegar" disabled={locked} onClick={() => stack.fold(true)}><Icon icon={CaretDown} className="size-4" /></button>
      </div>
      <div className="max-h-[45vh] overflow-y-auto px-4 pb-2 pt-2"
        onKeyDown={(e) => {
          const n = Number(e.key);
          if (!busy && n >= 1 && n <= (q.options?.length ?? 0) && !(e.target instanceof HTMLTextAreaElement)) {
            e.preventDefault();
            stack.choose(q.options![n - 1].label);
          }
        }}>
        {group.failed && <p className="text-xs font-medium text-red-600 dark:text-red-400">No enviada</p>}
        {total === 1 && !multi && q.header === "Webhook de GitHub" && q.options?.length === 2 ? (
          <div className="flex flex-wrap items-center gap-2 py-1">
            <span className="min-w-0 flex-1 text-sm font-medium text-slate-900 dark:text-white">{cleanQuestionText(q.question)}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              <button type="button" className={ghost} disabled={busy} onClick={() => { stack.choose(q.options![1].label); setTimeout(stack.confirm, 0); }}>No</button>
              <button type="button" className={primary} disabled={busy} onClick={() => { stack.choose(q.options![0].label); setTimeout(stack.confirm, 0); }}>Permitir</button>
            </span>
          </div>
        ) : (
        <>
        <div className="mb-1 flex items-start gap-2">
          <p className="min-w-0 flex-1 py-0.5 text-[0.9375rem] font-medium text-slate-900 dark:text-white">{cleanQuestionText(q.question)}</p>
          {total > 1 && (
            <span className="-mr-1 flex shrink-0 items-center gap-0.5 text-xs font-medium text-slate-500 dark:text-muted">
              <button type="button" className={nav} aria-label="Pregunta anterior" title="Anterior" disabled={step === 0 || busy} onClick={stack.back}><Icon icon={CaretLeft} className="size-4" /></button>
              <span className="tabular-nums">{step + 1}/{total}</span>
              <button type="button" className={nav} aria-label="Pregunta siguiente" title="Siguiente" disabled={last || busy} onClick={stack.forward}><Icon icon={CaretRight} className="size-4" /></button>
            </span>
          )}
        </div>
        {!!q.options?.length && (
          <div role={multi ? "group" : "radiogroup"} aria-label={cleanQuestionText(q.question)} className="-mx-2 space-y-0.5">
            {q.options.map((o, i) => {
              const on = picked.includes(o.label);
              return (
                <button key={o.label} type="button" role={multi ? "checkbox" : "radio"} aria-checked={on} disabled={busy}
                  onClick={(e) => { stack.choose(o.label); if (e.detail > 0) onChoose(); }}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-slate-100 dark:hover:bg-raised ${on ? "bg-slate-100 dark:bg-raised" : ""}`}>
                  <span className={`grid size-5 shrink-0 place-items-center rounded-md border text-[0.6875rem] tabular-nums ${on && !multi ? "border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-900" : "border-slate-300 text-slate-500 dark:border-border-strong dark:text-muted"}`}>{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-slate-900 dark:text-white">{o.label}</span>
                    {o.description && <span className="block text-xs text-slate-500 dark:text-muted">{o.description}</span>}
                  </span>
                  {multi && <span className="pt-0.5"><Mark multi on={on} /></span>}
                </button>
              );
            })}
          </div>
        )}
        </>
        )}
      </div>
      {/* Out of the scroll, so a long question never hides where the text goes. */}
      {!(total === 1 && !multi && q.header === "Webhook de GitHub" && q.options?.length === 2) && (
      <div className="px-4 pb-2">
        <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
          <TargetSwitch stack={stack} quoted={quoted} onWrite={onWrite} />
          {stack.kept && (
            <button type="button" className={`${ghost} shrink-0`} disabled={locked} onClick={() => { stack.useMessage(); onWrite(); }}>Usar mi borrador</button>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {!later && <button type="button" className={ghost} disabled={busy} onClick={stack.cancel}>Cancelar</button>}
            {!later && total > 1 && !stack.hasAnswer && <button type="button" className={ghost} disabled={busy} onClick={stack.skip}>Omitir</button>}
            {/* While the box writes the answer, its own button confirms it. */}
            {!answering && (multi || stack.hasAnswer) && (
              <button type="button" className={primary} disabled={busy || !stack.hasAnswer} onClick={stack.confirm}>
                {!last ? "Siguiente" : group.failed ? "Reintentar" : "Responder"}
              </button>
            )}
          </span>
        </div>
        <ErrorText error={stack.error} />
      </div>
      )}
    </div>
  );
}

// QuestionCard is a question asked through Dory's ask_user (older threads and
// harnesses without native questions). The chat shows it read-only; the
// composer answers it and the answers arrive as the next user message.
export function QuestionCard({ m }: { m: Message }) {
  const asked = isAsk(m) ? askQuestions(m) : m.tool?.questions ?? [];
  const questions: Question[] = asked.length ? asked : [{ question: m.text }];
  return (
    <div className={card}>
      <Header text="Pregunta del agente" q={questions.length === 1 ? questions[0] : undefined} />
      <AnsweredQuestions questions={questions} threadId={m.thread_id} />
    </div>
  );
}
