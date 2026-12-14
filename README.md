# tern-aidlc-ui

Engine-agnostic, clickable AI-DLC topology atlas, decision workbench, mechanical drift guard, and synced spatial whiteboard plugin for Tern.

The Luau UI shell (`plugin/host.luau`, `plugin/window.luau`, `plugin/styles.css`) contains zero engine-specific file paths, zero adapter conditionals, and zero hard-coded stage lists. Any AI-DLC engine or custom fork plugs in through the **Canonical Protocol v1 Adapter Layer** — either natively inside Tern's embedded Luau VM via a declarative `adapter-mapping.json` (zero external runtime, zero localhost ports) or over a zero-port `stdio` pipe / local HTTP NDJSON stream.

## Architecture
- **Locked Invariants:** See [CHARTER.md](CHARTER.md).
- **4-Zoom Unified Delta Topology (`Z0..Z3`) + 5 Trailing Addendums:**
  - `Z0 Cap` (Capabilities & Intents) → `Z1 System` (1-Hop Blast-Radius Halo + Executable Fences) → `Z2 Gates` (Engine Stages, Plan-Once Lock Gate, Unit DAG) → `Z3 Live` (Active Agents, Git Worktrees, Mechanical Drift Interrupts).
  - Trailing Addendums: `Unified`, `Lifecycle`, `Blast Radius`, `Lineage` (explicit `NULL` on unverified links), `Live Ops`.
- **Role Lenses Over One Graph:** Switch between `Business`, `Arch`, and `Eng` without splitting state or leaking raw git/glob/stack-trace jargon into the Business lens.
- **Plan-Once, Execute-Autonomous + Mechanical Drift Guard:** Clicking nodes in Fence Mode compiles directly into `forbiddenPaths` / `watchedContracts`; `window.luau` checks `cx.git:status` on `agent_finished` and interrupts offending agents automatically (`cx.agents:interrupt`) while surfacing inline `u.diff` + one-click revert/re-lock cards.
- **Dual-Surface Topology:** Primary clickable 4-lane `tern-aidlc-ui.atlas` block paired with a persistently synced bijective `cx.whiteboard` spatial twin (`nodeId <-> shapeId`, incremental style & camera pan, pull-from-selection).
- **Bidirectional CLI ↔ UI & Lifecycle Time-Scrubber:** Native `aidlc-cli` Command Lens (`tern.lens.define`), Carly exports (`aidlc_status`, `aidlc_drift_check`), and append-only revision scrubbing (`r1 Draft -> r2 Locked -> r3 Drift -> r4 Resolved -> Live`).

## Quickstart

Link the standalone plugin in Tern:

```bash
tern plugin link ./plugin
tern plugin list --json
```

*(Optional, for Luau LSP type checking)* regenerate `plugin/tern.d.luau`:

```bash
tern plugin types ./plugin
```

### Mode 1: Pure-Luau Declarative Adapter (Zero Runtime, Zero Open Ports)
```bash
TERN_AIDLC_MODE=declarative \
TERN_AIDLC_WORKSPACE="$PWD/fixtures/reference-repo" \
tern
```
Open the Command Palette (`⌘K`) → **`AI-DLC: Open Topology Atlas`**.

### Mode 2: Zero-Port `stdio` Adapter (Custom or External Engine)
```bash
TERN_AIDLC_MODE=stdio \
TERN_AIDLC_STDIO_CMD="bun run ./adapters/sample-service-adapter.ts --stdio" \
tern
```

## Adapting a Diverged or Custom AI-DLC Fork (3-Step Safe Rollout)
1. **Step 1 — Non-Destructive Probe & Read-Only Observer Mode (0 bytes mutated):**
   - Run `bun run probe /path/to/target-repo` (dry-run) or `--write` to generate `.aidlc/adapter-mapping.json` with `"writeMode": "read_only_observer"` (or start from `adapters/templates/custom-engine.mapping.json`).
   - Launch Tern with `TERN_AIDLC_MODE=declarative TERN_AIDLC_WORKSPACE=/path/to/target-repo TERN_AIDLC_READ_ONLY=1`. Every mutating control renders disabled with tooltip reasons while you verify stage, decision, and topology mapping visually.
2. **Step 2 — Run the 8-Gate Adapter Conformance Kit (`TCK`):**
   - Run `bun run tck` to verify Protocol v1 schema compliance, Business lens jargon isolation, `<= 16` node density ceiling, optimistic revision locking, zero-byte Read-Only Observer safety, unknown-stage graceful fallback, deterministic SHA-256 hashing, and Zero-Leakage Luau lint.
3. **Step 3 — Enable Interactive Writes & Autonomous Drift Guard:**
   - Switch `"writeMode": "interactive_write"` (or `"autonomous_dispatch"`), mark read-only fences in `Z1`, ratify the dual SHA-256 Lock Gate, and let `window.luau` enforce mechanical boundary checks via `cx.git:status` + `cx.agents:interrupt`.

## Verification Commands
```bash
bun install
bun run typecheck    # Strict TypeScript check on Protocol v1, adapters, and TCK
bun run audit:clean  # Repository hygiene & zero-leakage check
bun run kill-tests   # Real Tern kill-tests (render/whiteboard latency, markdown, git drift)
bun run tck          # 8-Gate Adapter Conformance Kit across both adapters + Zero-Leakage lint
bun run verify:e2e   # Live Tern E2E verification across Pure-Luau and stdio adapters
bun run probe ./fixtures/reference-repo
```
