import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type {
  ActiveDirective,
  AuditEvent,
  DirectiveKind,
  PhaseId,
  PhaseStatus,
  RunSnapshot,
  SensorResult,
  StageEntry,
  StageMarker,
  StagePlanMode,
  StageState,
  StageValidity,
  TeamGateSummary,
  TeamIntentCard,
  TeamOwnershipMode,
  TeamQueueBucket,
  TeamUnitSummary,
  TeamWorkspaceSnapshot,
  UnitNode,
} from "../../protocol/aidlc";
import { resolveStudioConfig, type StudioResolvedConfig } from "./config";
import { parseQuestions, patchAnswer, type ParsedQuestion } from "./markdown_patcher";

const MAX_READ = 262_144;
const MAX_SMALL = 65_536;

export interface ScopeMeta {
  id: string;
  tone: "blue" | "orange" | "green" | "purple" | "teal" | "amber";
  useFor: string;
  chain: string;
  stageCount: string;
  humanStops: number;
  stopLabel: string;
  endResult: string;
  gateChoices?: Array<{ label: string; reply: string; primary: boolean }>;
}

export const SCOPES: ScopeMeta[] = [
  {
    id: "build",
    tone: "blue",
    useFor: "New feature",
    chain: "Discover -> Specify -> Build -> Verify",
    stageCount: "5 stages, 8 with setup",
    humanStops: 1,
    stopLabel: "accept the spec",
    endResult: "Code, passing tests, PR",
    gateChoices: [
      { label: "Accept and build on its own", reply: "Accept and build on its own", primary: true },
      {
        label: "Accept, review each Construction stage",
        reply: "Accept, but review each Construction stage",
        primary: false,
      },
      {
        label: "Change it, then build on its own",
        reply: "Change it, then build on its own",
        primary: false,
      },
    ],
  },
  {
    id: "fix",
    tone: "orange",
    useFor: "Bug, patch, small change",
    chain: "Repair Brief -> Build -> Verify",
    stageCount: "3 stages, 6 with setup",
    humanStops: 1,
    stopLabel: "approve the code plan",
    endResult: "Code, regression pinned before edit, PR",
    gateChoices: [
      { label: "Approve Plan", reply: "Approve Plan", primary: true },
      { label: "Request Changes", reply: "Request Changes", primary: false },
      { label: "I'll edit the files", reply: "I'll edit the files", primary: false },
    ],
  },
  {
    id: "discover",
    tone: "green",
    useFor: "What is being asked and what would it take?",
    chain: "Discover -> Specify",
    stageCount: "3 stages, 6 with setup",
    humanStops: 0,
    stopLabel: "none",
    endResult: "Cited specification and no code",
  },
  {
    id: "review",
    tone: "purple",
    useFor: "Review one PR",
    chain: "Intake -> Route -> Lens review -> Verify -> Report",
    stageCount: "5 stages, 8 with setup",
    humanStops: 0,
    stopLabel: "person posts comment",
    endResult: "Review report and comment text",
  },
  {
    id: "test",
    tone: "teal",
    useFor: "Check existing behaviour",
    chain: "Target -> Exercise -> Evidence",
    stageCount: "3 stages, 6 with setup",
    humanStops: 0,
    stopLabel: "asks before disruptive runs",
    endResult: "Classified TF-n findings for fix",
  },
  {
    id: "deploy",
    tone: "amber",
    useFor: "Release one version to production",
    chain: "Intake -> Build -> Rehearse -> Change -> Execute -> Verify",
    stageCount: "6 stages, 9 with setup",
    humanStops: 0,
    stopLabel: "confirms each production action",
    endResult: "Evidence ledger and six release documents",
  },
];

export const PHASES: Array<{ id: PhaseId; label: string; folder: string | null }> = [
  { id: "initialization", label: "Phase 0 · Initialization", folder: null },
  { id: "ideation", label: "Phase 1 · Ideation", folder: "ideation" },
  { id: "inception", label: "Phase 2 · Inception", folder: "inception" },
  { id: "construction", label: "Phase 3 · Construction", folder: "construction" },
  { id: "operation", label: "Phase 4 · Operation", folder: "operation" },
];

export interface StageCatalogEntry {
  num: string;
  slug: string;
  title: string;
  phase: PhaseId;
  agent: string;
  standalone?: boolean;
}

export const STAGES: StageCatalogEntry[] = [
  { num: "0.1", slug: "workspace-scaffold", title: "Workspace Scaffold", phase: "initialization", agent: "Automatic" },
  { num: "0.2", slug: "workspace-detection", title: "Workspace Detection", phase: "initialization", agent: "Automatic" },
  { num: "0.3", slug: "state-init", title: "State Initialization", phase: "initialization", agent: "Automatic" },
  { num: "1.0", slug: "discovery-interview", title: "Discovery Interview", phase: "ideation", agent: "Product agent" },
  { num: "1.1", slug: "retrospective", title: "Retrospective", phase: "ideation", agent: "Product agent", standalone: true },
  { num: "1.2", slug: "ticket-ops-extract", title: "Ticket Extraction", phase: "ideation", agent: "Product agent", standalone: true },
  { num: "1.3", slug: "ticket-ops-enrich", title: "Ticket Context Enrichment", phase: "ideation", agent: "Product agent", standalone: true },
  { num: "1.4", slug: "ticket-ops-synthesize", title: "Ticket Requirement Synthesis", phase: "ideation", agent: "Product agent", standalone: true },
  { num: "1.5", slug: "ticket-ops-challenge", title: "Ticket Evidence Challenge", phase: "ideation", agent: "Developer agent", standalone: true },
  { num: "1.6", slug: "ticket-ops-converge", title: "Ticket Specification Compilation", phase: "ideation", agent: "Product agent", standalone: true },
  { num: "2.1", slug: "reverse-engineering", title: "Reverse Engineering", phase: "inception", agent: "Developer / Architect" },
  { num: "2.2", slug: "requirements-analysis", title: "Specification and Plan", phase: "inception", agent: "Product agent" },
  { num: "2.3", slug: "test-target", title: "Test Target", phase: "inception", agent: "Quality agent" },
  { num: "2.4", slug: "repair-brief", title: "Repair Brief", phase: "inception", agent: "Developer agent" },
  { num: "2.5", slug: "deploy-intake", title: "Release Intake", phase: "inception", agent: "Operations agent" },
  { num: "2.6", slug: "pr-intake", title: "PR Intake", phase: "inception", agent: "Reviewer agent" },
  { num: "2.7", slug: "pr-route", title: "PR Route", phase: "inception", agent: "Reviewer agent" },
  { num: "3.1", slug: "code-generation", title: "Code Generation", phase: "construction", agent: "Developer agent" },
  { num: "3.2", slug: "build-and-test", title: "Build and Test", phase: "construction", agent: "Quality agent" },
  { num: "3.3", slug: "test-exercise", title: "Test Exercise", phase: "construction", agent: "Quality agent" },
  { num: "3.4", slug: "test-evidence", title: "Test Evidence", phase: "construction", agent: "Quality agent" },
  { num: "3.5", slug: "deploy-build", title: "Release Build", phase: "construction", agent: "Operations agent" },
  { num: "3.6", slug: "deploy-rehearse", title: "Release Rehearsal", phase: "construction", agent: "Operations agent" },
  { num: "3.7", slug: "deploy-change", title: "Change and Approvals", phase: "construction", agent: "Operations agent" },
  { num: "3.8", slug: "pr-lens-review", title: "PR Lens Review", phase: "construction", agent: "Reviewer agent" },
  { num: "3.9", slug: "pr-verify", title: "PR Verify", phase: "construction", agent: "Reviewer agent" },
  { num: "3.10", slug: "pr-report", title: "PR Report", phase: "construction", agent: "Reviewer agent" },
  { num: "3.11", slug: "test-pro-integration", title: "Cross-Unit Integration Test", phase: "construction", agent: "Quality agent", standalone: true },
  { num: "4.1", slug: "observability-setup", title: "Observability Setup", phase: "operation", agent: "Operations agent", standalone: true },
  { num: "4.2", slug: "performance-validation", title: "Performance Validation", phase: "operation", agent: "Quality agent", standalone: true },
  { num: "4.3", slug: "deploy-execute", title: "Production Deploy", phase: "operation", agent: "Operations agent" },
  { num: "4.4", slug: "deploy-verify", title: "Post-Deploy Verification", phase: "operation", agent: "Operations agent" },
];

