import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validateCanonicalSnapshot, type CanonicalSnapshot } from "../protocol/v1";

const ROOT = resolve(import.meta.dir, "..");
const LOCAL_TERN = join(homedir(), ".local", "bin", "tern");
const TERN_BIN = process.env.TERN_BIN ?? (existsSync(LOCAL_TERN) ? LOCAL_TERN : "tern");

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

function runSync(cmd: string[], cwd: string, env?: Record<string, string>) {
  const proc = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return {
    status: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

async function getFreePort(): Promise<number> {
  const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const port = srv.port;
  srv.stop(true);
  return port ?? 4391;
}

async function waitForHttp(url: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path: string, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await Bun.sleep(100);
  }
  return false;
}

// Gate 8: Zero-Leakage Static Lint on Immutable Luau UI Shell
function verifyGate8ZeroLeakage() {
  const forbiddenTokens = [
    /aidlc-docs/i,
    /sample-service-adapter/i,
    /declarative-luau/i,
    /reference-repo/i,
    /if\s+.*adapterId\s*==/i,
    /\/Users\//,
    /\/home\//,
  ];
  const files = [join(ROOT, "plugin", "host.luau"), join(ROOT, "plugin", "window.luau")];
  const violations: string[] = [];
  for (const f of files) {
    const lines = readFileSync(f, "utf-8").split("\n");
    lines.forEach((line, idx) => {
      for (const re of forbiddenTokens) {
        if (re.test(line)) violations.push(`${f}:${idx + 1} matched ${re}: ${line.trim()}`);
      }
    });
  }
  assert(violations.length === 0, `Gate 8 Zero-Leakage violated:\n${violations.join("\n")}`);
  console.log("[PASS] Gate 8: Zero-Leakage Luau Lint (0 adapter/engine references in host.luau & window.luau)");
}

// Adapter 1: Standalone SampleServiceAdapter (HTTP + zero-port --stdio)
async function verifySampleServiceAdapter() {
  const port = await getFreePort();
  const roPort = await getFreePort();
  const srv = Bun.spawn(["bun", "run", "adapters/sample-service-adapter.ts", "--port", String(port)], {
    cwd: ROOT,
    env: { ...process.env, TCK_INJECT_UNKNOWN_STAGE: "1" },
    stdout: "ignore",
    stderr: "pipe",
  });
  const roSrv = Bun.spawn(["bun", "run", "adapters/sample-service-adapter.ts", "--port", String(roPort), "--read-only"], {
    cwd: ROOT,
    env: { ...process.env },
    stdout: "ignore",
    stderr: "pipe",
  });

  try {
    await waitForHttp(`http://127.0.0.1:${port}/v1/aidlc/snapshot`);
    await waitForHttp(`http://127.0.0.1:${roPort}/v1/aidlc/snapshot`);

    const snap1 = (await (await fetch(`http://127.0.0.1:${port}/v1/aidlc/snapshot`)).json()) as CanonicalSnapshot;
    const issues1 = validateCanonicalSnapshot(snap1);
    assert(issues1.length === 0, `SampleServiceAdapter schema issues:\n${JSON.stringify(issues1, null, 2)}`);
    assert(snap1.topology.nodes.some((n) => n.id === "S_FUTURE_99"), "Gate 6: S_FUTURE_99 missing");

    const snap2 = (await (await fetch(`http://127.0.0.1:${port}/v1/aidlc/snapshot`)).json()) as CanonicalSnapshot;
    assert(snap1.stateHash === snap2.stateHash, `Gate 7: Non-deterministic stateHash`);

    const staleRes = await fetch(`http://127.0.0.1:${port}/v1/aidlc/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cmd: "edit_topology",
        expectedRevision: snap1.revision - 1,
        op: "set_fence",
        targetId: "sv_A",
        payload: {},
      }),
    });
    assert(!staleRes.ok, "Gate 4: Must reject stale expectedRevision");

    const roSnap = (await (await fetch(`http://127.0.0.1:${roPort}/v1/aidlc/snapshot`)).json()) as CanonicalSnapshot;
    const roIssues = validateCanonicalSnapshot(roSnap);
    assert(roIssues.length === 0, `Gate 5 RO schema issues:\n${JSON.stringify(roIssues, null, 2)}`);
    const roWrite = await fetch(`http://127.0.0.1:${roPort}/v1/aidlc/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cmd: "edit_topology",
        expectedRevision: roSnap.revision,
        op: "set_fence",
        targetId: "sv_A",
        payload: {},
      }),
    });
    assert(!roWrite.ok, "Gate 5: RO adapter must reject mutating command");

    // Verify zero-port --stdio frame
    const stdioProc = Bun.spawn(["bun", "run", "adapters/sample-service-adapter.ts", "--stdio"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = stdioProc.stdout.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    stdioProc.kill();
    const frame = JSON.parse(new TextDecoder().decode(value).split("\n")[0]);
    assert(frame.type === "snapshot" && validateCanonicalSnapshot(frame.snapshot).length === 0, "SampleServiceAdapter --stdio failed Protocol v1");

    console.log("[PASS] Adapter 1 (SampleServiceAdapter): Gates 1-7 + zero-port --stdio verified");
  } finally {
    srv.kill();
    roSrv.kill();
  }
}

// Adapter 2: Pure-Luau DeclarativeAdapter inside Tern's embedded Luau VM
async function verifyPureLuauDeclarativeAdapter(scratch: string) {
  const refCopy = join(scratch, "ref-repo");
  cpSync(join(ROOT, "fixtures", "reference-repo"), refCopy, { recursive: true });
  const statePath = join(refCopy, "aidlc-docs", "aidlc-state.json");
  const stJson = JSON.parse(readFileSync(statePath, "utf-8"));
  stJson.stages.push({
    id: "S_FUTURE_99",
    code: "S99",
    kind: "custom_gate",
    title: "Future Compliance Stage",
    state: "unknown_future_state",
    summary: "Synthetic unknown stage proving graceful fallback.",
  });
  writeFileSync(statePath, JSON.stringify(stJson, null, 2));

  const harnessDir = join(scratch, "luau-tck-plugin");
  mkdirSync(join(harnessDir, "lib"), { recursive: true });
  cpSync(join(ROOT, "plugin", "lib"), join(harnessDir, "lib"), { recursive: true });

  const outPath = join(scratch, "luau-tck-out.json");
  const qBefore = readFileSync(join(refCopy, "aidlc-docs", "inception", "requirements-questions.md"), "utf-8");

  writeFileSync(join(harnessDir, "plugin.toml"), `schema = 1\nid = "tck-luau-probe"\nname = "TCK Probe"\nversion = "0.1.0"\nhost = "host.luau"\n`);
  writeFileSync(
    join(harnessDir, "host.luau"),
    `--!nonstrict
local Decl = require("./lib/declarative_adapter")
local ws = tern.getenv("TCK_WS") or ""
local outFile = tern.getenv("TCK_OUT") or ""
local out = {}

local drv = Decl.create({ workspace = ws, readOnlyOverride = false })
local snap1, snap2
drv:start(function(s) if not snap1 then snap1 = s else snap2 = s end end, function(e) out.err = e end)
drv:send({ cmd = "scrub_revision", revisionId = "live" }, function() end)
out.snap1, out.snap2 = snap1, snap2
drv:send({ cmd = "edit_topology", expectedRevision = 0, op = "set_fence", targetId = "sys_A", payload = {} }, function(ok)
  out.staleRejected = (not ok)
end)
drv:stop()

local ro = Decl.create({ workspace = ws, readOnlyOverride = true })
local roSnap
ro:start(function(s) roSnap = s end, function() end)
out.roSnap = roSnap
ro:send({ cmd = "answer_choice", expectedRevision = roSnap.revision, nodeId = "intent_rate_limiter", sectionId = "q2", selectedIds = { "q2_opt1" }, actorRole = "business" }, function(ok)
  out.roRejected = (not ok)
end)
ro:stop()

tern.fs.write(outFile, tern.json.encode(out, true))
`
  );

  const cfgDir = join(scratch, "tck-cfg");
  mkdirSync(cfgDir, { recursive: true });
  const daemonSock = join(scratch, "tck-host.sock");
  const sockPath = join(scratch, "tck-win.sock");
  const env: Record<string, string> = {
    TERN_CONFIG_DIR: cfgDir,
    TERN_DAEMON_SOCKET: daemonSock,
    TCK_WS: refCopy,
    TCK_OUT: outPath,
  };

  let win: Bun.Subprocess | null = null;
  try {
    const link = runSync([TERN_BIN, "plugin", "link", harnessDir, "--json"], scratch, env);
    assert(link.status === 0, `tern plugin link failed: ${link.stderr}`);
    win = Bun.spawn([TERN_BIN, "--control", sockPath, "--dir", refCopy], {
      cwd: scratch,
      env: { ...process.env, ...env },
      stdout: "ignore",
      stderr: "ignore",
    });
    assert(await waitForFile(outPath, 10000), "Pure-Luau TCK harness timed out");
    const res = JSON.parse(readFileSync(outPath, "utf-8"));
    assert(!res.err, `Declarative adapter error: ${res.err}`);

    const issues1 = validateCanonicalSnapshot(res.snap1);
    assert(issues1.length === 0, `Pure-Luau schema issues:\n${JSON.stringify(issues1, null, 2)}`);
    assert(res.snap1.topology.nodes.some((n: any) => n.id === "S_FUTURE_99"), "Gate 6: S_FUTURE_99 missing");
    assert(res.snap1.stateHash === res.snap2.stateHash, "Gate 7: Non-deterministic stateHash");
    assert(res.staleRejected === true, "Gate 4: Stale expectedRevision not rejected");

    const roIssues = validateCanonicalSnapshot(res.roSnap);
    assert(roIssues.length === 0, `Gate 5 Pure-Luau RO issues:\n${JSON.stringify(roIssues, null, 2)}`);
    assert(res.roRejected === true, "Gate 5: RO adapter must reject writes");
    assert(qBefore === readFileSync(join(refCopy, "aidlc-docs", "inception", "requirements-questions.md"), "utf-8"), "Gate 5: Disk mutated in RO mode");

    console.log("[PASS] Adapter 2 (Pure-Luau DeclarativeAdapter): Gates 1-7 + zero-byte Read-Only safety verified inside Tern VM");
  } finally {
    if (win) {
      runSync([TERN_BIN, "ctl", "--control", sockPath, "quit"], scratch, env);
      await Bun.sleep(200);
      try {
        win.kill();
      } catch {}
    }
    runSync(["pkill", "-f", daemonSock], scratch);
  }
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "tern-aidlc-ui-tck-"));
  try {
    verifyGate8ZeroLeakage();
    await verifySampleServiceAdapter();
    await verifyPureLuauDeclarativeAdapter(scratch);
    console.log("\nALL 8 ADAPTER CONFORMANCE GATES PASSED ACROSS BOTH ADAPTERS.");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
