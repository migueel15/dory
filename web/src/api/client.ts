// Client of the Dory v2 node API, grouped by domain in the sibling files.
// Wire types come from types.gen.ts (generated from Go); only types of the web
// itself live in the domain files.
import type { Column, Provider } from "./types.gen";
import { artifactsApi } from "./artifacts";
import { authApi } from "./auth";
import { connectorsApi } from "./connectors";
import { githubApi } from "./github";
import { instructionsApi } from "./instructions";
import { memoriesApi } from "./memories";
import { meshApi } from "./mesh";
import { nodeApi } from "./node";
import { plansApi } from "./plans";
import { projectsApi } from "./projects";
import { providersApi } from "./providers";
export type { FavoriteModel } from "./providers";
import { refsApi } from "./refs";
import { skillsApi } from "./skills";
import { tasksApi } from "./tasks";
import { threadsApi } from "./threads";
import { usageApi } from "./usage";

export type {
  Artifact, ArtifactSummary, Attachment, BoardCard, Card, CardPull, Column, Dependency, Entry, External, ExternalView, FileEdit, GithubClosed,
  GithubDetail, GithubDeviceCode, GithubDeviceState, GithubEvent, GithubIssue, GithubLink,
  GithubMilestone, GithubOverview, GithubPull, GithubRef, GithubSubIssue, GithubThread,
  GithubThreadComment, GithubUser, Hit, InputChord, InputSettings, Job, KeptWorktree, Memory,
  Message, Model, ModelChoice, NodeDefaults, NodeSettings, NodeUpdate, PendingRequest, Plan,
  Project, Provider, ProviderVersion, Pull, Question, Queued, ReleaseInfo, ReleaseNote, Repository, RepositoryLocation,
  RefsArtifact, RefsResponse, RefsTask, RefsThread, Role, SecretField, SecretPrompt, Skill, SkillConflict, SkillState, Stage, Task, Thread,
  ThreadDefaults, ThreadKind, ThreadService, ThreadStatus, ThreadView, TitleModel, Todo, ToolCall, ToolKind, ToolStats,
  TurnModel, UpdateStatus, UsageBreakdownRow, UsageCost, UsageReport, UsageRow, UsageTokens,
  UsageTurn, UsageTurnCall, UsageWindow, Version,
  Connector, ConnectorPresets, ConnectorView, Preset, Tool,
} from "./types.gen";
export { ApiError, apiError, req } from "./http";
export type { Mesh, NodeInfo, Peer } from "./mesh";
export type { CreditSpending, NodeStatus, ProviderUsageReport, QuotaReset, Reading, ReadingState, ResetInventory, ResetOutcome, UsageAmount } from "./node";
export type { User } from "./auth";
export type { UsageRange } from "./usage";
export type { MemoryInput } from "./memories";
export type { TaskInput } from "./tasks";
export type { RefsQuery } from "./refs";
export type { ArchiveFailure, ArchiveGroupResult, Launch, NewThread, ThreadActionBody, ThreadActionName, ThreadActionResponse } from "./threads";
export type { GithubAction, GithubAuth, LaunchChoice, PullAgent, PullReview } from "./github";
export { devicesApi } from "./devices";
export type { AvdState, Device, DeviceList, DeviceTools } from "./devices";

// usable says whether a provider can run threads: installed and not turned off.
export const usable = (p: Provider) => p.installed && p.enabled !== false;

export const api = {
  ...meshApi, ...authApi, ...nodeApi, ...providersApi, ...skillsApi, ...usageApi, ...projectsApi,
  ...tasksApi, ...plansApi, ...artifactsApi, ...memoriesApi, ...threadsApi, ...githubApi,
  ...refsApi, ...connectorsApi, ...instructionsApi,
};

export const COLUMN_LABELS: Record<Column, string> = {
  inbox: "Entrada", ready: "Por hacer", working: "En curso", needs_you: "Te necesita",
  in_review: "En revisión", ready_to_merge: "Para fusionar", done: "Terminado", cancelled: "Cancelado",
};

// repoName extracts owner/name from a GitHub remote.
export const repoName = (remote: string) => remote.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/)?.[1] ?? remote;