export const STANDALONE_COMMANDS = [
  { suffix: "-retrospective", label: "Retrospective", group: "Stand-alone stages", detail: "Product agent question round, send and apply" },
  { suffix: "-ticket-ops-extract", label: "Ticket Ops 1 · Extract", group: "Stand-alone stages", detail: "Extract explicit facts from ticket" },
  { suffix: "-ticket-ops-enrich", label: "Ticket Ops 2 · Enrich", group: "Stand-alone stages", detail: "Enrich ticket with KB and repo context" },
  { suffix: "-ticket-ops-synthesize", label: "Ticket Ops 3 · Synthesize", group: "Stand-alone stages", detail: "Synthesize FR/NFR/AC draft spec" },
  { suffix: "-ticket-ops-challenge", label: "Ticket Ops 4 · Challenge", group: "Stand-alone stages", detail: "Developer agent challenge claims against code" },
  { suffix: "-ticket-ops-converge", label: "Ticket Ops 5 · Converge", group: "Stand-alone stages", detail: "Compile ticket spec for Specification and Plan" },
  { suffix: "-test-pro-integration", label: "Cross-Unit Integration Test", group: "Stand-alone stages", detail: "Quality agent cross-unit contract check" },
  { suffix: "-observability-setup", label: "Observability Setup", group: "Stand-alone stages", detail: "Operations agent golden signals, SLOs, alerts" },
  { suffix: "-performance-validation", label: "Performance Validation", group: "Stand-alone stages", detail: "Quality agent load test and NFR validation" },
];

export const UTILITY_COMMANDS = [
  { suffix: "-bootstrap", label: "Bootstrap workspace", group: "Utility commands", detail: "Configure repos, KB, memory, and seams" },
  { suffix: "-knowledge", label: "Document Knowledge", group: "Utility commands", detail: "Onboard, sync, or review documentkb" },
  { suffix: "-feedback", label: "Feedback report", group: "Utility commands", detail: "Generate and send workflow feedback" },
  { suffix: "-learnings-ledger", label: "Learnings Ledger", group: "Utility commands", detail: "Inspect recorded lessons and promotions" },
  { suffix: "-session-cost", label: "Session Cost & Telemetry", group: "Utility commands", detail: "Runtime summary across phases and sensors" },
];

export interface QuotedArtifactPin {
  id: string;
  kind: "spec" | "question" | "unit" | "sensor" | "finding" | "codekb" | "preview" | "deploy";
  path: string;
  startLine?: number;
  endLine?: number;
  caption: string;
  excerpt: string;
}

export interface QuestionSetView {
  absPath: string;
  relPath: string;
  stageSlug: string;
  questions: ParsedQuestion[];
}

export interface TestCaseEntry {
  id: string;
  ac?: string;
  title: string;
  given?: string;
  when?: string;
  then?: string;
}

export interface TestFindingEntry {
  id: string;
  severity: "high" | "medium" | "low";
  title: string;
  endpointOrModule: string;
  evidence: string;
  suggestedFix: string;
}

export interface RepairBaselineView {
  testName: string;
  command: string;
  pinnedFailureStatus: "failing_before_edit" | "passing_after_edit";
  failureExcerpt: string;
  targetFile?: string;
}

export interface DeployLedgerRow {
  step: string;
  status: string;
  ts: string;
  actor?: string;
  confirmedYes?: boolean;
  detail?: string;
}

export interface TeamGovernanceView {
  sharedIntent: boolean;
  draftPrNumber: string | null;
  draftPrStatus: "open" | "approved" | "none";
  secondReviewerRequired: boolean;
  secondReviewerApprovedBy: string | null;
  formalGates: string[];
  driverLeaseOwner: string | null;
  handoffTarget: string | null;
}

export interface StudioStageEntry extends StageEntry {
  agent: string;
  standalone: boolean;
}

export interface StudioSnapshot extends Omit<RunSnapshot, "stages"> {
  stages: StudioStageEntry[];
  requestText: string | null;
  runtimeGraph: Record<string, unknown> | null;
  questionSets: QuestionSetView[];
  testCases: TestCaseEntry[];
  testFindings: TestFindingEntry[];
  repairBriefText: string | null;
  repairBaseline: RepairBaselineView | null;
  prReviewText: string | null;
  deployLedger: DeployLedgerRow[];
  deployPlanText: string | null;
  requirementsText: string | null;
  boltPlanText: string | null;
  teamGovernance: TeamGovernanceView;
}

const STAGE_BY_SLUG = new Map<string, StageCatalogEntry>(STAGES.map((s) => [s.slug, s]));

const MARKER_TO_STATE: Record<string, StageState> = {
  " ": "pending",
  "-": "active",
  "?": "awaiting_approval",
  R: "revising",
  r: "revising",
  x: "completed",
  X: "completed",
  S: "skipped",
  s: "skipped",
};

function readSafe(path: string, limit = MAX_READ): string | null {
  try {
    if (!existsSync(path)) return null;
    const st = statSync(path);
    if (!st.isFile()) return null;
    const raw = readFileSync(path, "utf-8");
    return raw.length > limit ? raw.slice(0, limit) : raw;
  } catch {
    return null;
  }
}

