# Tern AI-DLC UI — Architecture Charter v2.0

## North Star
Provide a lean, zero-invention Tern Luau Run Control surface aligned 1:1 with the AI-DLC 1.0.55 on-disk footprint and agent-pane execution loop. Every scope, phase, stage, marker, directive, question, sensor, artifact, and unit shown in the UI comes directly from the workspace record on disk — nothing is fabricated.

## Core Invariants
1. **Zero Invention:** No hard-coded zoom layers, persona rewrites, synthetic sidecar manifests, or domain-specific demo states. If a stage has no questions file, sensors, units, or CodeKB maps on disk, those panels do not appear.
2. **Respect the `HUMAN_TURN` Loop:** AI-DLC has no background daemon and no file watcher. The plugin reads `<rootDir>/` directly, patches `[Answer]:` lines losslessly when answering `*-questions.md`, and dispatches every state-advancing click (`done`, gate replies, `ask` answers, redirects, slash commands) into the bound agent or terminal pane so `aidlc-record-human-turn` logs a real `HUMAN_TURN`.
3. **Exact 1.0.55 Vocabulary:**
   - **6 Scopes:** `build`, `fix`, `discover`, `review`, `test`, `deploy` (+ `compose`, 9 stand-alone stages, 5 utility commands).
   - **5 Phases / 32 Stages:** Initialization (`0.1`–`0.3`), Ideation (`1.0`–`1.6`), Inception (`2.1`–`2.7`), Construction (`3.1`–`3.11`), Operation (`4.1`–`4.4`).
   - **Exact State Enums:** Stage `[ ]`/`[-]`/`[?]`/`[R]`/`[x]`/`[S]`, Stage Plan `EXECUTE`/`SKIP`, Phase `Pending`/`Active`/`Verified`/`Skipped`, Workflow `Running`/`Completed`/`Archived`/`parked`, Validity `current`/`stale`/`needs revalidation`/`untracked`.
   - **11 Directives & 9 `ask` Types:** Directive-first banners for `present-gate`, `ask` (`scope-confirm`, `intent-pick`, `new-work-routing`, `project-type`, `plan-approval`, `package-approval`, `unit-claim`, `unit-paused`, `guard-recovery`), `parked`, `run-stage`, `dispatch-subagent`, `invoke-swarm`, `load-steering`, `print`, `notice`, `done`, `error`.
4. **Pure-Luau, Zero Ports, Configurable Root:** Runs entirely inside Tern's embedded Luau VM with zero localhost server and zero sidecar config required. Walks upward from the pane working directory to locate `<rootDir>/` (default `aidlcx`, configurable via `TERN_AIDLC_ROOT`, `.tern-aidlc.json`, or the UI Config picker) and formats commands with `<commandPrefix>` (default `/aidlcx`).
5. **Real Topology on Whiteboard:** `Map & Units` and `cx.whiteboard` draw only the compiled stage graph (`runtime-graph.json` + `aidlc-state.md`) and real units (`unit-of-work*.md`).
