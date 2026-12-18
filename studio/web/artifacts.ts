import type { QuotedArtifactPin, StudioSnapshot } from "../lib/aidlc_reader";

export interface ArtifactActionHandlers {
  onPatchAnswer: (filePath: string, questionId: string, optionKey: string, customText?: string) => void;
  onSubmitDone: () => void;
  onSettleGate: (reply: string) => void;
  onCoSignFormalGate: () => void;
  onPinArtifact: (pin: QuotedArtifactPin) => void;
  onSpawnFixFromFinding: (findingId: string) => void;
  onConfirmDeployStep: (step: string) => void;
  onOpenCollabModal: () => void;
}

function esc(s: string | null | undefined): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pinAttr(pin: QuotedArtifactPin): string {
  return esc(JSON.stringify(pin));
}

function computeBackoffSimulation(selectedKey: string) {
  if (selectedKey === "C") {
    return {
      strategyLabel: "C · Fixed Deterministic Intervals (250ms, 500ms, 1000ms)",
      collisionPct: 96,
      p99RecoveryMs: 1840,
      duplicateChargeRisk: "0% (Protected by U1 Idempotency Guard)",
      tone: "red",
      bars: [
        { attempt: "Attempt 1 (+250ms)", spreadPct: 14, collisionNote: "48/50 concurrent clients collide in 4ms window" },
        { attempt: "Attempt 2 (+500ms)", spreadPct: 18, collisionNote: "Secondary burst saturates upstream pool" },
        { attempt: "Attempt 3 (+1000ms)", spreadPct: 22, collisionNote: "High tail latency under gateway 504" },
      ],
    };
  }
  if (selectedKey === "B") {
    return {
      strategyLabel: "B · Equal Jitter (cap/2 + uniform 0..cap/2)",
      collisionPct: 38,
      p99RecoveryMs: 920,
      duplicateChargeRisk: "0% (Protected by U1 Idempotency Guard)",
      tone: "amber",
      bars: [
        { attempt: "Attempt 1 (125..250ms)", spreadPct: 52, collisionNote: "Guaranteed floor wait; upper half dispersed" },
        { attempt: "Attempt 2 (250..500ms)", spreadPct: 68, collisionNote: "Moderate upstream smoothing" },
        { attempt: "Attempt 3 (500..1000ms)", spreadPct: 79, collisionNote: "99.1% recovery within 920ms budget" },
      ],
    };
  }
  return {
    strategyLabel: "A · Full Jitter (uniform 0..min(cap, base * 2^attempt))",
    collisionPct: 11,
    p99RecoveryMs: 610,
    duplicateChargeRisk: "0% (Protected by U1 Idempotency Guard)",
    tone: "green",
    bars: [
      { attempt: "Attempt 1 (0..250ms)", spreadPct: 92, collisionNote: "Wide uniform spread breaks 504 retry storms" },
      { attempt: "Attempt 2 (0..500ms)", spreadPct: 96, collisionNote: "Minimal upstream pool contention" },
      { attempt: "Attempt 3 (0..1000ms)", spreadPct: 99, collisionNote: "Fastest p99 recovery (610ms)" },
    ],
  };
}