function readJsonSafe(path: string): unknown {
  const raw = readSafe(path, MAX_READ);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function listDirSafe(path: string): string[] {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) return [];
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function normalizePhaseId(heading: string): PhaseId | null {
  const lower = heading.toLowerCase();
  if (lower.includes("init")) return "initialization";
  if (lower.includes("ideation")) return "ideation";
  if (lower.includes("inception")) return "inception";
  if (lower.includes("construction")) return "construction";
  if (lower.includes("operation")) return "operation";
  return null;
}

interface ParsedStateMd {
  projectInfo: Record<string, string>;
  scopeConfig: Record<string, string>;
  workspaceState: Record<string, string>;
  runtimeState: Record<string, string>;
  phaseStatus: Record<PhaseId, PhaseStatus>;
  stageRows: Array<{
    slug: string;
    phase: PhaseId;
    marker: StageMarker;
    state: StageState;
    plan: StagePlanMode;
    validity?: StageValidity;
  }>;
  stageBySlug: Map<
    string,
    {
      slug: string;
      phase: PhaseId;
      marker: StageMarker;
      state: StageState;
      plan: StagePlanMode;
      validity?: StageValidity;
    }
  >;
  currentStatus: {
    lifecyclePhase: string;
    currentStage: string;
    nextStage: string;
    status: string;
    lastUpdated: string;
  };
  resumePoint: Record<string, string>;
}

function parseStateMd(raw: string | null): ParsedStateMd {
  const out: ParsedStateMd = {
    projectInfo: {},
    scopeConfig: {},
    workspaceState: {},
    runtimeState: {},
    phaseStatus: {
      initialization: "Pending",
      ideation: "Pending",
      inception: "Pending",
      construction: "Pending",
      operation: "Pending",
    },
    stageRows: [],
    stageBySlug: new Map(),
    currentStatus: {
      lifecyclePhase: "",
      currentStage: "",
      nextStage: "",
      status: "Running",
      lastUpdated: "",
    },
    resumePoint: {},
  };
  if (!raw) return out;

  let section = "";
  let curPhase: PhaseId | null = null;

  for (const line of raw.split(/\r?\n/)) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      section = h2[1]!.trim().toLowerCase();
      curPhase = null;
      continue;
    }
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      curPhase = normalizePhaseId(h3[1]!);
      continue;
    }

    if (section.includes("stage progress")) {
      const m = line.match(/^\s*-\s*\[(.)\]\s*(.+)$/);
      if (m) {
        const rawMarker = m[1]!;
        const rest = m[2]!;
        const slugMatch = rest.match(/^`?([a-z0-9-]+)`?\s*(.*)$/);
        if (slugMatch) {
          const slug = slugMatch[1]!;
          const tail = slugMatch[2] ?? "";
          const plan: StagePlanMode = tail.toUpperCase().includes("SKIP") ? "SKIP" : "EXECUTE";
          const lowerTail = tail.toLowerCase();
          let validity: StageValidity | undefined;
          if (lowerTail.includes("needs revalidation")) validity = "needs revalidation";
          else if (lowerTail.includes("stale")) validity = "stale";
          else if (lowerTail.includes("untracked")) validity = "untracked";

          const meta = STAGE_BY_SLUG.get(slug);
          const normChar =
            rawMarker === "X"
              ? "x"
              : rawMarker === "r"
                ? "R"
                : rawMarker === "s"
                  ? "S"
                  : rawMarker;
          const marker = ([" ", "-", "?", "R", "x", "S"].includes(normChar)
            ? normChar
            : " ") as StageMarker;
          const row = {
            slug,
            phase: curPhase || meta?.phase || "inception",
            marker,
            state: MARKER_TO_STATE[normChar] || "pending",
            plan,
            validity,
          };
          out.stageRows.push(row);
          out.stageBySlug.set(slug, row);
        }
      }
    } else {
      const kv = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s*(.*)$/) || line.match(/^\s*-\s*([^:]+):\s*(.*)$/);
      if (kv) {
        const key = kv[1]!.trim();
        const val = kv[2]!.trim();
        if (section.includes("project information")) out.projectInfo[key] = val;
        else if (section.includes("scope configuration")) out.scopeConfig[key] = val;
        else if (section.includes("workspace state")) out.workspaceState[key] = val;
        else if (section.includes("runtime state")) out.runtimeState[key] = val;
        else if (section.includes("phase progress")) {
          const pid = normalizePhaseId(key);
          if (pid && ["Pending", "Active", "Verified", "Skipped"].includes(val)) {
            out.phaseStatus[pid] = val as PhaseStatus;
          }
        } else if (section.includes("current status")) {
          const lk = key.toLowerCase();
          if (lk === "lifecycle phase") out.currentStatus.lifecyclePhase = val;
          else if (lk === "current stage") out.currentStatus.currentStage = val;
          else if (lk === "next stage") out.currentStatus.nextStage = val;
          else if (lk === "status") out.currentStatus.status = val;
          else if (lk === "last updated") out.currentStatus.lastUpdated = val;
        } else if (section.includes("resume")) {
          out.resumePoint[key] = val;
        }
      }
    }
  }

  return out;
}

function artifactKind(name: string): "md" | "json" | "jsonl" | "text" {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md")) return "md";
  if (lower.endsWith(".jsonl")) return "jsonl";
  if (lower.endsWith(".json")) return "json";
  return "text";
}

