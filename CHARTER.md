# Tern AI-DLC UI — Architecture Charter v2.1

## North Star
Provide two coordinated, zero-invention surfaces aligned 1:1 with the AI-DLC 1.0.55 on-disk footprint and `HUMAN_TURN` execution loop:
1. A pure-Luau Run Control surface inside Tern 0.9.33 (`plugin/`).
2. A zero-dependency Bun Browser Dynamic UI Studio and encrypted `/collab` relay (`studio/`) that runs alongside Tern, inside Chrome or Safari, inside Devin Desktop's live browser preview, and on mobile phones via `/collab` QR links.

## Core Invariants
1. **Zero Invention on Disk.** Neither `plugin/` nor `studio/` writes synthetic sidecar state manifests. Every scope, phase, stage, marker, directive, question, sensor, artifact, unit lease, and audit entry reflects real AI-DLC 1.0.55 records under `<rootDir>/`.
2. **Respect the `HUMAN_TURN` Loop.** AI-DLC has no background daemon and no file watcher advancing state. Both surfaces patch `[Answer]:` lines losslessly in `*-questions.md` and dispatch canonical replies (`done`, gate choices, `ask` answers, `QuotedArtifact` Click-4 redirects, and slash commands) through the active turn transport (`Tern Pane`, `Live Agent PTY`, `/collab` signed guest submission, or sandboxed `Guided Replay`).
3. **Exact 1.0.55 Vocabulary.**
   - **6 Scopes:** `build`, `fix`, `discover`, `review`, `test`, `deploy` (plus `compose`, 9 stand-alone stages, and 5 utility commands).
   - **5 Phases / 32 Stages:** Initialization (`0.1` to `0.3`), Ideation (`1.0` to `1.6`), Inception (`2.1` to `2.7`), Construction (`3.1` to `3.11`), Operation (`4.1` to `4.4`).
   - **Exact State Enums:** Stage `[ ]`/`[-]`/`[?]`/`[R]`/`[x]`/`[S]`, Stage Plan `EXECUTE`/`SKIP`, Phase `Pending`/`Active`/`Verified`/`Skipped`, Workflow `Running`/`Completed`/`Archived`/`parked`, Validity `current`/`stale`/`needs revalidation`/`untracked`.
   - **11 Directives & 9 `ask` Types:** `present-gate`, `ask` (`scope-confirm`, `intent-pick`, `new-work-routing`, `project-type`, `plan-approval`, `package-approval`, `unit-claim`, `unit-paused`, `guard-recovery`), `parked`, `run-stage`, `dispatch-subagent`, `invoke-swarm`, `load-steering`, `print`, `notice`, `done`, `error`.
4. **Pure-Luau Isolation in `plugin/`.** The Tern plugin remains 100 percent pure Luau with zero localhost HTTP dependencies (`G5` conformance gate), while `studio/` shares `protocol/aidlc.ts` and `.tern-aidlc.json` alongside it.
5. **Cryptographic Read-Only Observer Guarantee on `/collab`.** Observer (`--view`) links expose live progress and artifacts to senior leadership with server-enforced HTTP `403` protection against accidental prompts or state mutations.
