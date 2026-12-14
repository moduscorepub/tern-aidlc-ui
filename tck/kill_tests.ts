import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const LOCAL_TERN = join(homedir(), ".local", "bin", "tern");
const TERN_BIN = process.env.TERN_BIN ?? (existsSync(LOCAL_TERN) ? LOCAL_TERN : "tern");

function runCmd(cmd: string[], cwd: string, env?: Record<string, string>) {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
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

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "tern-aidlc-ui-m0-"));
  const pluginDir = join(scratch, "m0-plugin");
  const libDir = join(pluginDir, "lib");
  const repoDir = join(scratch, "scratch-repo");
  const cfgDir = join(scratch, "cfg");
  const sockPath = join(scratch, "win.sock");
  const daemonSock = join(scratch, "host.sock");
  const resultsPath = join(scratch, "m0-results.json");
  const stderrLog = join(scratch, "tern-stderr.log");

  mkdirSync(libDir, { recursive: true });
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "aidlc-docs", "construction", "u2"), { recursive: true });
  mkdirSync(cfgDir, { recursive: true });

  cpSync(join(ROOT, "plugin", "lib", "drift_matcher.luau"), join(libDir, "drift_matcher.luau"));
  cpSync(join(ROOT, "plugin", "lib", "markdown_patcher.luau"), join(libDir, "markdown_patcher.luau"));

  writeFileSync(join(repoDir, "src", "engine.ts"), "export const ratio = 1.0;\n");
  writeFileSync(join(repoDir, "src", "protected_readonly.ts"), "export const writeBackPermitted = false;\n");
  writeFileSync(join(repoDir, "bun.lock"), "# lock v1\n");
  writeFileSync(join(repoDir, "aidlc-docs", "construction", "u2", "notes.md"), "# Unit 2 Notes\n");
  for (const args of [
    ["git", "init", "-q"],
    ["git", "config", "user.email", "test@example.invalid"],
    ["git", "config", "user.name", "Test"],
    ["git", "add", "."],
    ["git", "commit", "-q", "-m", "baseline"],
  ]) {
    const r = runCmd(args, repoDir);
    if (r.status !== 0) throw new Error(`Git init step failed: ${r.stderr}`);
  }

  writeFileSync(
    join(pluginDir, "plugin.toml"),
    `schema = 1
id = "m0-killtest"
name = "M0 Kill Test"
version = "0.1.0"
host = "host.luau"
window = "window.luau"

[[blocks]]
id = "bench"
title = "M0 Bench"
icon = "sparkle"
palette = true
`
  );

  writeFileSync(
    join(pluginDir, "host.luau"),
    `--!nonstrict
local u = tern.ui
local matcher = require("./lib/drift_matcher")
local patcher = require("./lib/markdown_patcher")

local hostReport = {
  require_ok = (type(matcher) == "table" and type(patcher) == "table"),
  render_ms = -1,
  markdown_ok = false,
  markdown_error = nil,
  sha_deterministic = false,
}

local sampleMd = [[
# Intent Questions
<!-- keep this comment exact -->

\`\`\`md
## Q99: Fake question inside fenced code
- [ ] Should never be parsed
[Answer]: untouched
\`\`\`

## Q1: Target latency budget
- [ ] Under 50ms p99
- [ ] Under 250ms p99
[Answer]:

## Q2: Stale telemetry behavior
- [ ] Freeze into amber Stale Guard
- [ ] Hold last reading for 45s
[Answer]:

## Q3: Operations summary
- [ ] Include in daily ops rollup
- [ ] Keep real-time only
[Answer]:

## Q4: Region policy
- [ ] Zero-PII blueprint export only
- [ ] Keep local only
[Answer]:

## Q5: Audit log format
- [ ] Append SHA-256 entry to audit.md
- [ ] Summary only
[Answer]:
]]

local parsed = patcher.parseQuestions(sampleMd)
if #parsed == 5 then
  local cur = sampleMd
  local picks = {
    { "q1", { "q1_opt1" }, nil },
    { "q2", { "q2_opt1" }, nil },
    { "q3", { "q3_opt2" }, nil },
    { "q4", { "q4_opt1" }, "Zero customer bytes" },
    { "q5", { "q5_opt1" }, nil },
  }
  local okPatch = true
  for _, p in ipairs(picks) do
    local nextSrc, err = patcher.patchAnswer(cur, p[1], p[2], p[3])
    if not nextSrc then
      okPatch = false
      hostReport.markdown_error = err
      break
    end
    cur = nextSrc
  end
  if okPatch then
    local humanEdited = string.gsub(cur, "keep this comment exact", "keep this comment exact · edited", 1)
    local reparsed = patcher.parseQuestions(humanEdited)
    local allResolved = (#reparsed == 5)
    for _, q in ipairs(reparsed) do
      if not q.resolved then allResolved = false end
    end
    local fencePreserved = string.find(humanEdited, "Fake question inside fenced code", 1, true) ~= nil
      and string.find(humanEdited, "[Answer]: untouched", 1, true) ~= nil
    local h1 = tern.sha256(humanEdited)
    local h2 = tern.sha256(humanEdited)
    hostReport.sha_deterministic = (h1 == h2 and #h1 == 64)
    hostReport.markdown_ok = allResolved and fencePreserved and hostReport.sha_deterministic
  end
else
  hostReport.markdown_error = "Expected 5 questions, got " .. tostring(#parsed)
end

tern.kv.set("m0_host", hostReport)

tern.block.define("bench", {
  font = "sans",
  mode = "screen",
  init = function() return { zoom = 1 } end,
  view = function(state)
    local t0 = tern.now()
    local lanes = {}
    for lane = 0, 3 do
      local cards = {}
      for i = 1, 4 do
        local idx = lane * 4 + i
        table.insert(cards, u.el("button", {
          key = "n" .. tostring(idx),
          motionKey = "node_" .. tostring(idx),
          class = "node-card",
          actions = { click = "sel=" .. tostring(idx) },
        }, {
          u.el("div", { text = "Node " .. tostring(idx) }),
          u.el("div", { text = "Lane " .. tostring(lane) .. " · Zoom " .. tostring(state.zoom) }),
        }))
      end
      table.insert(lanes, u.el("div", { class = "lane", transition = "layout", transitionMs = 180 }, cards))
    end
    local root = { main = u.col({ u.el("div", { class = "grid" }, lanes) }) }
    hostReport.render_ms = tern.now() - t0
    tern.kv.set("m0_host", hostReport)
    return root
  end,
})
`
  );

  writeFileSync(
    join(pluginDir, "window.luau"),
    `--!nonstrict
local matcher = require("./lib/drift_matcher")
local repoDir = tern.getenv("M0_REPO_DIR") or ""
local resultsPath = tern.getenv("M0_RESULTS_PATH") or ""

local report = {
  window_require_ok = (type(matcher) == "table"),
  wb_draw_ms = -1,
  wb_incremental_edit_ms = -1,
  wb_arrows_preserved = false,
  wb_shape_count = 0,
  git_legal_clean = false,
  git_legal_ignored = 0,
  git_breach_detected = false,
  git_breach_ms = -1,
  git_breach_kind = "",
  git_breach_has_diff = false,
  error = nil,
}

local function flush()
  report.host = tern.kv.get("m0_host")
  tern.fs.write(resultsPath, tern.json.encode(report, true))
end

local envelope = {
  allowedPaths = { "src/engine.ts" },
  forbiddenPaths = { "src/protected_readonly.ts" },
  ignoredGeneratedPaths = { "bun.lock", "aidlc-docs/**" },
}

local function collectPaths(status)
  local out, seen = {}, {}
  local function addList(list)
    if type(list) ~= "table" then return end
    for _, f in ipairs(list) do
      if type(f) == "table" and type(f.path) == "string" and not seen[f.path] then
        seen[f.path] = true
        table.insert(out, f.path)
      end
    end
  end
  addList(status.staged)
  addList(status.unstaged)
  addList(status.conflicts)
  return out
end

tern.command({
  id = "run-all",
  title = "M0: Run Kill Tests",
  run = function(cx)
    cx:new_block("m0-killtest.bench", {}, "tab")
    cx.whiteboard:open({ how = "beside", focus = false }):next(function(wbPane, err, wcx)
      if not wbPane or not wcx then
        report.error = "whiteboard open failed: " .. tostring(err)
        flush()
        return
      end
      local t0 = tern.now()
      local initial = { { op = "look", look = "clean" }, { op = "paper", paper = "dots" } }
      for i = 1, 8 do
        local col = (i - 1) % 4
        local row = math.floor((i - 1) / 4)
        table.insert(initial, {
          op = "add", type = "rect", ref = "n" .. tostring(i),
          x = 40 + col * 260, y = 60 + row * 180, w = 200, h = 90,
          text = "Station " .. tostring(i), color = "#097651", fill = "#e4f6f2", width = 1.5,
        })
      end
      for i = 1, 7 do
        table.insert(initial, {
          op = "add", type = "arrow", ref = "e" .. tostring(i),
          from_shape = "n" .. tostring(i), to_shape = "n" .. tostring(i + 1),
          color = "#165ad9", width = 1.5, route = "straight",
        })
      end
      table.insert(initial, { op = "show", x = 0, y = 0, w = 1120, h = 440 })
      local drawRes = wcx.whiteboard:edit(wbPane, initial)
      report.wb_draw_ms = tern.now() - t0

      local t1 = tern.now()
      wcx.whiteboard:edit(wbPane, {
        { op = "style", id = drawRes.refs["n5"], color = "#b43047", fill = "#fdecef", width = 3 },
        { op = "style", id = drawRes.refs["e4"], color = "#b43047", width = 2.5 },
        { op = "show", x = 0, y = 180, w = 600, h = 300 },
      })
      report.wb_incremental_edit_ms = tern.now() - t1

      local state = wcx.whiteboard:read(wbPane)
      report.wb_shape_count = state.total
      local attachedArrows = 0
      for _, sh in ipairs(state.shapes) do
        if sh.type == "arrow" and sh.from_shape and sh.to_shape then attachedArrows += 1 end
      end
      report.wb_arrows_preserved = (attachedArrows == 7)

      tern.fs.write(repoDir .. "/src/engine.ts", "export const ratio = 2.5;\\n")
      tern.fs.write(repoDir .. "/bun.lock", "# lock v2\\n")
      tern.fs.write(repoDir .. "/aidlc-docs/construction/u2/notes.md", "# Unit 2 Notes updated\\n")

      wcx.git:status(repoDir):next(function(st1, err1, gcx1)
        if err1 or not gcx1 then
          report.error = "git status 1 failed: " .. tostring(err1)
          flush()
          return
        end
        local res1 = matcher.evaluatePaths(collectPaths(st1), envelope)
        report.git_legal_clean = res1.clean
        report.git_legal_ignored = res1.ignoredCount

        tern.fs.write(repoDir .. "/src/protected_readonly.ts", "export const writeBackPermitted = true;\\n")
        local td0 = tern.now()
        gcx1.git:status(repoDir):next(function(st2, err2, gcx2)
          if err2 or not gcx2 then
            report.error = "git status 2 failed: " .. tostring(err2)
            flush()
            return
          end
          local res2 = matcher.evaluatePaths(collectPaths(st2), envelope)
          if not res2.clean and #res2.breaches > 0 then
            report.git_breach_detected = true
            report.git_breach_kind = res2.breaches[1].kind
            gcx2.git:diff(repoDir, { path = res2.breaches[1].path }):next(function(diffText, err3)
              report.git_breach_ms = tern.now() - td0
              report.git_breach_has_diff = (not err3 and type(diffText) == "string" and string.find(diffText, "writeBackPermitted = true", 1, true) ~= nil)
              flush()
            end)
          else
            report.git_breach_ms = tern.now() - td0
            flush()
          end
        end)
      end)
    end)
  end,
})
`
  );

  writeFileSync(join(cfgDir, "settings.json"), JSON.stringify({ theme_light: "light-catppuccin" }));
  const env: Record<string, string> = {
    TERN_CONFIG_DIR: cfgDir,
    TERN_DAEMON_SOCKET: daemonSock,
    M0_REPO_DIR: repoDir,
    M0_RESULTS_PATH: resultsPath,
  };

  let windowProc: Bun.Subprocess | null = null;
  try {
    const link = runCmd([TERN_BIN, "plugin", "link", pluginDir, "--json"], scratch, env);
    if (link.status !== 0) throw new Error(`tern plugin link failed: ${link.stderr}`);

    windowProc = Bun.spawn([TERN_BIN, "--control", sockPath, "--dir", repoDir], {
      cwd: scratch,
      env: { ...process.env, ...env },
      stdout: "ignore",
      stderr: Bun.file(stderrLog),
    });

    if (!(await waitForFile(sockPath, 10000))) throw new Error("Tern control socket timeout");
    await Bun.sleep(500);
    runCmd([TERN_BIN, "ctl", "--control", sockPath, "window-focus", "on"], scratch, env);
    runCmd([TERN_BIN, "ctl", "--control", sockPath, "resize", "1280", "860"], scratch, env);
    await Bun.sleep(250);
    if (runCmd([TERN_BIN, "ctl", "--control", sockPath, "tree"], scratch, env).stdout.includes("macOS permissions")) {
      runCmd([TERN_BIN, "ctl", "--control", sockPath, "key", "Escape"], scratch, env);
    }

    const trig = runCmd([TERN_BIN, "ctl", "--control", sockPath, "plugins", "run", "plugin.m0-killtest.run-all"], scratch, env);
    if (trig.status !== 0) throw new Error(`ctl plugins run failed: ${trig.stderr}`);
    if (!(await waitForFile(resultsPath, 8000))) {
      throw new Error(`M0 results missing. Log:\n${existsSync(stderrLog) ? readFileSync(stderrLog, "utf-8").slice(-2000) : ""}`);
    }

    const data = JSON.parse(readFileSync(resultsPath, "utf-8"));
    const checks: Array<[string, boolean, string]> = [
      ["KT1a: Luau require() in host & window", data.host?.require_ok === true && data.window_require_ok === true, "require failed"],
      ["KT1b: 16-node motionKey render < 16ms", typeof data.host?.render_ms === "number" && data.host.render_ms >= 0 && data.host.render_ms < 16, `render_ms=${data.host?.render_ms}`],
      ["KT1c: Incremental cx.whiteboard:edit < 25ms", typeof data.wb_incremental_edit_ms === "number" && data.wb_incremental_edit_ms >= 0 && data.wb_incremental_edit_ms < 25, `wb_inc_ms=${data.wb_incremental_edit_ms}`],
      ["KT1d: Whiteboard arrow attachments preserved (7/7)", data.wb_arrows_preserved === true && data.wb_shape_count === 15, `arrows=${data.wb_arrows_preserved}`],
      ["KT2: Lossless markdown [Answer]: round-trip + SHA-256", data.host?.markdown_ok === true && data.host?.sha_deterministic === true, `md_err=${data.host?.markdown_error}`],
      ["KT3a: Real cx.git:status zero false pauses", data.git_legal_clean === true && data.git_legal_ignored === 2, `clean=${data.git_legal_clean}`],
      ["KT3b: Real cx.git boundary breach + diff < 500ms", data.git_breach_detected === true && data.git_breach_kind === "boundary_breach" && data.git_breach_has_diff === true && data.git_breach_ms < 500, `ms=${data.git_breach_ms}`],
    ];

    let failed = 0;
    for (const [name, ok, detail] of checks) {
      console.log(`${ok ? "[PASS]" : "[FAIL]"} ${name}${ok ? "" : ` -> ${detail}`}`);
      if (!ok) failed++;
    }
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (windowProc) {
      runCmd([TERN_BIN, "ctl", "--control", sockPath, "quit"], scratch, env);
      await Bun.sleep(200);
      try {
        windowProc.kill();
      } catch {}
    }
    runCmd(["pkill", "-f", daemonSock], scratch);
    rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
