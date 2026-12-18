# Tern AI-DLC UI (`tern-aidlc-ui`)

Two coordinated, zero-invention user interfaces for **AI-DLC 1.0.55** workspaces that read the same on-disk `<rootDir>/` record simultaneously and route every state-advancing click through the canonical `HUMAN_TURN` loop:

1. **Native Tern 0.9.33 Luau Plugin (`plugin/`).** Runs inside Tern's embedded Luau VM with zero localhost ports and zero external runtime dependencies.
2. **Parallel Browser Dynamic UI Studio & Encrypted `/collab` Relay (`studio/`).** Runs via `bun run studio` (zero external npm runtime dependencies) for senior leadership demos, Product and Business Analyst sign-off, Devin Desktop live preview panes, and mobile `/collab` QR code sessions.

---

## 1. Parallel Browser Dynamic UI Studio & `/collab` Relay (`studio/`)

Start the Studio on `http://127.0.0.1:4320` (or pass `--lan` so phones on the same network can scan the `/collab` QR codes):

```bash
bun run studio
# Or bind on LAN for conference-room QR scanning:
bun run studio:lan
```

### Key Studio Capabilities

- **Cross-Role `/collab` Sign-Off & Read-Only Executive QR Links.** Mints zero-knowledge `AES-256-GCM` `#k=` fragment links with server-enforced capability tokens:
  - **Executive Observer (`--view`).** Scannable SVG QR code that gives senior leaders a live mobile or browser feed of phases, artifacts, and sensors while enforcing HTTP `403` (`observer_read_only`) against any prompt or mutation.
  - **Role-Scoped Approvers.** Dedicated links for Product Approvers (`*-questions.md` and spec gates), Second Reviewers (`1.0.55` shared-intent Draft PR formal gates), Release Managers (`deploy --yes` confirmations), and Unit Swarm Pairs.
- **Native Agent HTML `<form>` & Mobile Swipe-Deck Payloads.** Compiles open `*-questions.md` decisions, `present-gate` choices, and all 9 `ask` types into semantic HTML `<form>` (`<fieldset>`, `<legend>`, `<input>`, `<textarea>`) and mobile Swipe-Deck cards (`{ t: "ui-request" }`).
- **Stage-Tailored Dynamic UI Artifacts.**
  - `build` and `discover`: Interactive Specification Simulator (live 50-client HTTP `504` retry collision and recovery model reacting to `Q1` choices) plus executable `TC-001` and `TC-002` probes.
  - `test` to `fix`: Classified `TF-n` finding triage deck with one-click handoff into `fix` and a visual `1.0.53` pinned failing regression baseline card (`TS-1` red before edit, green after approval).
  - `review`: Multi-lens PR seam coverage canvas mapped against `codekb/`.
  - `deploy`: Six-document release rehearsal board with an explicit `--yes` production confirmation lock appending to `deploy-ledger.jsonl`.
- **Click-to-Steer (`QuotedArtifact` Pinning).** Pin any artifact card, simulator panel, test case, unit node, or `codekb/` file to attach exact file and line coordinates to an in-place Click-4 plain-words redirect without rerunning completed stages.
- **Multiplayer Unit Board (`1.0.54` and `1.0.55`) & Portable Team Workspace (`aidlcx-team-sync`).** Displays `U1..Un` dependencies, Git unit leases (`team take --unit`), hidden-ref shift handoffs (`team handoff --to`), Draft PR formal gate co-signing, active local `omp collab list` rooms, and the live Squad Action Queue folded directly from portable `active/*/intent.json`, per-actor `events/*.jsonl`, `construction/units/*/code-binding.json`, `HANDOFF.md`, and `.local/drafts/*` records (`GET /api/studio/team-workspace`).
- **Top-Bar Loop Transport Switcher.** Flip live between `Guided Replay` (instant sandboxed disk transitions for zero-wait executive pitches, with one-click reset), `Live Agent PTY` (real Python-stdlib PTY hosting your configured agent CLI and all 19 `aidlc-*` hooks), and `Attached Pane` (`tmux` or Tern).

---

## 2. Native Tern 0.9.33 Luau Plugin (`plugin/`)

```bash
tern plugin link ./plugin
tern plugin list --json
```

Open from the Tern Command Palette:
- **AI-DLC: Open Run Control**
- **AI-DLC: Open Team Workspace**
- **AI-DLC: Start New Run (Pick Scope)**
- **AI-DLC: Stand-Alone & Utility Commands**
- **AI-DLC: Bind Target Agent Pane**
- **AI-DLC: Draw Run & Unit Map on Whiteboard**
- **AI-DLC: Configure Root Dir & Command Prefix**

---

## 3. Shared Workspace Configuration

Both `plugin/` and `studio/` discover `<rootDir>/` (default `aidlcx`, falling back to `aidlc`) automatically or read `.tern-aidlc.json` at the workspace root:

```json
{
  "rootDir": "aidlcx",
  "commandPrefix": "/aidlcx",
  "cliBin": "aidlcx"
}
```

Environment overrides:
- `TERN_AIDLC_WORKSPACE` sets the workspace root directory.
- `TERN_AIDLC_ROOT` sets the record folder name (default `aidlcx`).
- `TERN_AIDLC_PREFIX` sets the slash command prefix (default `/aidlcx`).
- `TERN_AIDLC_CLI` sets the CLI binary name (default `aidlcx`).
- `AIDLC_STUDIO_PORT` sets the Studio HTTP port (default `4320`).
- `AIDLC_AGENT_CMD` sets the CLI binary launched in `Live Agent PTY` mode (default `omp`).

---

## 4. Verification

```bash
bun run verify
```

Runs strict TypeScript checking (`typecheck`), repository hygiene (`audit:clean`), all 5 pure-Luau conformance gates (`tck`), all 9 Studio and `/collab` end-to-end gates (`verify:studio`), and live Tern 0.9.33 desktop window verification (`verify:e2e`).
