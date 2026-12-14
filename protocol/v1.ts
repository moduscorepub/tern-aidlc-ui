export type ProtocolVersion = "1.0";
export type WriteMode = "read_only_observer" | "interactive_write" | "autonomous_dispatch";
export type RoleLens = "business" | "architecture" | "engineering";
export type ZoomStratum = "Z0_CAPABILITY" | "Z1_SYSTEM" | "Z2_LIFECYCLE" | "Z3_EXECUTION";
export type AddendumId = "unified" | "lifecycle" | "blast_radius" | "lineage" | "live_workspace";
export type LifecycleRegime = "inception" | "construction" | "operations";

export type NodeVisualState =
  | "live_adopted"
  | "negative_space"
  | "locked_contract"
  | "executing"
  | "drift_blocked"
  | "management_blocker"
  | "unchanged"
  | "skipped";

export type FencePolicy = "unscoped" | "allowed_edit" | "read_only_fence" | "forbidden";

export interface EngineConnectorStatus {
  id: string;
  label: string;
  status: "connected" | "degraded" | "disabled";
  reason?: string;
}

export interface EngineCapabilities {
  protocolVersion: ProtocolVersion;
  adapterId: string;
  engineDisplayName: string;
  writeMode: WriteMode;
  supportedZooms: ZoomStratum[];
  supportedAddendums: AddendumId[];
  supportedRoles: RoleLens[];
  features: {
    driftBoundaryCheck: boolean;
    driftContractCheck: boolean;
    driftEscalationCheck: boolean;
    driftVerificationCheck: boolean;
    whiteboardSync: boolean;
    timeScrubber: boolean;
    commandLensSync: boolean;
  };
  connectors: EngineConnectorStatus[];
}

export interface RoleCopyEntry {
  title: string;
  subtitle: string;
  summary?: string;
  badge?: string;
}

export interface RoleCopySet {
  business: RoleCopyEntry;
  architecture: RoleCopyEntry;
  engineering: RoleCopyEntry;
}

export interface UnitEnvelope {
  allowedPaths: string[];
  forbiddenPaths: string[];
  watchedContracts: string[];
  ignoredGeneratedPaths: string[];
  entityFence?: string;
  readOnlyTargets?: string[];
  contractHashes?: Record<string, string>;
}

export interface ChoiceCardSection {
  kind: "choice_card";
  id: string;
  stageTag?: string;
  title: string;
  prompt: string;
  rolePrompt?: Partial<Record<RoleLens, string>>;
  multiSelect?: boolean;
  allowOther?: boolean;
  options: Array<{ id: string; label: string; consequence?: string }>;
  selectedIds: string[];
  customText?: string;
  resolved: boolean;
  disabledReason?: string;
}

export interface TunerSetSection {
  kind: "tuner_set";
  id: string;
  title: string;
  controls: Array<
    | {
        id: string;
        type: "stepper";
        label: string;
        value: number;
        min: number;
        max: number;
        step: number;
        unit: string;
      }
    | {
        id: string;
        type: "toggle";
        label: string;
        checked: boolean;
      }
  >;
  disabledReason?: string;
}

export interface ScenarioMatrixSection {
  kind: "scenario_matrix";
  id: string;
  title: string;
  scenarios: Array<{
    id: string;
    label: string;
    severity: "calm" | "watch" | "dislocation" | "stale";
    primaryReadout: string;
    secondaryReadout: string;
    callout: string;
    verified: boolean;
  }>;
  disabledReason?: string;
}

export interface ArtifactSlotSection {
  kind: "artifact_slot";
  id: string;
  title: string;
  format: "markdown" | "diff" | "code" | "test_summary" | "diagnostic" | "kv_pairs" | "lineage_chain";
  path?: string;
  lang?: string;
  content: unknown;
  visibleInRoles?: RoleLens[];
}

export interface GateLockSection {
  kind: "gate_lock";
  id: string;
  title: string;
  gateState: "pending" | "ready" | "locked";
  checklist: Array<{ label: string; met: boolean; detail: string }>;
  previewIntentHash: string;
  previewTopologyHash: string;
  confirmWarning: string;
  primaryLabel: string;
  disabledReason?: string;
}

