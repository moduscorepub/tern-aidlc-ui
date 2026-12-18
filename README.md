# Tern AI-DLC UI (`tern-aidlc-ui`)

A lean, zero-invention Tern 0.9.33 Luau plugin for **AI-DLC 1.0.55** workspaces.

It reads the workspace record directly on disk with zero localhost servers, zero sidecar overlays, and zero invented concepts, and routes every human action cleanly into your bound agent or terminal pane so `aidlc-record-human-turn` logs a real `HUMAN_TURN`.

## What It Shows (1:1 with AI-DLC 1.0.55)

- **6 Scopes & Color Coding:** `build` (blue), `fix` (orange), `discover` (green), `review` (purple), `test` (teal), `deploy` (amber), plus `compose`, the 9 stand-alone stages, and the 5 utility commands.
- **5 Phases & 32 Stages:** Parsed directly from `aidlc-state.md` with exact stage markers (`[ ]` Pending, `[-]` Active, `[?]` Awaiting approval, `[R]` Revising, `[x]` Completed, `[S]` Skipped), `EXECUTE`/`SKIP` toggle, phase states (`Verified`/`Active`/`Pending`/`Skipped`), workflow states (`Running`/`Completed`/`Archived`/`parked`), and validity warnings (`stale`/`needs revalidation`).
- **Directive-First Action Banners:** Reads `.aidlc-engine/active-directive.json` and surfaces `present-gate` (with exact `build` / `fix` approval choices and blocking sensor badges), all 9 `ask` types (`scope-confirm`, `intent-pick`, `new-work-routing`, `project-type`, `plan-approval`, `package-approval`, `unit-claim`, `unit-paused`, `guard-recovery`), `parked` (`--resume`), and `error`.
- **Lossless `[Answer]:` Question Forms:** Parses `*-questions.md` (`A/B/C...` and `X. Other (please specify)` as well as checkbox lists), patches `[Answer]:` in place without touching any other line, and provides a one-click **Send `"done"` to agent** button.
- **Sensors, Real Stage Artifacts & Docs Deep-Links:** Displays `.aidlc-engine/sensors/<stage>/*` pass/fail/blocking status and previews every real file written under `ideation/`, `inception/`, `construction/`, and `operation/` via native Tern Markdown and JSON tree views (plus one-click `cx.docs:open`).
- **Map, Units & Native Whiteboard:** Visualizes the run's compiled stage chain (`runtime-graph.json`), `U1/U2` unit dependencies (`unit-of-work*.md` with `team take --unit`), Space `codekb/<repo>/` maps, saved `scopes/*.md` plans, and exports the real graph to `cx.whiteboard`.
- **Audit Log & Engine Health Drawer:** Tails `audit/<machine>-<clone>.md`, displays `.aidlc-engine/hooks-health/*.last`, `human-turn` vs `engine-touch`, and `stop-hook/block-count.json`.

## Configuration (Drops Directly onto Any AI-DLC Workspace)

By default, the plugin walks upward from the current pane's working directory looking for `aidlcx/` (falling back to `aidlc/`) and uses `/aidlcx` for slash commands and `aidlcx` for CLI helpers.

Override any setting via environment variables, an optional `.tern-aidlc.json` at the workspace root, or the **Config** button in the UI:

```json
{
  "rootDir": "aidlcx",
  "commandPrefix": "/aidlcx",
  "cliBin": "aidlcx"
}
```

Environment variable equivalents:
- `TERN_AIDLC_WORKSPACE` — Explicit workspace root directory
- `TERN_AIDLC_ROOT` — Record root folder name (default: `aidlcx`)
- `TERN_AIDLC_PREFIX` — Slash command prefix (default: `/aidlcx`)
- `TERN_AIDLC_CLI` — CLI binary name (default: `aidlcx`)

## Install & Link in Tern

```bash
tern plugin link ./plugin
tern plugin list --json
```

Optional Luau editor type definitions (gitignored; regenerate locally):

```bash
tern plugin types ./plugin
```

Open from the Tern Command Palette:
- **AI-DLC: Open Run Control**
- **AI-DLC: Start New Run (Pick Scope)**
- **AI-DLC: Stand-Alone & Utility Commands**
- **AI-DLC: Bind Target Agent Pane**
- **AI-DLC: Draw Run & Unit Map on Whiteboard**
- **AI-DLC: Configure Root Dir & Command Prefix**

## Verification

```bash
bun install
bun run typecheck
bun run audit:clean
bun run tck
bun run verify:e2e
```
