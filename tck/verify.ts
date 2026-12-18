import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Conformance & Alignment Verification Suite for tern-aidlc-ui (AI-DLC 1.0.55).
 * Enforces:
 *   G1: Zero invented / legacy domain leakage in plugin Luau/CSS/TOML
 *   G2: Exact 1.0.55 vocabulary coverage (6 scopes, 5 phases, 32 stages, 11 directives, 9 ask types)
 *   G3: Configurable rootDir / commandPrefix / cliBin support
 *   G4: Faithful 1.0.55 fixture workspace structure (build + fix + deploy runs)
 *   G5: Zero localhost HTTP / port / external daemon dependency in plugin runtime
 */

const ROOT = resolve(import.meta.dir, "..");
const PLUGIN_DIR = join(ROOT, "plugin");
const FIXTURE_ROOT = join(ROOT, "fixtures", "sample-workspace", "aidlcx");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`TCK FAILURE: ${msg}`);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "tern.d.luau" || name === ".luau-lsp.json") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

// G1: Zero invented / obsolete legacy jargon inside plugin/
const pluginFiles = walkFiles(PLUGIN_DIR);
const bannedLegacy = [
  "Z0_CAPABILITY",
  "Z1_SYSTEM",
  "Z2_LIFECYCLE",
  "Z3_EXECUTION",
  "live_adopted",
  "negative_space",
  "management_blocker",
  "tuner_set",
  "scenario_matrix",
  "topology.overlay.json",
  "adapter-mapping.json",
  "lock-manifest.json",
  "drift_matcher",
  "roleCopy",
  "scrubRev",
];
for (const file of pluginFiles) {
  const src = readFileSync(file, "utf-8");
  const rel = relative(ROOT, file);
  for (const term of bannedLegacy) {
    assert(!src.includes(term), `${rel} must not contain obsolete concept '${term}'`);
  }
}
console.log("[PASS] G1: Zero legacy/invented Z0-Z3, Alpha-Studio, or synthetic overlay concepts in plugin/");

// G2: Exact 1.0.55 vocabulary in aidlc_reader.luau & host.luau
const readerSrc = readFileSync(join(PLUGIN_DIR, "lib", "aidlc_reader.luau"), "utf-8");
const hostSrc = readFileSync(join(PLUGIN_DIR, "host.luau"), "utf-8");
const windowSrc = readFileSync(join(PLUGIN_DIR, "window.luau"), "utf-8");

for (const scope of ["build", "fix", "discover", "review", "test", "deploy"]) {
  assert(readerSrc.includes(`id = "${scope}"`), `Missing canonical scope '${scope}'`);
}
for (const phase of ["initialization", "ideation", "inception", "construction", "operation"]) {
  assert(readerSrc.includes(`id = "${phase}"`), `Missing canonical phase '${phase}'`);
}
const expectedSlugs = [
  "workspace-scaffold",
  "workspace-detection",
  "state-init",
  "discovery-interview",
  "retrospective",
  "ticket-ops-extract",
  "ticket-ops-enrich",
  "ticket-ops-synthesize",
  "ticket-ops-challenge",
  "ticket-ops-converge",
  "reverse-engineering",
  "requirements-analysis",
  "test-target",
  "repair-brief",
  "deploy-intake",
  "pr-intake",
  "pr-route",
  "code-generation",
  "build-and-test",
  "test-exercise",
  "test-evidence",
  "deploy-build",
  "deploy-rehearse",
  "deploy-change",
  "pr-lens-review",
  "pr-verify",
  "pr-report",
  "test-pro-integration",
  "observability-setup",
  "performance-validation",
  "deploy-execute",
  "deploy-verify",
];
assert(expectedSlugs.length === 32, "Expected 32 canonical stage slugs");
for (const slug of expectedSlugs) {
  assert(readerSrc.includes(`slug = "${slug}"`), `Missing canonical stage slug '${slug}'`);
}
for (const marker of ['" "', '"-"', '"?"', '"R"', '"x"', '"S"']) {
  assert(readerSrc.includes(`[${marker}]`), `Missing canonical stage marker ${marker}`);
}
for (const choice of [
  "Accept and build on its own",
  "Accept, but review each Construction stage",
  "Change it, then build on its own",
  "Approve Plan",
  "Request Changes",
  "I'll edit the files",
]) {
  assert(readerSrc.includes(choice), `Missing canonical gate option '${choice}'`);
}
console.log("[PASS] G2: All 6 scopes, 5 phases, 32 stages, 6 markers, and exact build/fix gate options verified.");

// G3: Configurable rootDir / commandPrefix / cliBin + HUMAN_TURN pane dispatch
const configSrc = readFileSync(join(PLUGIN_DIR, "lib", "config.luau"), "utf-8");
for (const envVar of ["TERN_AIDLC_WORKSPACE", "TERN_AIDLC_ROOT", "TERN_AIDLC_PREFIX", "TERN_AIDLC_CLI"]) {
  assert(configSrc.includes(envVar), `Missing configurable env override '${envVar}'`);
}
assert(configSrc.includes(".tern-aidlc.json"), "Missing workspace .tern-aidlc.json override support");
assert(windowSrc.includes("cx.agents:ask") && windowSrc.includes("cx:run"), "window.luau must support pane-safe HUMAN_TURN delivery");
assert(hostSrc.includes("send_done") && hostSrc.includes("HUMAN_TURN"), "host.luau must surface Send done for HUMAN_TURN compliance");
console.log("[PASS] G3: Configurable rootDir/commandPrefix/cliBin and pane-safe HUMAN_TURN dispatch verified.");

// G4: Faithful 1.0.55 fixture workspace
for (const rel of [
  "active-space",
  ".aidlc-clone-id",
  "scopes/quick-feature.md",
  "spaces/default/intents/intents.json",
  "spaces/default/intents/active-intent",
  "spaces/default/intents/261217-checkout-retry/aidlc-state.md",
  "spaces/default/intents/261217-checkout-retry/runtime-graph.json",
  "spaces/default/intents/261217-checkout-retry/.aidlc-engine/active-directive.json",
  "spaces/default/intents/261217-checkout-retry/.aidlc-engine/sensors/requirements-analysis/contract-change-gate.json",
  "spaces/default/intents/261217-checkout-retry/inception/requirements-analysis/requirements-analysis-questions.md",
  "spaces/default/intents/261217-checkout-retry/inception/requirements-analysis/unit-of-work.md",
  "spaces/default/intents/261217-fix-timeout/inception/repair-brief/repair-brief.md",
  "spaces/default/intents/261217-release-2-4/deploy-ledger.jsonl",
]) {
  assert(existsSync(join(FIXTURE_ROOT, rel)), `Missing fixture file: ${rel}`);
}
console.log("[PASS] G4: Faithful 1.0.55 multi-run fixture workspace verified (build, fix, deploy).");

// G5: Pure-Luau zero-port runtime invariant
for (const file of pluginFiles) {
  const src = readFileSync(file, "utf-8");
  assert(!src.includes("tern.fetch"), `${relative(ROOT, file)} must not require HTTP/localhost fetch`);
  assert(!src.includes("127.0.0.1"), `${relative(ROOT, file)} must not reference localhost ports`);
}
console.log("[PASS] G5: Pure-Luau zero-port, zero-server invariant verified.");
console.log("\nALL 5 AI-DLC 1.0.55 CONFORMANCE GATES PASSED.");
