import { createHash } from "node:crypto";
import type {
  AidlcCommand,
  AuditRevisionSummary,
  CanonicalSnapshot,
  FencePolicy,
  InspectorSection,
  NodeVisualState,
  QueueItem,
  TopologyEdge,
  TopologyNode,
  WriteMode,
} from "../protocol/v1";

const READ_ONLY = process.argv.includes("--read-only") || process.env.TERN_AIDLC_READ_ONLY === "1";
const INJECT_UNKNOWN = process.env.TCK_INJECT_UNKNOWN_STAGE === "1";

const SPACES = [
  { id: "us-east-core", label: "US-East · Core", group: "US-EAST" },
  { id: "eu-west-iso", label: "EU-West · Isolated", group: "EU-WEST" },
  { id: "platform-ops", label: "Platform · Ops", group: "OPS" },
];

function sha16(data: unknown): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 16);
}

interface DemoState {
  revision: number;
  activeSpaceId: string;
  selectedBranchId: string;
  scrubRev: string;
  haloExpanded: boolean;
  staleFault: boolean;
  locked: boolean;
  lockedRef: string | null;
  lockedHash: string | null;
  tuners: { burstThreshold: number; saturationPct: number; staleCutoffSec: number; includeP99Strip: boolean };
  verifiedScenarios: Record<string, boolean>;
  decisions: Record<string, string | null>;
  fenceOverrides: Record<string, FencePolicy>;
  blockerCleared: boolean;
  revisions: AuditRevisionSummary[];
}

export class SampleServiceAdapter {
  private writeMode: WriteMode = READ_ONLY ? "read_only_observer" : "interactive_write";
  private st: DemoState = {
    revision: 1,
    activeSpaceId: "us-east-core",
    selectedBranchId: "cap_fraud_scorer",
    scrubRev: "live",
    haloExpanded: false,
    staleFault: false,
    locked: false,
    lockedRef: null,
    lockedHash: null,
    tuners: { burstThreshold: 2.1, saturationPct: 80, staleCutoffSec: 5, includeP99Strip: true },
    verifiedScenarios: { steady: true, burst: false, delayed: false },
    decisions: { dec_d: "Freeze alerts into amber Stale Guard and alert ops", dec_f: null, dec_h: "Publish zero-PII rule blueprint" },
    fenceOverrides: {},
    blockerCleared: false,
    revisions: [],
  };

  private roReason(): string | undefined {
    return this.writeMode === "read_only_observer" ? "Disabled in Read-Only Observer Mode" : undefined;
  }

