import { watch, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  computeWorkspaceSignature,
  loadStudioSnapshot,
  PHASES,
  readArtifactSafe,
  SCOPES,
  STAGES,
  STANDALONE_COMMANDS,
  UTILITY_COMMANDS,
} from "./lib/aidlc_reader";
import { CollabRelayManager } from "./lib/collab_relay";
import { resolveStudioConfig, type StudioResolvedConfig } from "./lib/config";
import {
  TurnTransportController,
  type HumanTurnAction,
  type TransportMode,
} from "./lib/turn_transport";

export interface RunningStudioServer {
  port: number;
  url: string;
  stop: () => void;
}

const WEB_DIR = resolve(import.meta.dir, "web");

async function bundleBrowserEntry(entryFile: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(WEB_DIR, entryFile)],
    target: "browser",
    format: "esm",
    minify: false,
  });
  if (!result.success || result.outputs.length === 0) {
    const logs = result.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to bundle ${entryFile}:\n${logs}`);
  }
  return await result.outputs[0]!.text();
}

function renderIndexHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI-DLC 1.0.55 Dynamic Studio &amp; Collab Relay</title>
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  <div id="studio-root"></div>
  <script type="module" src="/assets/app.js"></script>
</body>
</html>`;
}

function renderCollabGuestHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI-DLC /collab Live Session</title>
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body class="collab-guest-body">
  <div id="collab-root"></div>
  <script type="module" src="/assets/collab_guest.js"></script>
