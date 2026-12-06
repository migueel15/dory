// Instructions of the agent: two documents (general and code) replicated to
// every node, and their state in each provider's file.
import { get, post, put } from "./http";

// InstructionDoc names the two documents Dory keeps.
export type InstructionDoc = "general" | "code";
export type InstructionDocData = { body_md: string; version: number; updated_at: string };
export type Instructions = Record<InstructionDoc, InstructionDocData>;

export type InstructionStateStatus = "ok" | "conflict" | "error" | "absent";
export type InstructionStateKind = "link" | "foreign" | "edited";

// InstructionState is one provider file of one node. node_content is the text
// the node has (a symlink target is not followed: the harness reports it).
export type InstructionState = {
  harness: string;
  path: string;
  status: InstructionStateStatus;
  kind?: InstructionStateKind;
  node_content?: string;
};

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
