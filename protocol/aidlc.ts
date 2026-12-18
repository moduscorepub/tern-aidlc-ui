/**
 * Canonical structural types matching the AI-DLC 1.0.55 runtime footprint:
 * 6 scopes, 5 phases, 32 stages, 6 stage markers, 4 phase states,
 * 4 workflow states, 4 validity states, 11 directives, and 9 ask types.
 */

export type ScopeName = "build" | "fix" | "discover" | "review" | "test" | "deploy";

export type PhaseId = "initialization" | "ideation" | "inception" | "construction" | "operation";

export type PhaseStatus = "Pending" | "Active" | "Verified" | "Skipped";

export type StageMarker = " " | "-" | "?" | "R" | "x" | "S";

export type StageState =
  | "pending"
  | "active"
  | "awaiting_approval"
  | "revising"
  | "completed"
  | "skipped";

export type StagePlanMode = "EXECUTE" | "SKIP";

export type WorkflowStatus = "Running" | "Completed" | "Archived" | "parked";

export type StageValidity = "current" | "stale" | "needs revalidation" | "untracked";

export type DirectiveKind =
  | "run-stage"
  | "dispatch-subagent"
  | "invoke-swarm"
  | "present-gate"
  | "ask"
  | "load-steering"
  | "print"
  | "notice"
  | "parked"
  | "done"
  | "error";

export type AskType =
  | "scope-confirm"
  | "intent-pick"
  | "new-work-routing"
  | "project-type"
  | "plan-approval"
  | "package-approval"
  | "unit-claim"
  | "unit-paused"
  | "guard-recovery";

export interface PluginConfig {
  workspace: string;
  rootDir: string;
  commandPrefix: string;
  cliBin: string;
}

export interface ActiveDirective {
  kind: DirectiveKind;
  settled?: boolean;
  stage?: string;
  scope?: string;
  askType?: AskType;
  title?: string;
  message?: string;
  prompt?: string;
  gate?: string;
  options?: Array<{ id?: string; label: string; reply?: string; description?: string }>;
  warning?: string;
}

export interface SensorResult {
  name: string;
  status: "passed" | "failed" | "warn" | "skipped" | "unknown";
  blocking: boolean;
  summary?: string;
  path: string;
}

export interface StageEntry {
  number: string;
  slug: string;
  title: string;
  phase: PhaseId;
  marker: StageMarker;
  state: StageState;
  plan: StagePlanMode;
  validity?: StageValidity;
  sensors: SensorResult[];
  artifacts: Array<{ name: string; relPath: string; absPath: string; kind: "md" | "json" | "jsonl" | "text" }>;
  questionFiles: string[];
}

export interface UnitNode {
  id: string;
  title: string;
  kind?: string;
  status?: string;
  owner?: string;
  dependsOn: string[];
  stories: string[];
}

export interface AuditEvent {
  timestamp: string;
  event: string;
  session?: string;
  detail?: string;
}

export type TeamQueueBucket =
  | "needs_decision"
  | "ready_for_handoff"
  | "in_flight"
  | "completed_archive";

export type TeamOwnershipMode = "intent_driver" | "per_unit";

export interface TeamGateSummary {
  gateId: string;
  kind: "lightweight" | "formal_second_reviewer";
  status: "open" | "approved" | "rejected" | "stale";
  artifactDigestShort: string;
  approvedBy: string | null;
  prApprovalRef: string | null;
}

export interface TeamUnitSummary {
  unitId: string;
  title: string;
  status: "unclaimed" | "claimed" | "handed_off" | "in_review" | "completed" | "blocked";
  owner: string | null;
  handoffTarget: string | null;
  epoch: number;
  stage: string;
  repos: string[];
  dirtyLocalChanges: boolean;
  dirtyFileCount: number;
  branch: string | null;
  wipRef: string | null;
}

export interface TeamIntentCard {
  uuid: string;
  id: string;
  title: string;
  scope: string;
  visibility: "team" | "local";
  phase: string;
  stage: string;
  lifecycleStatus: "active" | "handed_off" | "completed" | "archived";
  queueBucket: TeamQueueBucket;
  ownershipMode: TeamOwnershipMode;
  owner: string | null;
  handoffTarget: string | null;
  epoch: number;
  repos: string[];
  openQuestionCount: number;
  unresolvedConflictCount: number;
  conflictBranches: string[];
  dirtyCodeWarning: boolean;
  stale: boolean;
  lastEventAtIso: string;
  branch: string | null;
  draftPr: { number: number; url: string; state: string } | null;
  handoffBriefPath: string | null;
  forkedFromId: string | null;
  gates: TeamGateSummary[];
  units: TeamUnitSummary[];
}

export interface TeamWorkspaceSnapshot {
  foundPortableIntents: boolean;
  syncConfigFound: boolean;
  staleThresholdDays: number;
  activeIntentCount: number;
  buckets: Record<TeamQueueBucket, string[]>;
  localDraftIds: string[];
  intents: TeamIntentCard[];
}

export interface RunSnapshot {
  config: PluginConfig;
  foundRoot: boolean;
  rootPath: string;
  activeSpace: string;
  cloneId: string | null;
  intents: Array<{
    id: string;
    title?: string;
    scope?: string;
    status?: string;
    updatedAt?: string;
  }>;
  activeIntentId: string | null;
  runPath: string | null;
  projectInfo: Record<string, string>;
  scopeConfig: Record<string, string>;
  workspaceState: Record<string, string>;
  currentStatus: {
    lifecyclePhase: string;
    currentStage: string;
    nextStage: string;
    status: string;
    lastUpdated: string;
  };
  resumePoint: Record<string, string>;
  scope: string;
  phases: Array<{ id: PhaseId; label: string; status: PhaseStatus }>;
  stages: StageEntry[];
  activeDirective: ActiveDirective | null;
  turnOwner: "human" | "agent" | "unknown";
  humanTurnTs: string | null;
  engineTouchTs: string | null;
  hooksHealth: Array<{ name: string; stamp: string }>;
  stopHookBlocks: number;
  units: UnitNode[];
  codeKbRepos: Array<{ repo: string; files: Array<{ name: string; absPath: string }> }>;
  savedPlans: Array<{ name: string; absPath: string }>;
  auditEvents: AuditEvent[];
  deployLedgerCount: number;
  specSummaryText: string | null;
  verificationCommand: string | null;
  teamWorkspace?: TeamWorkspaceSnapshot;
}
