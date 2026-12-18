import type { QuotedArtifactPin, ScopeMeta, StudioSnapshot } from "../lib/aidlc_reader";
import type { CollabRole, CollabRoomState } from "../lib/collab_relay";
import type { TransportMode, TurnDispatchReceipt } from "../lib/turn_transport";
import { renderDynamicStageArtifactHtml } from "./artifacts";

interface StudioEnvelope {
  snapshot: StudioSnapshot;
  collab: CollabRoomState;
  transport: {
    mode: TransportMode;
    sourceWorkspace: string;
    effectiveWorkspace: string;
    pty: {
      running: boolean;
      command: string;
      lines: string[];
      recentTurns: TurnDispatchReceipt[];
    };
  };
  catalog: {
    scopes: ScopeMeta[];
    standaloneCommands: Array<{ suffix: string; label: string; group: string; detail: string }>;
    utilityCommands: Array<{ suffix: string; label: string; group: string; detail: string }>;
  };
}

const ui = {
  tab: "executive" as "executive" | "units" | "control",
  theme: "light" as "light" | "dark",
  showSkipped: false,
  showPtyDrawer: false,
  showCollabModal: false,
  focusedCollabRole: "observer" as CollabRole,
  showHtmlFormPayload: false,
  showNewRunModal: false,
  newRunScope: "build",
  newRunCompose: false,
  newRunPrompt: "",
  selectedStageSlug: "" as string,
  selectedArtifactPath: "" as string,
  artifactContentCache: new Map<string, string>(),
  pinnedArtifact: null as QuotedArtifactPin | null,
  steerDraft: "",
  toast: "" as string,
  simState: {
    lastSimAction: "",
    deployArmed: false,
  },
  handoffUnitId: "" as string,
  handoffTargetEmail: "toronto-pod@engineering.local",
};

let latestEnv: StudioEnvelope | null = null;

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function scopeTone(scope: string): string {
  const map: Record<string, string> = {
    build: "blue",
    fix: "orange",
    discover: "green",
    review: "purple",
    test: "teal",
    deploy: "amber",
  };
  return map[scope] || "blue";
}

function stageTone(state: string): string {
  if (state === "completed") return "green";
  if (state === "awaiting_approval") return "red";
  if (state === "revising") return "amber";
  if (state === "active") return "blue";
  return "";
}

async function apiPost(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await res.json();
}

async function loadArtifactContent(absPath: string) {
  ui.selectedArtifactPath = absPath;
  if (!ui.artifactContentCache.has(absPath)) {
    const res = await fetch(`/api/studio/artifact?path=${encodeURIComponent(absPath)}`);
    const data = await res.json();
    if (data.ok && typeof data.content === "string") {
      ui.artifactContentCache.set(absPath, data.content);
    } else {
      ui.artifactContentCache.set(absPath, "(Unable to read artifact)");
    }
  }
  render();
}

function setToast(msg: string) {
  ui.toast = msg;
  render();
}

function renderDirectiveSpotlight(snap: StudioSnapshot): string {
  const d = snap.activeDirective;
  const tg = snap.teamGovernance;

  if (!d || d.settled || d.kind === "done") {
    if (snap.currentStatus.status === "Completed") {
      return `
        <section class="sheet banner-ok">
          <div class="between">
            <div>
              <div class="eyebrow" style="color:var(--green)">Workflow Verified &amp; Completed</div>
              <h2 class="h2">${esc(d?.title || "All Planned Stages & Blocking Sensors Passed")}</h2>
            </div>
            <span class="tag green">HUMAN_TURN Audit Sealed</span>
          </div>
          <p class="muted-copy">${esc(d?.message || "Every required gate and sensor receipt is recorded in the workspace.")}</p>
        </section>
      `;
    }
    return "";
  }

  const isGate = d.kind === "present-gate";
  const bannerClass = isGate ? "banner-gate" : d.kind === "parked" ? "banner-warn" : "banner-ask";
  const opts =
    d.options && d.options.length > 0
      ? d.options
      : snap.scope === "fix"
        ? [
            { id: "approve", label: "Approve Plan", reply: "Approve Plan" },
            { id: "changes", label: "Request Changes", reply: "Request Changes" },
            { id: "manual", label: "I'll edit the files", reply: "I'll edit the files" },
          ]
        : [
            { id: "a1", label: "Accept and build on its own", reply: "Accept and build on its own" },
            {
              id: "a2",
              label: "Accept, review each Construction stage",
              reply: "Accept, but review each Construction stage",
            },
            { id: "a3", label: "Change it, then build on its own", reply: "Change it, then build on its own" },
          ];

  const activeStage = snap.stages.find((s) => s.slug === (d.stage || snap.currentStatus.currentStage));
  const sensorsHtml = (activeStage?.sensors ?? [])
    .map(
      (s) =>
        `<span class="tag ${s.status === "passed" ? "green" : s.status === "failed" ? "red" : "amber"} mono">${esc(s.name)}: ${esc(s.status)}</span>`
    )
    .join("");

  const secondReviewerHtml =
    isGate && tg.secondReviewerRequired
      ? `<div class="between subcard" style="background:var(--surface-solid)">
          <div class="row">
            <span class="tag ${tg.secondReviewerApprovedBy ? "green" : "amber"}">
              1.0.55 Formal Gate · Draft PR ${esc(tg.draftPrNumber || "#184")}
            </span>
            <span style="font-size:12.5px">
              ${
                tg.secondReviewerApprovedBy
                  ? `Co-signed by <strong>${esc(tg.secondReviewerApprovedBy)}</strong>`
                  : "Shared intent formal gate awaits Second Reviewer co-sign (locally or via /collab)."
              }
            </span>
          </div>
          <div class="row">
            ${
              !tg.secondReviewerApprovedBy
                ? `<button type="button" class="btn" id="btn-cosign-gate">Co-Sign Draft PR Gate</button>`
                : ""
            }
            <button type="button" class="btn" data-open-collab="second_reviewer">
              Send /collab Second-Reviewer Link
            </button>
          </div>
        </div>`
      : "";

  const buttonsHtml =
    d.kind === "parked"
      ? `<button type="button" class="btn btn-primary" id="btn-resume-run">Resume Parked Run (${esc(snap.config.commandPrefix)} --resume)</button>`
      : opts
          .map(
            (o, idx) =>
              `<button type="button" class="btn ${idx === 0 ? "btn-primary" : ""}" data-gate-reply="${esc(o.reply || o.label)}" data-directive-kind="${esc(d.kind)}">${esc(o.label)}</button>`
          )
          .join("");

  return `
    <section class="sheet ${bannerClass}" data-testid="directive-spotlight">
      <div class="between">
        <div>
          <div class="eyebrow" style="color:var(--${isGate ? "red" : "blue"})">
            ${isGate ? "HUMAN STOP · MANDATORY SIGN-OFF GATE" : `HUMAN TURN · ${esc((d.askType || d.kind).toUpperCase())}`}
          </div>
          <h2 class="h2">${esc(d.title || "Decision Required to Advance Run")}</h2>
        </div>
        <span class="tag ${isGate ? "red" : "blue"} mono">${esc(d.stage || snap.currentStatus.currentStage)}</span>
      </div>
      <p class="muted-copy">${esc(d.message || d.prompt || "")}</p>
      ${sensorsHtml ? `<div class="wrap-row">${sensorsHtml}</div>` : ""}
      ${secondReviewerHtml}
      <div class="wrap-row">${buttonsHtml}</div>
    </section>
  `;
}