function collectFiles(
  dir: string,
  relPrefix: string,
  out: Array<{ name: string; relPath: string; absPath: string; kind: "md" | "json" | "jsonl" | "text" }>,
  depth = 0
) {
  if (depth > 2) return;
  for (const entry of listDirSafe(dir)) {
    if (entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
    if (isDir(full)) {
      collectFiles(full, rel, out, depth + 1);
    } else {
      out.push({ name: entry, relPath: rel, absPath: full, kind: artifactKind(entry) });
    }
  }
}

function discoverStageArtifacts(runPath: string, phase: PhaseId, slug: string) {
  const files: Array<{ name: string; relPath: string; absPath: string; kind: "md" | "json" | "jsonl" | "text" }> = [];
  const qFiles: string[] = [];

  if (phase === "initialization") {
    for (const rootName of ["project-description.json", "aidlc-state.md", "runtime-graph.json"]) {
      const p = join(runPath, rootName);
      if (existsSync(p)) {
        files.push({ name: rootName, relPath: rootName, absPath: p, kind: artifactKind(rootName) });
      }
    }
    return { files, qFiles };
  }

  const directDir = join(runPath, phase, slug);
  if (isDir(directDir)) {
    collectFiles(directDir, `${phase}/${slug}`, files, 0);
  }

  if (slug === "code-generation" && isDir(join(runPath, "construction"))) {
    for (const sub of listDirSafe(join(runPath, "construction"))) {
      const unitCg = join(runPath, "construction", sub, "code-generation");
      if (isDir(unitCg)) {
        collectFiles(unitCg, `construction/${sub}/code-generation`, files, 0);
      }
    }
  }

  if (slug === "requirements-analysis") {
    for (const topFile of ["spec-summary.md", "verification-command.txt"]) {
      const p = join(runPath, topFile);
      if (existsSync(p)) {
        files.push({ name: topFile, relPath: topFile, absPath: p, kind: artifactKind(topFile) });
      }
    }
  } else if (slug.startsWith("deploy-")) {
    const ledger = join(runPath, "deploy-ledger.jsonl");
    if (existsSync(ledger)) {
      files.push({ name: "deploy-ledger.jsonl", relPath: "deploy-ledger.jsonl", absPath: ledger, kind: "jsonl" });
    }
  }

  for (const f of files) {
    if (f.name.toLowerCase().includes("questions.md")) {
      qFiles.push(f.absPath);
    }
  }

  return { files, qFiles };
}

function readSensorsForStage(engineDir: string, slug: string): SensorResult[] {
  const dir = join(engineDir, "sensors", slug);
  const out: SensorResult[] = [];
  if (!isDir(dir)) return out;
  for (const entry of listDirSafe(dir)) {
    const full = join(dir, entry);
    if (isDir(full)) continue;
    const parsed = readJsonSafe(full) as Record<string, unknown> | null;
    const baseName = entry.replace(/\.json$/, "");
    if (parsed && typeof parsed === "object") {
      let st = String(
        parsed.status ??
          parsed.result ??
          (parsed.passed === true ? "passed" : parsed.passed === false ? "failed" : "unknown")
      ).toLowerCase();
      if (st === "pass" || st === "ok") st = "passed";
      if (st === "fail" || st === "error" || st === "blocked") st = "failed";
      const normStatus = (["passed", "failed", "warn", "skipped", "unknown"].includes(st)
        ? st
        : "unknown") as SensorResult["status"];
      out.push({
        name: String(parsed.sensor ?? parsed.name ?? baseName),
        status: normStatus,
        blocking:
          parsed.blocking === true ||
          ["contract-change-gate", "delivery-readiness", "acceptance-evidence", "contract-run-gate"].includes(baseName),
        summary: typeof (parsed.summary ?? parsed.message ?? parsed.reason) === "string"
          ? String(parsed.summary ?? parsed.message ?? parsed.reason)
          : undefined,
        path: full,
      });
    } else {
      out.push({ name: baseName, status: "unknown", blocking: false, path: full });
    }
  }
  return out;
}

function parseUnits(runPath: string): UnitNode[] {
  const reqDir = join(runPath, "inception", "requirements-analysis");
  const uowRaw = readSafe(join(reqDir, "unit-of-work.md"), MAX_SMALL);
  const depRaw = readSafe(join(reqDir, "unit-of-work-dependency.md"), MAX_SMALL);
  const mapRaw = readSafe(join(reqDir, "unit-of-work-story-map.md"), MAX_SMALL);
  const leasesRaw = readJsonSafe(join(runPath, ".aidlc-engine", "unit-leases.json")) as Record<
    string,
    { owner?: string; status?: string }
  > | null;
  if (!uowRaw && !depRaw) return [];

  const units: UnitNode[] = [];
  const byId = new Map<string, UnitNode>();
  const ensure = (id: string, title?: string): UnitNode => {
    const key = id.toUpperCase();
    let u = byId.get(key);
    if (!u) {
      u = { id: key, title: title || key, dependsOn: [], stories: [] };
      byId.set(key, u);
      units.push(u);
    } else if (title && u.title === key) {
      u.title = title;
    }
    return u;
  };

  if (uowRaw) {
    let cur: UnitNode | null = null;
    for (const line of uowRaw.split(/\r?\n/)) {
      const m =
        line.match(/^##+\s*(U\d+)\s*[:\-\u2013\u2014]?\s*(.*)$/) ||
        line.match(/^\s*-\s*\*{0,2}(U\d+)\*{0,2}\s*[:\-\u2013\u2014]\s*(.+)$/);
      if (m) {
        cur = ensure(m[1]!, (m[2] ?? "").trim());
      } else if (cur) {
        const kind = line.match(/Kind\*{0,2}:\s*(.+)$/i);
        if (kind) cur.kind = kind[1]!.trim();
        const owner = line.match(/(?:Owner|Lease)\*{0,2}:\s*(.+)$/i);
        if (owner) cur.owner = owner[1]!.trim();
        const st = line.match(/Status\*{0,2}:\s*(.+)$/i);
        if (st) cur.status = st[1]!.trim();
      }
    }
  }

  if (depRaw) {
    for (const line of depRaw.split(/\r?\n/)) {
      const arrow = line.match(/(U\d+)\s*--?>\s*(U\d+)/i);
      if (arrow) {
        ensure(arrow[1]!);
        const target = ensure(arrow[2]!);
        if (!target.dependsOn.includes(arrow[1]!.toUpperCase())) {
          target.dependsOn.push(arrow[1]!.toUpperCase());
        }
      } else {
        const dep = line.match(/(U\d+)\s+depends\s+on\s+(.+)$/i);
        if (dep) {
          const target = ensure(dep[1]!);
          for (const hit of dep[2]!.matchAll(/(U\d+)/gi)) {
            const up = hit[1]!.toUpperCase();
            if (!target.dependsOn.includes(up)) target.dependsOn.push(up);
          }
        }
      }
    }
  }

  if (mapRaw) {
    for (const line of mapRaw.split(/\r?\n/)) {
      const um = line.match(/(U\d+)/i);
      if (um) {
        const u = byId.get(um[1]!.toUpperCase());
        if (u) {
          for (const st of line.matchAll(/((?:US|FR|AC)-\d+)/g)) {
            if (!u.stories.includes(st[1]!)) u.stories.push(st[1]!);
          }
        }
      }
    }
  }

  if (leasesRaw && typeof leasesRaw === "object") {
    for (const [uid, lease] of Object.entries(leasesRaw)) {
      const u = byId.get(uid.toUpperCase());
      if (u && lease) {
        if (lease.owner) u.owner = lease.owner;
        if (lease.status) u.status = lease.status;
      }
    }
  }

  return units;
}

function readAuditTail(runPath: string): AuditEvent[] {
  const auditDir = join(runPath, "audit");
  const events: AuditEvent[] = [];
  if (!isDir(auditDir)) return events;

  for (const entry of listDirSafe(auditDir)) {
    if (!entry.endsWith(".md")) continue;
    const raw = readSafe(join(auditDir, entry), MAX_READ);
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      const m =
        line.match(
          /^\s*-?\s*`?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[^`|\s]*)`?\s*[|\-]\s*\*{0,2}([A-Z][A-Z0-9_]+)\*{0,2}\s*(.*)$/
        ) || line.match(/^##+\s*(\d{4}-\d{2}-\d{2}[^\s]*)\s+([A-Z][A-Z0-9_]+)\s*(.*)$/);
      if (m) {
        events.push({
          timestamp: m[1]!,
          event: m[2]!,
          detail: (m[3] ?? "").replace(/^[|\-:]\s*/, "").trim(),
          session: entry.replace(/\.md$/, ""),
        });
      }
    }
  }
  return events.slice(-60);
}

function readIntents(intentsDir: string) {
  const out: RunSnapshot["intents"] = [];
  const seen = new Set<string>();
  const reg = readJsonSafe(join(intentsDir, "intents.json")) as Record<string, unknown> | unknown[] | null;
  const list = Array.isArray(reg)
    ? reg
    : reg && typeof reg === "object" && Array.isArray((reg as Record<string, unknown>).intents)
      ? ((reg as Record<string, unknown>).intents as unknown[])
      : null;

  if (list) {
    for (const item of list) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const id = String(rec.id ?? rec.intentId ?? "").trim();
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({
            id,
            title: String(rec.title ?? rec.description ?? rec.summary ?? id),
            scope: typeof rec.scope === "string" ? rec.scope : undefined,
            status: typeof rec.status === "string" ? rec.status : undefined,
            updatedAt: typeof (rec.updatedAt ?? rec.updated_at) === "string"
              ? String(rec.updatedAt ?? rec.updated_at)
              : undefined,
          });
        }
      }
    }
  }

  for (const entry of listDirSafe(intentsDir)) {
    if (!entry.startsWith(".") && !seen.has(entry) && isDir(join(intentsDir, entry))) {
      if (existsSync(join(intentsDir, entry, "aidlc-state.md"))) {
        seen.add(entry);
        out.push({ id: entry, title: entry });
      }
    }
  }

  out.sort((a, b) => b.id.localeCompare(a.id));
  return out;
}

function normalizeDirective(raw: unknown): ActiveDirective | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const kind = String(rec.kind ?? rec.directive ?? rec.type ?? "").trim();
  if (!kind) return null;
  const options: NonNullable<ActiveDirective["options"]> = [];
  if (Array.isArray(rec.options)) {
    rec.options.forEach((opt, i) => {
      if (typeof opt === "string") {
        options.push({ id: String(i + 1), label: opt, reply: opt });
      } else if (opt && typeof opt === "object") {
        const o = opt as Record<string, unknown>;
        const lbl = String(o.label ?? o.text ?? o.title ?? o.id ?? `Option ${i + 1}`);
        options.push({
          id: String(o.id ?? i + 1),
          label: lbl,
          reply: String(o.reply ?? o.value ?? lbl),
          description: typeof (o.description ?? o.detail) === "string" ? String(o.description ?? o.detail) : undefined,
        });
      }
    });
  }
  return {
    kind: kind as DirectiveKind,
    settled: rec.settled === true,
    stage: typeof (rec.stage ?? rec.stageSlug) === "string" ? String(rec.stage ?? rec.stageSlug) : undefined,
    scope: typeof rec.scope === "string" ? rec.scope : undefined,
    askType: typeof (rec.askType ?? rec.ask_type ?? rec.questionType) === "string"
      ? (String(rec.askType ?? rec.ask_type ?? rec.questionType) as ActiveDirective["askType"])
      : undefined,
    title: typeof (rec.title ?? rec.heading) === "string" ? String(rec.title ?? rec.heading) : undefined,
    message: typeof (rec.message ?? rec.text ?? rec.summary) === "string"
      ? String(rec.message ?? rec.text ?? rec.summary)
      : undefined,
    prompt: typeof (rec.prompt ?? rec.question) === "string" ? String(rec.prompt ?? rec.question) : undefined,
    gate: typeof rec.gate === "string" ? rec.gate : undefined,
    options,
    warning: typeof rec.warning === "string" ? rec.warning : undefined,
  };
}

function readTeamGovernance(
  runPath: string,
  units: UnitNode[],
  activeIntentId?: string | null,
  teamWorkspace?: TeamWorkspaceSnapshot
): TeamGovernanceView {
  const raw = readJsonSafe(join(runPath, ".aidlc-engine", "team-board.json")) as Record<string, unknown> | null;
  if (raw && typeof raw === "object") {
    return {
      sharedIntent: raw.sharedIntent !== false,
      draftPrNumber: typeof raw.draftPrNumber === "string" ? raw.draftPrNumber : "#184",
      draftPrStatus:
        raw.draftPrStatus === "approved" || raw.draftPrStatus === "open" || raw.draftPrStatus === "none"
          ? raw.draftPrStatus
          : "open",
      secondReviewerRequired: raw.secondReviewerRequired !== false,
      secondReviewerApprovedBy:
        typeof raw.secondReviewerApprovedBy === "string" ? raw.secondReviewerApprovedBy : null,
      formalGates: Array.isArray(raw.formalGates)
        ? raw.formalGates.map(String)
        : ["domain-design", "delivery-planning"],
      driverLeaseOwner: typeof raw.driverLeaseOwner === "string" ? raw.driverLeaseOwner : "host-driver",
      handoffTarget: typeof raw.handoffTarget === "string" ? raw.handoffTarget : null,
    };
  }

  // Prefer real folded portable intent record when present on disk
  const matchedPortable =
    activeIntentId && teamWorkspace
      ? teamWorkspace.intents.find((it) => it.id === activeIntentId)
      : undefined;
  if (matchedPortable) {
    const formalGates = matchedPortable.gates.filter((g) => g.kind === "formal_second_reviewer");
    const approvedFormal = formalGates.find((g) => g.status === "approved");
    return {
      sharedIntent: matchedPortable.visibility === "team",
      draftPrNumber: matchedPortable.draftPr ? `#${matchedPortable.draftPr.number}` : null,
      draftPrStatus: approvedFormal
        ? "approved"
        : matchedPortable.draftPr
          ? "open"
          : "none",
      secondReviewerRequired: formalGates.length > 0,
      secondReviewerApprovedBy: approvedFormal?.approvedBy ?? null,
      formalGates: formalGates.map((g) => g.gateId),
      driverLeaseOwner:
        matchedPortable.owner ??
        (matchedPortable.ownershipMode === "per_unit" ? "per-unit-owners" : null),
      handoffTarget: matchedPortable.handoffTarget,
    };
  }

  const anyAssigned = units.some((u) => u.owner && u.owner.toLowerCase() !== "unassigned");
  return {
    sharedIntent: anyAssigned || units.length > 0,
    draftPrNumber: units.length > 0 ? "#184" : null,
    draftPrStatus: units.length > 0 ? "open" : "none",
    secondReviewerRequired: units.length > 0,
    secondReviewerApprovedBy: null,
    formalGates: ["domain-design", "delivery-planning"],
    driverLeaseOwner: "local-host",
    handoffTarget: null,
  };
}

