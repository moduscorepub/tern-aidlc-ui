import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  loadStudioSnapshot,
  patchQuestionFileOnDisk,
  type QuotedArtifactPin,
  type StudioSnapshot,
} from "./aidlc_reader";
import type { StudioResolvedConfig } from "./config";

export type TransportMode = "guided-replay" | "live-pty" | "attached-pane";

export interface HumanTurnAction {
  kind:
    | "start_run"
    | "patch_answer"
    | "submit_done"
    | "settle_gate"
    | "answer_ask"
    | "co_sign_formal_gate"
    | "pin_steer"
    | "redirect_text"
    | "jump_stage"
    | "resume_run"
    | "standalone_cmd"
    | "claim_unit_lease"
    | "handoff_unit"
    | "spawn_fix_from_finding"
    | "confirm_deploy_step";
  intentId?: string;
  scope?: string;
  requestText?: string;
  composeMode?: boolean;
  savedPlanName?: string;
  questionFilePath?: string;
  questionId?: string;
  optionKey?: string;
  customText?: string;
  replyText?: string;
  stageSlug?: string;
  commandSuffix?: string;
  pin?: QuotedArtifactPin;
  unitId?: string;
  ownerName?: string;
  handoffTarget?: string;
  findingId?: string;
  deployStep?: string;
  actorName?: string;
  actorRole?: string;
}

export interface TurnDispatchReceipt {
  ok: boolean;
  mode: TransportMode;
  compiledHumanTurn: string;
  actor: string;
  timestamp: string;
  activeIntentId?: string | null;
  detail: string;
  error?: string;
}

const PTY_BRIDGE_PY = `
import os, pty, select, subprocess, sys

cmd = sys.argv[1:] or [os.environ.get("SHELL", "/bin/sh")]
cwd = os.environ.get("AIDLC_PTY_CWD") or os.getcwd()
master_fd, slave_fd = pty.openpty()
proc = subprocess.Popen(
    cmd,
    stdin=slave_fd,
    stdout=slave_fd,
    stderr=slave_fd,
    cwd=cwd,
    close_fds=True,
)
os.close(slave_fd)

try:
    while proc.poll() is None:
        rlist, _, _ = select.select([master_fd, sys.stdin.fileno()], [], [], 0.2)
        if master_fd in rlist:
            try:
                chunk = os.read(master_fd, 4096)
                if not chunk:
                    break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
            except OSError:
                break
        if sys.stdin.fileno() in rlist:
            data = os.read(sys.stdin.fileno(), 4096)
            if not data:
                break
            os.write(master_fd, data)
finally:
    try:
        os.close(master_fd)
    except OSError:
        pass
    if proc.poll() is None:
        proc.terminate()
`;

function appendAuditLine(runPath: string, event: string, detail: string, actor = "workstation-a") {
  const auditDir = join(runPath, "audit");
  mkdirSync(auditDir, { recursive: true });
  const auditFile = join(auditDir, "workstation-a.md");
  const now = new Date().toISOString();
  const existing = existsSync(auditFile) ? readFileSync(auditFile, "utf-8") : "# AI-DLC Audit Trail\n\n";
  const suffix = existing.endsWith("\n") ? "" : "\n";
  writeFileSync(auditFile, `${existing}${suffix}- ${now} | ${event} | [${actor}] ${detail}\n`, "utf-8");
}

function touchEngineStamps(runPath: string, humanTurn = true) {
  const eng = join(runPath, ".aidlc-engine");
  mkdirSync(eng, { recursive: true });
  const now = new Date().toISOString();
  if (humanTurn) writeFileSync(join(eng, "human-turn"), `${now}\n`, "utf-8");
  writeFileSync(join(eng, "engine-touch"), `${now}\n`, "utf-8");
}