function renderExecutiveView(env: StudioEnvelope): string {
  const snap = env.snapshot;
  const activeIntentMeta = snap.intents.find((i) => i.id === snap.activeIntentId);
  const tone = scopeTone(snap.scope);

  const execStages = snap.stages.filter((s) => s.plan === "EXECUTE");
  const doneStages = execStages.filter((s) => s.state === "completed");
  const allSensors = snap.stages.flatMap((s) => s.sensors);
  const passedSensors = allSensors.filter((s) => s.status === "passed");

  const phaseCards = snap.phases
    .map((p) => {
      const cls =
        p.status === "Verified" ? "verified" : p.status === "Active" ? "active" : "";
      const stCount = snap.stages.filter((s) => s.phase === p.id && s.plan === "EXECUTE").length;
      return `
        <div class="phase-pill-card ${cls}">
          <div class="between">
            <span class="eyebrow">${esc(p.label.split("·")[0]?.trim() || "")}</span>
            <span class="tag ${p.status === "Verified" ? "green" : p.status === "Active" ? "blue" : ""}">${esc(p.status)}</span>
          </div>
          <strong style="font-size:13.5px">${esc(p.label.split("·")[1]?.trim() || p.label)}</strong>
          <span class="muted-copy" style="font-size:11.5px">${stCount} planned stage${stCount === 1 ? "" : "s"}</span>
        </div>
      `;
    })
    .join("");

  const portfolioCards = snap.intents
    .map((it) => {
      const itTone = scopeTone(it.scope || "build");
      const isCur = it.id === snap.activeIntentId;
      return `
        <button
          type="button"
          class="opt-btn ${isCur ? "selected" : ""}"
          data-select-intent="${esc(it.id)}"
        >
          <div class="between" style="width:100%">
            <span class="tag ${itTone} mono">${esc(it.scope || "run")}</span>
            <span class="mono" style="font-size:11px;color:var(--secondary)">${esc(it.status || "Running")}</span>
          </div>
          <strong style="font-size:13px;margin-top:2px">${esc(it.title || it.id)}</strong>
          <span class="mono" style="font-size:11px;color:var(--secondary)">${esc(it.id)}</span>
        </button>
      `;
    })
    .join("");

  return `
    <section class="sheet">
      <div class="between">
        <div style="display:flex;flex-direction:column;gap:4px">
          <div class="wrap-row">
            <span class="tag ${tone} mono" style="font-size:12px">${esc(snap.scope.toUpperCase())} SCOPE</span>
            <span class="tag mono">${esc(snap.activeIntentId || "no-intent")}</span>
            <span class="tag ${snap.currentStatus.status === "Completed" ? "green" : "blue"}">
              ${esc(snap.currentStatus.status || "Running")}
            </span>
            <span class="tag green mono">${passedSensors.length}/${allSensors.length} Sensors Green</span>
            <span class="tag mono">${doneStages.length}/${execStages.length} Planned Stages</span>
            <span class="tag mono">${snap.auditEvents.length} Audit Events</span>
          </div>
          <h1 class="h1">${esc(activeIntentMeta?.title || snap.requestText || snap.activeIntentId || "AI-DLC 1.0.55 Workspace")}</h1>
          ${snap.requestText ? `<p class="muted-copy">${esc(snap.requestText)}</p>` : ""}
        </div>

        <div class="wrap-row">
          <button type="button" class="btn" id="btn-open-new-run">+ Start New Run</button>
          <button type="button" class="btn btn-primary" data-open-collab="observer">
            Live QR &amp; /collab Sign-Off (${env.collab.participants.length})
          </button>
        </div>
      </div>

      <div class="phase-strip">${phaseCards}</div>
    </section>

    ${renderDirectiveSpotlight(snap)}

    ${renderDynamicStageArtifactHtml(snap, ui.simState)}

    <section class="sheet">
      <div class="between">
        <div>
          <div class="eyebrow">Space Portfolio (${esc(snap.activeSpace)}) · Switch Across All Six Scopes</div>
          <h3 class="h2">Active &amp; Completed Workstreams in <code>intents.json</code></h3>
        </div>
        <span class="tag mono">${snap.intents.length} Intents</span>
      </div>
      <div class="grid-3">${portfolioCards}</div>
    </section>
  `;
}