export function readTeamWorkspace(
  rootPath: string,
  workspace: string,
  nowMs: number = Date.now()
): TeamWorkspaceSnapshot {
  const candidateRoots = [rootPath];
  const altAidlc = join(workspace, "aidlc");
  if (altAidlc !== rootPath && isDir(altAidlc)) {
    candidateRoots.push(altAidlc);
  }

  let staleThresholdDays = 14;
  let syncConfigFound = false;
  for (const base of candidateRoots) {
    const cfg = readJsonSafe(join(base, "sync.config.json")) as Record<string, unknown> | null;
    if (cfg && typeof cfg === "object") {
      syncConfigFound = true;
      if (typeof cfg.staleIntentDays === "number" && cfg.staleIntentDays > 0) {
        staleThresholdDays = cfg.staleIntentDays;
      }
      break;
    }
  }

  const buckets: Record<TeamQueueBucket, string[]> = {
    needs_decision: [],
    ready_for_handoff: [],
    in_flight: [],
    completed_archive: [],
  };
  const localDraftIds: string[] = [];
  const intents: TeamIntentCard[] = [];
  const seen = new Set<string>();
  let activeIntentCount = 0;

  const scanRoot = (dirAbs: string, source: "active" | "local" | "archived") => {
    if (!isDir(dirAbs)) return;
    for (const entry of listDirSafe(dirAbs)) {
      const intentDir = join(dirAbs, entry);
      if (!isDir(intentDir)) continue;
      const meta = readJsonSafe(join(intentDir, "intent.json")) as Record<string, unknown> | null;
      if (!meta || typeof meta.id !== "string" || typeof meta.uuid !== "string") continue;
      if (seen.has(meta.id)) continue;
      seen.add(meta.id);

      const eventsDir = join(intentDir, "events");
      const events: Array<Record<string, unknown>> = [];
      if (isDir(eventsDir)) {
        for (const ef of listDirSafe(eventsDir)) {
          if (!ef.endsWith(".jsonl")) continue;
          const raw = readSafe(join(eventsDir, ef), MAX_SMALL) || "";
          for (const line of raw.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const parsed = JSON.parse(trimmed) as Record<string, unknown>;
              if (typeof parsed.type === "string") events.push(parsed);
            } catch {
              // ignore malformed line
            }
          }
        }
      }
      events.sort((a, b) => {
        const ta = String(a.occurredAtIso ?? "");
        const tb = String(b.occurredAtIso ?? "");
        if (ta !== tb) return ta < tb ? -1 : 1;
        const ea = Number(a.epoch ?? 0);
        const eb = Number(b.epoch ?? 0);
        if (ea !== eb) return ea - eb;
        return Number(a.seq ?? 0) - Number(b.seq ?? 0);
      });

      let phase = "inception";
      let stage = "requirements";
      let lifecycleStatus: TeamIntentCard["lifecycleStatus"] =
        source === "archived" ? "completed" : "active";
      let ownershipMode: TeamOwnershipMode = "intent_driver";
      let owner: string | null = typeof meta.createdBy === "string" ? meta.createdBy : null;
      let handoffTarget: string | null = null;
      let epoch = 0;
      let lastEventAtIso = typeof meta.createdAtIso === "string" ? meta.createdAtIso : "";
      const openQMap = new Map<string, boolean>();
      const gateMap = new Map<string, TeamGateSummary>();
      const unitMap = new Map<string, TeamUnitSummary>();
      const conflicts = new Set<string>();

      for (const ev of events) {
        if (typeof ev.occurredAtIso === "string") lastEventAtIso = ev.occurredAtIso;
        const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
        const actor = (ev.actor && typeof ev.actor === "object" ? ev.actor : {}) as Record<string, unknown>;
        const actorEmail = typeof actor.email === "string" ? actor.email : null;
        const evEpoch = Number(ev.epoch ?? 0);
        const unitId = typeof ev.unitId === "string" ? ev.unitId : null;

        switch (String(ev.type)) {
          case "INTENT_CREATED":
            phase = typeof p.phase === "string" ? p.phase : "inception";
            stage = typeof p.stage === "string" ? p.stage : "requirements";
            if (actorEmail) owner = actorEmail;
            epoch = Math.max(epoch, evEpoch > 0 ? evEpoch : 1);
            break;
          case "LEASE_CLAIMED":
            if (evEpoch >= epoch) {
              epoch = evEpoch;
              owner = actorEmail;
              handoffTarget = null;
              if (lifecycleStatus === "handed_off") lifecycleStatus = "active";
            }
            break;
          case "LEASE_RELEASED":
            if (evEpoch >= epoch) {
              epoch = evEpoch;
              owner = null;
            }
            break;
          case "HANDOFF_CREATED":
            if (unitId) {
              const u = unitMap.get(unitId);
              if (u && evEpoch >= u.epoch) {
                u.epoch = evEpoch;
                u.owner = null;
                u.status = "handed_off";
                u.handoffTarget = typeof p.target === "string" ? p.target : null;
              }
            } else if (evEpoch >= epoch) {
              epoch = evEpoch;
              owner = null;
              handoffTarget = typeof p.target === "string" ? p.target : null;
              lifecycleStatus = "handed_off";
            }
            break;
          case "STAGE_ADVANCED":
            if (evEpoch >= epoch) {
              if (typeof p.toStage === "string") stage = p.toStage;
              if (typeof p.phase === "string") phase = p.phase;
            }
            break;
          case "PHASE_CHANGED":
            if (typeof p.toPhase === "string") {
              phase = p.toPhase;
              if (typeof p.stage === "string") stage = p.stage;
              if (phase === "construction") {
                ownershipMode = "per_unit";
                owner = null;
                handoffTarget = null;
                if (lifecycleStatus === "handed_off") lifecycleStatus = "active";
              }
            }
            break;
          case "QUESTION_OPENED":
            openQMap.set(String(p.questionId ?? `Q${openQMap.size + 1}`), false);
            break;
          case "QUESTION_ANSWERED":
            if (p.questionId) openQMap.set(String(p.questionId), true);
            break;
          case "GATE_OPENED": {
            const gid = String(p.gateId ?? stage);
            gateMap.set(gid, {
              gateId: gid,
              kind: p.kind === "formal_second_reviewer" ? "formal_second_reviewer" : "lightweight",
              status: "open",
              artifactDigestShort: String(p.artifactTreeSha ?? "").slice(0, 12),
              approvedBy: null,
              prApprovalRef: null,
            });
            break;
          }
          case "GATE_APPROVED": {
            const gid = String(p.gateId ?? stage);
            const prev = gateMap.get(gid);
            gateMap.set(gid, {
              gateId: gid,
              kind: prev?.kind ?? "lightweight",
              status: "approved",
              artifactDigestShort: String(p.artifactTreeSha ?? prev?.artifactDigestShort ?? "").slice(0, 12),
              approvedBy: actorEmail,
              prApprovalRef: typeof p.prApprovalRef === "string" ? p.prApprovalRef : null,
            });
            break;
          }
          case "GATE_REJECTED": {
            const gid = String(p.gateId ?? stage);
            const prev = gateMap.get(gid);
            gateMap.set(gid, {
              gateId: gid,
              kind: prev?.kind ?? "lightweight",
              status: "rejected",
              artifactDigestShort: prev?.artifactDigestShort ?? "",
              approvedBy: null,
              prApprovalRef: null,
            });
            break;
          }
          case "UNIT_DEFINED": {
            const uid = unitId ?? String(p.unitId ?? "");
            if (uid) {
              unitMap.set(uid, {
                unitId: uid,
                title: String(p.title ?? uid),
                status: "unclaimed",
                owner: null,
                handoffTarget: null,
                epoch: 0,
                stage: String(p.stage ?? "design"),
                repos: Array.isArray(p.repos) ? p.repos.map(String) : [],
                dirtyLocalChanges: false,
                dirtyFileCount: 0,
                branch: null,
                wipRef: null,
              });
            }
            break;
          }
          case "UNIT_CLAIMED": {
            const uid = unitId ?? String(p.unitId ?? "");
            const u = unitMap.get(uid);
            if (u && evEpoch >= u.epoch) {
              u.epoch = evEpoch;
              u.owner = actorEmail;
              u.handoffTarget = null;
              u.status = "claimed";
            }
            break;
          }
          case "UNIT_RELEASED": {
            const uid = unitId ?? String(p.unitId ?? "");
            const u = unitMap.get(uid);
            if (u && evEpoch >= u.epoch) {
              u.epoch = evEpoch;
              u.owner = null;
              u.status = "unclaimed";
            }
            break;
          }
          case "UNIT_STAGE_ADVANCED": {
            const uid = unitId ?? String(p.unitId ?? "");
            const u = unitMap.get(uid);
            if (u && evEpoch >= u.epoch && typeof p.toStage === "string") {
              u.stage = p.toStage;
            }
            break;
          }
          case "UNIT_COMPLETED": {
            const uid = unitId ?? String(p.unitId ?? "");
            const u = unitMap.get(uid);
            if (u) {
              u.status = "completed";
              u.stage = "verified";
            }
            break;
          }
          case "CONFLICT_DETECTED":
            if (typeof p.conflictBranch === "string" && p.conflictBranch) {
              conflicts.add(p.conflictBranch);
            }
            break;
          case "CONFLICT_RESOLVED":
            if (typeof p.conflictBranch === "string") conflicts.delete(p.conflictBranch);
            break;
          case "INTENT_ARCHIVED":
            lifecycleStatus = "archived";
            break;
          case "INTENT_COMPLETED":
            lifecycleStatus = "completed";
            phase = "operation";
            stage = "completed";
            break;
        }
      }

      // Inspect per-unit code-binding.json for dirtyLocalChanges, branch, wipRef
      let dirtyCodeWarning = false;
      const unitsRoot = join(intentDir, "construction", "units");
      if (isDir(unitsRoot)) {
        for (const uName of listDirSafe(unitsRoot)) {
          const binding = readJsonSafe(join(unitsRoot, uName, "code-binding.json")) as Record<string, unknown> | null;
          if (!binding || !Array.isArray(binding.repos)) continue;
          let uDirty = false;
          let uCount = 0;
          let firstBranch: string | null = null;
          let firstWip: string | null = null;
          for (const rb of binding.repos as Array<Record<string, unknown>>) {
            if (rb.dirtyLocalChanges === true) {
              uDirty = true;
              dirtyCodeWarning = true;
            }
            uCount += Number(rb.dirtyFileCount ?? 0);
            if (!firstBranch && typeof rb.branch === "string") firstBranch = rb.branch;
            if (!firstWip && typeof rb.wipRef === "string") firstWip = rb.wipRef;
          }
          const uEntry = unitMap.get(typeof binding.unitId === "string" ? binding.unitId : uName);
          if (uEntry) {
            uEntry.dirtyLocalChanges = uDirty;
            uEntry.dirtyFileCount = uCount;
            uEntry.branch = firstBranch;
            uEntry.wipRef = firstWip;
          }
        }
      }

      const openQuestionCount = Array.from(openQMap.values()).filter((r) => !r).length;
      const gates = Array.from(gateMap.values()).sort((a, b) => a.gateId.localeCompare(b.gateId));
      const unitsList = Array.from(unitMap.values()).sort((a, b) => a.unitId.localeCompare(b.unitId));
      const conflictBranches = Array.from(conflicts).sort();
      const hasOpenGate = gates.some((g) => g.status === "open" || g.status === "stale");
      const hasOpenUnit = unitsList.some((u) => u.status === "unclaimed" || u.status === "handed_off");

      let queueBucket: TeamQueueBucket = "in_flight";
      if (lifecycleStatus === "completed" || lifecycleStatus === "archived" || source === "archived") {
        queueBucket = "completed_archive";
      } else if (conflictBranches.length > 0 || hasOpenGate || openQuestionCount > 0) {
        queueBucket = "needs_decision";
      } else if (
        lifecycleStatus === "handed_off" ||
        (ownershipMode === "intent_driver" && owner === null) ||
        hasOpenUnit
      ) {
        queueBucket = "ready_for_handoff";
      }

      const visibility: "team" | "local" = source === "local" ? "local" : "team";
      if (visibility === "local") {
        localDraftIds.push(meta.id);
      } else {
        buckets[queueBucket].push(meta.id);
        if (queueBucket !== "completed_archive") activeIntentCount += 1;
      }

      const lastMs = Date.parse(lastEventAtIso);
      const stale =
        lifecycleStatus !== "completed" &&
        lifecycleStatus !== "archived" &&
        !Number.isNaN(lastMs) &&
        nowMs - lastMs > staleThresholdDays * 24 * 60 * 60 * 1000;

      const briefAbs = join(intentDir, "HANDOFF.md");
      const draftPrObj =
        meta.draftPr && typeof meta.draftPr === "object"
          ? (meta.draftPr as { number: number; url: string; state: string })
          : null;
      const forkedFromObj =
        meta.forkedFrom && typeof meta.forkedFrom === "object"
          ? (meta.forkedFrom as { parentId?: string })
          : null;

      intents.push({
        uuid: meta.uuid,
        id: meta.id,
        title: typeof meta.title === "string" ? meta.title : meta.id,
        scope: typeof meta.scope === "string" ? meta.scope : "feature",
        visibility,
        phase,
        stage,
        lifecycleStatus,
        queueBucket,
        ownershipMode,
        owner,
        handoffTarget,
        epoch,
        repos: Array.isArray(meta.repos) ? meta.repos.map(String) : [],
        openQuestionCount,
        unresolvedConflictCount: conflictBranches.length,
        conflictBranches,
        dirtyCodeWarning,
        stale,
        lastEventAtIso,
        branch: typeof meta.branch === "string" ? meta.branch : null,
        draftPr: draftPrObj,
        handoffBriefPath: existsSync(briefAbs) ? briefAbs : null,
        forkedFromId: typeof forkedFromObj?.parentId === "string" ? forkedFromObj.parentId : null,
        gates,
        units: unitsList,
      });
    }
  };

  for (const base of candidateRoots) {
    scanRoot(join(base, "active"), "active");
    scanRoot(join(base, ".local", "drafts"), "local");
    scanRoot(join(base, "intents"), "archived");
  }

  return {
    foundPortableIntents: intents.length > 0,
    syncConfigFound,
    staleThresholdDays,
    activeIntentCount,
    buckets,
    localDraftIds,
    intents,
  };
}

