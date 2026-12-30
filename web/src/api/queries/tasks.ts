// Hooks of tasks: plans, dependencies and the actions on a task.
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { api,type Card,type Column,type Stage } from "../client";
import { useCall,type MOpts,type Of,type Opts } from "./hooks";
import { qk } from "./keys";

export const usePlans = (task: string, o?: Opts<Of<typeof api.plans>>) =>
  useQuery({ queryKey: qk.plans(task), queryFn: () => api.plans(task), ...o });
export const useDependencies = (task: string, o?: Opts<Of<typeof api.dependencies>>) =>
  useQuery({ queryKey: qk.dependencies(task), queryFn: () => api.dependencies(task), ...o });

type Task = Of<typeof api.tasks.update>;
export const useUpdateTask = <V = void>(id: string, patch: (v: V) => Parameters<typeof api.tasks.update>[1], o?: MOpts<Task, V>) =>
  useCall((v: V) => api.tasks.update(id, patch(v)), o);
export const useTaskStage = (id: string, o?: MOpts<Task, Stage>) => useUpdateTask(id, (stage: Stage) => ({ stage }), o);
// STAGE_COLUMN is the board column a card moves to when its stage changes by hand.
const STAGE_COLUMN: Record<Stage, Column> = { inbox: "inbox", ready: "ready", validating: "needs_you", done: "done", cancelled: "cancelled" };
type Board = Of<typeof api.board>;
type MoveVars = { id: string; stage: Stage };
// MoveCtx keeps what the optimistic move replaced, to restore it if the call fails.
type MoveCtx = { boards: [readonly unknown[], Board | undefined][]; card: Card | undefined };
export const useMoveTask = (o?: MOpts<Task, MoveVars>) => {
  const qc = useQueryClient();
  return useCall(({ id, stage }: MoveVars) => api.tasks.update(id, { stage }), {
    ...o,
    onMutate: async ({ id, stage }: MoveVars) => {
      await qc.cancelQueries({ queryKey: qk.board() });
      const boards = qc.getQueriesData<Board>({ queryKey: qk.board() });
      const card = qc.getQueryData<Card>(qk.card(id));
      const column = STAGE_COLUMN[stage];
      for (const [key, data] of boards) {
        if (!data) continue;
        qc.setQueryData<Board>(key, { ...data, cards: data.cards.map((c) => (c.id === id ? { ...c, stage, column } : c)) });
      }
      if (card) qc.setQueryData<Card>(qk.card(id), { ...card, stage, column });
      return { boards, card } satisfies MoveCtx;
    },
    onError: (error, vars, ctx, context) => {
      const prev = ctx as MoveCtx | undefined;
      if (prev) {
        for (const [key, data] of prev.boards) qc.setQueryData(key, data);
        if (prev.card) qc.setQueryData(qk.card(vars.id), prev.card);
      }
      o?.onError?.(error, vars, ctx, context);
    },
    onSettled: (data, error, vars, ctx, context) => {
      o?.onSettled?.(data, error, vars, ctx, context);
    },
  });
};
export const useArchiveTask = (id: string, o?: MOpts<Of<typeof api.tasks.archive>, void>) => useCall(() => api.tasks.archive(id), o);
export const useTaskDependency = (id: string, o?: MOpts<void, { other: string; add: boolean }>) =>
  useCall(({ other, add }: { other: string; add: boolean }) => (add ? api.addDependency(id, other) : api.removeDependency(id, other)).then(() => undefined), o);
export const useLaunchTask = <V = void>(id: string, body: (v: V) => Parameters<typeof api.launch>[1], o?: MOpts<Of<typeof api.launch>, V>) =>
  useCall((v: V) => api.launch(id, body(v)), o);
export const useAcceptPlan = (task: string, o?: MOpts<Of<typeof api.acceptPlan>, void>) => useCall(() => api.acceptPlan(task), o);
export const useUnacceptPlan = (task: string, o?: MOpts<Of<typeof api.unacceptPlan>, void>) => useCall(() => api.unacceptPlan(task), o);
export const useIssueTask = (repo: string, number: number, body: Parameters<typeof api.issueTask>[2], o?: MOpts<Of<typeof api.issueTask>, void>) =>
  useCall(() => api.issueTask(repo, number, body), o);
export const useCreateIdea = <V extends { id: string; raw: string; files?: File[] }>(project: string, o?: MOpts<Of<typeof api.createIdea>, V>) =>
  useCall(async ({ id, raw, files }: V) => {
    const attachments = files?.length ? await Promise.all(files.map((file) => api.uploadTaskAttachment(id, file))) : undefined;
    return api.createIdea({ id, text: raw, project_id: project || null, attachments });
  }, o);
