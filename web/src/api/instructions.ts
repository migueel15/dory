// Instructions of the agent: two documents (general and code) replicated to
// every node, and their state in each provider's file.
import { get, post, put } from "./http";
import type { InstructionDocData, Instructions, InstructionState } from "./types.gen";

// InstructionDoc names the two documents Dory keeps.
export type InstructionDoc = "general" | "code";
export type { InstructionDocData, Instructions, InstructionState };

export type InstructionStateStatus = InstructionState["status"];
export type InstructionStateKind = NonNullable<InstructionState["kind"]>;

export type InstructionResolve = { backup?: string };

// instructionsApi follows the HTTP contract of the task: the web only reads and
// writes the two documents and asks a node to settle one provider file.
export const instructionsApi = {
  instructions: () => get<Instructions>("/instructions"),
  saveInstruction: (doc: InstructionDoc, body: { body_md: string; version: number }) =>
    put<InstructionDocData>(`/instructions/${doc}`, body),
  instructionStates: (node: string) => get<InstructionState[]>(`/nodes/${node}/instructions/states`),
  resolveInstruction: (node: string, body: { harness: string; action: "adopt" | "restore"; doc?: InstructionDoc }) =>
    post<InstructionResolve>(`/nodes/${node}/instructions/resolve`, body),
};