export function computeWorkspaceSignature(cfg: StudioResolvedConfig, selectedIntentOverride?: string): string {
  if (!existsSync(cfg.rootPath)) return `missing:${cfg.rootPath}`;
  const activeSpace = (readSafe(join(cfg.rootPath, "active-space"), 256) || "default").trim() || "default";
  const intentsDir = join(cfg.rootPath, "spaces", activeSpace, "intents");
  const activeIntent =
    selectedIntentOverride?.trim() ||
    (readSafe(join(intentsDir, "active-intent"), 256) || "").trim();
  const runPath = activeIntent ? join(intentsDir, activeIntent) : null;
  const parts = [cfg.rootPath, activeSpace, activeIntent];
  if (runPath && isDir(runPath)) {
    const eng = join(runPath, ".aidlc-engine");
    parts.push(readSafe(join(runPath, "aidlc-state.md"), MAX_SMALL) || "");
    parts.push(readSafe(join(eng, "active-directive.json"), 16384) || "");
    parts.push(readSafe(join(eng, "human-turn"), 128) || "");
    parts.push(readSafe(join(eng, "engine-touch"), 128) || "");
    parts.push(readSafe(join(eng, "team-board.json"), 8192) || "");
    parts.push(readSafe(join(eng, "unit-leases.json"), 8192) || "");
    parts.push(readSafe(join(runPath, "deploy-ledger.jsonl"), MAX_SMALL) || "");
    const qFile = join(runPath, "inception", "requirements-analysis", "requirements-analysis-questions.md");
    parts.push(readSafe(qFile, MAX_SMALL) || "");
    for (const af of listDirSafe(join(runPath, "audit"))) {
      parts.push(readSafe(join(runPath, "audit", af), MAX_SMALL) || "");
    }
  }
  const activeDir = join(cfg.rootPath, "active");
  if (isDir(activeDir)) {
    for (const id of listDirSafe(activeDir)) {
      const idir = join(activeDir, id);
      if (!isDir(idir)) continue;
      parts.push(readSafe(join(idir, "intent.json"), 4096) || "");
      for (const ef of listDirSafe(join(idir, "events"))) {
        if (ef.endsWith(".jsonl")) parts.push(readSafe(join(idir, "events", ef), MAX_SMALL) || "");
      }
    }
  }
  return createHash("sha256").update(parts.join("\n---\n")).digest("hex");
}