export interface CustomActionsSection {
  kind: "custom_actions";
  id: string;
  title?: string;
  actions: Array<{
    actionId: string;
    label: string;
    variant: "primary" | "soft" | "danger" | "link";
    readOnly?: boolean;
    confirmPrompt?: string;
    disabledReason?: string;
  }>;
}

export type InspectorSection =
  | ChoiceCardSection
  | TunerSetSection
  | ScenarioMatrixSection
  | ArtifactSlotSection
  | GateLockSection
  | CustomActionsSection;

export interface TopologyNode {
  id: string;
  stratum: ZoomStratum;
  parentId: string | null;
  engineKind: string;
  code?: string;
  lane: number; // 0..3 deterministic semantic lane
  order?: number;
  clusterId?: string;
  state: NodeVisualState;
  fencePolicy?: FencePolicy;
  deltaOp?: "unchanged" | "added" | "modified" | "blocked";
  badgeText?: string;
  roleCopy: RoleCopySet;
  envelope?: UnitEnvelope;
  inspectorSections: InspectorSection[];
  bindings: {
    artifactPath?: string;
    specHash?: string;
    gitBranch?: string;
    worktreePath?: string;
    ternAgentPane?: number;
    externalRef?: string;
    externalUrl?: string;
  };
}

export interface TopologyEdge {
  id: string;
  fromId: string;
  toId: string;
  relation: "flows_to" | "depends_on" | "decomposes_into" | "governs" | "verified_by" | "breached_by";
  label?: string;
  contractPath?: string;
  zeroDataBarrier?: boolean;
  driftState: "clean" | "contract_changed" | "boundary_breach";
}

export interface DriftInterrupt {
  id: string;
  unitNodeId: string;
  breachedNodeId?: string;
  breachedEdgeId?: string;
  kind: "boundary_breach" | "contract_drift" | "intent_escalation" | "verification_failure";
  severity: "crimson" | "amber";
  occurredAtIso: string;
  agentPane?: number;
  offendingPath?: string;
  diffText?: string;
  roleMessage: Record<RoleLens, string>;
  resolutions: Array<{
    id: "revert_and_resume" | "ratify_and_relock" | "rescope_unit" | "abort_unit";
    label: string;
    detail: string;
  }>;
}

export interface QueueItem {
  id: string;
  nodeId: string;
  stratum: ZoomStratum;
  statusTone: "green" | "blue" | "amber" | "red" | "quiet";
  statusLabel: string;
  progressText: string;
  roleCopy: RoleCopySet;
}

export interface AuditRevisionSummary {
  id: string;
  ordinal: number;
  label: string;
  occurredAtIso: string;
  regime: LifecycleRegime;
  intentHash: string | null;
  topologyHash: string | null;
  summary: string;
  nodeStates: Record<string, NodeVisualState>;
  driftCount: number;
}

export interface CanonicalSnapshot {
  protocolVersion: ProtocolVersion;
  revision: number;
  stateHash: string;
  serverTimeIso: string;
  capabilities: EngineCapabilities;
  spaces: Array<{ id: string; label: string; group?: string; badge?: string }>;
  activeSpaceId: string;
  activeIntentId: string | null;
  regime: LifecycleRegime;
  lockStatus: {
    locked: boolean;
    intentHash: string | null;
    topologyHash: string | null;
    lockedAtIso: string | null;
    signOffs: Array<{ role: string; actor: string; signedAtIso: string }>;
  };
  activeDrifts: DriftInterrupt[];
  topology: {
    lanes: Record<ZoomStratum, string[]>;
    nodes: TopologyNode[];
    edges: TopologyEdge[];
    hiddenHaloCount: number;
  };
  queue: QueueItem[];
  revisions: AuditRevisionSummary[];
  footerMetrics: Array<{ label: string; value: string; tone?: string }>;
}