  buildSnapshot(): CanonicalSnapshot {
    const nowIso = "2026-12-14T06:30:00Z";
    const isLocked = this.st.locked;
    const regime = isLocked ? "operations" : "inception";

    const verifiedCount = Object.values(this.st.verifiedScenarios).filter(Boolean).length;
    const decisionKeys = Object.keys(this.st.decisions);
    const resolvedCount = decisionKeys.filter((k) => Boolean(this.st.decisions[k])).length;
    const readyToLock = !isLocked && verifiedCount === 3 && resolvedCount === decisionKeys.length;

    const previewIntentHash = this.st.lockedHash ?? sha16({ tuners: this.st.tuners, decisions: this.st.decisions, scenarios: this.st.verifiedScenarios });
    const previewTopologyHash = sha16({ space: this.st.activeSpaceId, fences: this.st.fenceOverrides, blocker: this.st.blockerCleared });

    const capBranches = [
      {
        id: "cap_auth_cache",
        code: "C1",
        state: "live_adopted" as NodeVisualState,
        lane: 0,
        title: "Checkout Auth Token Cache",
        purpose: "Low-latency token validation cache serving 98% of edge checkout calls.",
        adoption: 98,
      },
      {
        id: "cap_fraud_scorer",
        code: "C2",
        state: (isLocked ? "live_adopted" : "negative_space") as NodeVisualState,
        lane: isLocked ? 0 : 1,
        title: "Real-Time Velocity Anomaly Scorer",
        purpose: "Crosses incoming request velocity against queue saturation before checkout timeouts.",
        adoption: isLocked ? 91 : null,
      },
      {
        id: "cap_legacy_import",
        code: "C3",
        state: (this.st.blockerCleared ? "negative_space" : "management_blocker") as NodeVisualState,
        lane: this.st.blockerCleared ? 1 : 2,
        title: "Catalog Batch Feed Replacement",
        purpose: "Replaces nightly CSV drop with a clean event stream once upstream schema is approved.",
        adoption: null,
      },
    ];

    const nodes: TopologyNode[] = [];
    const edges: TopologyEdge[] = [];
    const queue: QueueItem[] = [];

    for (let i = 0; i < capBranches.length; i++) {
      const b = capBranches[i];
      const sections: InspectorSection[] = [
        {
          kind: "artifact_slot",
          id: `kv_${b.id}`,
          title: "Capability Summary",
          format: "kv_pairs",
          content: [
            { key: "Region Space", value: this.st.activeSpaceId },
            { key: "Daily Usage", value: b.adoption != null ? `${b.adoption}%` : "Pre-release" },
            { key: "Runtime Cost", value: "$0 / event (deterministic)" },
          ],
        },
        {
          kind: "artifact_slot",
          id: `lin_${b.id}`,
          title: "Verified Outcome Attribution",
          format: "lineage_chain",
          content: [
            { stage: "EVT-10421 (checkout-v2)", status: "linked", value: "4m lead · latency saved" },
            { stage: "EVT-10488 (checkout-v2)", status: "linked", value: "2m lead · timeout avoided" },
            { stage: "EVT-10509 (catalog-sync)", status: "null", value: "NULL" },
          ],
        },
      ];
      if (b.state === "management_blocker") {
        sections.push({
          kind: "custom_actions",
          id: `unblock_${b.id}`,
          title: "Prerequisite Sign-Off",
          actions: [
            { actionId: "approve_blocker", label: "Approve Clean Stream", variant: "primary", disabledReason: this.roReason() },
          ],
        });
      }

      nodes.push({
        id: b.id,
        stratum: "Z0_CAPABILITY",
        parentId: null,
        engineKind: "capability_branch",
        code: b.code,
        lane: b.lane,
        order: i + 1,
        state: b.state,
        deltaOp: b.state === "live_adopted" ? "unchanged" : b.state === "management_blocker" ? "blocked" : "added",
        badgeText: b.adoption != null ? `${b.adoption}% daily` : b.state === "management_blocker" ? "Blocked" : "Gap",
        roleCopy: {
          business: { title: b.title, subtitle: b.purpose },
          architecture: { title: b.title, subtitle: `${this.st.activeSpaceId} · deterministic service topology` },
          engineering: { title: b.title, subtitle: `cap:${b.id} · ref:${this.st.lockedRef ?? "draft"}` },
        },
        inspectorSections: sections,
        bindings: { specHash: isLocked ? previewIntentHash : undefined },
      });

      queue.push({
        id: `q_${b.id}`,
        nodeId: b.id,
        stratum: "Z0_CAPABILITY",
        statusTone: b.state === "live_adopted" ? "green" : b.state === "management_blocker" ? "amber" : "blue",
        statusLabel: b.state === "live_adopted" ? "Live" : b.state === "management_blocker" ? "Blocked" : "Gap",
        progressText: b.adoption != null ? `${b.adoption}% daily use` : "Open review",
        roleCopy: {
          business: { title: b.title, subtitle: b.purpose },
          architecture: { title: b.title, subtitle: this.st.activeSpaceId },
          engineering: { title: b.title, subtitle: b.id },
        },
      });
    }

    // Z1 System Delta River (6 stations across 4 semantic lanes)
    const riverStations = [
      { id: "sv_A", code: "A", lane: 0, title: "Edge Event Bus", summary: "Normalized checkout request events.", state: "live_adopted" as NodeVisualState, defaultFence: "unscoped" as FencePolicy, deps: [] },
      { id: "sv_B", code: "B", lane: 0, title: "Identity & Ledger Store", summary: "Strictly read-only account & capacity source.", state: "live_adopted" as NodeVisualState, defaultFence: "read_only_fence" as FencePolicy, deps: [] },
      { id: "sv_C", code: "C", lane: 1, title: "Velocity Anomaly Engine", summary: "Deterministic burst vs saturation evaluator.", state: (isLocked ? "live_adopted" : "negative_space") as NodeVisualState, defaultFence: "allowed_edit" as FencePolicy, deps: ["sv_A", "sv_B"] },
      { id: "sv_D", code: "D", lane: 2, title: "Operator Console Card", summary: "Calm exception card with automatic stale guard.", state: (isLocked ? "live_adopted" : "negative_space") as NodeVisualState, defaultFence: "allowed_edit" as FencePolicy, deps: ["sv_C"] },
      { id: "sv_F", code: "F", lane: 3, title: "Operations Rollup Sink", summary: "Daily anonymized burst frequency summary.", state: (isLocked ? "live_adopted" : "negative_space") as NodeVisualState, defaultFence: "unscoped" as FencePolicy, deps: ["sv_D"] },
      { id: "sv_H", code: "H", lane: 3, title: "Zero-PII Region Blueprint", summary: "Closed-enum rule template carrying 0 customer bytes.", state: (isLocked ? "live_adopted" : "negative_space") as NodeVisualState, defaultFence: "read_only_fence" as FencePolicy, deps: ["sv_D", "sv_F"] },
    ];

    for (let i = 0; i < riverStations.length; i++) {
      const s = riverStations[i];
      const fence = this.st.fenceOverrides[s.id] ?? s.defaultFence;
      nodes.push({
        id: s.id,
        stratum: "Z1_SYSTEM",
        parentId: "cap_fraud_scorer",
        engineKind: "service_node",
        code: s.code,
        lane: s.lane,
        order: i + 1,
        state: s.state,
        fencePolicy: fence,
        deltaOp: s.state === "live_adopted" ? "unchanged" : "added",
        badgeText: fence === "read_only_fence" ? "Read-Only" : s.code === "H" ? "0-PII" : s.state === "live_adopted" ? "Live" : "New",
        roleCopy: {
          business: { title: s.title, subtitle: s.summary },
          architecture: { title: `${s.code} · ${s.title}`, subtitle: fence === "read_only_fence" ? "Hard read-only fence enforced" : "Standard service hop" },
          engineering: { title: `${s.code} · ${s.title}`, subtitle: `lane:${s.lane} · deps:[${s.deps.join(",")}]` },
        },
        inspectorSections: [
          {
            kind: "choice_card",
            id: `fence_choice_${s.id}`,
            stageTag: "Executable Fence",
            title: "Service Boundary Policy",
            prompt: "Controls whether autonomous construction may write inside this service boundary.",
            options: [
              { id: "allowed_edit", label: "Allowed Build Scope" },
              { id: "read_only_fence", label: "Read-Only Fence (Hard Block)" },
              { id: "forbidden", label: "Forbidden Boundary" },
              { id: "unscoped", label: "Unscoped Baseline" },
            ],
            selectedIds: [fence],
            resolved: true,
            disabledReason: this.roReason(),
          },
        ],
        bindings: {},
      });
      for (const dep of s.deps) {
        edges.push({
          id: `e_${dep}_${s.id}`,
          fromId: dep,
          toId: s.id,
          relation: "flows_to",
          zeroDataBarrier: s.code === "H",
          driftState: "clean",
        });
      }
    }

    // Z2 Lifecycle Gates & Units
    nodes.push(
      {
        id: "st_scenarios",
        stratum: "Z2_LIFECYCLE",
        parentId: "cap_fraud_scorer",
        engineKind: "stage_scenarios",
        code: "S1",
        lane: 0,
        order: 1,
        state: verifiedCount === 3 ? "live_adopted" : "negative_space",
        badgeText: `${verifiedCount}/3 verified`,
        roleCopy: {
          business: { title: "Thresholds & Scenario Checks", subtitle: `${this.st.tuners.burstThreshold}x burst · ${this.st.tuners.saturationPct}% queue · ${this.st.tuners.staleCutoffSec}s guard` },
          architecture: { title: "Deterministic Rule Calibration", subtitle: `${verifiedCount}/3 scenarios verified` },
          engineering: { title: "Scenario Verifier", subtitle: `burst=${this.st.tuners.burstThreshold}x sat=${this.st.tuners.saturationPct}%` },
        },
        inspectorSections: [
          {
            kind: "tuner_set",
            id: "service_tuners",
            title: "Rule Thresholds",
            disabledReason: this.roReason() ?? (isLocked ? "Locked at Lock Gate" : undefined),
            controls: [
              { id: "burstThreshold", type: "stepper", label: "Burst Pace", value: this.st.tuners.burstThreshold, min: 1.2, max: 4.0, step: 0.1, unit: "x" },
              { id: "saturationPct", type: "stepper", label: "Saturation", value: this.st.tuners.saturationPct, min: 50, max: 95, step: 2, unit: "%" },
              { id: "staleCutoffSec", type: "stepper", label: "Stale Guard", value: this.st.tuners.staleCutoffSec, min: 2, max: 15, step: 1, unit: "s" },
              { id: "includeP99Strip", type: "toggle", label: "P99 Latency Strip", checked: this.st.tuners.includeP99Strip },
            ],
          },
          {
            kind: "scenario_matrix",
            id: "service_scenarios",
            title: "Behavioral Scenarios",
            disabledReason: this.roReason() ?? (isLocked ? "Locked at Lock Gate" : undefined),
            scenarios: [
              { id: "steady", label: "Steady Load", severity: "calm", primaryReadout: "1.1x", secondaryReadout: "48%", callout: "No operator noise during balanced traffic.", verified: this.st.verifiedScenarios.steady },
              { id: "burst", label: "Traffic Burst", severity: "dislocation", primaryReadout: "2.7x", secondaryReadout: "87%", callout: "Highlights anomaly ahead of queue saturation.", verified: this.st.verifiedScenarios.burst },
              { id: "delayed", label: "Delayed Feed", severity: "stale", primaryReadout: "FROZEN", secondaryReadout: "11s lag", callout: "Suppresses alerts automatically past stale cutoff.", verified: this.st.verifiedScenarios.delayed },
            ],
          },
        ],
        bindings: {},
      },
      {
        id: "st_decisions",
        stratum: "Z2_LIFECYCLE",
        parentId: "cap_fraud_scorer",
        engineKind: "stage_decisions",
        code: "S2",
        lane: 0,
        order: 2,
        state: resolvedCount === decisionKeys.length ? "live_adopted" : "negative_space",
        badgeText: `${resolvedCount}/${decisionKeys.length} resolved`,
        roleCopy: {
          business: { title: "Downstream Governance Choices", subtitle: `${resolvedCount} of ${decisionKeys.length} decisions ratified` },
          architecture: { title: "Impact Decisions", subtitle: `${resolvedCount}/${decisionKeys.length} confirmed` },
          engineering: { title: "Decision Records", subtitle: "Typed decision set" },
        },
        inspectorSections: [
          {
            kind: "choice_card",
            id: "dec_f",
            stageTag: "Stage F · Ops Rollup",
            title: "Operations Daily Rollup",
            prompt: "Should triggered velocity anomalies appear in the daily operations summary?",
            options: [
              { id: "opt_0", label: "Yes, include anonymized trigger count and duration" },
              { id: "opt_1", label: "No, keep strictly on real-time console" },
            ],
            selectedIds: this.st.decisions.dec_f ? ["opt_0"] : [],
            resolved: Boolean(this.st.decisions.dec_f),
            disabledReason: this.roReason() ?? (isLocked ? "Locked at Lock Gate" : undefined),
          },
        ],
        bindings: {},
      },
      {
        id: "gate_lock_main",
        stratum: "Z2_LIFECYCLE",
        parentId: "cap_fraud_scorer",
        engineKind: "lock_gate",
        code: "LOCK",
        lane: 1,
        order: 1,
        state: isLocked ? "locked_contract" : readyToLock ? "negative_space" : "management_blocker",
        badgeText: isLocked ? (this.st.lockedRef ?? "Locked") : readyToLock ? "Ready" : "Pending",
        roleCopy: {
          business: { title: "Lock & Release Specification", subtitle: isLocked ? `Sealed under ${this.st.lockedRef}` : "Verify scenarios & decisions to seal" },
          architecture: { title: "Dual SHA-256 Lock Gate", subtitle: isLocked ? `Sealed · ${previewIntentHash}` : "Plan-Once Lock Gate" },
          engineering: { title: `Spec Lock · ${previewIntentHash}`, subtitle: `topo:${previewTopologyHash}` },
        },
        inspectorSections: [
          {
            kind: "gate_lock",
            id: "gate_lock_main",
            title: "Plan-Once Specification Lock",
            gateState: isLocked ? "locked" : readyToLock ? "ready" : "pending",
            checklist: [
              { label: "Behavioral scenarios", met: verifiedCount === 3, detail: `${verifiedCount} of 3 verified` },
              { label: "Downstream decisions", met: resolvedCount === decisionKeys.length, detail: `${resolvedCount} of ${decisionKeys.length} confirmed` },
              { label: "Zero-token deterministic execution", met: true, detail: "$0 / event" },
            ],
            previewIntentHash,
            previewTopologyHash,
            confirmWarning: "Seals SHA-256 intent & topology contract and deploys deterministic service monitor.",
            primaryLabel: isLocked ? "Sealed & Active" : "Lock & Deploy",
            disabledReason: this.roReason(),
          },
        ],
        bindings: { specHash: previewIntentHash },
      },
      {
        id: "unit_svc_1",
        stratum: "Z2_LIFECYCLE",
        parentId: "cap_fraud_scorer",
        engineKind: "unit",
        code: "U1",
        lane: 2,
        order: 1,
        state: isLocked ? "live_adopted" : "negative_space",
        badgeText: isLocked ? "Deployed" : "Wave 1",
        roleCopy: {
          business: { title: "Deterministic Velocity Monitor", subtitle: isLocked ? "Running live" : "Ready on lock" },
          architecture: { title: "Service Adapter Unit", subtitle: "Read-only store fence active" },
          engineering: { title: "U1 · velocity-scorer", subtitle: `spec:${previewIntentHash}` },
        },
        inspectorSections: [],
        bindings: { specHash: previewIntentHash },
      }
    );

    if (INJECT_UNKNOWN) {
      nodes.push({
        id: "S_FUTURE_99",
        stratum: "Z2_LIFECYCLE",
        parentId: "cap_fraud_scorer",
        engineKind: "unknown_future_stage",
        code: "S99",
        lane: 0,
        order: 9,
        state: "negative_space",
        badgeText: "Custom Stage",
        roleCopy: {
          business: { title: "Future Compliance Stage", subtitle: "Unknown stage rendered cleanly" },
          architecture: { title: "S_FUTURE_99 · Fallback", subtitle: "Generic ArtifactSlot fallback" },
          engineering: { title: "S_FUTURE_99", subtitle: "Unknown-stage passthrough" },
        },
        inspectorSections: [
          { kind: "artifact_slot", id: "fut_99", title: "Unknown Stage Payload", format: "markdown", content: "Rendered safely via ArtifactSlot fallback." },
        ],
        bindings: {},
      });
    }

    edges.push(
      { id: "e_s1_lock", fromId: "st_scenarios", toId: "gate_lock_main", relation: "governs", driftState: "clean" },
      { id: "e_s2_lock", fromId: "st_decisions", toId: "gate_lock_main", relation: "governs", driftState: "clean" },
      { id: "e_lock_u1", fromId: "gate_lock_main", toId: "unit_svc_1", relation: "depends_on", driftState: "clean" }
    );

    // Z3 Live Execution Monitor
    nodes.push({
      id: "exec_mon_1",
      stratum: "Z3_EXECUTION",
      parentId: "unit_svc_1",
      engineKind: "agent_execution",
      code: "M1",
      lane: this.st.staleFault ? 1 : 3,
      order: 1,
      state: this.st.staleFault ? "drift_blocked" : "live_adopted",
      badgeText: this.st.staleFault ? "Stale Guard" : "2.4x / 84%",
      roleCopy: {
        business: { title: "Checkout Velocity Monitor", subtitle: this.st.staleFault ? "Suppressed by stale-feed circuit breaker" : "Healthy deterministic evaluation" },
        architecture: { title: "Live Stream Monitor", subtitle: "Edge Event Bus + Read-Only Identity Store" },
        engineering: { title: "M1 · velocity-monitor", subtitle: `lag:${this.st.staleFault ? "12s" : "180ms"}` },
      },
      inspectorSections: [
        {
          kind: "custom_actions",
          id: "mon_acts",
          title: "Monitor Controls",
          actions: [
            {
              actionId: "toggle_stale",
              label: this.st.staleFault ? "Clear Stale Fault" : "Simulate Stale Feed Drill",
              variant: this.st.staleFault ? "danger" : "soft",
              disabledReason: this.roReason(),
            },
          ],
        },
      ],
      bindings: {},
    });

    if (this.st.revisions.length === 0) {
      this.st.revisions.push({
        id: "r1",
        ordinal: 1,
        label: "Baseline",
        occurredAtIso: nowIso,
        regime,
        intentHash: isLocked ? previewIntentHash : null,
        topologyHash: isLocked ? previewTopologyHash : null,
        summary: `Connected to ${this.st.activeSpaceId}.`,
        nodeStates: Object.fromEntries(nodes.map((n) => [n.id, n.state])),
        driftCount: this.st.staleFault ? 1 : 0,
      });
    }

    const activeDrifts = this.st.staleFault
      ? [
          {
            id: "stale_drill",
            unitNodeId: "exec_mon_1",
            kind: "verification_failure" as const,
            severity: "crimson" as const,
            occurredAtIso: nowIso,
            roleMessage: {
              business: "Stale-feed circuit breaker active: directional alerts suppressed automatically.",
              architecture: "Upstream telemetry lag exceeded 5s cutoff.",
              engineering: "staleFault=true -> alerts suppressed.",
            },
            resolutions: [{ id: "revert_and_resume" as const, label: "Restore live feed & resume", detail: "Clears simulated stale fault" }],
          },
        ]
      : [];

    const stateHash = sha16({
      rev: this.st.revision,
      space: this.st.activeSpaceId,
      nodes: nodes.map((n) => [n.id, n.state, n.badgeText]),
      edges: edges.map((e) => [e.id, e.driftState]),
      stale: this.st.staleFault,
    });

    return {
      protocolVersion: "1.0",
      revision: this.st.revision,
      stateHash,
      serverTimeIso: nowIso,
      capabilities: {
        protocolVersion: "1.0",
        adapterId: "sample-service-adapter",
        engineDisplayName: "Service Mesh Engine",
        writeMode: this.writeMode,
        supportedZooms: ["Z0_CAPABILITY", "Z1_SYSTEM", "Z2_LIFECYCLE", "Z3_EXECUTION"],
        supportedAddendums: ["unified", "lifecycle", "blast_radius", "lineage", "live_workspace"],
        supportedRoles: ["business", "architecture", "engineering"],
        features: {
          driftBoundaryCheck: true,
          driftContractCheck: true,
          driftEscalationCheck: false,
          driftVerificationCheck: true,
          whiteboardSync: true,
          timeScrubber: true,
          commandLensSync: true,
        },
        connectors: [{ id: "mesh", label: "Event Stream", status: this.st.staleFault ? "degraded" : "connected" }],
      },
      spaces: SPACES,
      activeSpaceId: this.st.activeSpaceId,
      activeIntentId: this.st.selectedBranchId,
      regime,
      lockStatus: {
        locked: isLocked,
        intentHash: isLocked ? previewIntentHash : null,
        topologyHash: isLocked ? previewTopologyHash : null,
        lockedAtIso: isLocked ? nowIso : null,
        signOffs: isLocked ? [{ role: "business", actor: "Team Lead", signedAtIso: nowIso }] : [],
      },
      activeDrifts,
      topology: {
        lanes: {
          Z0_CAPABILITY: ["Live Adopted", "Active & Gaps", "Blocked", "Archived"],
          Z1_SYSTEM: ["Event Sources", "Core Pipes", "Operator Surfaces", "Ops & Barriers"],
          Z2_LIFECYCLE: ["Inception Review", "Plan-Once Lock", "Service Units", "Operations"],
          Z3_EXECUTION: ["Active", "Guarded / Paused", "Queued", "Healthy Live"],
        },
        nodes,
        edges,
        hiddenHaloCount: this.st.haloExpanded ? 0 : 14,
      },
      queue,
      revisions: this.st.revisions,
      footerMetrics: [
        { label: "Transport", value: "Zero-port stdio" },
        { label: "Runtime Cost", value: "$0 / event" },
        { label: "Cross-Region Leaks", value: "0 bytes" },
      ],
    };
  }