function renderUnitsAndCollabView(env: StudioEnvelope): string {
  const snap = env.snapshot;
  const tg = snap.teamGovernance;

  const unitCards = snap.units
    .map((u) => {
      const leased = u.owner && u.owner.toLowerCase() !== "unassigned";
      const pin: QuotedArtifactPin = {
        id: `pin-unit-${u.id}`,
        kind: "unit",
        path: "inception/requirements-analysis/unit-of-work.md",
        caption: `${u.id} · ${u.title}`,
        excerpt: `Owner: ${u.owner || "Unassigned"}, Depends on: ${u.dependsOn.join(", ") || "none"}`,
      };
      return `
        <div class="subcard">
          <div class="between">
            <div class="row">
              <span class="tag blue mono">${esc(u.id)}</span>
              <span class="tag ${leased ? "green" : "amber"}">${esc(u.status || "Pending")}</span>
            </div>
            <button type="button" class="pin-btn" data-pin="${esc(JSON.stringify(pin))}">Pin to Steer</button>
          </div>
          <h4 class="h3">${esc(u.title)}</h4>
          <div style="font-size:12px;color:var(--secondary)">
            <div><strong>Kind:</strong> ${esc(u.kind || "Delivery Unit")}</div>
            <div><strong>Git Unit Lease (1.0.55):</strong> <code>${esc(u.owner || "Unassigned")}</code></div>
            <div><strong>Upstream Dependencies:</strong> ${u.dependsOn.length ? u.dependsOn.map((d) => `<code>${esc(d)}</code>`).join(", ") : "Root unit (ready immediately)"}</div>
          </div>
          <div class="wrap-row" style="margin-top:4px">
            <button type="button" class="btn btn-primary" data-claim-unit="${esc(u.id)}">
              Claim Lease (${esc(snap.config.cliBin)} team take --unit ${esc(u.id)})
            </button>
            <button type="button" class="btn" data-open-collab="unit_pair">
              Pair Live (/collab)
            </button>
            <button type="button" class="btn" data-prep-handoff="${esc(u.id)}">
              Shift Handoff (--to)
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  const participantsHtml = env.collab.participants
    .map(
      (p) => `
      <div class="between" style="padding:8px 10px;border-radius:9px;background:var(--surface-solid);border:1px solid var(--hair)">
        <div class="row">
          <span class="pulse-dot ${p.readOnly ? "amber" : ""}"></span>
          <strong>${esc(p.name)}</strong>
          <span class="tag ${p.role === "host" ? "blue" : p.readOnly ? "" : "green"}">${esc(p.roleLabel)}</span>
        </div>
        <span class="mono" style="font-size:11px;color:var(--secondary)">
          ${p.readOnly ? "READ-ONLY (--view)" : "CAN SIGN OFF & STEER"}
        </span>
      </div>`
    )
    .join("");

  const extOmpHtml =
    env.collab.externalHostSessions.length > 0
      ? env.collab.externalHostSessions
          .map(
            (s) => `
            <div class="between subcard">
              <span class="mono">omp host ${esc(s.instanceId)} ${s.pid ? `(PID ${s.pid})` : ""}</span>
              <span class="tag green">${esc(s.access || "active")}</span>
            </div>`
          )
          .join("")
      : `<p class="muted-copy">No standalone external <code>omp collab</code> daemon rooms detected; Studio's built-in encrypted <code>/collab</code> room <code>${esc(env.collab.roomId)}</code> is active and ready.</p>`;

  return `
    <section class="sheet">
      <div class="between">
        <div>
          <div class="eyebrow">AI-DLC 1.0.54 &amp; 1.0.55 Multiplayer Construction + /collab Relay</div>
          <h2 class="h2">Git Unit Leases, Second-Reviewer Formal Gates &amp; Live Swarm Rooms</h2>
        </div>
        <button type="button" class="btn btn-primary" data-open-collab="unit_pair">
          Open /collab QR &amp; Role Links
        </button>
      </div>

      <div class="grid-2">
        <div class="subcard">
          <div class="eyebrow">Shared Intent Formal Gate &amp; Draft PR Board</div>
          <div class="between">
            <strong>Draft PR ${esc(tg.draftPrNumber || "#184")}</strong>
            <span class="tag ${tg.secondReviewerApprovedBy ? "green" : "amber"}">
              ${tg.secondReviewerApprovedBy ? `Approved by ${esc(tg.secondReviewerApprovedBy)}` : "Awaiting 2nd Reviewer"}
            </span>
          </div>
          <p class="muted-copy">
            Formal gates (<code>${esc(tg.formalGates.join(", ") || "domain-design, delivery-planning")}</code>) require a teammate's approval on shared intents before final merge.
          </p>
          ${
            tg.handoffTarget
              ? `<div class="tag purple mono">Last Hidden-Ref Handoff -> ${esc(tg.handoffTarget)}</div>`
              : ""
          }
          <div class="wrap-row">
            <button type="button" class="btn" id="btn-cosign-gate-units">Co-Sign Formal Gate</button>
            <button type="button" class="btn" data-open-collab="second_reviewer">Invite Second Reviewer (/collab)</button>
          </div>
        </div>

        <div class="subcard">
          <div class="between">
            <span class="eyebrow">Live /collab Room Roster (${esc(env.collab.encryptionCipher)})</span>
            <span class="tag green mono">Room ${esc(env.collab.roomId)}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">${participantsHtml}</div>
          <div style="margin-top:4px">${extOmpHtml}</div>
        </div>
      </div>

      ${
        ui.handoffUnitId
          ? `<div class="subcard" style="border-color:var(--purple)">
              <div class="between">
                <strong>Hidden-Ref Code &amp; Lease Handoff for ${esc(ui.handoffUnitId)} (<code>${esc(snap.config.cliBin)} team handoff --to</code>)</strong>
                <button type="button" class="btn btn-ghost" id="btn-cancel-handoff">Cancel</button>
              </div>
              <div class="wrap-row">
                <input type="text" id="input-handoff-target" class="text-input" style="min-width:260px" value="${esc(ui.handoffTargetEmail)}" />
                <button type="button" class="btn btn-primary" id="btn-confirm-handoff">
                  Execute Hidden-Ref Handoff &amp; Rotate Lease
                </button>
              </div>
            </div>`
          : ""
      }

      <div>
        <h3 class="h3" style="margin-bottom:8px">Units of Work &amp; Dependency Graph (${snap.units.length})</h3>
        <div class="grid-2">
          ${unitCards || `<div class="subcard"><p class="muted-copy">This scope has no multi-unit decomposition on disk.</p></div>`}
        </div>
      </div>

      ${renderPortableTeamQueueSection(snap)}
    </section>
  `;
}

function renderPortableTeamQueueSection(snap: StudioEnvelope["snapshot"]): string {
  const tw = snap.teamWorkspace;
  if (!tw || !tw.foundPortableIntents) {
    return "";
  }
  const byId = new Map(tw.intents.map((i) => [i.id, i]));
  const buckets: Array<{ key: keyof typeof tw.buckets; label: string; tone: string }> = [
    { key: "needs_decision", label: "Needs Decision / Gate", tone: "amber" },
    { key: "ready_for_handoff", label: "Ready for Handoff / Open Units", tone: "blue" },
    { key: "in_flight", label: "In Flight", tone: "green" },
    { key: "completed_archive", label: "Completed Archive", tone: "quiet" },
  ];

  const renderCard = (id: string): string => {
    const c = byId.get(id);
    if (!c) return "";
    const unitPills = c.units
      .map((u) => {
        const who = u.owner || (u.status === "handed_off" ? "HANDED OFF" : "UNCLAIMED");
        const dirtyTag = u.dirtyLocalChanges ? ` · dirty:${u.dirtyFileCount}` : "";
        return `<span class="tag ${u.dirtyLocalChanges ? "amber" : u.owner ? "green" : "blue"} mono">${esc(u.unitId)} · ${esc(who)}${esc(dirtyTag)}</span>`;
      })
      .join(" ");
    const gatePills = c.gates
      .map(
        (g) =>
          `<span class="tag ${g.status === "approved" ? "green" : g.status === "stale" || g.status === "rejected" ? "red" : "amber"}">Gate ${esc(g.gateId)}: ${esc(g.status)}</span>`
      )
      .join(" ");
    return `
      <div class="subcard" style="${c.unresolvedConflictCount > 0 ? "border-color:var(--red)" : c.dirtyCodeWarning ? "border-color:var(--amber)" : ""}">
        <div class="between">
          <strong>${esc(c.title)} <span class="mono muted-copy">(${esc(c.id)})</span></strong>
          <div class="wrap-row">
            <span class="tag blue">${esc(c.phase)} · ${esc(c.stage)}</span>
            <span class="tag ${c.ownershipMode === "per_unit" ? "purple" : "quiet"}">${esc(c.ownershipMode === "per_unit" ? "Per-Unit" : c.owner || "Unassigned")}</span>
            ${c.dirtyCodeWarning ? `<span class="tag amber">Uncommitted Local Code</span>` : ""}
            ${c.unresolvedConflictCount > 0 ? `<span class="tag red">${c.unresolvedConflictCount} Conflict</span>` : ""}
            ${c.stale ? `<span class="tag amber">Stale</span>` : ""}
          </div>
        </div>
        <div class="muted-copy mono">epoch ${c.epoch}${c.repos.length > 0 ? ` · repos: ${esc(c.repos.join(", "))}` : ""}${c.openQuestionCount > 0 ? ` · ${c.openQuestionCount} open Qs` : ""}</div>
        ${gatePills ? `<div class="wrap-row">${gatePills}</div>` : ""}
        ${unitPills ? `<div class="wrap-row">${unitPills}</div>` : ""}
        ${c.conflictBranches.length > 0 ? `<div class="tag red mono">Conflict side-branch: ${esc(c.conflictBranches.join(", "))}</div>` : ""}
        <div class="wrap-row">
          <code class="muted-copy">${esc(snap.config.cliBin)} team take ${esc(c.id)}</code>
          ${c.draftPr ? `<a class="btn btn-ghost" href="${esc(c.draftPr.url)}" target="_blank" rel="noreferrer">Draft PR #${c.draftPr.number}</a>` : ""}
        </div>
      </div>`;
  };

  const bucketHtml = buckets
    .map((b) => {
      const ids = tw.buckets[b.key] || [];
      if (ids.length === 0 && b.key === "completed_archive") return "";
      return `
        <div style="margin-top:10px">
          <div class="between" style="margin-bottom:6px">
            <span class="eyebrow">${esc(b.label)}</span>
            <span class="tag ${b.tone}">${ids.length}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${ids.map(renderCard).join("") || `<p class="muted-copy">Nothing waiting in this bucket.</p>`}
          </div>
        </div>`;
    })
    .join("");

  const localHtml =
    tw.localDraftIds.length > 0
      ? `<div style="margin-top:10px">
          <div class="between" style="margin-bottom:6px">
            <span class="eyebrow">Local Scratch Drafts (--local)</span>
            <span class="tag quiet">${tw.localDraftIds.length}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px">${tw.localDraftIds.map(renderCard).join("")}</div>
        </div>`
      : "";

  return `
    <div style="margin-top:14px;border-top:1px solid var(--hair);padding-top:14px">
      <div class="between">
        <div>
          <div class="eyebrow">Portable Team Workspace (aidlcx-team-sync)</div>
          <h3 class="h3">Squad Action Queue (${tw.activeIntentCount} active · ${tw.localDraftIds.length} local)</h3>
        </div>
      </div>
      ${bucketHtml}
      ${localHtml}
    </div>
  `;
}

function renderRunControlView(env: StudioEnvelope): string {
  const snap = env.snapshot;
  const visibleStages = snap.stages.filter((s) => ui.showSkipped || s.plan === "EXECUTE");
  const curStage =
    snap.stages.find((s) => s.slug === ui.selectedStageSlug) ||
    snap.stages.find((s) => s.slug === snap.currentStatus.currentStage) ||
    visibleStages[0];

  if (curStage && !ui.selectedStageSlug) {
    ui.selectedStageSlug = curStage.slug;
  }

  const railRows = snap.phases
    .map((p) => {
      const pStages = visibleStages.filter((s) => s.phase === p.id);
      if (pStages.length === 0) return "";
      const rows = pStages
        .map((st) => {
          const isSel = curStage?.slug === st.slug;
          const tone = stageTone(st.state);
          return `
            <button
              type="button"
              class="stage-row ${isSel ? "selected" : ""} ${st.plan === "SKIP" ? "skipped-row" : ""}"
              data-select-stage="${esc(st.slug)}"
            >
              <div class="row" style="min-width:0">
                <span class="mono" style="font-weight:700;color:var(--${tone || "secondary"})">[${esc(st.marker)}]</span>
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(st.number)} ${esc(st.title)}</span>
              </div>
              <div class="row">
                ${st.sensors.length > 0 ? `<span class="tag ${st.sensors.every((x) => x.status === "passed") ? "green" : "amber"} mono">${st.sensors.length}S</span>` : ""}
                ${st.validity ? `<span class="tag amber mono">${esc(st.validity)}</span>` : ""}
              </div>
            </button>
          `;
        })
        .join("");
      return `
        <div style="margin-bottom:8px">
          <div class="between" style="padding:4px 6px">
            <span class="eyebrow">${esc(p.label)}</span>
            <span class="mono" style="font-size:11px;color:var(--secondary)">${esc(p.status)}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:2px">${rows}</div>
        </div>
      `;
    })
    .join("");

  const artifacts = curStage?.artifacts ?? [];
  const activeArt =
    artifacts.find((a) => a.absPath === ui.selectedArtifactPath) || artifacts[0] || null;
  if (activeArt && !ui.artifactContentCache.has(activeArt.absPath)) {
    void loadArtifactContent(activeArt.absPath);
  }

  const artTabs = artifacts
    .map(
      (a) => `
      <button
        type="button"
        class="btn ${activeArt?.absPath === a.absPath ? "btn-primary" : ""}"
        data-open-artifact="${esc(a.absPath)}"
      >
        ${esc(a.name)}
      </button>`
    )
    .join("");

  const codeKbButtons = snap.codeKbRepos
    .flatMap((r) =>
      r.files.map(
        (f) => `
        <button
          type="button"
          class="btn ${ui.selectedArtifactPath === f.absPath ? "btn-primary" : ""}"
          data-open-artifact="${esc(f.absPath)}"
        >
          ${esc(r.repo)}/${esc(f.name)}
        </button>`
      )
    )
    .join("");

  const standaloneBtns = [...env.catalog.standaloneCommands, ...env.catalog.utilityCommands]
    .map(
      (cmd) => `
      <button type="button" class="btn" data-standalone="${esc(cmd.suffix)}" title="${esc(cmd.detail)}">
        ${esc(snap.config.commandPrefix)}${esc(cmd.suffix)}
      </button>`
    )
    .join("");

  const auditRows = snap.auditEvents
    .slice()
    .reverse()
    .slice(0, 18)
    .map(
      (ev) => `
      <div class="between" style="padding:5px 0;border-bottom:1px solid var(--hair);font-size:12px">
        <div class="row">
          <span class="tag mono">${esc(ev.event)}</span>
          <span>${esc(ev.detail || "")}</span>
        </div>
        <span class="mono" style="color:var(--secondary);font-size:11px">${esc(ev.timestamp)}</span>
      </div>`
    )
    .join("");

  const shownPath = ui.selectedArtifactPath || activeArt?.absPath || "";
  const shownContent = shownPath ? ui.artifactContentCache.get(shownPath) || "Loading..." : "";

  return `
    <div class="grid-run-control">
      <aside class="sheet">
        <div class="between">
          <span class="h3">32-Stage Registry</span>
          <label class="row" style="font-size:12px;cursor:pointer">
            <input type="checkbox" id="chk-show-skipped" ${ui.showSkipped ? "checked" : ""} />
            <span>Show SKIP</span>
          </label>
        </div>
        <div>${railRows}</div>
        <div class="subcard">
          <div class="eyebrow">Workspace Discovery (.tern-aidlc.json)</div>
          <div class="mono" style="font-size:11px;color:var(--secondary)">
            rootDir: ${esc(snap.config.rootDir)}<br/>
            prefix: ${esc(snap.config.commandPrefix)}<br/>
            turnOwner: ${esc(snap.turnOwner)}
          </div>
        </div>
      </aside>

      <div style="display:flex;flex-direction:column;gap:14px;min-width:0">
        ${
          curStage
            ? `<section class="sheet">
                <div class="between">
                  <div>
                    <div class="eyebrow">${esc(curStage.phase.toUpperCase())} · STAGE ${esc(curStage.number)} · ${esc(curStage.agent)}</div>
                    <h2 class="h2">[${esc(curStage.marker)}] ${esc(curStage.title)} (<code>${esc(curStage.slug)}</code>)</h2>
                  </div>
                  <div class="wrap-row">
                    <button type="button" class="btn" data-jump-stage="${esc(curStage.slug)}">
                      Jump (${esc(snap.config.commandPrefix)} --stage ${esc(curStage.slug)})
                    </button>
                    ${
                      shownPath
                        ? `<button type="button" class="pin-btn" data-pin="${esc(
                            JSON.stringify({
                              id: `pin-file-${curStage.slug}`,
                              kind: "spec",
                              path: shownPath.split(`/${snap.config.rootDir}/`).pop() || curStage.slug,
                              caption: `${curStage.title} Artifact`,
                              excerpt: shownContent.slice(0, 110),
                            } satisfies QuotedArtifactPin)
                          )}">Pin File to Steer</button>`
                        : ""
                    }
                  </div>
                </div>
                ${
                  curStage.sensors.length > 0
                    ? `<div class="wrap-row">${curStage.sensors
                        .map(
                          (s) =>
                            `<span class="tag ${s.status === "passed" ? "green" : "red"} mono">${esc(s.name)} (${s.blocking ? "blocking" : "advisory"}): ${esc(s.status)}</span>`
                        )
                        .join("")}</div>`
                    : ""
                }
                <div class="wrap-row">${artTabs || `<span class="muted-copy">No stage files written yet.</span>`}</div>
                ${
                  codeKbButtons
                    ? `<div><div class="eyebrow" style="margin-bottom:6px">Space CodeKB Architecture Maps</div><div class="wrap-row">${codeKbButtons}</div></div>`
                    : ""
                }
                ${shownPath ? `<pre class="code-box">${esc(shownContent)}</pre>` : ""}
              </section>`
            : ""
        }

        <section class="sheet">
          <div class="between">
            <div>
              <div class="eyebrow">Beyond the Six Scopes</div>
              <h3 class="h3">9 Stand-Alone Stages &amp; 5 Utility Commands</h3>
            </div>
          </div>
          <div class="wrap-row">${standaloneBtns}</div>
        </section>

        <section class="sheet">
          <div class="between">
            <div>
              <div class="eyebrow">Append-Only Audit Record &amp; 19 Hook Stamps</div>
              <h3 class="h3">audit/${esc(snap.cloneId || "workstation-a")}.md (${snap.auditEvents.length} events)</h3>
            </div>
            <div class="wrap-row">
              ${snap.hooksHealth.map((h) => `<span class="tag green mono">${esc(h.name)}</span>`).join("")}
            </div>
          </div>
          <div>${auditRows}</div>
        </section>

        <section class="sheet">
          <div class="between">
            <div>
              <div class="eyebrow">Agent Loop PTY &amp; Dispatched HUMAN_TURN Stream</div>
              <h3 class="h3">Live Agent Console (${esc(env.transport.mode)})</h3>
            </div>
            <button type="button" class="btn" id="btn-toggle-pty">
              ${ui.showPtyDrawer ? "Hide Console" : "Expand Console"}
            </button>
          </div>
          ${
            ui.showPtyDrawer
              ? `<pre class="code-box">${esc(
                  [
                    ...env.transport.pty.lines,
                    ...env.transport.pty.recentTurns.map(
                      (t) => `[${t.timestamp}] (${t.mode}) ${t.actor} -> ${t.compiledHumanTurn}`
                    ),
                  ].join("\n") || "No live PTY lines yet. Switch mode to Live Agent PTY or dispatch a turn."
                )}</pre>`
              : ""
          }
        </section>
      </div>
    </div>
  `;
}

