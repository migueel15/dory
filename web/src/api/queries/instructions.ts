// Hooks of the agent instructions and their state on each node.
import { useQuery } from "@tanstack/react-query";
import { api } from "../client";
import type { InstructionDoc } from "../instructions";
import { useCall, type MOpts, type Of, type Opts } from "./hooks";
import { qk } from "./keys";

export const useInstructions = (o?: Opts<Of<typeof api.instructions>>) =>
  useQuery({ queryKey: qk.instructions(), queryFn: api.instructions, ...o });

export const useInstructionStates = (node: string, o?: Opts<Of<typeof api.instructionStates>>) =>
  useQuery({ queryKey: qk.instructionStates(node), queryFn: () => api.instructionStates(node), ...o });

export const useSaveInstruction = (doc: InstructionDoc, o?: MOpts<Of<typeof api.saveInstruction>, { body_md: string; version: number }>) =>
  useCall((body: { body_md: string; version: number }) => api.saveInstruction(doc, body), o);

export const useResolveInstruction = (node: string, o?: MOpts<Of<typeof api.resolveInstruction>, Parameters<typeof api.resolveInstruction>[1]>) =>
  useCall((body: Parameters<typeof api.resolveInstruction>[1]) => api.resolveInstruction(node, body), o);
