import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadStudioSnapshot, readTeamWorkspace } from "../studio/lib/aidlc_reader";
import { startStudioServer } from "../studio/server";

/**
 * Portable Team Workspace (aidlcx-team-sync) Conformance Verification for tern-aidlc-ui v2.1:
 *   T1: Studio reader folds active/<id>/intent.json, per-actor event shards, code-binding.json,
 *       HANDOFF.md, and .local/drafts/<id> accurately into Squad Action Queue buckets.
 *   T2: Studio HTTP /api/studio/team-workspace serves the live folded queue and detects
 *       conflict side-branches (intent-conflict/<id>) cleanly.
 *   T3: Pure-Luau plugin/lib/aidlc_reader.luau running inside a real Tern 0.9.33 Luau VM
 *       produces matching bucket classification, unit ownership, and dirty-code flags.
 *   T4: Live Tern 0.9.33 mounts plugin.tern-aidlc-ui.team with zero Luau errors and renders
 *       the Squad Action Queue, unit chips, and dirty-code indicators.
 */

const ROOT = resolve(import.meta.dir, "..");
const FIXTURE_WS = join(ROOT, "fixtures", "sample-workspace");
const LOCAL_TERN = join(homedir(), ".local", "bin", "tern");
const TERN_BIN = process.env.TERN_BIN || (existsSync(LOCAL_TERN) ? LOCAL_TERN : "tern");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`TEAM WORKSPACE TCK FAILURE: ${msg}`);
}