function renderCollabModal(env: StudioEnvelope): string {
  if (!ui.showCollabModal) return "";
  const c = env.collab;
  const allLinks = [c.observerLink, ...c.approverLinks];
  const focused = allLinks.find((l) => l.role === ui.focusedCollabRole) || c.observerLink;

  const roleTabs = allLinks
    .map(
      (l) => `
      <button
        type="button"
        class="btn ${l.role === focused.role ? "btn-primary" : ""}"
        data-focus-collab-role="${esc(l.role)}"
      >
        ${esc(l.roleLabel)}
      </button>`
    )
    .join("");

  return `
    <div class="modal-backdrop" id="collab-modal-backdrop">
      <div class="modal-card">
        <div class="between">
          <div>
            <div class="eyebrow">Zero-Knowledge Encrypted Relay · ${esc(c.encryptionCipher)}</div>
            <h2 class="h2">Live /collab Stakeholder Sign-Off &amp; Executive QR Observer</h2>
          </div>
          <div class="row">
            <button type="button" class="btn" id="btn-rotate-collab">Rotate Room Keys</button>
            <button type="button" class="btn" id="btn-close-collab">Close</button>
          </div>
        </div>

        <div class="wrap-row">${roleTabs}</div>

        <div class="grid-2 subcard">
          <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px">
            <div class="qr-frame">${focused.qrSvg}</div>
            <span class="tag ${focused.canWrite ? "blue" : "green"} mono">
              ${focused.canWrite ? "WRITE-ENABLED APPROVER LINK" : "READ-ONLY OBSERVER (--view)"}
            </span>
          </div>
          <div style="display:flex;flex-direction:column;gap:10px">
            <h3 class="h3">${esc(focused.roleLabel)}</h3>
            <p class="muted-copy">${esc(focused.description)}</p>
            <input type="text" readonly class="text-input mono" value="${esc(focused.url)}" id="collab-share-url" />
            <div class="wrap-row">
              <a href="${esc(focused.url)}" target="_blank" rel="noopener" class="btn btn-primary" style="text-decoration:none">
                Open Guest View in New Tab
              </a>
              <button type="button" class="btn" data-copy-url="${esc(focused.url)}">
                Copy /collab Link
              </button>
            </div>
            <div class="muted-copy" style="font-size:11.5px">
              Tip for Senior Leadership Demos: project the <strong>Executive Observer (--view)</strong> QR code so leaders watch live on their phones with zero risk of mutating the run, then open the <strong>Product Approver</strong> or <strong>Second Reviewer</strong> link on a second device to sign off live.
            </div>
          </div>
        </div>

        <div class="between">
          <span class="eyebrow">Native Agent HTML &lt;form&gt; &amp; Mobile Swipe-Deck Payload ({ t: "ui-request" })</span>
          <button type="button" class="btn btn-ghost" id="btn-toggle-html-payload">
            ${ui.showHtmlFormPayload ? "Hide Compiled HTML <form>" : "Inspect Compiled HTML <form> & Swipe Cards"}
          </button>
        </div>
        ${
          ui.showHtmlFormPayload
            ? `<div class="grid-2">
                <div>
                  <div class="eyebrow" style="margin-bottom:4px">Semantic HTML &lt;form&gt; (tools/html-form)</div>
                  <pre class="code-box">${esc(c.guestUiPayload.htmlForm)}</pre>
                </div>
                <div>
                  <div class="eyebrow" style="margin-bottom:4px">Mobile Swipe-Deck JSON (${c.guestUiPayload.swipeDeck.cards.length} cards)</div>
                  <pre class="code-box">${esc(JSON.stringify(c.guestUiPayload.swipeDeck, null, 2))}</pre>
                </div>
              </div>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderNewRunModal(env: StudioEnvelope): string {
  if (!ui.showNewRunModal) return "";
  const scopeCards = env.catalog.scopes
    .map(
      (sc) => `
      <button
        type="button"
        class="opt-btn ${!ui.newRunCompose && ui.newRunScope === sc.id ? "selected" : ""}"
        data-pick-new-scope="${esc(sc.id)}"
      >
        <div class="between" style="width:100%">
          <span class="tag ${esc(sc.tone)} mono">${esc(sc.id)}</span>
          <span class="mono" style="font-size:11px;color:var(--secondary)">${sc.humanStops} stop</span>
        </div>
        <strong>${esc(sc.useFor)}</strong>
        <span class="muted-copy" style="font-size:11.5px">${esc(sc.chain)}</span>
      </button>`
    )
    .join("");

  return `
    <div class="modal-backdrop" id="new-run-backdrop">
      <div class="modal-card">
        <div class="between">
          <div>
            <div class="eyebrow">Human Click 1 · Start Governed Run or Custom Compose Plan</div>
            <h2 class="h2">Choose One of the Six AI-DLC 1.0.55 Scopes</h2>
          </div>
          <button type="button" class="btn" id="btn-close-new-run">Close</button>
        </div>
        <div class="grid-3">${scopeCards}</div>
        <label class="row" style="cursor:pointer">
          <input type="checkbox" id="chk-compose-mode" ${ui.newRunCompose ? "checked" : ""} />
          <span>Use <code>${esc(env.snapshot.config.commandPrefix)} compose</code> custom planner instead of a standard scope</span>
        </label>
        <input
          type="text"
          id="input-new-run-prompt"
          class="text-input"
          placeholder="Describe feature, bug fix, PR number, test target, or release version..."
          value="${esc(ui.newRunPrompt)}"
        />
        <div class="between">
          <span class="mono" style="font-size:11.5px;color:var(--secondary)">
            Dispatches HUMAN_TURN: ${esc(env.snapshot.config.commandPrefix)} ${ui.newRunCompose ? 'compose "..."' : `--scope ${ui.newRunScope} ...`}
          </span>
          <button type="button" class="btn btn-primary" id="btn-launch-new-run">Start Run</button>
        </div>
      </div>
    </div>
  `;
}

function renderSteerDock(env: StudioEnvelope): string {
  const p = ui.pinnedArtifact;
  return `
    <div class="steer-dock ${p ? "pinned" : ""}">
      ${
        p
          ? `<div class="between">
              <div class="wrap-row">
                <span class="tag blue mono">Pinned QuotedArtifact · ${esc(p.kind)}</span>
                <strong>${esc(p.caption)}</strong>
                <code style="font-size:11.5px;color:var(--secondary)">${esc(p.path)}${p.startLine ? `#L${p.startLine}` : ""}</code>
              </div>
              <button type="button" class="btn btn-ghost" id="btn-clear-pin" style="min-height:24px;padding:2px 8px">Clear Pin</button>
            </div>`
          : ""
      }
      <form id="form-steer" class="row" style="width:100%">
        <input
          type="text"
          id="input-steer-text"
          class="text-input"
          style="flex:1"
          placeholder="${
            p
              ? `Steer "${p.caption}" in plain words (Click 4 in-place rewrite, zero stage rerun)...`
              : `Human Click 4 · Redirect run in plain words (or click "Pin to Steer" on any card/artifact above)...`
          }"
          value="${esc(ui.steerDraft)}"
        />
        <button type="submit" class="btn btn-primary">Send HUMAN_TURN</button>
      </form>
    </div>
  `;
}

function render() {
  const root = document.getElementById("studio-root");
  if (!root || !latestEnv) return;

  // Preserve active text input cursor if user is actively typing
  const activeEl = document.activeElement as HTMLInputElement | null;
  const activeId = activeEl?.id || null;
  const selStart = activeEl && "selectionStart" in activeEl ? activeEl.selectionStart : null;

  const env = latestEnv;
  const snap = env.snapshot;
  const mode = env.transport.mode;

  const intentOptions = snap.intents
    .map(
      (it) =>
        `<option value="${esc(it.id)}" ${it.id === snap.activeIntentId ? "selected" : ""}>[${esc(it.scope || "run")}] ${esc(it.title || it.id)}</option>`
    )
    .join("");

  root.innerHTML = `
    <div class="studio-shell">
      <header class="topbar">
        <div class="brand-cluster wrap-row">
          <div class="tern-mark" aria-hidden="true"><span></span><span></span></div>
          <span class="wordmark">AI-DLC Studio</span>
          <span class="tag mono">1.0.55</span>
          <select id="select-intent" class="select-pill" aria-label="Select Active Intent">
            ${intentOptions}
          </select>
        </div>

        <nav class="segmented" aria-label="Studio Views">
          <button type="button" class="seg-btn ${ui.tab === "executive" ? "active" : ""}" data-tab="executive">
            Executive &amp; Artifacts
          </button>
          <button type="button" class="seg-btn ${ui.tab === "units" ? "active" : ""}" data-tab="units">
            Units &amp; /collab (${snap.units.length})
          </button>
          <button type="button" class="seg-btn ${ui.tab === "control" ? "active" : ""}" data-tab="control">
            1:1 Run Control (${snap.stages.filter((s) => s.plan === "EXECUTE").length})
          </button>
        </nav>

        <div class="wrap-row">
          <select id="select-mode" class="select-pill" aria-label="Execution Loop Transport">
            <option value="guided-replay" ${mode === "guided-replay" ? "selected" : ""}>Loop: Guided Replay (Instant Pitch)</option>
            <option value="live-pty" ${mode === "live-pty" ? "selected" : ""}>Loop: Live Agent PTY + Hooks</option>
            <option value="attached-pane" ${mode === "attached-pane" ? "selected" : ""}>Loop: Attached Tern / tmux Pane</option>
          </select>
          ${
            mode === "guided-replay"
              ? `<button type="button" class="btn" id="btn-reset-sandbox" title="Restore clean multi-scope demo state">Reset Demo</button>`
              : ""
          }
          <button type="button" class="btn" data-open-collab="observer">
            <span class="pulse-dot"></span>
            <span>/collab (${env.collab.participants.length})</span>
          </button>
          <button type="button" class="btn btn-ghost" id="btn-theme-toggle" aria-label="Toggle Light/Dark Theme">
            ${ui.theme === "light" ? "Dark" : "Light"}
          </button>
        </div>
      </header>

      ${
        ui.toast
          ? `<div class="toast-banner">
              <span>${esc(ui.toast)}</span>
              <button type="button" class="btn btn-ghost" id="btn-dismiss-toast" style="min-height:24px;padding:2px 8px">Dismiss</button>
            </div>`
          : ""
      }

      <main style="display:flex;flex-direction:column;gap:14px">
        ${
          ui.tab === "executive"
            ? renderExecutiveView(env)
            : ui.tab === "units"
              ? renderUnitsAndCollabView(env)
              : renderRunControlView(env)
        }
      </main>

      ${renderSteerDock(env)}
    </div>

    ${renderCollabModal(env)}
    ${renderNewRunModal(env)}
  `;

  bindEvents();

  if (activeId) {
    const restored = document.getElementById(activeId) as HTMLInputElement | null;
    if (restored) {
      restored.focus();
      if (selStart !== null && "setSelectionRange" in restored) {
        try {
          restored.setSelectionRange(selStart, selStart);
        } catch {
          // Ignore non-text inputs
        }
      }
    }
  }
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((el) => {
    el.onclick = () => {
      ui.tab = el.dataset.tab as typeof ui.tab;
      render();
    };
  });

  const selIntent = document.getElementById("select-intent") as HTMLSelectElement | null;
  if (selIntent) {
    selIntent.onchange = async () => {
      const data = await apiPost("/api/studio/select-intent", { intentId: selIntent.value });
      if (data.snapshot) {
        latestEnv = data;
        ui.selectedStageSlug = "";
        ui.selectedArtifactPath = "";
        render();
      }
    };
  }

  document.querySelectorAll<HTMLElement>("[data-select-intent]").forEach((el) => {
    el.onclick = async () => {
      const data = await apiPost("/api/studio/select-intent", { intentId: el.dataset.selectIntent });
      if (data.snapshot) {
        latestEnv = data;
        ui.selectedStageSlug = "";
        ui.selectedArtifactPath = "";
        render();
      }
    };
  });

  const selMode = document.getElementById("select-mode") as HTMLSelectElement | null;
  if (selMode) {
    selMode.onchange = async () => {
      const data = await apiPost("/api/studio/mode", { mode: selMode.value });
      if (data.snapshot) {
        latestEnv = data;
        setToast(`Switched execution transport to ${selMode.value}`);
      }
    };
  }

  const btnReset = document.getElementById("btn-reset-sandbox");
  if (btnReset) {
    btnReset.onclick = async () => {
      ui.artifactContentCache.clear();
      ui.simState.lastSimAction = "";
      ui.simState.deployArmed = false;
      const data = await apiPost("/api/studio/reset-sandbox", {});
      if (data.snapshot) {
        latestEnv = data;
        setToast("Demo sandbox reset to clean initial AI-DLC 1.0.55 multi-scope state.");
      }
    };
  }

  const btnTheme = document.getElementById("btn-theme-toggle");
  if (btnTheme) {
    btnTheme.onclick = () => {
      ui.theme = ui.theme === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", ui.theme);
      render();
    };
  }

  const btnDismissToast = document.getElementById("btn-dismiss-toast");
  if (btnDismissToast) {
    btnDismissToast.onclick = () => {
      ui.toast = "";
      render();
    };
  }

  //Lossless [Answer]: patching on question option buttons
  document.querySelectorAll<HTMLElement>("[data-patch-file]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "patch_answer",
        questionFilePath: el.dataset.patchFile,
        questionId: el.dataset.patchQid,
        optionKey: el.dataset.patchKey,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  const btnDone = document.getElementById("btn-submit-done");
  if (btnDone) {
    btnDone.onclick = async () => {
      const res = await apiPost("/api/studio/turn", { kind: "submit_done" });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  }

  // Gate & Ask settlement buttons
  document.querySelectorAll<HTMLElement>("[data-gate-reply]").forEach((el) => {
    el.onclick = async () => {
      const dKind = el.dataset.directiveKind === "present-gate" ? "settle_gate" : "answer_ask";
      const res = await apiPost("/api/studio/turn", {
        kind: dKind,
        replyText: el.dataset.gateReply,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  for (const id of ["btn-cosign-gate", "btn-cosign-gate-units"]) {
    const el = document.getElementById(id);
    if (el) {
      el.onclick = async () => {
        const res = await apiPost("/api/studio/turn", {
          kind: "co_sign_formal_gate",
          actorName: "Principal Architect (2nd Reviewer)",
        });
        if (res.snapshot) latestEnv = res;
        if (res.receipt?.detail) setToast(res.receipt.detail);
      };
    }
  }

  const btnResume = document.getElementById("btn-resume-run");
  if (btnResume) {
    btnResume.onclick = async () => {
      const res = await apiPost("/api/studio/turn", { kind: "resume_run" });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  }

  // Pin to Steer (Devin-style QuotedArtifact)
  document.querySelectorAll<HTMLElement>("[data-pin]").forEach((el) => {
    el.onclick = () => {
      try {
        ui.pinnedArtifact = JSON.parse(el.dataset.pin || "null");
        render();
        (document.getElementById("input-steer-text") as HTMLInputElement | null)?.focus();
      } catch {
        // Ignore
      }
    };
  });

  const btnClearPin = document.getElementById("btn-clear-pin");
  if (btnClearPin) {
    btnClearPin.onclick = () => {
      ui.pinnedArtifact = null;
      render();
    };
  }

  const steerInput = document.getElementById("input-steer-text") as HTMLInputElement | null;
  if (steerInput) {
    steerInput.oninput = () => {
      ui.steerDraft = steerInput.value;
    };
  }

  const formSteer = document.getElementById("form-steer") as HTMLFormElement | null;
  if (formSteer) {
    formSteer.onsubmit = async (ev) => {
      ev.preventDefault();
      const text = ui.steerDraft.trim();
      if (!text) return;
      const pin = ui.pinnedArtifact;
      ui.steerDraft = "";
      ui.pinnedArtifact = null;
      const res = await apiPost("/api/studio/turn", {
        kind: pin ? "pin_steer" : "redirect_text",
        pin: pin || undefined,
        replyText: text,
      });
      ui.artifactContentCache.clear();
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  }

  // Interactive Acceptance Probes inside Dynamic Artifact
  document.querySelectorAll<HTMLElement>("[data-sim-probe]").forEach((el) => {
    el.onclick = () => {
      if (el.dataset.simProbe === "504-recovery") {
        ui.simState.lastSimAction =
          "[TC-001 PASS] POST /v1/checkout (Idempotency-Key: idem_9f2a) -> Attempt 1: HTTP 504 -> Full-jitter backoff 142ms -> Attempt 2: HTTP 200 OK (order_8841, 1 charge).";
      } else {
        ui.simState.lastSimAction =
          "[TC-002 PASS] Duplicate POST /v1/checkout (Idempotency-Key: idem_9f2a) -> U1 Guard hit cached ledger receipt order_8841 in 1.8ms (0 upstream calls).";
      }
      render();
    };
  });

  // Spawn Fix from TF-n finding
  document.querySelectorAll<HTMLElement>("[data-spawn-fix]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "spawn_fix_from_finding",
        findingId: el.dataset.spawnFix,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  // Deploy --yes switchboard
  const armChk = document.getElementById("arm-deploy-yes") as HTMLInputElement | null;
  if (armChk) {
    armChk.onchange = () => {
      ui.simState.deployArmed = armChk.checked;
      render();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-confirm-deploy]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "confirm_deploy_step",
        deployStep: el.dataset.confirmDeploy,
      });
      ui.simState.deployArmed = false;
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  // Units & Team Construction leases / handoffs
  document.querySelectorAll<HTMLElement>("[data-claim-unit]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "claim_unit_lease",
        unitId: el.dataset.claimUnit,
        ownerName: "host-engineer@workspace",
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  document.querySelectorAll<HTMLElement>("[data-prep-handoff]").forEach((el) => {
    el.onclick = () => {
      ui.handoffUnitId = el.dataset.prepHandoff || "U1";
      render();
    };
  });

  const btnCancelHandoff = document.getElementById("btn-cancel-handoff");
  if (btnCancelHandoff) {
    btnCancelHandoff.onclick = () => {
      ui.handoffUnitId = "";
      render();
    };
  }

  const inputHandoff = document.getElementById("input-handoff-target") as HTMLInputElement | null;
  if (inputHandoff) {
    inputHandoff.oninput = () => {
      ui.handoffTargetEmail = inputHandoff.value;
    };
  }

  const btnConfirmHandoff = document.getElementById("btn-confirm-handoff");
  if (btnConfirmHandoff) {
    btnConfirmHandoff.onclick = async () => {
      const uid = ui.handoffUnitId;
      ui.handoffUnitId = "";
      const res = await apiPost("/api/studio/turn", {
        kind: "handoff_unit",
        unitId: uid,
        handoffTarget: ui.handoffTargetEmail,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  }

  // 1:1 Run Control stage selection, artifact loading, jump, standalone commands
  const chkSkip = document.getElementById("chk-show-skipped") as HTMLInputElement | null;
  if (chkSkip) {
    chkSkip.onchange = () => {
      ui.showSkipped = chkSkip.checked;
      render();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-select-stage]").forEach((el) => {
    el.onclick = () => {
      ui.selectedStageSlug = el.dataset.selectStage || "";
      ui.selectedArtifactPath = "";
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-open-artifact]").forEach((el) => {
    el.onclick = () => {
      if (el.dataset.openArtifact) void loadArtifactContent(el.dataset.openArtifact);
    };
  });

  document.querySelectorAll<HTMLElement>("[data-jump-stage]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "jump_stage",
        stageSlug: el.dataset.jumpStage,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  document.querySelectorAll<HTMLElement>("[data-standalone]").forEach((el) => {
    el.onclick = async () => {
      const res = await apiPost("/api/studio/turn", {
        kind: "standalone_cmd",
        commandSuffix: el.dataset.standalone,
      });
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  });

  const btnPty = document.getElementById("btn-toggle-pty");
  if (btnPty) {
    btnPty.onclick = () => {
      ui.showPtyDrawer = !ui.showPtyDrawer;
      render();
    };
  }

  // /collab Modal controls
  document.querySelectorAll<HTMLElement>("[data-open-collab]").forEach((el) => {
    el.onclick = () => {
      ui.focusedCollabRole = (el.dataset.openCollab as CollabRole) || "observer";
      ui.showCollabModal = true;
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-focus-collab-role]").forEach((el) => {
    el.onclick = () => {
      ui.focusedCollabRole = el.dataset.focusCollabRole as CollabRole;
      render();
    };
  });

  const btnCloseCollab = document.getElementById("btn-close-collab");
  if (btnCloseCollab) {
    btnCloseCollab.onclick = () => {
      ui.showCollabModal = false;
      render();
    };
  }

  const btnRotateCollab = document.getElementById("btn-rotate-collab");
  if (btnRotateCollab) {
    btnRotateCollab.onclick = async () => {
      const res = await apiPost("/api/collab/rotate", {});
      if (res.collab && latestEnv) {
        latestEnv.collab = res.collab;
        setToast("Rotated /collab room ID, AES-GCM fragment key, and capability tokens.");
      }
    };
  }

  const btnTogglePayload = document.getElementById("btn-toggle-html-payload");
  if (btnTogglePayload) {
    btnTogglePayload.onclick = () => {
      ui.showHtmlFormPayload = !ui.showHtmlFormPayload;
      render();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-copy-url]").forEach((el) => {
    el.onclick = async () => {
      const url = el.dataset.copyUrl || "";
      try {
        await navigator.clipboard.writeText(url);
        setToast("Copied encrypted /collab link to clipboard.");
      } catch {
        setToast(`Share link: ${url}`);
      }
    };
  });

  // New Run Modal
  const btnOpenNewRun = document.getElementById("btn-open-new-run");
  if (btnOpenNewRun) {
    btnOpenNewRun.onclick = () => {
      ui.showNewRunModal = true;
      render();
    };
  }
  const btnCloseNewRun = document.getElementById("btn-close-new-run");
  if (btnCloseNewRun) {
    btnCloseNewRun.onclick = () => {
      ui.showNewRunModal = false;
      render();
    };
  }
  document.querySelectorAll<HTMLElement>("[data-pick-new-scope]").forEach((el) => {
    el.onclick = () => {
      ui.newRunScope = el.dataset.pickNewScope || "build";
      ui.newRunCompose = false;
      render();
    };
  });
  const chkCompose = document.getElementById("chk-compose-mode") as HTMLInputElement | null;
  if (chkCompose) {
    chkCompose.onchange = () => {
      ui.newRunCompose = chkCompose.checked;
      render();
    };
  }
  const inputNewRun = document.getElementById("input-new-run-prompt") as HTMLInputElement | null;
  if (inputNewRun) {
    inputNewRun.oninput = () => {
      ui.newRunPrompt = inputNewRun.value;
    };
  }
  const btnLaunchNew = document.getElementById("btn-launch-new-run");
  if (btnLaunchNew) {
    btnLaunchNew.onclick = async () => {
      ui.showNewRunModal = false;
      const res = await apiPost("/api/studio/turn", {
        kind: "start_run",
        scope: ui.newRunScope,
        composeMode: ui.newRunCompose,
        requestText: ui.newRunPrompt || `Implement governed ${ui.newRunScope} workflow`,
      });
      ui.newRunPrompt = "";
      if (res.snapshot) latestEnv = res;
      if (res.receipt?.detail) setToast(res.receipt.detail);
    };
  }
}

async function boot() {
  const res = await fetch("/api/studio/state");
  latestEnv = (await res.json()) as StudioEnvelope;
  render();

  const es = new EventSource("/api/studio/stream");
  es.addEventListener("state", (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as StudioEnvelope;
      latestEnv = next;
      ui.artifactContentCache.clear();
      render();
    } catch {
      // Ignore malformed frame
    }
  });
}

void boot();
