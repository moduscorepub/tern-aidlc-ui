# Tern AI-DLC UI — Intention Charter v1.0

## North Star
Provide an engine-agnostic, clickable, visual AI-DLC operating surface inside Tern where a cross-functional team (Business + Architecture + Engineering) collaborates via Role Lenses over one canonical Intent-Anchored Delta Topology, locks Intent and Executable Topology Fences once upfront, and lets autonomous coding agents execute Construction — pausing only on mechanically detected drift or verification failures.

## Ten Invariants
1. **Engine-Agnostic UI Shell:** `plugin/host.luau` and `plugin/window.luau` contain zero engine-specific file paths, zero `if adapter == ...` branches, and zero hard-coded stage lists.
2. **Pure-Luau First, Zero-Port Escape Hatch:** Default adapters run directly inside Tern's embedded Luau VM via declarative `adapter-mapping.json` (zero external runtime and zero open localhost ports), with zero-port `stdio` (`tern.process.spawn`) and local `HTTP/NDJSON` as transport escape hatches over identical Protocol v1.
3. **Plan-Once, Execute-Autonomous:** Human clicks seal Intent + Topology Fences once upfront (dual SHA-256 `intentHash` + `topologyHash`); post-lock Construction runs autonomously via `cx.agents` and interrupts only on mechanical drift or failed checks.
4. **Single Graph, Three Role Lenses:** `business`, `architecture`, and `engineering` lenses project the same canonical graph and state without splitting truth.
5. **Six Universal Interaction Primitives:** `choice_card`, `tuner_set`, `scenario_matrix`, `artifact_slot`, `gate_lock`, and `custom_actions`. Unknown future stages degrade gracefully to `artifact_slot` without crashing.
6. **Intent-Anchored Delta Topology + 1-Hop Halo:** Active viewport renders touched nodes plus their 1-hop upstream/downstream blast-radius halo, capped at <= 16 unclustered primary nodes on deterministic lanes.
7. **Executable Topology Fences:** Marking a node `read_only_fence` or an edge `zero_data_barrier` compiles directly into runtime `forbiddenPaths` and `watchedContracts` enforced via `cx.git:status` on `agent_finished`.
8. **Dual-Surface Topology:** `tern-aidlc-ui.atlas` (`tern.block`) is the primary clickable 4-zoom topology surface; `cx.whiteboard` is its incrementally synced spatial twin (`nodeId <-> shapeId`, camera pan `op="show"`, pull-from-selection via `read().selection`).
9. **Bidirectional CLI <-> UI & Event-Driven Watchdog:** Command Lens (`tern.lens.define`) syncs CLI checks into the atlas; `tern.on("agent_finished")` + `tern.carly` enforce zero-polling drift checks and share locked intent context.
10. **Append-Only Time-Scrubber & Honest Provenance:** Every lock, wave, drift pause, override, and release appends an immutable revision scrubbable across time, preserving explicit `NULL` for unverified links.

## Six Outlawed Drift Failure Modes (Enforced by `tck/verify.ts`)
1. Engine leakage into Luau UI shell (`host.luau` / `window.luau`)
2. Prompt-chat relapse
3. Dashboard theater (dead buttons or unbacked mock state)
4. Spaghetti topology (> 16 unclustered nodes or non-deterministic layouts)
5. Role alienation (git/glob/stack traces leaking into Business lens, or hidden diffs in Engineering lens)
6. Silent methodology distortion (dropping or crashing on unknown stages)