export function renderDynamicStageArtifactHtml(
  snap: StudioSnapshot,
  previewSimState: { lastSimAction: string; deployArmed: boolean }
): string {
  const scope = snap.scope || "build";

  // 1. TEST SCOPE -> Interactive TF-n Finding Triage Deck
  if (scope === "test" || snap.testFindings.length > 0) {
    const cards = snap.testFindings
      .map((tf) => {
        const tone = tf.severity === "high" ? "red" : tf.severity === "medium" ? "amber" : "teal";
        const pin: QuotedArtifactPin = {
          id: `pin-${tf.id}`,
          kind: "finding",
          path: "construction/test-evidence/test-findings.json",
          caption: `${tf.id} · ${tf.title}`,
          excerpt: tf.evidence,
        };
        return `
          <div class="subcard">
            <div class="between">
              <div class="row">
                <span class="tag ${tone} mono">${esc(tf.id)} · ${esc(tf.severity.toUpperCase())}</span>
                <span class="mono" style="font-size:11.5px;color:var(--secondary)">${esc(tf.endpointOrModule)}</span>
              </div>
              <button type="button" class="pin-btn" data-pin="${pinAttr(pin)}">Pin to Steer</button>
            </div>
            <h4 class="h3">${esc(tf.title)}</h4>
            <p class="muted-copy"><strong>Observed Evidence:</strong> ${esc(tf.evidence)}</p>
            <p class="muted-copy"><strong>Recommended Repair:</strong> ${esc(tf.suggestedFix)}</p>
            <div class="row" style="margin-top:4px">
              <button type="button" class="btn btn-primary" data-spawn-fix="${esc(tf.id)}">
                Launch Pinned-Regression fix Scope (${esc(tf.id)})
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <section class="sheet">
        <div class="between">
          <div>
            <div class="eyebrow">Dynamic UI Artifact · Test Evidence (3.4)</div>
            <h3 class="h2">Classified TF-n Finding Triage Deck</h3>
          </div>
          <span class="tag teal">${snap.testFindings.length} Classified Leads</span>
        </div>
        <p class="muted-copy">
          Each finding card captures reproducible evidence from Stage 3.3 and feeds directly into a governed <code>fix</code> run with a pinned failing baseline (1.0.53).
        </p>
        <div class="grid-2">${cards}</div>
      </section>
    `;
  }

  // 2. FIX SCOPE -> 1.0.53 Pinned Failing Regression Before/After Visual Artifact
  if (scope === "fix") {
    const rb = snap.repairBaseline;
    const isPassing = rb?.pinnedFailureStatus === "passing_after_edit" || snap.currentStatus.status === "Completed";
    const pin: QuotedArtifactPin = {
      id: "pin-repair-baseline",
      kind: "spec",
      path: "inception/repair-brief/repair-baseline.json",
      startLine: 1,
      endLine: 5,
      caption: `Repair Baseline · ${rb?.testName || "TS-1"}`,
      excerpt: rb?.failureExcerpt || "Pinned regression scenario TS-1",
    };

    return `
      <section class="sheet">
        <div class="between">
          <div>
            <div class="eyebrow">Dynamic UI Artifact · Fix Scope (1.0.53 Regression Pin)</div>
            <h3 class="h2">Pinned Failing Regression &amp; Targeted Repair Verification</h3>
          </div>
          <div class="row">
            <span class="tag ${isPassing ? "green" : "orange"}">
              ${isPassing ? "TS-1 Verified Passing After Edit" : "TS-1 Pinned Failing Before Edit"}
            </span>
            <button type="button" class="pin-btn" data-pin="${pinAttr(pin)}">Pin to Steer</button>
          </div>
        </div>
        <div class="grid-2">
          <div class="subcard">
            <div class="eyebrow">Step 1 · Pre-Edit Pinned Regression Receipt</div>
            <div class="between">
              <strong class="mono">${esc(rb?.testName || "TS-1")}</strong>
              <span class="tag ${isPassing ? "green" : "red"}">${isPassing ? "FIXED & GREEN" : "PINNED RED BASELINE"}</span>
            </div>
            <code class="code-box">${esc(rb?.command || "bun test tests/gateway_retry_timeout.test.ts")}\n\n${esc(rb?.failureExcerpt || "Scenario TS-1 failed_as_expected prior to edit")}</code>
          </div>
          <div class="subcard">
            <div class="eyebrow">Step 2 · Minimal Scoped Code Diff (${esc(rb?.targetFile || "src/gateway/retry_headers.ts")})</div>
            <pre class="code-box">- const nextHeaders = pickHeaders(req.headers, ["content-type"]);
+ const nextHeaders = pickHeaders(req.headers, [
+   "content-type",
+   "idempotency-key",
+   "x-retry-attempt",
+ ]);</pre>
            <p class="muted-copy">Zero unrelated files touched. Settling <strong>Approve Plan</strong> runs Construction verification and flips TS-1 green.</p>
          </div>
        </div>
      </section>
    `;
  }

  // 3. REVIEW SCOPE -> Multi-Lens PR Seam & Blast-Radius Canvas
  if (scope === "review") {
    const pin: QuotedArtifactPin = {
      id: "pin-pr-review",
      kind: "spec",
      path: "construction/pr-report/pr-review-report.md",
      startLine: 1,
      endLine: 14,
      caption: "PR #142 Multi-Lens Review Report",
      excerpt: "Add retry.outcome tag to checkout_retry_exhausted_total counter",
    };

    return `
      <section class="sheet">
        <div class="between">
          <div>
            <div class="eyebrow">Dynamic UI Artifact · PR Multi-Lens Review (3.8 to 3.10)</div>
            <h3 class="h2">Architecture Seam Coverage &amp; Review Comment Canvas</h3>
          </div>
          <div class="row">
            <span class="tag purple">3 Lenses Verified</span>
            <button type="button" class="pin-btn" data-pin="${pinAttr(pin)}">Pin to Steer</button>
          </div>
        </div>
        <div class="grid-3">
          <div class="subcard">
            <span class="tag green">Lens 1 · Correctness &amp; Idempotency</span>
            <p class="muted-copy">Atomic compare-and-set verified on <code>idempotency_ledger</code>; duplicate key replays cached receipt.</p>
          </div>
          <div class="subcard">
            <span class="tag green">Lens 2 · Resilience &amp; Backoff</span>
            <p class="muted-copy">Bounded retry cap enforced (max 3 attempts, 1200ms ceiling); zero unbounded recursion.</p>
          </div>
          <div class="subcard">
            <span class="tag amber">Lens 3 · Telemetry &amp; Hygiene</span>
            <p class="muted-copy">Auth headers stripped from spans. 1 minor suggestion: add <code>retry.outcome</code> OTel tag.</p>
          </div>
        </div>
        ${snap.prReviewText ? `<pre class="code-box">${esc(snap.prReviewText)}</pre>` : ""}
      </section>
    `;
  }

  // 4. DEPLOY SCOPE -> Production Release Rehearsal & --yes Ceremonial Switchboard
  if (scope === "deploy") {
    const ledgerRows = snap.deployLedger
      .map(
        (r) => `
        <div class="between" style="padding:6px 0;border-bottom:1px solid var(--hair)">
          <div class="row">
            <span class="tag green mono">${esc(r.status.toUpperCase())}</span>
            <strong class="mono">${esc(r.step)}</strong>
            ${r.confirmedYes ? `<span class="tag amber mono">--yes confirmed</span>` : ""}
          </div>
          <span class="mono" style="font-size:11.5px;color:var(--secondary)">${esc(r.actor ? `${r.actor} · ` : "")}${esc(r.ts)}</span>
        </div>`
      )
      .join("");

    const pin: QuotedArtifactPin = {
      id: "pin-deploy-ledger",
      kind: "deploy",
      path: "deploy-ledger.jsonl",
      caption: "Production Release Plan & Ledger",
      excerpt: `${snap.deployLedger.length} verified release steps recorded`,
    };

    return `
      <section class="sheet">
        <div class="between">
          <div>
            <div class="eyebrow">Dynamic UI Artifact · Deploy Scope (1.0.50 Release Switchboard)</div>
            <h3 class="h2">Staging Rehearsal, Six Release Docs &amp; Explicit <code>--yes</code> Production Lock</h3>
          </div>
          <div class="row">
            <span class="tag amber">${snap.deployLedger.length} Ledger Receipts</span>
            <button type="button" class="pin-btn" data-pin="${pinAttr(pin)}">Pin to Steer</button>
          </div>
        </div>

        <div class="grid-2">
          <div class="subcard">
            <div class="eyebrow">Append-Only Evidence (deploy-ledger.jsonl)</div>
            <div>${ledgerRows || `<p class="muted-copy">No ledger entries yet.</p>`}</div>
          </div>
          <div class="subcard">
            <div class="eyebrow">Human Click 5 · Protected Production Cutover</div>
            <p class="muted-copy">
              In <code>aidlcx 1.0.55</code>, every production target write refuses execution until explicitly confirmed with <code>--yes</code> (locally or by a Release Manager over <code>/collab</code>).
            </p>
            <label class="row" style="cursor:pointer;padding:6px 0">
              <input type="checkbox" id="arm-deploy-yes" ${previewSimState.deployArmed ? "checked" : ""} />
              <span><strong>Arm explicit <code>--yes</code> production confirmation</strong> (rehearsal &amp; rollback plan verified)</span>
            </label>
            <div class="row">
              <button type="button" class="btn btn-primary" data-confirm-deploy="production-cutover-v2.4.0" ${previewSimState.deployArmed ? "" : "disabled"}>
                Confirm &amp; Execute Production Cutover (--yes)
              </button>
              <button type="button" class="btn" data-open-collab="release_manager">
                Invite Release Manager via /collab
              </button>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  // 5. BUILD / DISCOVER SCOPE -> Interactive Specification Simulator (Inception) OR Live App Preview (Construction/Completed)
  const isCompleted = snap.currentStatus.status === "Completed";
  const q1 = snap.questionSets[0]?.questions[0];
  const selectedQ1Key = q1?.selectedKeys[0] || "A";
  const sim = computeBackoffSimulation(selectedQ1Key);

  const qCardsHtml = snap.questionSets
    .flatMap((qs) =>
      qs.questions.map((q) => {
        const qPin: QuotedArtifactPin = {
          id: `pin-${q.id}`,
          kind: "question",
          path: qs.relPath,
          startLine: q.headingLine + 1,
          caption: `Q${q.number}: ${q.title}`,
          excerpt: q.prompt,
        };
        const optsHtml = q.options
          .map((opt) => {
            const isSel = q.selectedKeys.includes(opt.key);
            return `
              <button
                type="button"
                class="opt-btn ${isSel ? "selected" : ""}"
                data-patch-file="${esc(qs.absPath)}"
                data-patch-qid="${esc(q.id)}"
                data-patch-key="${esc(opt.key)}"
              >
                <div class="between" style="width:100%">
                  <strong>${esc(opt.key)}. ${esc(opt.label)}</strong>
                  ${isSel ? `<span class="tag blue">Selected</span>` : ""}
                </div>
              </button>
            `;
          })
          .join("");

        return `
          <div class="subcard">
            <div class="between">
              <span class="tag ${q.resolved ? "green" : "amber"}">
                Q${esc(q.number)} · ${q.resolved ? "Answered" : "Needs Decision"}
              </span>
              <button type="button" class="pin-btn" data-pin="${pinAttr(qPin)}">Pin to Steer</button>
            </div>
            <h4 class="h3">${esc(q.title)}</h4>
            <p class="muted-copy">${esc(q.prompt)}</p>
            <div style="display:flex;flex-direction:column;gap:6px">${optsHtml}</div>
            ${q.answerValue ? `<div class="mono" style="font-size:11.5px;color:var(--green)">[Answer]: ${esc(q.answerValue)}</div>` : ""}
          </div>
        `;
      })
    )
    .join("");

  const unresolvedCount = snap.questionSets.reduce(
    (acc, qs) => acc + qs.questions.filter((q) => !q.resolved).length,
    0
  );

  const simPin: QuotedArtifactPin = {
    id: "pin-spec-simulator",
    kind: "preview",
    path: "spec-summary.md",
    startLine: 1,
    caption: `Spec Simulator · ${sim.strategyLabel}`,
    excerpt: `Collision risk ${sim.collisionPct}%, p99 recovery ${sim.p99RecoveryMs}ms`,
  };

  const barsHtml = sim.bars
    .map(
      (b) => `
      <div style="display:flex;flex-direction:column;gap:3px">
        <div class="between" style="font-size:12px">
          <strong class="mono">${esc(b.attempt)}</strong>
          <span style="color:var(--secondary)">${esc(b.collisionNote)}</span>
        </div>
        <div style="height:9px;border-radius:999px;background:var(--wash);overflow:hidden">
          <div style="height:100%;width:${b.spreadPct}%;background:var(--${sim.tone});border-radius:999px;transition:width .22s ease"></div>
        </div>
      </div>`
    )
    .join("");

  const testCasesHtml = snap.testCases
    .map((tc) => {
      const tcPin: QuotedArtifactPin = {
        id: `pin-${tc.id}`,
        kind: "spec",
        path: "inception/requirements-analysis/test-cases.json",
        caption: `${tc.id} (${tc.ac || "AC"})`,
        excerpt: tc.title,
      };
      return `
        <div class="between" style="padding:6px 8px;border-radius:8px;background:var(--surface-solid);border:1px solid var(--hair)">
          <div class="row">
            <span class="tag green mono">${esc(tc.id)}</span>
            <span>${esc(tc.title)}</span>
          </div>
          <button type="button" class="pin-btn" data-pin="${pinAttr(tcPin)}">Pin</button>
        </div>
      `;
    })
    .join("");

  return `
    <section class="sheet">
      <div class="between">
        <div>
          <div class="eyebrow">Dynamic UI Artifact · ${isCompleted ? "Verified Feature Twin & Acceptance Proof" : "Interactive Specification & Decision Simulator (2.2)"}</div>
          <h3 class="h2">${isCompleted ? "Built Service Interactive Verification & 7/7 DOD Receipt" : "Toggle Open Decisions to Preview Runtime Behaviour Before Gate Lock"}</h3>
        </div>
        <div class="row">
          <button type="button" class="btn" data-open-collab="product_approver">
            Send to Product Approver (/collab)
          </button>
          <button type="button" class="pin-btn" data-pin="${pinAttr(simPin)}">Pin Simulator to Steer</button>
        </div>
      </div>

      <div class="grid-2">
        <div style="display:flex;flex-direction:column;gap:10px">
          ${qCardsHtml || `<div class="subcard"><p class="muted-copy">No open question files on this stage.</p></div>`}
          ${
            snap.questionSets.length > 0
              ? `<div class="between subcard">
                  <span style="font-size:12.5px;color:var(--secondary)">
                    ${unresolvedCount === 0 ? 'All questions answered on disk. Dispatch "done" to record HUMAN_TURN.' : `${unresolvedCount} question(s) still blank in *-questions.md.`}
                  </span>
                  <button type="button" class="btn btn-primary" id="btn-submit-done">
                    Save &amp; Send "done" (HUMAN_TURN)
                  </button>
                </div>`
              : ""
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:10px">
          <div class="subcard">
            <div class="between">
              <span class="eyebrow">Live Consequence Preview · 50-Client HTTP 504 Burst</span>
              <span class="tag ${sim.tone}">${esc(sim.strategyLabel.split("·")[0]?.trim() || "Profile")}</span>
            </div>
            <div style="font-weight:600;font-size:13px">${esc(sim.strategyLabel)}</div>
            <div class="metric-grid">
              <div class="metric-box">
                <div class="eyebrow">Retry Collision</div>
                <div class="metric-val" style="color:var(--${sim.tone})">${sim.collisionPct}%</div>
              </div>
              <div class="metric-box">
                <div class="eyebrow">p99 Recovery</div>
                <div class="metric-val">${sim.p99RecoveryMs}ms</div>
              </div>
              <div class="metric-box">
                <div class="eyebrow">Double-Charge</div>
                <div class="metric-val" style="color:var(--green)">0%</div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">${barsHtml}</div>
          </div>

          <div class="subcard">
            <div class="between">
              <span class="eyebrow">Executable Acceptance Cases &amp; Interactive Probe</span>
              <span class="tag ${isCompleted ? "green" : "blue"}">${isCompleted ? "Verified Live" : "Ready for Build"}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px">${testCasesHtml}</div>
            <div class="wrap-row" style="margin-top:4px">
              <button type="button" class="btn" data-sim-probe="504-recovery">
                Probe TC-001 (Simulate HTTP 504 -> Retry)
              </button>
              <button type="button" class="btn" data-sim-probe="duplicate-key">
                Probe TC-002 (Replay Idempotency-Key)
              </button>
            </div>
            ${
              previewSimState.lastSimAction
                ? `<div class="code-box" style="color:var(--green)">${esc(previewSimState.lastSimAction)}</div>`
                : ""
            }
          </div>
        </div>
      </div>
    </section>
  `;
}