  handleCommand(cmd: AidlcCommand): { ok: boolean; result?: unknown; error?: string } {
    if (cmd.cmd === "select_space") {
      this.st.activeSpaceId = cmd.spaceId;
      if (cmd.intentId) this.st.selectedBranchId = cmd.intentId;
      this.st.revision++;
      return { ok: true, result: { spaceId: this.st.activeSpaceId } };
    }
    if (cmd.cmd === "scrub_revision") {
      this.st.scrubRev = cmd.revisionId;
      return { ok: true, result: { revisionId: cmd.revisionId } };
    }
    if (cmd.cmd === "edit_topology" && cmd.op === "expand_halo") {
      this.st.haloExpanded = !this.st.haloExpanded;
      return { ok: true, result: { haloExpanded: this.st.haloExpanded } };
    }

    if (this.writeMode === "read_only_observer") {
      return { ok: false, error: "Write blocked: adapter is running in read_only_observer mode" };
    }
    if ("expectedRevision" in cmd && cmd.expectedRevision !== this.st.revision) {
      return { ok: false, error: `Stale revision (${cmd.expectedRevision} vs ${this.st.revision})` };
    }

    if (cmd.cmd === "answer_choice") {
      if (cmd.sectionId.startsWith("fence_choice_")) {
        const sid = cmd.sectionId.replace(/^fence_choice_/, "");
        this.st.fenceOverrides[sid] = (cmd.selectedIds[0] as FencePolicy) ?? "unscoped";
        this.st.revision++;
        return { ok: true };
      }
      this.st.decisions[cmd.sectionId] = cmd.selectedIds[0] ?? cmd.customText ?? "confirmed";
      this.st.revision++;
      return { ok: true };
    }

    if (cmd.cmd === "update_tuners") {
      Object.assign(this.st.tuners, cmd.values);
      this.st.revision++;
      return { ok: true };
    }

    if (cmd.cmd === "verify_scenario") {
      this.st.verifiedScenarios[cmd.scenarioId] = true;
      this.st.revision++;
      return { ok: true };
    }

    if (cmd.cmd === "edit_topology" && cmd.op === "set_fence") {
      const cur = this.st.fenceOverrides[cmd.targetId] ?? "unscoped";
      const next: Record<FencePolicy, FencePolicy> = {
        unscoped: "allowed_edit",
        allowed_edit: "read_only_fence",
        read_only_fence: "forbidden",
        forbidden: "unscoped",
      };
      this.st.fenceOverrides[cmd.targetId] = next[cur];
      this.st.revision++;
      return { ok: true };
    }

    if (cmd.cmd === "ratify_gate") {
      this.st.locked = true;
      this.st.lockedRef = "REL-" + cmd.expectedIntentHash.slice(0, 6).toUpperCase();
      this.st.lockedHash = cmd.expectedIntentHash;
      this.st.revision++;
      return { ok: true, result: { lockedRef: this.st.lockedRef } };
    }

    if (cmd.cmd === "resolve_drift") {
      this.st.staleFault = false;
      this.st.revision++;
      return { ok: true };
    }

    if (cmd.cmd === "invoke_custom") {
      if (cmd.actionId === "approve_blocker") {
        this.st.blockerCleared = true;
        this.st.revision++;
        return { ok: true };
      }
      if (cmd.actionId === "toggle_stale") {
        this.st.staleFault = !this.st.staleFault;
        this.st.revision++;
        return { ok: true };
      }
    }

    return { ok: false, error: `Unsupported command ${cmd.cmd}` };
  }
}