export type AidlcCommand =
  | { cmd: "select_space"; spaceId: string; intentId?: string }
  | {
      cmd: "answer_choice";
      expectedRevision: number;
      nodeId: string;
      sectionId: string;
      selectedIds: string[];
      customText?: string;
      actorRole: RoleLens;
    }
  | {
      cmd: "update_tuners";
      expectedRevision: number;
      nodeId: string;
      sectionId: string;
      values: Record<string, number | boolean>;
    }
  | {
      cmd: "verify_scenario";
      expectedRevision: number;
      nodeId: string;
      sectionId: string;
      scenarioId: string;
    }
  | {
      cmd: "edit_topology";
      expectedRevision: number;
      op: "set_fence" | "toggle_zero_data" | "move_unit_wave" | "add_gap_node" | "expand_halo";
      targetId: string;
      payload: Record<string, unknown>;
    }
  | {
      cmd: "ratify_gate";
      expectedRevision: number;
      gateId: string;
      expectedIntentHash: string;
      expectedTopologyHash: string;
      actorRole: RoleLens;
    }
  | {
      cmd: "resolve_drift";
      expectedRevision: number;
      driftId: string;
      resolution: "revert_and_resume" | "ratify_and_relock" | "rescope_unit" | "abort_unit";
      note?: string;
    }
  | { cmd: "scrub_revision"; revisionId: string }
  | {
      cmd: "invoke_custom";
      expectedRevision: number;
      nodeId: string;
      actionId: string;
      params?: Record<string, unknown>;
    }
  | {
      cmd: "ingest_telemetry";
      source: "git" | "agent" | "lens";
      payload: Record<string, unknown>;
    };

export interface ValidationIssue {
  path: string;
  message: string;
}

const VALID_ZOOMS = new Set<ZoomStratum>(["Z0_CAPABILITY", "Z1_SYSTEM", "Z2_LIFECYCLE", "Z3_EXECUTION"]);
const VALID_ROLES = new Set<RoleLens>(["business", "architecture", "engineering"]);
const VALID_STATES = new Set<NodeVisualState>([
  "live_adopted",
  "negative_space",
  "locked_contract",
  "executing",
  "drift_blocked",
  "management_blocker",
  "unchanged",
  "skipped",
]);
const VALID_PRIMITIVES = new Set([
  "choice_card",
  "tuner_set",
  "scenario_matrix",
  "artifact_slot",
  "gate_lock",
  "custom_actions",
]);

const BUSINESS_JARGON_PATTERNS = [
  /\b[0-9a-f]{40}\b/i, // full git SHA
  /\*\*\/[a-zA-Z0-9_.*-]+/, // glob syntax
  /^\s*at\s+\S+\s+\([^)]+:\d+:\d+\)/m, // stack trace
  /--[a-z]+=[a-z0-9_-]+/i, // CLI flags
];