function seedRichSixScopeIntents(rootPath: string) {
  const intentsDir = join(rootPath, "spaces", "default", "intents");
  if (!existsSync(intentsDir)) return;

  // 1. Add `test` scope run (`261216-test-checkout`) with classified TF-1 & TF-2 findings feeding `fix`
  const testRun = join(intentsDir, "261216-test-checkout");
  if (!existsSync(testRun)) {
    mkdirSync(join(testRun, "construction", "test-evidence"), { recursive: true });
    mkdirSync(join(testRun, ".aidlc-engine", "sensors", "test-evidence"), { recursive: true });
    mkdirSync(join(testRun, "audit"), { recursive: true });
    writeFileSync(
      join(testRun, "project-description.json"),
      JSON.stringify(
        {
          description: "Exercise checkout gateway timeout and duplicate Idempotency-Key behaviour under upstream 504s",
        },
        null,
        2
      ),
      "utf-8"
    );
    writeFileSync(
      join(testRun, "aidlc-state.md"),
      [
        "# AI-DLC State",
        "",
        "## Project Information",
        "- **Project**: checkout-service",
        "- **Scope**: test",
        "- **Start Date**: 2026-12-16",
        "- **State Version**: 1.0.55",
        "- **Active Agent**: Quality agent",
        "",
        "## Phase Progress",
        "- **Initialization**: Verified",
        "- **Ideation**: Skipped",
        "- **Inception**: Verified",
        "- **Construction**: Verified",
        "- **Operation**: Skipped",
        "",
        "## Stage Progress",
        "### INITIALIZATION PHASE",
        "- [x] workspace-scaffold - EXECUTE",
        "- [x] workspace-detection - EXECUTE",
        "- [x] state-init - EXECUTE",
        "",
        "### INCEPTION PHASE",
        "- [x] test-target - EXECUTE",
        "",
        "### CONSTRUCTION PHASE",
        "- [x] test-exercise - EXECUTE",
        "- [x] test-evidence - EXECUTE",
        "",
        "## Current Status",
        "- **Lifecycle Phase**: CONSTRUCTION",
        "- **Current Stage**: test-evidence",
        "- **Next Stage**: Completed",
        "- **Status**: Completed",
        "- **Last Updated**: 2026-12-16T18:40:00Z",
        "",
      ].join("\n"),
      "utf-8"
    );
    writeFileSync(
      join(testRun, "construction", "test-evidence", "test-findings.json"),
      JSON.stringify(
        {
          findings: [
            {
              id: "TF-1",
              severity: "high",
              title: "Gateway 504 timeout proxy drops X-Retry-Attempt and Idempotency-Key headers",
              endpointOrModule: "src/gateway/retry_headers.ts:42",
              evidence: "Reproduced 3/3 times on TS-1 synthetic upstream 504; second attempt billed as new order.",
              suggestedFix: "Preserve idempotency headers across upstream retry clone in cloneRetryRequest().",
            },
            {
              id: "TF-2",
              severity: "medium",
              title: "Synchronized retry burst at fixed 250ms interval saturates connection pool",
              endpointOrModule: "src/retry/backoff.ts:19",
              evidence: "50 concurrent 504 responses produced 98% retry collision within a 4ms window.",
              suggestedFix: "Adopt full-jitter uniform(0..cap) exponential backoff.",
            },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );
    writeFileSync(
      join(testRun, ".aidlc-engine", "active-directive.json"),
      JSON.stringify(
        {
          kind: "done",
          settled: true,
          stage: "test-evidence",
          scope: "test",
          title: "Test Evidence Complete (2 TF-n leads classified)",
          message: "Select any TF-n finding card to launch a pinned-regression fix run.",
        },
        null,
        2
      ),
      "utf-8"
    );
    appendAuditLine(testRun, "STAGE_COMPLETED", "Classified TF-1 (high) and TF-2 (medium) in test-findings.json");
  }

  // 2. Add `review` scope run (`261216-pr-142-review`)
  const revRun = join(intentsDir, "261216-pr-142-review");
  if (!existsSync(revRun)) {
    mkdirSync(join(revRun, "construction", "pr-report"), { recursive: true });
    mkdirSync(join(revRun, ".aidlc-engine"), { recursive: true });
    mkdirSync(join(revRun, "audit"), { recursive: true });
    writeFileSync(
      join(revRun, "project-description.json"),
      JSON.stringify({ description: "Review PR #142: Bounded checkout retry store and idempotency lock" }, null, 2),
      "utf-8"
    );
    writeFileSync(
      join(revRun, "aidlc-state.md"),
      [
        "# AI-DLC State",
        "",
        "## Project Information",
        "- **Project**: checkout-service",
        "- **Scope**: review",
        "- **Start Date**: 2026-12-16",
        "- **State Version**: 1.0.55",
        "- **Active Agent**: Reviewer agent",
        "",
        "## Phase Progress",
        "- **Initialization**: Verified",
        "- **Ideation**: Skipped",
        "- **Inception**: Verified",
        "- **Construction**: Active",
        "- **Operation**: Skipped",
        "",
        "## Stage Progress",
        "### INITIALIZATION PHASE",
        "- [x] workspace-scaffold - EXECUTE",
        "- [x] workspace-detection - EXECUTE",
        "- [x] state-init - EXECUTE",
        "",
        "### INCEPTION PHASE",
        "- [x] pr-intake - EXECUTE",
        "- [x] pr-route - EXECUTE",
        "",
        "### CONSTRUCTION PHASE",
        "- [x] pr-lens-review - EXECUTE",
        "- [x] pr-verify - EXECUTE",
        "- [?] pr-report - EXECUTE",
        "",
        "## Current Status",
        "- **Lifecycle Phase**: CONSTRUCTION",
        "- **Current Stage**: pr-report",
        "- **Next Stage**: Completed",
        "- **Status**: Running",
        "- **Last Updated**: 2026-12-16T19:15:00Z",
        "",
      ].join("\n"),
      "utf-8"
    );
    writeFileSync(
      join(revRun, "construction", "pr-report", "pr-review-report.md"),
      [
        "# PR #142 Multi-Lens Review Report",
        "",
        "## Lenses Executed",
        "- **Correctness & Idempotency**: Verified atomic compare-and-set on `idempotency_ledger`.",
        "- **Resilience & Backoff**: Confirmed bounded retry cap (max 3 attempts, 1200ms ceiling).",
        "- **Security & Header Hygiene**: `Authorization` and `Cookie` headers excluded from diagnostic span attributes.",
        "",
        "## Findings",
        "1. **[MINOR · Telemetry]** Add `retry.outcome` tag to `checkout_retry_exhausted_total` counter.",
        "2. **[VERIFIED · Seam Coverage]** Matches `codekb/checkout-service/api-documentation.md` contract.",
        "",
        "## Ready Comment Text",
        "> LGTM after verifying 3/3 lens checks and replaying TS-1 + TC-002. One non-blocking OTel tag suggestion inline.",
        "",
      ].join("\n"),
      "utf-8"
    );
    writeFileSync(
      join(revRun, ".aidlc-engine", "active-directive.json"),
      JSON.stringify(
        {
          kind: "ask",
          askType: "package-approval",
          settled: false,
          stage: "pr-report",
          scope: "review",
          title: "Human Click 5 · Post PR #142 Review Comment",
          prompt: "Review report and comment text are verified. Confirm posting comment to PR #142.",
          options: [
            { id: "post", label: "Approve & Post PR Comment", reply: "post review comment" },
            { id: "copy", label: "Keep Local Only (Mark Done)", reply: "done without posting" },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );
    appendAuditLine(revRun, "STAGE_AWAITING_APPROVAL", "PR #142 review report ready for human comment confirmation");
  }

  // Register in intents.json if sandbox copy
  const regPath = join(intentsDir, "intents.json");
  if (existsSync(regPath)) {
    try {
      const reg = JSON.parse(readFileSync(regPath, "utf-8")) as {
        intents?: Array<Record<string, string>>;
      };
      const list = Array.isArray(reg.intents) ? reg.intents : [];
      const ids = new Set(list.map((i) => i.id));
      if (!ids.has("261216-test-checkout")) {
        list.push({
          id: "261216-test-checkout",
          title: "Exercise checkout retry & header preservation",
          scope: "test",
          status: "Completed",
          updatedAt: "2026-12-16T18:40:00Z",
        });
      }
      if (!ids.has("261216-pr-142-review")) {
        list.push({
          id: "261216-pr-142-review",
          title: "Review PR #142 idempotency store & retry cap",
          scope: "review",
          status: "Running",
          updatedAt: "2026-12-16T19:15:00Z",
        });
      }
      writeFileSync(regPath, JSON.stringify({ intents: list }, null, 2), "utf-8");
    } catch {
      // Ignore malformed registry
    }
  }
}

export class TurnTransportController {
  private mode: TransportMode;
  private sourceConfig: StudioResolvedConfig;
  private sandboxDir: string | null = null;
  private ptyProc: ReturnType<typeof Bun.spawn> | null = null;
  private ptyOutputLines: string[] = [];
  private turnHistory: TurnDispatchReceipt[] = [];
  private onOutputCallback?: () => void;

  constructor(sourceConfig: StudioResolvedConfig, initialMode: TransportMode = "guided-replay", onOutput?: () => void) {
    this.sourceConfig = sourceConfig;
    this.mode = initialMode;
    this.onOutputCallback = onOutput;
    if (this.mode === "guided-replay") {
      this.ensureSandbox();
    }
  }

  public getMode(): TransportMode {
    return this.mode;
  }

  public setMode(next: TransportMode): StudioResolvedConfig {
    this.mode = next;
    if (next === "guided-replay") {
      this.ensureSandbox();
    } else if (next === "live-pty") {
      this.ensurePtyStarted();
    }
    return this.getEffectiveConfig();
  }

  public getEffectiveConfig(): StudioResolvedConfig {
    if (this.mode === "guided-replay" && this.sandboxDir) {
      return {
        ...this.sourceConfig,
        workspace: this.sandboxDir,
        rootPath: join(this.sandboxDir, this.sourceConfig.rootDir),
      };
    }
    return this.sourceConfig;
  }

  public ensureSandbox(): string {
    if (!this.sandboxDir || !existsSync(this.sandboxDir)) {
      this.sandboxDir = mkdtempSync(join(tmpdir(), "aidlc-studio-sandbox-"));
      this.populateSandbox();
    }
    return this.sandboxDir;
  }

  public resetSandbox(): StudioResolvedConfig {
    if (this.sandboxDir && existsSync(this.sandboxDir)) {
      rmSync(this.sandboxDir, { recursive: true, force: true });
    }
    this.sandboxDir = mkdtempSync(join(tmpdir(), "aidlc-studio-sandbox-"));
    this.populateSandbox();
    return this.getEffectiveConfig();
  }

  private populateSandbox() {
    if (!this.sandboxDir) return;
    const srcRoot = this.sourceConfig.rootPath;
    const dstRoot = join(this.sandboxDir, this.sourceConfig.rootDir);
    if (existsSync(srcRoot)) {
      cpSync(srcRoot, dstRoot, { recursive: true });
    } else {
      mkdirSync(join(dstRoot, "spaces", "default", "intents"), { recursive: true });
      writeFileSync(join(dstRoot, "active-space"), "default\n", "utf-8");
    }
    seedRichSixScopeIntents(dstRoot);
  }

  public getPtyConsoleState() {
    return {
      running: Boolean(this.ptyProc),
      command: this.sourceConfig.agentCmd,
      lines: this.ptyOutputLines.slice(-120),
      recentTurns: this.turnHistory.slice(-25),
    };
  }

  public ensurePtyStarted() {
    if (this.ptyProc) return;
    const cfg = this.getEffectiveConfig();
    // Use interactive shell if configured agent CLI is not on PATH so Live PTY always starts cleanly
    const check = Bun.which(cfg.agentCmd);
    const cmdArgs = check ? [check] : ["/bin/sh"];
    try {
      const proc = Bun.spawn(["python3", "-u", "-c", PTY_BRIDGE_PY, ...cmdArgs], {
        cwd: cfg.workspace,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          AIDLC_PTY_CWD: cfg.workspace,
          TERM: "xterm-256color",
        },
      });
      this.ptyProc = proc;
      this.pushPtyLine(`[Studio PTY] Started ${cmdArgs.join(" ")} in ${cfg.workspace}`);

      (async () => {
        const dec = new TextDecoder();
        try {
          if (!proc.stdout || typeof proc.stdout === "number") return;
          const reader = proc.stdout.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const text = dec.decode(value, { stream: true });
            for (const line of text.split(/\r?\n/)) {
              const cleaned = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
              if (cleaned) this.pushPtyLine(cleaned);
            }
            this.onOutputCallback?.();
          }
        } catch {
          // Stream closed
        }
      })();

      proc.exited.then((code) => {
        this.pushPtyLine(`[Studio PTY] Process exited (code ${code})`);
        if (this.ptyProc === proc) this.ptyProc = null;
        this.onOutputCallback?.();
      });
    } catch (err) {
      this.pushPtyLine(`[Studio PTY] Failed to launch PTY: ${String(err)}`);
    }
  }

  private pushPtyLine(line: string) {
    this.ptyOutputLines.push(line);
    if (this.ptyOutputLines.length > 250) {
      this.ptyOutputLines.splice(0, this.ptyOutputLines.length - 250);
    }
  }

  public compileHumanTurn(action: HumanTurnAction, cfg: StudioResolvedConfig): string {
    const prefix = cfg.commandPrefix;
    switch (action.kind) {
      case "start_run": {
        if (action.composeMode) {
          return `${prefix} compose "${(action.requestText || "Plan custom workflow").replace(/"/g, '\\"')}"`;
        }
        if (action.savedPlanName) {
          return `${prefix} --scope ${action.savedPlanName} ${(action.requestText || "").trim()}`.trim();
        }
        const scopeFlag = action.scope ? `--scope ${action.scope} ` : "";
        return `${prefix} ${scopeFlag}${(action.requestText || "Start governed run").trim()}`.trim();
      }
      case "patch_answer":
        return `[Answer]: ${action.optionKey || ""}${action.customText ? ` - ${action.customText}` : ""}`.trim();
      case "submit_done":
        return "done";
      case "settle_gate":
      case "answer_ask":
        return (action.replyText || "Accept and build on its own").trim();
      case "co_sign_formal_gate":
        return `approve formal-gate --reviewer "${action.actorName || "Second Reviewer"}"`;
      case "pin_steer": {
        const p = action.pin;
        const loc = p
          ? `[QuotedArtifact ${p.kind}: ${p.path}${p.startLine ? `#L${p.startLine}` : ""} "${p.caption}"] `
          : "";
        return `${loc}${(action.replyText || "").trim()}`.trim();
      }
      case "redirect_text":
        return (action.replyText || "").trim();
      case "jump_stage":
        return `${prefix} --stage ${action.stageSlug || "requirements-analysis"}`;
      case "resume_run":
        return `${prefix} --resume`;
      case "standalone_cmd":
        return `${prefix}${action.commandSuffix || "-retrospective"}`;
      case "claim_unit_lease":
        return `${cfg.cliBin} team take --unit ${action.unitId || "U1"}`;
      case "handoff_unit":
        return `${cfg.cliBin} team handoff --to ${action.handoffTarget || "teammate@org.internal"}`;
      case "spawn_fix_from_finding":
        return `${prefix} --scope fix Resolve ${action.findingId || "TF-1"} with pinned failing regression`;
      case "confirm_deploy_step":
        return `${cfg.cliBin} deploy execute --step ${action.deployStep || "production-cutover"} --yes`;
    }
  }

  public async dispatch(action: HumanTurnAction): Promise<TurnDispatchReceipt> {
    const cfg = this.getEffectiveConfig();
    const actor = action.actorName
      ? `${action.actorName}${action.actorRole ? ` (${action.actorRole})` : ""}`
      : "Local Studio User";
    const now = new Date().toISOString();
    const compiled = this.compileHumanTurn(action, cfg);

    // 1. Always apply lossless `[Answer]:` patch on disk when answering `*-questions.md`
    if (action.kind === "patch_answer" && action.questionFilePath && action.questionId) {
      const res = patchQuestionFileOnDisk(
        cfg.rootPath,
        action.questionFilePath,
        action.questionId,
        action.optionKey,
        action.customText
      );
      if (!res.ok) {
        return {
          ok: false,
          mode: this.mode,
          compiledHumanTurn: compiled,
          actor,
          timestamp: now,
          detail: res.error || "Failed to patch question file",
          error: res.error,
        };
      }
      const snap = loadStudioSnapshot(cfg, action.intentId);
      if (snap.runPath) {
        appendAuditLine(
          snap.runPath,
          "DECISION_RECORDED",
          `Patched ${action.questionId} -> ${action.optionKey || "custom"} in ${action.questionFilePath.split("/").pop()}`,
          actor
        );
      }
      const receipt: TurnDispatchReceipt = {
        ok: true,
        mode: this.mode,
        compiledHumanTurn: compiled,
        actor,
        timestamp: now,
        activeIntentId: snap.activeIntentId,
        detail: `Patched [Answer] for ${action.questionId}. Click "Send done" to trigger HUMAN_TURN.`,
      };
      this.turnHistory.push(receipt);
      return receipt;
    }

    // 2. Mode-specific execution loop delivery
    let detail = "";
    let nextIntentId: string | null | undefined = action.intentId;

    if (this.mode === "guided-replay") {
      const sim = this.applyGuidedReplayTransition(action, cfg, actor, compiled);
      detail = sim.detail;
      nextIntentId = sim.activeIntentId;
    } else if (this.mode === "live-pty") {
      this.ensurePtyStarted();
      if (this.ptyProc && this.ptyProc.stdin && typeof this.ptyProc.stdin !== "number") {
        this.ptyProc.stdin.write(`${compiled}\n`);
        this.ptyProc.stdin.flush();
        this.pushPtyLine(`> [HUMAN_TURN · ${actor}] ${compiled}`);
        detail = `Sent HUMAN_TURN to Live PTY (${cfg.agentCmd}): ${compiled}`;
      } else {
        detail = `Live PTY unavailable; recorded turn: ${compiled}`;
      }
      this.recordMetadataUpdatesOnDisk(action, cfg, actor);
    } else {
      // attached-pane mode: attempt tmux send-keys ifAIDLC_TMUX_TARGET set, otherwise record for clipboard/pane
      const tmuxTarget = (process.env.AIDLC_TMUX_TARGET || "").trim();
      if (tmuxTarget && Bun.which("tmux")) {
        const proc = Bun.spawn(["tmux", "send-keys", "-t", tmuxTarget, compiled, "Enter"]);
        await proc.exited;
        detail = `Dispatched HUMAN_TURN to tmux pane ${tmuxTarget}: ${compiled}`;
      } else {
        detail = `Prepared canonical pane command for bound terminal/Tern pane: ${compiled}`;
      }
      this.recordMetadataUpdatesOnDisk(action, cfg, actor);
    }

    const receipt: TurnDispatchReceipt = {
      ok: true,
      mode: this.mode,
      compiledHumanTurn: compiled,
      actor,
      timestamp: now,
      activeIntentId: nextIntentId,
      detail,
    };
    this.turnHistory.push(receipt);
    this.onOutputCallback?.();
    return receipt;
  }

  private recordMetadataUpdatesOnDisk(action: HumanTurnAction, cfg: StudioResolvedConfig, actor: string) {
    const snap = loadStudioSnapshot(cfg, action.intentId);
    if (!snap.runPath) return;
    if (action.kind === "claim_unit_lease" || action.kind === "handoff_unit" || action.kind === "co_sign_formal_gate") {
      this.applyTeamGovernanceMutation(snap.runPath, snap, action, actor);
    }
  }

  private applyTeamGovernanceMutation(
    runPath: string,
    snap: StudioSnapshot,
    action: HumanTurnAction,
    actor: string
  ): string {
    const eng = join(runPath, ".aidlc-engine");
    mkdirSync(eng, { recursive: true });
    const leasesFile = join(eng, "unit-leases.json");
    const leases = existsSync(leasesFile)
      ? (JSON.parse(readFileSync(leasesFile, "utf-8")) as Record<string, { owner: string; status: string }>)
      : {};

    const tbFile = join(eng, "team-board.json");
    const tb = { ...snap.teamGovernance };

    if (action.kind === "claim_unit_lease") {
      const uid = (action.unitId || "U1").toUpperCase();
      const owner = action.ownerName || action.actorName || "Developer (Studio)";
      leases[uid] = { owner, status: "In Progress (Leased)" };
      writeFileSync(leasesFile, JSON.stringify(leases, null, 2), "utf-8");
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "UNIT_LEASE_CLAIMED", `Unit ${uid} leased by ${owner}`, actor);
      return `Recorded unit lease on ${uid} for ${owner}`;
    }

    if (action.kind === "handoff_unit") {
      const target = action.handoffTarget || "emea-pod@team.local";
      tb.handoffTarget = target;
      if (action.unitId) {
        const uid = action.unitId.toUpperCase();
        leases[uid] = { owner: target, status: "Handed Off (Hidden Ref)" };
        writeFileSync(leasesFile, JSON.stringify(leases, null, 2), "utf-8");
      }
      writeFileSync(tbFile, JSON.stringify(tb, null, 2), "utf-8");
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "TEAM_HANDOFF_ISSUED", `Handed off ${action.unitId || "intent"} to ${target}`, actor);
      return `Handed off ${action.unitId || "shared intent"} to ${target}`;
    }

    if (action.kind === "co_sign_formal_gate") {
      const reviewer = action.actorName || "Second Reviewer";
      tb.secondReviewerApprovedBy = reviewer;
      tb.draftPrStatus = "approved";
      writeFileSync(tbFile, JSON.stringify(tb, null, 2), "utf-8");
      touchEngineStamps(runPath, true);
      appendAuditLine(
        runPath,
        "FORMAL_GATE_COSIGNED",
        `Draft PR ${tb.draftPrNumber || "#184"} co-signed by ${reviewer}`,
        actor
      );
      return `Draft PR ${tb.draftPrNumber || "#184"} formal gate co-signed by ${reviewer}`;
    }

    return "Updated team board";
  }

  private applyGuidedReplayTransition(
    action: HumanTurnAction,
    cfg: StudioResolvedConfig,
    actor: string,
    compiled: string
  ): { detail: string; activeIntentId: string | null } {
    const snap = loadStudioSnapshot(cfg, action.intentId);
    const intentsDir = join(cfg.rootPath, "spaces", snap.activeSpace || "default", "intents");

    if (action.kind === "spawn_fix_from_finding") {
      // Switch active-intent to `261217-fix-timeout` and log finding linkage
      const fixId = "261217-fix-timeout";
      writeFileSync(join(intentsDir, "active-intent"), `${fixId}\n`, "utf-8");
      const fixRun = join(intentsDir, fixId);
      if (existsSync(fixRun)) {
        touchEngineStamps(fixRun, true);
        appendAuditLine(
          fixRun,
          "HUMAN_TURN",
          `Spawned fix workflow from classified test lead ${action.findingId || "TF-1"}: ${compiled}`,
          actor
        );
      }
      return {
        detail: `Activated fix scope (${fixId}) pinned to regression from ${action.findingId || "TF-1"}.`,
        activeIntentId: fixId,
      };
    }

    if (action.kind === "start_run") {
      const scope = (action.scope || "build").toLowerCase();
      const slugLabel = (action.requestText || "new-intent")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 22) || "feature";
      const newId = `261218-${slugLabel}`;
      const newRun = join(intentsDir, newId);
      mkdirSync(join(newRun, ".aidlc-engine", "sensors", "requirements-analysis"), { recursive: true });
      mkdirSync(join(newRun, "inception", "requirements-analysis"), { recursive: true });
      mkdirSync(join(newRun, "audit"), { recursive: true });

      writeFileSync(
        join(newRun, "project-description.json"),
        JSON.stringify({ description: action.requestText || compiled }, null, 2),
        "utf-8"
      );
      writeFileSync(
        join(newRun, "spec-summary.md"),
        `# Specification Summary\n\n- **Request**: ${action.requestText || compiled}\n- **Scope**: \`${scope}\`\n- **Verification**: Deterministic acceptance suite ready for review.\n`,
        "utf-8"
      );
      writeFileSync(
        join(newRun, "inception", "requirements-analysis", "requirements-analysis-questions.md"),
        [
          "# Specification Questions",
          "",
          "## Q1: Rollout Guard Policy",
          "How should this capability expose runtime health and fallback behaviour?",
          "",
          "A. Feature-flagged rollout with automatic circuit breaker",
          "B. Direct cutover with structured audit telemetry",
          "X. Other (please specify)",
          "",
          "[Answer]:",
          "",
        ].join("\n"),
        "utf-8"
      );
      for (const sName of ["contract-change-gate", "delivery-readiness", "required-sections", "upstream-coverage"]) {
        writeFileSync(
          join(newRun, ".aidlc-engine", "sensors", "requirements-analysis", `${sName}.json`),
          JSON.stringify({ sensor: sName, status: "passed", blocking: true, summary: "Verified automatically" }, null, 2),
          "utf-8"
        );
      }
      writeFileSync(
        join(newRun, "aidlc-state.md"),
        [
          "# AI-DLC State",
          "",
          "## Project Information",
          "- **Project**: checkout-service",
          `- **Scope**: ${scope}`,
          "- **Start Date**: 2026-12-18",
          "- **State Version**: 1.0.55",
          "- **Active Agent**: Product agent",
          "",
          "## Phase Progress",
          "- **Initialization**: Verified",
          "- **Ideation**: Verified",
          "- **Inception**: Active",
          "- **Construction**: Pending",
          "- **Operation**: Skipped",
          "",
          "## Stage Progress",
          "### INITIALIZATION PHASE",
          "- [x] workspace-scaffold - EXECUTE",
          "- [x] workspace-detection - EXECUTE",
          "- [x] state-init - EXECUTE",
          "",
          "### IDEATION PHASE",
          "- [x] discovery-interview - EXECUTE",
          "",
          "### INCEPTION PHASE",
          "- [x] reverse-engineering - EXECUTE",
          "- [?] requirements-analysis - EXECUTE",
          "",
          "### CONSTRUCTION PHASE",
          "- [ ] code-generation - EXECUTE",
          "- [ ] build-and-test - EXECUTE",
          "",
          "## Current Status",
          "- **Lifecycle Phase**: INCEPTION",
          "- **Current Stage**: requirements-analysis",
          "- **Next Stage**: code-generation",
          "- **Status**: Running",
          `- **Last Updated**: ${new Date().toISOString()}`,
          "",
        ].join("\n"),
        "utf-8"
      );
      writeFileSync(
        join(newRun, ".aidlc-engine", "active-directive.json"),
        JSON.stringify(
          {
            kind: "present-gate",
            settled: false,
            stage: "requirements-analysis",
            scope,
            title: "Answer Q1 and accept the specification",
            message: "Setup stages 0.1 to 0.3 completed and all 4 specification sensors passed.",
            options: [
              { id: "accept-auto", label: "Accept and build on its own", reply: "Accept and build on its own" },
              {
                id: "accept-review",
                label: "Accept, review each Construction stage",
                reply: "Accept, but review each Construction stage",
              },
              { id: "change-auto", label: "Change it, then build on its own", reply: "Change it, then build on its own" },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      // Update intents.json & active-intent
      const regFile = join(intentsDir, "intents.json");
      const reg = existsSync(regFile)
        ? (JSON.parse(readFileSync(regFile, "utf-8")) as { intents?: Array<Record<string, string>> })
        : { intents: [] };
      const list = Array.isArray(reg.intents) ? reg.intents : [];
      list.unshift({
        id: newId,
        title: action.requestText || `New ${scope} run`,
        scope,
        status: "Running",
        updatedAt: new Date().toISOString(),
      });
      writeFileSync(regFile, JSON.stringify({ intents: list }, null, 2), "utf-8");
      writeFileSync(join(intentsDir, "active-intent"), `${newId}\n`, "utf-8");
      touchEngineStamps(newRun, true);
      appendAuditLine(newRun, "WORKFLOW_STARTED", compiled, actor);
      appendAuditLine(newRun, "STAGE_AWAITING_APPROVAL", "Specification and Plan ready for human sign-off", actor);

      return {
        detail: `Started ${scope} intent ${newId} (stages 0.1 to 0.3 verified, paused at Specification gate).`,
        activeIntentId: newId,
      };
    }

    if (!snap.runPath) {
      return { detail: "No active run found in workspace.", activeIntentId: snap.activeIntentId };
    }

    const runPath = snap.runPath;

    if (
      action.kind === "claim_unit_lease" ||
      action.kind === "handoff_unit" ||
      action.kind === "co_sign_formal_gate"
    ) {
      const msg = this.applyTeamGovernanceMutation(runPath, snap, action, actor);
      return { detail: msg, activeIntentId: snap.activeIntentId };
    }

    if (action.kind === "submit_done") {
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "HUMAN_TURN", 'Received "done" after [Answer] patch in *-questions.md', actor);
      appendAuditLine(runPath, "SENSOR_PASSED", "Re-evaluated 4 specification DOR sensors after question resolution", actor);
      return {
        detail: `Recorded HUMAN_TURN ("done") from ${actor}; specification questions resolved and sensors verified.`,
        activeIntentId: snap.activeIntentId,
      };
    }

    if (action.kind === "pin_steer" || action.kind === "redirect_text") {
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "HUMAN_TURN", compiled, actor);
      appendAuditLine(
        runPath,
        "DECISION_RECORDED",
        `In-place Click-4 rewrite applied${action.pin ? ` on ${action.pin.path}` : ""} (0 stages rerun)`,
        actor
      );
      const specPath = join(runPath, "spec-summary.md");
      const prevSpec = existsSync(specPath) ? readFileSync(specPath, "utf-8") : `# Specification Summary\n`;
      const pinBadge = action.pin ? ` (\`${action.pin.caption}\` · \`${action.pin.path}\`)` : "";
      writeFileSync(
        specPath,
        `${prevSpec.trimEnd()}\n\n### In-Place Redirect (${actor})${pinBadge}\n- ${action.replyText || compiled}\n`,
        "utf-8"
      );
      return {
        detail: `Applied in-place Click-4 redirect${action.pin ? ` pinned to "${action.pin.caption}"` : ""} without rerunning completed stages.`,
        activeIntentId: snap.activeIntentId,
      };
    }

    if (action.kind === "confirm_deploy_step") {
      const stepName = action.deployStep || "production-cutover";
      const ledgerPath = join(runPath, "deploy-ledger.jsonl");
      const prev = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf-8").trimEnd() : "";
      const entry = JSON.stringify({
        step: stepName,
        status: "passed",
        confirmedYes: true,
        actor,
        ts: new Date().toISOString(),
      });
      writeFileSync(ledgerPath, prev ? `${prev}\n${entry}\n` : `${entry}\n`, "utf-8");

      const statePath = join(runPath, "aidlc-state.md");
      if (existsSync(statePath)) {
        let st = readFileSync(statePath, "utf-8");
        st = st
          .replace(/-\s*\[.\]\s*deploy-rehearse/g, "- [x] deploy-rehearse")
          .replace(/-\s*\[.\]\s*deploy-change/g, "- [x] deploy-change")
          .replace(/-\s*\[.\]\s*deploy-execute/g, "- [x] deploy-execute")
          .replace(/-\s*\[.\]\s*deploy-verify/g, "- [x] deploy-verify")
          .replace(/-\s*\*\*Status\*\*:\s*.+/g, "- **Status**: Completed");
        writeFileSync(statePath, st, "utf-8");
      }
      writeFileSync(
        join(runPath, ".aidlc-engine", "active-directive.json"),
        JSON.stringify(
          {
            kind: "done",
            settled: true,
            stage: "deploy-verify",
            scope: "deploy",
            title: "Production Release Verified",
            message: `Step '${stepName}' confirmed with --yes and recorded in deploy-ledger.jsonl.`,
          },
          null,
          2
        ),
        "utf-8"
      );
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "HUMAN_TURN", `${compiled}`, actor);
      appendAuditLine(runPath, "STAGE_COMPLETED", `Production deploy step '${stepName}' verified in deploy-ledger.jsonl`, actor);
      return {
        detail: `Confirmed '${stepName}' (--yes) and appended verified evidence to deploy-ledger.jsonl.`,
        activeIntentId: snap.activeIntentId,
      };
    }

    if (action.kind === "settle_gate" || action.kind === "answer_ask") {
      const reply = (action.replyText || "").trim();
      const statePath = join(runPath, "aidlc-state.md");
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "HUMAN_TURN", `Gate reply: "${reply}"`, actor);

      if (reply.toLowerCase().includes("change") || reply.toLowerCase().includes("request changes")) {
        if (existsSync(statePath)) {
          const st = readFileSync(statePath, "utf-8").replace(
            /-\s*\[\?\]\s*([a-z0-9-]+)/,
            "- [R] $1"
          );
          writeFileSync(statePath, st, "utf-8");
        }
        appendAuditLine(runPath, "STAGE_REVISING", `Marked stage [R] Revising per "${reply}"`, actor);
        return {
          detail: `Recorded "${reply}" from ${actor}; stage transitioned to [R] Revising.`,
          activeIntentId: snap.activeIntentId,
        };
      }

      // Advance gate -> complete Construction + populate 7 DOD sensors!
      if (existsSync(statePath)) {
        let st = readFileSync(statePath, "utf-8");
        st = st
          .replace(/-\s*\[\?\]\s*requirements-analysis/g, "- [x] requirements-analysis")
          .replace(/-\s*\[ \]\s*code-generation/g, "- [x] code-generation")
          .replace(/-\s*\[\?\]\s*code-generation/g, "- [x] code-generation")
          .replace(/-\s*\[ \]\s*build-and-test/g, "- [x] build-and-test")
          .replace(/-\s*\[\?\]\s*pr-report/g, "- [x] pr-report")
          .replace(/-\s*\*\*Inception\*\*:\s*Active/g, "- **Inception**: Verified")
          .replace(/-\s*\*\*Construction\*\*:\s*(?:Pending|Active)/g, "- **Construction**: Verified")
          .replace(/-\s*\*\*Current Stage\*\*:\s*.+/g, "- **Current Stage**: build-and-test")
          .replace(/-\s*\*\*Status\*\*:\s*Running/g, "- **Status**: Completed");
        writeFileSync(statePath, st, "utf-8");
      }

      // If fix scope, flip repair-baseline.json to verified passing after edit!
      const rbPath = join(runPath, "inception", "repair-brief", "repair-baseline.json");
      if (existsSync(rbPath)) {
        writeFileSync(
          rbPath,
          JSON.stringify(
            {
              phase: "verified",
              scenario: "TS-1",
              status: "passing_after_edit",
              command: "bun test tests/gateway_retry_timeout.test.ts",
            },
            null,
            2
          ),
          "utf-8"
        );
      }

      // Populate 7 Build and Test DOD sensors so leadership sees all 7 turn green!
      const dodSensors = [
        "unit-test-suite",
        "integration-suite",
        "acceptance-evidence",
        "contract-run-gate",
        "typecheck-gate",
        "security-hygiene",
        "regression-pin-check",
      ];
      const dodDir = join(runPath, ".aidlc-engine", "sensors", "build-and-test");
      mkdirSync(dodDir, { recursive: true });
      for (const sName of dodSensors) {
        writeFileSync(
          join(dodDir, `${sName}.json`),
          JSON.stringify(
            {
              sensor: sName,
              status: "passed",
              blocking: ["acceptance-evidence", "contract-run-gate"].includes(sName),
              summary: "Verified 100% green after gate approval",
            },
            null,
            2
          ),
          "utf-8"
        );
      }

      // Write acceptance-evidence.json under construction/build-and-test/
      const btDir = join(runPath, "construction", "build-and-test");
      mkdirSync(btDir, { recursive: true });
      writeFileSync(
        join(btDir, "acceptance-evidence.json"),
        JSON.stringify(
          {
            verifiedAt: new Date().toISOString(),
            approvedBy: actor,
            dodSensorsPassed: 7,
            casesVerified: ["TC-001", "TC-002", "TS-1"],
            status: "PASSED",
          },
          null,
          2
        ),
        "utf-8"
      );

      writeFileSync(
        join(runPath, ".aidlc-engine", "active-directive.json"),
        JSON.stringify(
          {
            kind: "done",
            settled: true,
            stage: snap.scope === "review" ? "pr-report" : "build-and-test",
            scope: snap.scope,
            title: "Workflow Completed · All Gates & Sensors Verified",
            message: `Approved by ${actor} ("${reply}"). Construction units and 7 DOD sensors passed.`,
          },
          null,
          2
        ),
        "utf-8"
      );

      appendAuditLine(runPath, "GATE_APPROVED", `"${reply}"`, actor);
      appendAuditLine(runPath, "SENSOR_PASSED", "All 7 Build and Test DOD sensors passed", actor);
      appendAuditLine(runPath, "STAGE_COMPLETED", "Construction verified and acceptance-evidence.json written", actor);

      return {
        detail: `Gate settled by ${actor} ("${reply}"); Construction stages and all 7 DOD sensors verified green.`,
        activeIntentId: snap.activeIntentId,
      };
    }

    if (action.kind === "jump_stage" || action.kind === "resume_run" || action.kind === "standalone_cmd") {
      touchEngineStamps(runPath, true);
      appendAuditLine(runPath, "HUMAN_TURN", compiled, actor);
      return {
        detail: `Executed ${compiled} in Guided Replay.`,
        activeIntentId: snap.activeIntentId,
      };
    }

    return { detail: `Dispatched ${compiled}`, activeIntentId: snap.activeIntentId };
  }

  public shutdown() {
    if (this.ptyProc) {
      try {
        this.ptyProc.kill();
      } catch {
        // Ignore
      }
      this.ptyProc = null;
    }
    if (this.sandboxDir && existsSync(this.sandboxDir)) {
      rmSync(this.sandboxDir, { recursive: true, force: true });
      this.sandboxDir = null;
    }
  }
}