async function runStdio(adapter: SampleServiceAdapter) {
  const push = () => {
    process.stdout.write(JSON.stringify({ type: "snapshot", snapshot: adapter.buildSnapshot() }) + "\n");
  };
  push();
  const interval = setInterval(push, 2500);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    let idx = buf.indexOf("\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as { id: number; command: AidlcCommand };
          const res = adapter.handleCommand(msg.command);
          process.stdout.write(JSON.stringify({ type: "response", id: msg.id, ...res }) + "\n");
          if (res.ok) push();
        } catch (err) {
          process.stdout.write(JSON.stringify({ type: "error", error: String(err) }) + "\n");
        }
      }
      idx = buf.indexOf("\n");
    }
  }
  clearInterval(interval);
}

function runHttp(adapter: SampleServiceAdapter, port: number) {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const enc = new TextEncoder();
  const broadcast = () => {
    const frame = enc.encode(JSON.stringify({ type: "snapshot", snapshot: adapter.buildSnapshot() }) + "\n");
    for (const c of clients) {
      try {
        c.enqueue(frame);
      } catch {
        clients.delete(c);
      }
    }
  };
  setInterval(broadcast, 2500);
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/v1/aidlc/snapshot") {
        return Response.json(adapter.buildSnapshot());
      }
      if (req.method === "GET" && url.pathname === "/v1/aidlc/stream") {
        let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrlRef = ctrl;
            clients.add(ctrl);
            ctrl.enqueue(enc.encode(JSON.stringify({ type: "snapshot", snapshot: adapter.buildSnapshot() }) + "\n"));
          },
          cancel() {
            if (ctrlRef) clients.delete(ctrlRef);
          },
        });
        return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
      }
      if (req.method === "POST" && url.pathname === "/v1/aidlc/command") {
        const cmd = (await req.json()) as AidlcCommand;
        const res = adapter.handleCommand(cmd);
        if (res.ok) broadcast();
        return Response.json(res, { status: res.ok ? 200 : 400 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  console.log(`SampleServiceAdapter listening on http://127.0.0.1:${port}`);
}

if (import.meta.main) {
  const adapter = new SampleServiceAdapter();
  if (process.argv.includes("--stdio")) {
    await runStdio(adapter);
  } else {
    const idx = process.argv.indexOf("--port");
    const port = idx >= 0 ? Number(process.argv[idx + 1]) : Number(process.env.PORT ?? 4320);
    runHttp(adapter, port);
  }
}