export function loadStudioSnapshot(
  cfgOverrides?: Partial<StudioResolvedConfig>,
  selectedIntentOverride?: string
): StudioSnapshot {
  const cfg = resolveStudioConfig(undefined, cfgOverrides);
  const foundRoot = existsSync(cfg.rootPath);
  const activeSpace = (readSafe(join(cfg.rootPath, "active-space"), 256) || "default").trim() || "default";
  const cloneIdRaw = (readSafe(join(cfg.rootPath, ".aidlc-clone-id"), 256) || "").trim();
  const cloneId = cloneIdRaw || null;

  const spaceDir = join(cfg.rootPath, "spaces", activeSpace);
  const intentsDir = join(spaceDir, "intents");
  const intents = readIntents(intentsDir);

  const diskActiveIntent = (readSafe(join(intentsDir, "active-intent"), 256) || "").trim();
  const activeIntentId =
    selectedIntentOverride?.trim() ||
    diskActiveIntent ||
    intents[0]?.id ||
    null;

  const runPath =
    activeIntentId && isDir(join(intentsDir, activeIntentId))
      ? join(intentsDir, activeIntentId)
      : null;

  const savedPlans = listDirSafe(join(cfg.rootPath, "scopes"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ name: f.replace(/\.md$/, ""), absPath: join(cfg.rootPath, "scopes", f) }));

  const codeKbRepos = listDirSafe(join(spaceDir, "codekb"))
    .filter((repo) => isDir(join(spaceDir, "codekb", repo)))
    .map((repo) => ({
      repo,
      files: listDirSafe(join(spaceDir, "codekb", repo))
        .filter((f) => !f.startsWith("."))
        .map((f) => ({ name: f, absPath: join(spaceDir, "codekb", repo, f) })),
    }));

  const teamWorkspace = readTeamWorkspace(cfg.rootPath, cfg.workspace);

  const emptySnap: StudioSnapshot = {
    config: {
      workspace: cfg.workspace,
      rootDir: cfg.rootDir,
      commandPrefix: cfg.commandPrefix,
      cliBin: cfg.cliBin,
    },
    foundRoot,
    rootPath: cfg.rootPath,
    activeSpace,
    cloneId,
    intents,
    activeIntentId,
    runPath,
    projectInfo: {},
    scopeConfig: {},
    workspaceState: {},
    currentStatus: {
      lifecyclePhase: "",
      currentStage: "",
      nextStage: "",
      status: "Idle",
      lastUpdated: "",
    },
    resumePoint: {},
    scope: "",
    requestText: null,
    phases: PHASES.map((p) => ({ id: p.id, label: p.label, status: "Pending" })),
    stages: [],
    runtimeGraph: null,
    activeDirective: null,
    turnOwner: "unknown",
    humanTurnTs: null,
    engineTouchTs: null,
    hooksHealth: [],
    stopHookBlocks: 0,
    units: [],
    codeKbRepos,
    savedPlans,
    auditEvents: [],
    deployLedgerCount: 0,
    specSummaryText: null,
    verificationCommand: null,
    questionSets: [],
    testCases: [],
    testFindings: [],
    repairBriefText: null,
    repairBaseline: null,
    prReviewText: null,
    deployLedger: [],
    deployPlanText: null,
    requirementsText: null,
    boltPlanText: null,
    teamGovernance: {
      sharedIntent: false,
      draftPrNumber: null,
      draftPrStatus: "none",
      secondReviewerRequired: false,
      secondReviewerApprovedBy: null,
      formalGates: [],
      driverLeaseOwner: null,
      handoffTarget: null,
    },
    teamWorkspace,
  };

  if (!runPath) return emptySnap;

  const parsedState = parseStateMd(readSafe(join(runPath, "aidlc-state.md"), MAX_READ));
  let scope = (parsedState.projectInfo["Scope"] || "").trim().toLowerCase();
  if (!scope) {
    const matchIntent = intents.find((it) => it.id === activeIntentId);
    if (matchIntent?.scope) scope = matchIntent.scope.toLowerCase();
  }

  const projDesc = readJsonSafe(join(runPath, "project-description.json")) as Record<string, unknown> | null;
  const requestText =
    projDesc && typeof projDesc === "object"
      ? String(projDesc.description ?? projDesc.request ?? projDesc.prompt ?? projDesc.text ?? "") || null
      : null;

  const runtimeGraph = (readJsonSafe(join(runPath, "runtime-graph.json")) as Record<string, unknown> | null) || null;
  const specSummaryText = readSafe(join(runPath, "spec-summary.md"), MAX_SMALL);
  const verCmdRaw = (readSafe(join(runPath, "verification-command.txt"), 4096) || "").trim();
  const verificationCommand = verCmdRaw || null;

  const deployLedger: DeployLedgerRow[] = [];
  const ledgerRaw = readSafe(join(runPath, "deploy-ledger.jsonl"), MAX_SMALL);
  if (ledgerRaw) {
    for (const line of ledgerRaw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try {
        const row = JSON.parse(t) as DeployLedgerRow;
        if (row && typeof row.step === "string") deployLedger.push(row);
      } catch {
        deployLedger.push({ step: t, status: "recorded", ts: "" });
      }
    }
  }

  const engineDir = join(runPath, ".aidlc-engine");
  const activeDirective = normalizeDirective(readJsonSafe(join(engineDir, "active-directive.json")));
  const ht = (readSafe(join(engineDir, "human-turn"), 128) || "").trim();
  const et = (readSafe(join(engineDir, "engine-touch"), 128) || "").trim();
  let turnOwner: RunSnapshot["turnOwner"] = "unknown";
  if (activeDirective && !activeDirective.settled) {
    if (["present-gate", "ask", "parked"].includes(activeDirective.kind)) turnOwner = "human";
    else if (["run-stage", "dispatch-subagent", "invoke-swarm", "load-steering"].includes(activeDirective.kind)) {
      turnOwner = "agent";
    }
  } else if (ht && et) {
    turnOwner = ht >= et ? "agent" : "human";
  }

  const hooksHealth = listDirSafe(join(engineDir, "hooks-health"))
    .filter((f) => f.endsWith(".last"))
    .map((f) => ({
      name: f.replace(/\.last$/, ""),
      stamp: (readSafe(join(engineDir, "hooks-health", f), 128) || "ok").trim() || "ok",
    }));

  const blockCountRaw = readJsonSafe(join(engineDir, "stop-hook", "block-count.json"));
  const stopHookBlocks =
    typeof blockCountRaw === "number"
      ? blockCountRaw
      : blockCountRaw && typeof blockCountRaw === "object"
        ? Number((blockCountRaw as Record<string, unknown>).count ?? (blockCountRaw as Record<string, unknown>).blocks ?? 0) || 0
        : 0;

  const stages: StudioStageEntry[] = [];
  const addedSlugs = new Set<string>();
  const questionSets: QuestionSetView[] = [];

  for (const meta of STAGES) {
    const row = parsedState.stageBySlug.get(meta.slug);
    if (row) {
      addedSlugs.add(meta.slug);
      const { files, qFiles } = discoverStageArtifacts(runPath, row.phase, meta.slug);
      for (const qf of qFiles) {
        const qRaw = readSafe(qf, MAX_SMALL);
        if (qRaw) {
          questionSets.push({
            absPath: qf,
            relPath: relative(runPath, qf),
            stageSlug: meta.slug,
            questions: parseQuestions(qRaw),
          });
        }
      }
      stages.push({
        number: meta.num,
        slug: meta.slug,
        title: meta.title,
        phase: row.phase,
        agent: meta.agent,
        standalone: Boolean(meta.standalone),
        marker: row.marker,
        state: row.state,
        plan: row.plan,
        validity: row.validity,
        sensors: readSensorsForStage(engineDir, meta.slug),
        artifacts: files,
        questionFiles: qFiles,
      });
    }
  }

  for (const row of parsedState.stageRows) {
    if (!addedSlugs.has(row.slug)) {
      addedSlugs.add(row.slug);
      const { files, qFiles } = discoverStageArtifacts(runPath, row.phase, row.slug);
      stages.push({
        number: "*",
        slug: row.slug,
        title: row.slug,
        phase: row.phase,
        agent: "Stage agent",
        standalone: false,
        marker: row.marker,
        state: row.state,
        plan: row.plan,
        validity: row.validity,
        sensors: readSensorsForStage(engineDir, row.slug),
        artifacts: files,
        questionFiles: qFiles,
      });
    }
  }

  const units = parseUnits(runPath);
  const auditEvents = readAuditTail(runPath);

  // Rich stage artifact payloads for Dynamic UI Artifacts
  const tcRaw = readJsonSafe(
    join(runPath, "inception", "requirements-analysis", "test-cases.json")
  ) as { cases?: TestCaseEntry[] } | null;
  const testCases = Array.isArray(tcRaw?.cases) ? tcRaw!.cases : [];

  const tfRaw = readJsonSafe(
    join(runPath, "construction", "test-evidence", "test-findings.json")
  ) as { findings?: TestFindingEntry[] } | null;
  const testFindings = Array.isArray(tfRaw?.findings) ? tfRaw!.findings : [];

  const repairBriefText = readSafe(join(runPath, "inception", "repair-brief", "repair-brief.md"), MAX_SMALL);
  const rbJson = readJsonSafe(
    join(runPath, "inception", "repair-brief", "repair-baseline.json")
  ) as Record<string, unknown> | null;
  const repairBaseline: RepairBaselineView | null =
    rbJson && typeof rbJson === "object"
      ? {
          testName: String(rbJson.testName ?? rbJson.scenario ?? "TS-1"),
          command: String(rbJson.command ?? "bun test tests/gateway_retry_timeout.test.ts"),
          pinnedFailureStatus:
            String(rbJson.status ?? rbJson.pinnedFailureStatus ?? "").includes("pass")
              ? "passing_after_edit"
              : "failing_before_edit",
          failureExcerpt: String(
            rbJson.failureExcerpt ??
              `Scenario ${String(rbJson.scenario ?? "TS-1")} (${String(rbJson.phase ?? "baseline")}): ${String(rbJson.status ?? "failed_as_expected")}`
          ),
          targetFile: typeof rbJson.targetFile === "string" ? rbJson.targetFile : "src/gateway/retry_headers.ts",
        }
      : null;

  const prReviewText = readSafe(join(runPath, "construction", "pr-report", "pr-review-report.md"), MAX_SMALL);
  const deployPlanText = readSafe(join(runPath, "inception", "deploy-intake", "deploy-release-plan.md"), MAX_SMALL);
  const requirementsText = readSafe(
    join(runPath, "inception", "requirements-analysis", "requirements.md"),
    MAX_SMALL
  );
  const boltPlanText = readSafe(join(runPath, "inception", "requirements-analysis", "bolt-plan.md"), MAX_SMALL);

  return {
    ...emptySnap,
    projectInfo: parsedState.projectInfo,
    scopeConfig: parsedState.scopeConfig,
    workspaceState: parsedState.workspaceState,
    currentStatus: parsedState.currentStatus,
    resumePoint: parsedState.resumePoint,
    scope,
    requestText,
    phases: PHASES.map((p) => ({
      id: p.id,
      label: p.label,
      status: parsedState.phaseStatus[p.id] || "Pending",
    })),
    stages,
    runtimeGraph,
    activeDirective,
    turnOwner,
    humanTurnTs: ht || null,
    engineTouchTs: et || null,
    hooksHealth,
    stopHookBlocks,
    units,
    auditEvents,
    deployLedgerCount: deployLedger.length,
    specSummaryText,
    verificationCommand,
    questionSets,
    testCases,
    testFindings,
    repairBriefText,
    repairBaseline,
    prReviewText,
    deployLedger,
    deployPlanText,
    requirementsText,
    boltPlanText,
    teamGovernance: readTeamGovernance(runPath, units, activeIntentId, teamWorkspace),
    teamWorkspace,
  };
}

export function readArtifactSafe(runPathOrRoot: string, targetPath: string): string | null {
  const normalizedRoot = runPathOrRoot;
  if (!targetPath.startsWith(normalizedRoot)) {
    return null;
  }
  return readSafe(targetPath, MAX_READ);
}

export function patchQuestionFileOnDisk(
  rootPath: string,
  filePath: string,
  questionId: string,
  optionKey?: string | null,
  customText?: string | null
): { ok: boolean; error?: string } {
  if (!filePath.startsWith(rootPath)) {
    return { ok: false, error: "Question file must reside inside configured AI-DLC root" };
  }
  const raw = readSafe(filePath, MAX_READ);
  if (raw === null) return { ok: false, error: "Question file not found" };
  const { patched, error } = patchAnswer(raw, questionId, optionKey, customText);
  if (patched === null) return { ok: false, error: error || "Patch failed" };
  writeFileSync(filePath, patched, "utf-8");
  return { ok: true };
}
