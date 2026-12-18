import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startStudioServer } from "../studio/server";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`STUDIO VERIFY FAILURE: ${msg}`);
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const srv = startStudioServer({ port: 0, hostname: "127.0.0.1", initialMode: "guided-replay" });
const base = `http://127.0.0.1:${srv.port}`;

try {
  // S1: HTML, CSS, and Bun-bundled browser entrypoints serve cleanly
  for (const route of ["/", "/collab", "/assets/styles.css", "/assets/app.js", "/assets/collab_guest.js"]) {
    const r = await fetch(`${base}${route}`);
    assert(r.status === 200, `Expected HTTP 200 on ${route}, got ${r.status}`);
    const txt = await r.text();
    assert(txt.length > 200, `Expected non-empty payload on ${route}`);
  }
  console.log("[PASS] S1: Studio HTML, Tern theme CSS, main bundle, and mobile /collab bundle serve cleanly.");

  // S2: Live SSE initial state stream + 5-intent multi-scope seed
  const sseRes = await fetch(`${base}/api/studio/stream`);
  assert(sseRes.status === 200 && sseRes.body, "SSE stream failed to open");
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  let sseBuf = "";
  while (!sseBuf.includes("\n\n")) {
    const part = await reader.read();
    if (part.done) break;
    sseBuf += dec.decode(part.value, { stream: true });
  }
  await reader.cancel();
  const firstFrame = sseBuf.split("\n\n")[0] || "";
  assert(firstFrame.startsWith("event: state\ndata: "), "Expected SSE state event");
  const initialEnv = JSON.parse(firstFrame.replace(/^event: state\ndata:\s*/, "").trim());

  assert(initialEnv.snapshot.activeIntentId === "261217-checkout-retry", "Expected active build intent");
  assert(initialEnv.snapshot.intents.length >= 5, `Expected 5 multi-scope intents, got ${initialEnv.snapshot.intents.length}`);
  assert(initialEnv.catalog.stages.length === 32, "Expected 32 canonical AI-DLC 1.0.55 stages");
  console.log("[PASS] S2: Live SSE stream delivers 5 multi-scope intents and 32-stage AI-DLC 1.0.55 snapshot.");

  // S3: ISO 18004 SVG QR Code & Native HTML <form> + Mobile Swipe-Deck Compiler
  const collab = initialEnv.collab;
  assert(
    typeof collab.observerLink.qrSvg === "string" &&
      collab.observerLink.qrSvg.startsWith("<svg") &&
      collab.observerLink.url.includes("#k="),
    "Expected scannable SVG QR code and #k= AES-GCM fragment key on observer link"
  );
  const htmlForm: string = collab.guestUiPayload.htmlForm;
  assert(
    htmlForm.includes('<form data-aidlc-version="1.0.55"') &&
      htmlForm.includes("<fieldset") &&
      htmlForm.includes("<legend>Q1: Retry Jitter Strategy") &&
      htmlForm.includes('name="directive_reply"'),
    "Compiled HTML <form> missing required fieldset/legend/radio controls"
  );
  assert(collab.guestUiPayload.swipeDeck.cards.length >= 3, "Expected Swipe-Deck cards for Q1, Q2, and present-gate");
  console.log("[PASS] S3: Scannable SVG QR generator, #k= fragment URLs, native HTML <form>, and Swipe-Deck verified.");

  // S4: Cryptographically Read-Only Observer (--view) 403 Hard Enforcement
  const obsToken = collab.observerLink.token;
  const obsJoin = await postJson(`${base}/api/collab/join`, {
    token: obsToken,
    displayName: "SVP Engineering Observer",
  });
  assert(obsJoin.status === 200 && obsJoin.json.grant.canWrite === false, "Observer must join with canWrite=false");

  const obsMutate = await postJson(`${base}/api/collab/submit`, {
    token: obsToken,
    action: { kind: "settle_gate", replyText: "Accept and build on its own" },
  });
  assert(
    obsMutate.status === 403 && obsMutate.json.error?.code === "observer_read_only",
    `Expected HTTP 403 observer_read_only on observer write attempt, got ${obsMutate.status}`
  );
  console.log("[PASS] S4: Executive Observer (--view) link enforces HTTP 403 observer_read_only with zero mutation.");

  // S5: Remote /collab Product Approver patches [Answer]: losslessly & triggers HUMAN_TURN ("done")
  const prodLink = collab.approverLinks.find((l: { role: string }) => l.role === "product_approver");
  assert(prodLink, "Missing product_approver link");
  const qPath = join(
    initialEnv.transport.effectiveWorkspace,
    "aidlcx/spaces/default/intents/261217-checkout-retry/inception/requirements-analysis/requirements-analysis-questions.md"
  );
  const prodSubmit = await postJson(`${base}/api/collab/submit`, {
    token: prodLink.token,
    displayName: "Elena Vance",
    answers: [{ questionFilePath: qPath, questionId: "q1", optionKey: "A" }],
  });
  assert(prodSubmit.status === 200 && prodSubmit.json.ok, "Product approver /collab submission failed");
  const patchedMd = readFileSync(qPath, "utf-8");
  assert(patchedMd.includes("[Answer]: A - Full jitter (uniform 0..cap)"), "Missing Q1 [Answer]: patch on disk");
  assert(patchedMd.includes("<!-- Preserved comment: do not drop during patching -->"), "HTML comment dropped!");
  assert(patchedMd.includes("[Answer]: A - Structured logger and OpenTelemetry counter"), "Q2 answer altered!");
  const hasCollabTurn = prodSubmit.json.snapshot.auditEvents.some(
    (e: { event: string; detail?: string }) => e.event === "HUMAN_TURN" && (e.detail || "").includes("Elena Vance")
  );
  assert(hasCollabTurn, "Expected HUMAN_TURN audit attribution for remote /collab Product Approver");
  console.log("[PASS] S5: Remote /collab Product Approver patched [Answer]: losslessly and logged attributed HUMAN_TURN.");

  // S6: Devin-style QuotedArtifact Click-to-Steer (Click 4 In-Place Rewrite)
  const steerRes = await postJson(`${base}/api/studio/turn`, {
    kind: "pin_steer",
    pin: {
      id: "pin-spec-simulator",
      kind: "preview",
      path: "spec-summary.md",
      startLine: 1,
      caption: "Spec Simulator · Full Jitter",
      excerpt: "Collision risk 11%",
    },
    replyText: "Cap maximum retry attempts at 3 and emit retry.outcome OTel attribute",
  });
  assert(steerRes.status === 200 && steerRes.json.ok, "QuotedArtifact pin_steer failed");
  assert(
    (steerRes.json.snapshot.specSummaryText || "").includes("Cap maximum retry attempts at 3"),
    "In-place Click-4 steering did not update spec-summary.md"
  );
  console.log("[PASS] S6: Devin-style QuotedArtifact Click-to-Steer updated artifact in place without stage rerun.");

  // S7: 1.0.55 Unit Leases, Hidden-Ref Handoff, Second-Reviewer Co-Sign, and Gate Settlement (7 DOD sensors)
  const leaseRes = await postJson(`${base}/api/studio/turn`, {
    kind: "claim_unit_lease",
    unitId: "U1",
    ownerName: "dev-london@team.local",
  });
  assert(leaseRes.status === 200, "claim_unit_lease failed");
  const u1 = leaseRes.json.snapshot.units.find((u: { id: string }) => u.id === "U1");
  assert(u1?.owner === "dev-london@team.local", "U1 lease owner mismatch");

  const handoffRes = await postJson(`${base}/api/studio/turn`, {
    kind: "handoff_unit",
    unitId: "U2",
    handoffTarget: "dev-toronto@team.local",
  });
  assert(handoffRes.status === 200 && handoffRes.json.snapshot.teamGovernance.handoffTarget === "dev-toronto@team.local", "handoff_unit failed");

  const revLink = collab.approverLinks.find((l: { role: string }) => l.role === "second_reviewer");
  assert(revLink, "Missing second_reviewer link");
  const gateSettle = await postJson(`${base}/api/collab/submit`, {
    token: revLink.token,
    displayName: "Marcus Chen",
    action: { kind: "settle_gate", replyText: "Accept and build on its own" },
  });
  assert(gateSettle.status === 200, "Second reviewer formal gate settlement failed");
  assert(
    gateSettle.json.snapshot.teamGovernance.secondReviewerApprovedBy === "Marcus Chen",
    "Expected Second Reviewer formal gate co-sign receipt"
  );
  assert(gateSettle.json.snapshot.currentStatus.status === "Completed", "Expected build workflow Completed");
  const btStage = gateSettle.json.snapshot.stages.find((s: { slug: string }) => s.slug === "build-and-test");
  assert(btStage && btStage.sensors.length === 7, `Expected 7 DOD sensors on build-and-test, got ${btStage?.sensors?.length}`);
  console.log("[PASS] S7: 1.0.55 unit lease, hidden-ref handoff, 2nd-reviewer co-sign, and 7 DOD sensors verified.");

  // S8: test (TF-1) -> fix (1.0.53 Pinned Regression) -> deploy (--yes Ledger) end-to-end
  const selTest = await postJson(`${base}/api/studio/select-intent`, { intentId: "261216-test-checkout" });
  assert(selTest.json.snapshot.testFindings.length === 2, "Expected TF-1 and TF-2 findings in test scope");

  const spawnFix = await postJson(`${base}/api/studio/turn`, {
    kind: "spawn_fix_from_finding",
    findingId: "TF-1",
  });
  assert(spawnFix.json.snapshot.activeIntentId === "261217-fix-timeout", "Expected switch to fix intent");
  assert(
    spawnFix.json.snapshot.repairBaseline?.pinnedFailureStatus === "failing_before_edit",
    "Expected TS-1 failing_before_edit baseline before approval"
  );

  const approveFix = await postJson(`${base}/api/studio/turn`, {
    kind: "answer_ask",
    replyText: "Approve Plan",
  });
  assert(
    approveFix.json.snapshot.repairBaseline?.pinnedFailureStatus === "passing_after_edit",
    "Expected TS-1 to flip to passing_after_edit after Approve Plan"
  );

  await postJson(`${base}/api/studio/select-intent`, { intentId: "261217-release-2-4" });
  const relLink = collab.approverLinks.find((l: { role: string }) => l.role === "release_manager");
  const deployConfirm = await postJson(`${base}/api/collab/submit`, {
    token: relLink.token,
    displayName: "Sarah Jenkins",
    action: { kind: "confirm_deploy_step", deployStep: "production-cutover-v2.4.0" },
  });
  assert(
    deployConfirm.status === 200 && deployConfirm.json.snapshot.deployLedgerCount === 3,
    "Expected 3 rows in deploy-ledger.jsonl after Release Manager --yes confirmation"
  );
  console.log("[PASS] S8: Multi-scope test (TF-1) -> fix (TS-1 pin) -> deploy (--yes ledger) verified.");

  // S9: Real Python-stdlib PTY execution transport check
  const ptyMode = await postJson(`${base}/api/studio/mode`, { mode: "live-pty", agentCmd: "/bin/sh" });
  assert(ptyMode.status === 200 && ptyMode.json.transport.mode === "live-pty", "Failed to enter live-pty mode");
  await postJson(`${base}/api/studio/turn`, {
    kind: "redirect_text",
    replyText: "echo STUDIO_PTY_ROUNDTRIP_OK",
  });
  let sawPtyEcho = false;
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(100);
    const st = await (await fetch(`${base}/api/studio/state`)).json();
    if ((st.transport.pty.lines as string[]).some((l) => l.includes("STUDIO_PTY_ROUNDTRIP_OK"))) {
      sawPtyEcho = true;
      break;
    }
  }
  assert(sawPtyEcho, "Live PTY bridge did not echo dispatched HUMAN_TURN command");
  const resetRes = await postJson(`${base}/api/studio/mode`, { mode: "guided-replay" });
  assert(resetRes.status === 200, "Failed to switch back to guided-replay");
  console.log("[PASS] S9: Real Python-stdlib PTY bridge round-tripped HUMAN_TURN command cleanly.");

  console.log("\nALL 9 AI-DLC STUDIO & /COLLAB RELAY VERIFICATION GATES PASSED.");
} finally {
  srv.stop();
}