function runSync(cmd: string[], cwd: string, env?: Record<string, string>) {
  const proc = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return {
    status: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

async function waitForFile(path: string, timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await Bun.sleep(100);
  }
  return false;
}

async function verifyStudioPortableTeamWorkspace(scratch: string) {
  const wsCopy = join(scratch, "ws-studio");
  cpSync(FIXTURE_WS, wsCopy, { recursive: true });

  // T1: Direct reader verification against sample portable intents + local draft
  const snap = loadStudioSnapshot({ workspace: wsCopy, rootDir: "aidlcx" });
  const tw = snap.teamWorkspace;
  assert(tw && tw.foundPortableIntents, "T1: teamWorkspace must discover portable intents");
  assert(tw.activeIntentCount === 1, `T1: expected 1 active portable intent, got ${tw.activeIntentCount}`);
  assert(tw.localDraftIds.includes("261218-cache-spike"), "T1: expected local draft 261218-cache-spike");
  assert(
    tw.buckets.ready_for_handoff.includes("261218-payments-retry"),
    "T1: payments-retry with unclaimed unit-ui must be in ready_for_handoff"
  );

  const retryCard = tw.intents.find((i) => i.id === "261218-payments-retry");
  assert(retryCard, "T1: payments-retry card missing");
  assert(retryCard.ownershipMode === "per_unit", "T1: expected per_unit ownership in Construction");
  assert(retryCard.dirtyCodeWarning === true, "T1: expected dirtyCodeWarning from code-binding.json");
  assert(retryCard.gates[0]?.status === "approved" && retryCard.gates[0]?.approvedBy === "carol@example.com", "T1: expected approved architecture gate by carol@example.com");
  assert(retryCard.units.find((u) => u.unitId === "unit-api")?.owner === "alice@example.com", "T1: unit-api owner mismatch");
  assert(retryCard.units.find((u) => u.unitId === "unit-ui")?.owner === null, "T1: unit-ui should be unclaimed");
  assert(Boolean(retryCard.handoffBriefPath), "T1: expected HANDOFF.md path");
  console.log("[PASS] T1: Studio portable reader folded active/, events/*.jsonl, code-binding.json, HANDOFF.md, and .local/drafts/");

  // Inject a conflict event into a second actor shard and verify bucket shifts to needs_decision
  const conflictShard = join(
    wsCopy,
    "aidlcx",
    "active",
    "261218-payments-retry",
    "events",
    "bob-b999.jsonl"
  );
  writeFileSync(
    conflictShard,
    JSON.stringify({
      schemaVersion: 1,
      eventId: "019b3000-0099-7000-8000-000000000099",
      intentUuid: "019b3000-0000-7000-8000-000000000001",
      seq: 1,
      epoch: 1,
      type: "CONFLICT_DETECTED",
      actor: { email: "bob@example.com", name: "Bob", source: "cli" },
      cloneId: "b999",
      occurredAtIso: "2026-12-18T11:30:00Z",
      unitId: null,
      gitCommitSha: null,
      payload: {
        conflictBranch: "intent-conflict/261218-payments-retry/bob-20261218113000",
        files: ["aidlc/intents/261218-payments-retry/inception/requirements.md"],
      },
    }) + "\n",
    "utf-8"
  );

  // T2: Live Studio HTTP server endpoint /api/studio/team-workspace
  const server = startStudioServer({
    port: 0,
    workspace: wsCopy,
    rootDir: "aidlcx",
    initialMode: "guided-replay",
  });
  try {
    const res = await fetch(`${server.url}/api/studio/team-workspace`);
    assert(res.ok, `T2: /api/studio/team-workspace returned ${res.status}`);
    const body = (await res.json()) as { ok: boolean; teamWorkspace: ReturnType<typeof readTeamWorkspace> };
    assert(body.ok && body.teamWorkspace, "T2: malformed response");
    assert(
      body.teamWorkspace.buckets.needs_decision.includes("261218-payments-retry"),
      "T2: unresolved conflict must elevate intent into needs_decision bucket"
    );
    const updatedCard = body.teamWorkspace.intents.find((i) => i.id === "261218-payments-retry")!;
    assert(updatedCard.unresolvedConflictCount === 1, "T2: expected unresolvedConflictCount === 1");
    assert(
      updatedCard.conflictBranches.includes("intent-conflict/261218-payments-retry/bob-20261218113000"),
      "T2: expected conflict side-branch name"
    );
    console.log("[PASS] T2: Studio /api/studio/team-workspace live endpoint & conflict escalation verified");
  } finally {
    server.stop();
  }
}

async function verifyTernLuauAndLiveTeamBlock(scratch: string) {
  const wsCopy = join(scratch, "ws-tern");
  cpSync(FIXTURE_WS, wsCopy, { recursive: true });

  // T3: Pure-Luau aidlc_reader.luau inside real Tern VM
  const probeDir = join(scratch, "luau-team-probe");
  mkdirSync(join(probeDir, "lib"), { recursive: true });
  cpSync(join(ROOT, "plugin", "lib"), join(probeDir, "lib"), { recursive: true });
  const outPath = join(scratch, "luau-team-snap.json");

  writeFileSync(
    join(probeDir, "plugin.toml"),
    `schema = 1\nid = "tck-team-probe"\nname = "TCK Team Probe"\nversion = "0.1.0"\nhost = "host.luau"\n`
  );
  writeFileSync(
    join(probeDir, "host.luau"),
    `--!nonstrict
local Reader = require("./lib/aidlc_reader")
local ws = tern.getenv("TCK_WS") or ""
local outFile = tern.getenv("TCK_OUT") or ""
local snap = Reader.load(ws, nil)
tern.fs.write(outFile, tern.json.encode({ teamWorkspace = snap.teamWorkspace }, true))
`
  );

  const cfgDir = join(scratch, "cfg-probe");
  mkdirSync(cfgDir, { recursive: true });
  const daemonSock = join(scratch, "probe-host.sock");
  const winSock = join(scratch, "probe-win.sock");
  const env: Record<string, string> = {
    TERN_CONFIG_DIR: cfgDir,
    TERN_DAEMON_SOCKET: daemonSock,
    TERN_AIDLC_WORKSPACE: wsCopy,
    TERN_AIDLC_ROOT: "aidlcx",
    TCK_WS: wsCopy,
    TCK_OUT: outPath,
  };

  let win: Bun.Subprocess | null = null;
  try {
    const link = runSync([TERN_BIN, "plugin", "link", probeDir, "--json"], scratch, env);
    assert(link.status === 0, `T3: tern plugin link failed: ${link.stderr}`);
    win = Bun.spawn([TERN_BIN, "--control", winSock, "--dir", wsCopy], {
      cwd: scratch,
      env: { ...process.env, ...env },
      stdout: "ignore",
      stderr: "ignore",
    });
    assert(await waitForFile(outPath, 10000), "T3: Pure-Luau probe did not emit JSON output");
    const parsed = JSON.parse(readFileSync(outPath, "utf-8")) as {
      teamWorkspace?: ReturnType<typeof readTeamWorkspace>;
    };
    const tw = parsed.teamWorkspace;
    assert(tw && tw.foundPortableIntents, "T3: Pure-Luau aidlc_reader must discover portable intents");
    assert(tw.buckets.ready_for_handoff.includes("261218-payments-retry"), "T3: Pure-Luau bucket mismatch");
    const card = tw.intents.find((i) => i.id === "261218-payments-retry");
    assert(card && card.dirtyCodeWarning === true, "T3: Pure-Luau must detect dirtyCodeWarning from code-binding.json");
    assert(tw.localDraftIds.includes("261218-cache-spike"), "T3: Pure-Luau must detect local draft");
    console.log("[PASS] T3: Pure-Luau aidlc_reader.luau team folding matches TypeScript reader inside Tern VM");
  } finally {
    if (win) {
      runSync([TERN_BIN, "ctl", "--control", winSock, "quit"], scratch, env);
      await Bun.sleep(200);
      try { win.kill(); } catch {}
    }
    runSync(["pkill", "-f", daemonSock], scratch);
  }

  // T4: Live Tern 0.9.33 mount of actual plugin/ (`plugin.tern-aidlc-ui.team`)
  const cfgLive = join(scratch, "cfg-live");
  mkdirSync(cfgLive, { recursive: true });
  const liveDaemon = join(scratch, "live-host.sock");
  const liveSock = join(scratch, "live-win.sock");
  const liveEnv: Record<string, string> = {
    TERN_CONFIG_DIR: cfgLive,
    TERN_DAEMON_SOCKET: liveDaemon,
    TERN_AIDLC_WORKSPACE: wsCopy,
    TERN_AIDLC_ROOT: "aidlcx",
  };
  let liveWin: Bun.Subprocess | null = null;
  try {
    const link = runSync([TERN_BIN, "plugin", "link", join(ROOT, "plugin"), "--json"], scratch, liveEnv);
    assert(link.status === 0, `T4: tern plugin link failed: ${link.stderr}`);
    liveWin = Bun.spawn([TERN_BIN, "--control", liveSock, "--dir", wsCopy], {
      cwd: scratch,
      env: { ...process.env, ...liveEnv },
      stdout: "ignore",
      stderr: "ignore",
    });
    assert(await waitForFile(liveSock, 10000), "T4: Tern live socket did not appear");
    await Bun.sleep(500);
    runSync([TERN_BIN, "ctl", "--control", liveSock, "window-focus", "on"], scratch, liveEnv);
    if (runSync([TERN_BIN, "ctl", "--control", liveSock, "tree"], scratch, liveEnv).stdout.includes("macOS permissions")) {
      runSync([TERN_BIN, "ctl", "--control", liveSock, "key", "Escape"], scratch, liveEnv);
    }
    const opened = runSync(
      [TERN_BIN, "ctl", "--control", liveSock, "plugins", "run", "plugin.tern-aidlc-ui.open-team"],
      scratch,
      liveEnv
    );
    assert(opened.status === 0, `T4: open-team failed: ${opened.stderr || opened.stdout}`);
    await Bun.sleep(900);

    const cards = runSync(
      [TERN_BIN, "ctl", "--control", liveSock, "tree", '.sf-main[data-surface="plugin.tern-aidlc-ui.team"] .team-card'],
      scratch,
      liveEnv
    );
    const chips = runSync(
      [TERN_BIN, "ctl", "--control", liveSock, "tree", '.sf-main[data-surface="plugin.tern-aidlc-ui.team"] .unit-chip'],
      scratch,
      liveEnv
    );
    assert(cards.stdout.includes("Idempotent Payments Retry"), `T4: team card not rendered! got: ${cards.stdout}`);
    assert(cards.stdout.includes("Uncommitted Local Code"), `T4: dirty-code chip not rendered! got: ${cards.stdout}`);
    assert(chips.stdout.includes("unit-api") && chips.stdout.includes("unit-ui"), `T4: unit chips not rendered! got: ${chips.stdout}`);

    const plist = JSON.parse(runSync([TERN_BIN, "plugin", "list", "--json"], scratch, liveEnv).stdout);
    assert(!plist.problems || plist.problems.length === 0, `T4: Tern plugin reported problems: ${JSON.stringify(plist.problems)}`);
    console.log("[PASS] T4: Live Tern 0.9.33 plugin.tern-aidlc-ui.team rendered Squad Action Queue with 0 plugin errors");
  } finally {
    if (liveWin) {
      runSync([TERN_BIN, "ctl", "--control", liveSock, "quit"], scratch, liveEnv);
      await Bun.sleep(200);
      try { liveWin.kill(); } catch {}
    }
    runSync(["pkill", "-f", liveDaemon], scratch);
  }
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "tern-aidlc-ui-team-"));
  try {
    await verifyStudioPortableTeamWorkspace(scratch);
    await verifyTernLuauAndLiveTeamBlock(scratch);
    console.log("\nALL 4 PORTABLE TEAM WORKSPACE CONFORMANCE GATES PASSED (STUDIO + PURE-LUAU + LIVE TERN).");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