</body>
</html>`;
}

export function startStudioServer(opts?: {
  port?: number;
  hostname?: string;
  workspace?: string;
  rootDir?: string;
  commandPrefix?: string;
  initialMode?: TransportMode;
}): RunningStudioServer {
  const baseCfg = resolveStudioConfig(opts?.workspace, {
    workspace: opts?.workspace,
    rootDir: opts?.rootDir,
    commandPrefix: opts?.commandPrefix,
    port: opts?.port,
  });

  const collab = new CollabRelayManager();
  let selectedIntentOverride: string | undefined;
  const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();

  let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleBroadcast = () => {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      void broadcastFullState();
    }, 35);
  };

  const transport = new TurnTransportController(
    baseCfg,
    opts?.initialMode || "guided-replay",
    scheduleBroadcast
  );

  let fsWatcher: ReturnType<typeof watch> | null = null;
  const rebindWatcher = (cfg: StudioResolvedConfig) => {
    if (fsWatcher) {
      try {
        fsWatcher.close();
      } catch {
        // Ignore
      }
      fsWatcher = null;
    }
    if (existsSync(cfg.rootPath)) {
      try {
        fsWatcher = watch(cfg.rootPath, { recursive: true }, () => {
          scheduleBroadcast();
        });
      } catch {
        // Non-fatal on platforms without recursive watch; signature poller covers it
      }
    }
  };
  rebindWatcher(transport.getEffectiveConfig());

  let lastSig = "";
  const sigInterval = setInterval(() => {
    const cfg = transport.getEffectiveConfig();
    const sig = computeWorkspaceSignature(cfg, selectedIntentOverride);
    if (sig !== lastSig) {
      lastSig = sig;
      scheduleBroadcast();
    }
  }, 1200);

  async function buildStateEnvelope(originHint?: string, intentOverride?: string) {
    const effCfg = transport.getEffectiveConfig();
    const snap = loadStudioSnapshot(effCfg, intentOverride ?? selectedIntentOverride);
    const collabState = await collab.getState(snap, originHint);
    return {
      snapshot: snap,
      collab: collabState,
      transport: {
        mode: transport.getMode(),
        sourceWorkspace: baseCfg.workspace,
        effectiveWorkspace: effCfg.workspace,
        pty: transport.getPtyConsoleState(),
      },
      catalog: {
        scopes: SCOPES,
        phases: PHASES,
        stages: STAGES,
        standaloneCommands: STANDALONE_COMMANDS,
        utilityCommands: UTILITY_COMMANDS,
      },
    };
  }

  async function broadcastFullState() {
    if (sseControllers.size === 0) return;
    try {
      const payload = await buildStateEnvelope(`http://127.0.0.1:${server.port}`);
      const frame = encoder.encode(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
      for (const ctrl of [...sseControllers]) {
        try {
          ctrl.enqueue(frame);
        } catch {
          sseControllers.delete(ctrl);
        }
      }
    } catch {
      // Ignore transient read race during multi-file write
    }
  }

  let cachedAppJs: string | null = null;
  let cachedGuestJs: string | null = null;
  const isDev = process.env.AIDLC_STUDIO_DEV === "1";

  const hostname = opts?.hostname || process.env.AIDLC_STUDIO_HOST || "127.0.0.1";
  const requestedPort = opts?.port ?? baseCfg.port;

  const server = Bun.serve({
    hostname,
    port: requestedPort,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const originHint = `${url.protocol}//${url.host}`;

      if (req.method === "GET" && url.pathname === "/") {
        return new Response(renderIndexHtml(), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }

      if (req.method === "GET" && url.pathname === "/collab") {
        return new Response(renderCollabGuestHtml(), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }

      if (req.method === "GET" && url.pathname === "/assets/styles.css") {
        const css = readFileSync(join(WEB_DIR, "styles.css"), "utf-8");
        return new Response(css, {
          headers: { "content-type": "text/css; charset=utf-8" },
        });
      }

      if (req.method === "GET" && url.pathname === "/assets/app.js") {
        if (!cachedAppJs || isDev) {
          cachedAppJs = await bundleBrowserEntry("app.ts");
        }
        return new Response(cachedAppJs, {
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
      }

      if (req.method === "GET" && url.pathname === "/assets/collab_guest.js") {
        if (!cachedGuestJs || isDev) {
          cachedGuestJs = await bundleBrowserEntry("collab_guest.ts");
        }
        return new Response(cachedGuestJs, {
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
      }

      if (req.method === "GET" && url.pathname === "/api/studio/state") {
        const intentParam = url.searchParams.get("intent") || undefined;
        if (intentParam) selectedIntentOverride = intentParam;
        const env = await buildStateEnvelope(originHint, intentParam);
        return Response.json(env);
      }

      if (req.method === "GET" && url.pathname === "/api/studio/team-workspace") {
        const effCfg = transport.getEffectiveConfig();
        const snap = loadStudioSnapshot(effCfg, selectedIntentOverride);
        return Response.json({ ok: true, teamWorkspace: snap.teamWorkspace ?? null });
      }

      if (req.method === "GET" && url.pathname === "/api/studio/stream") {
        let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controllerRef = controller;
            sseControllers.add(controller);
            const initial = await buildStateEnvelope(originHint);
            controller.enqueue(
              encoder.encode(`event: state\ndata: ${JSON.stringify(initial)}\n\n`)
            );
          },
          cancel() {
            if (controllerRef) sseControllers.delete(controllerRef);
          },
        });
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          },
        });
      }

      if (req.method === "GET" && url.pathname === "/api/studio/artifact") {
        const target = url.searchParams.get("path") || "";
        const effCfg = transport.getEffectiveConfig();
        const content = readArtifactSafe(effCfg.rootPath, target);
        if (content === null) {
          return Response.json(
            { ok: false, error: { code: "not_found", message: "Artifact not found inside configured root" } },
            { status: 404 }
          );
        }
        return Response.json({ ok: true, path: target, content });
      }

      if (req.method === "POST" && url.pathname === "/api/studio/select-intent") {
        const body = (await req.json()) as { intentId?: string };
        const nextId = (body.intentId || "").trim();
        selectedIntentOverride = nextId || undefined;
        const effCfg = transport.getEffectiveConfig();
        if (nextId && transport.getMode() === "guided-replay") {
          const snap = loadStudioSnapshot(effCfg);
          const activeFile = join(
            effCfg.rootPath,
            "spaces",
            snap.activeSpace || "default",
            "intents",
            "active-intent"
          );
          if (existsSync(join(effCfg.rootPath, "spaces", snap.activeSpace || "default", "intents", nextId))) {
            writeFileSync(activeFile, `${nextId}\n`, "utf-8");
          }
        }
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint, selectedIntentOverride);
        return Response.json({ ok: true, ...env });
      }

      if (req.method === "POST" && url.pathname === "/api/studio/mode") {
        const body = (await req.json()) as { mode?: TransportMode };
        const mode = body.mode;
        if (mode !== "guided-replay" && mode !== "live-pty" && mode !== "attached-pane") {
          return Response.json(
            { ok: false, error: { code: "invalid_mode", message: "Mode must be guided-replay, live-pty, or attached-pane" } },
            { status: 400 }
          );
        }
        const nextCfg = transport.setMode(mode);
        rebindWatcher(nextCfg);
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint);
        return Response.json({ ok: true, ...env });
      }

      if (req.method === "POST" && url.pathname === "/api/studio/reset-sandbox") {
        selectedIntentOverride = undefined;
        const nextCfg = transport.resetSandbox();
        rebindWatcher(nextCfg);
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint);
        return Response.json({ ok: true, ...env });
      }

      if (req.method === "POST" && url.pathname === "/api/studio/turn") {
        const action = (await req.json()) as HumanTurnAction;
        const receipt = await transport.dispatch({
          ...action,
          intentId: action.intentId || selectedIntentOverride,
        });
        if (receipt.activeIntentId) {
          selectedIntentOverride = receipt.activeIntentId;
        }
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint, selectedIntentOverride);
        return Response.json({ ok: receipt.ok, receipt, ...env }, { status: receipt.ok ? 200 : 400 });
      }

      // /collab Encrypted Relay Guest Join & Capability-Gated Turn Submission
      if (req.method === "POST" && url.pathname === "/api/collab/join") {
        const body = (await req.json()) as {
          token?: string;
          guestId?: string;
          displayName?: string;
          unitId?: string;
        };
        const reg = collab.registerGuestHeartbeat({
          token: body.token || "",
          guestId: body.guestId,
          displayName: body.displayName,
          unitId: body.unitId,
        });
        if (!reg) {
          return Response.json(
            {
              ok: false,
              error: {
                code: "invalid_collab_token",
                message: "This /collab link expired or was rotated on handoff.",
              },
            },
            { status: 401 }
          );
        }
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint);
        return Response.json({
          ok: true,
          grant: {
            role: reg.grant.role,
            roleLabel: reg.grant.roleLabel,
            canWrite: reg.grant.canWrite,
          },
          participant: reg.participant,
          snapshot: env.snapshot,
          guestUiPayload: env.collab.guestUiPayload,
          participants: env.collab.participants,
          roomId: env.collab.roomId,
          encryptionCipher: env.collab.encryptionCipher,
        });
      }

      if (req.method === "POST" && url.pathname === "/api/collab/submit") {
        const body = (await req.json()) as {
          token?: string;
          guestId?: string;
          displayName?: string;
          answers?: Array<{
            questionFilePath: string;
            questionId: string;
            optionKey?: string;
            customText?: string;
          }>;
          action?: HumanTurnAction;
        };
        const grant = collab.verifyToken(body.token);
        if (!grant) {
          return Response.json(
            {
              ok: false,
              error: {
                code: "invalid_collab_token",
                message: "Invalid or expired /collab session token.",
              },
            },
            { status: 401 }
          );
        }
        if (!grant.canWrite) {
          return Response.json(
            {
              ok: false,
              error: {
                code: "observer_read_only",
                message:
                  "Observer (--view) links are cryptographically read-only and cannot prompt or mutate the agent.",
              },
            },
            { status: 403 }
          );
        }

        const reg = collab.registerGuestHeartbeat({
          token: grant.token,
          guestId: body.guestId,
          displayName: body.displayName,
        });
        const actorName = reg?.participant.name || body.displayName || grant.roleLabel;

        // Optional batch `[Answer]:` patches submitted from the compiled HTML `<form>` or Swipe-Deck
        const receipts = [];
        if (Array.isArray(body.answers) && body.answers.length > 0) {
          for (const ans of body.answers) {
            const r = await transport.dispatch({
              kind: "patch_answer",
              intentId: selectedIntentOverride,
              questionFilePath: ans.questionFilePath,
              questionId: ans.questionId,
              optionKey: ans.optionKey,
              customText: ans.customText,
              actorName,
              actorRole: `/collab ${grant.roleLabel}`,
            });
            receipts.push(r);
          }
          // Follow batch answers with canonical `"done"` HUMAN_TURN unless an explicit gate action follows
          if (!body.action) {
            const doneReceipt = await transport.dispatch({
              kind: "submit_done",
              intentId: selectedIntentOverride,
              actorName,
              actorRole: `/collab ${grant.roleLabel}`,
            });
            receipts.push(doneReceipt);
          }
        }

        if (body.action) {
          // If the guest is a Second Reviewer settling or approving a formal gate, record co-sign automatically
          if (grant.role === "second_reviewer" && body.action.kind === "settle_gate") {
            await transport.dispatch({
              kind: "co_sign_formal_gate",
              intentId: selectedIntentOverride,
              actorName,
              actorRole: `/collab ${grant.roleLabel}`,
            });
          }
          const actReceipt = await transport.dispatch({
            ...body.action,
            intentId: body.action.intentId || selectedIntentOverride,
            actorName,
            actorRole: `/collab ${grant.roleLabel}`,
          });
          receipts.push(actReceipt);
          if (actReceipt.activeIntentId) selectedIntentOverride = actReceipt.activeIntentId;
        }

        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint, selectedIntentOverride);
        return Response.json({
          ok: true,
          receipts,
          snapshot: env.snapshot,
          guestUiPayload: env.collab.guestUiPayload,
          participants: env.collab.participants,
        });
      }

      if (req.method === "POST" && url.pathname === "/api/collab/rotate") {
        collab.rotateRoom();
        scheduleBroadcast();
        const env = await buildStateEnvelope(originHint);
        return Response.json({ ok: true, collab: env.collab });
      }

      return Response.json({ ok: false, error: { code: "not_found", message: "Route not found" } }, { status: 404 });
    },
  });

  const actualPort = server.port ?? requestedPort;
  return {
    port: actualPort,
    url: `http://${hostname}:${actualPort}`,
    stop: () => {
      clearInterval(sigInterval);
      if (broadcastTimer) clearTimeout(broadcastTimer);
      if (fsWatcher) {
        try {
          fsWatcher.close();
        } catch {
          // Ignore
        }
      }
      transport.shutdown();
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  const lanFlag = process.argv.includes("--lan");
  const srv = startStudioServer({
    hostname: lanFlag ? "0.0.0.0" : undefined,
  });
  console.log(`AI-DLC 1.0.55 Dynamic Studio & /collab Relay listening at ${srv.url}`);
}