export function validateCanonicalSnapshot(snap: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!snap || typeof snap !== "object") {
    return [{ path: "$", message: "Snapshot must be an object" }];
  }
  const s = snap as Partial<CanonicalSnapshot>;
  if (s.protocolVersion !== "1.0") {
    issues.push({ path: "$.protocolVersion", message: `Expected "1.0", got ${String(s.protocolVersion)}` });
  }
  if (typeof s.revision !== "number" || !Number.isInteger(s.revision) || s.revision < 0) {
    issues.push({ path: "$.revision", message: "revision must be a non-negative integer" });
  }
  if (typeof s.stateHash !== "string" || s.stateHash.length < 8) {
    issues.push({ path: "$.stateHash", message: "stateHash must be a non-empty hash string" });
  }
  if (!s.capabilities || s.capabilities.protocolVersion !== "1.0") {
    issues.push({ path: "$.capabilities", message: "capabilities.protocolVersion must be 1.0" });
  }
  if (!Array.isArray(s.spaces) || s.spaces.length === 0) {
    issues.push({ path: "$.spaces", message: "spaces must be a non-empty array" });
  }
  if (!s.topology || !Array.isArray(s.topology.nodes) || !Array.isArray(s.topology.edges)) {
    issues.push({ path: "$.topology", message: "topology.nodes and topology.edges must be arrays" });
    return issues;
  }

  const countsByStratum = new Map<ZoomStratum, number>();
  const nodeIds = new Set<string>();

  for (let i = 0; i < s.topology.nodes.length; i++) {
    const n = s.topology.nodes[i];
    const p = `$.topology.nodes[${i}]`;
    if (!n || typeof n.id !== "string" || !n.id) {
      issues.push({ path: `${p}.id`, message: "Node id required" });
      continue;
    }
    if (nodeIds.has(n.id)) {
      issues.push({ path: `${p}.id`, message: `Duplicate node id ${n.id}` });
    }
    nodeIds.add(n.id);

    if (!VALID_ZOOMS.has(n.stratum)) {
      issues.push({ path: `${p}.stratum`, message: `Invalid stratum ${String(n.stratum)}` });
    } else if (!n.clusterId) {
      countsByStratum.set(n.stratum, (countsByStratum.get(n.stratum) ?? 0) + 1);
    }

    if (typeof n.lane !== "number" || n.lane < 0 || n.lane > 3) {
      issues.push({ path: `${p}.lane`, message: `Lane must be 0..3, got ${String(n.lane)}` });
    }
    if (!VALID_STATES.has(n.state)) {
      issues.push({ path: `${p}.state`, message: `Invalid state ${String(n.state)}` });
    }

    for (const role of VALID_ROLES) {
      const copy = n.roleCopy?.[role];
      if (!copy || typeof copy.title !== "string" || typeof copy.subtitle !== "string") {
        issues.push({ path: `${p}.roleCopy.${role}`, message: `Missing title/subtitle for role ${role}` });
      }
    }

    if (n.roleCopy?.business) {
      const bizBlob = `${n.roleCopy.business.title}\n${n.roleCopy.business.subtitle}\n${n.roleCopy.business.summary ?? ""}`;
      for (const re of BUSINESS_JARGON_PATTERNS) {
        if (re.test(bizBlob)) {
          issues.push({
            path: `${p}.roleCopy.business`,
            message: `Business lens text leaked engineering jargon matching ${re}`,
          });
        }
      }
    }

    if (!Array.isArray(n.inspectorSections)) {
      issues.push({ path: `${p}.inspectorSections`, message: "inspectorSections must be an array" });
    } else {
      for (let j = 0; j < n.inspectorSections.length; j++) {
        const sec = n.inspectorSections[j];
        if (!sec || !VALID_PRIMITIVES.has(sec.kind)) {
          issues.push({
            path: `${p}.inspectorSections[${j}].kind`,
            message: `Unknown primitive kind ${String(sec?.kind)}`,
          });
        }
        if (s.capabilities?.writeMode === "read_only_observer") {
          if (
            (sec.kind === "choice_card" ||
              sec.kind === "tuner_set" ||
              sec.kind === "scenario_matrix" ||
              sec.kind === "gate_lock") &&
            !sec.disabledReason
          ) {
            issues.push({
              path: `${p}.inspectorSections[${j}].disabledReason`,
              message: "Mutating primitive must declare disabledReason in read_only_observer mode",
            });
          }
          if (sec.kind === "custom_actions") {
            for (const act of sec.actions) {
              if (!act.readOnly && !act.disabledReason) {
                issues.push({
                  path: `${p}.inspectorSections[${j}].actions.${act.actionId}`,
                  message: "Mutating custom action must declare disabledReason in read_only_observer mode",
                });
              }
            }
          }
        }
      }
    }
  }

  for (const [stratum, count] of countsByStratum.entries()) {
    if (count > 16) {
      issues.push({
        path: `$.topology.nodes(${stratum})`,
        message: `Spaghetti guard violated: ${count} unclustered primary nodes > 16 ceiling`,
      });
    }
  }

  for (let i = 0; i < s.topology.edges.length; i++) {
    const e = s.topology.edges[i];
    if (!nodeIds.has(e.fromId) || !nodeIds.has(e.toId)) {
      issues.push({
        path: `$.topology.edges[${i}]`,
        message: `Edge ${e.id} references missing endpoint (${e.fromId} -> ${e.toId})`,
      });
    }
  }

  return issues;
}
