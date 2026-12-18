import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { PluginConfig } from "../../protocol/aidlc";

export interface StudioResolvedConfig extends PluginConfig {
  rootPath: string;
  port: number;
  agentCmd: string;
}

function readJsonSafe(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isAidlcRoot(dir: string, rootName: string): boolean {
  const root = join(dir, rootName);
  if (!isDir(root)) return false;
  return (
    existsSync(join(root, "spaces")) ||
    existsSync(join(root, "active-space")) ||
    existsSync(join(root, "scopes"))
  );
}

export function discoverWorkspace(
  startDir: string,
  preferredRoot?: string
): { workspace: string; detectedRoot: string } {
  const candidates: string[] = [];
  if (preferredRoot && preferredRoot.trim() !== "") {
    candidates.push(preferredRoot.trim());
  }
  if (!candidates.includes("aidlcx")) candidates.push("aidlcx");
  if (!candidates.includes("aidlc")) candidates.push("aidlc");

  let cur = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    const cfgFile = readJsonSafe(join(cur, ".tern-aidlc.json"));
    if (cfgFile && typeof cfgFile.rootDir === "string" && cfgFile.rootDir.trim() !== "") {
      return { workspace: cur, detectedRoot: cfgFile.rootDir.trim() };
    }
    for (const rootName of candidates) {
      if (isAidlcRoot(cur, rootName)) {
        return { workspace: cur, detectedRoot: rootName };
      }
    }
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }

  return {
    workspace: resolve(startDir),
    detectedRoot: preferredRoot && preferredRoot.trim() !== "" ? preferredRoot.trim() : "aidlcx",
  };
}

export function resolveStudioConfig(
  cwdHint?: string,
  overrides?: Partial<StudioResolvedConfig>
): StudioResolvedConfig {
  const repoDefaultSample = resolve(import.meta.dir, "..", "..", "fixtures", "sample-workspace");
  const envWs = (process.env.TERN_AIDLC_WORKSPACE || "").trim();
  const envRoot = (process.env.TERN_AIDLC_ROOT || "").trim();
  const envPrefix = (process.env.TERN_AIDLC_PREFIX || "").trim();
  const envCli = (process.env.TERN_AIDLC_CLI || "").trim();
  const envPort = Number(process.env.AIDLC_STUDIO_PORT || "4320");
  const envAgentCmd = (process.env.AIDLC_AGENT_CMD || "").trim();

  const rawStart =
    overrides?.workspace?.trim() ||
    envWs ||
    cwdHint?.trim() ||
    process.cwd();

  const preferredRoot = overrides?.rootDir?.trim() || envRoot || undefined;
  let { workspace, detectedRoot } = discoverWorkspace(rawStart, preferredRoot);

  // If invoked from repo root where no aidlcx/ sits directly, fall back cleanly to fixtures/sample-workspace
  if (
    !overrides?.workspace &&
    !envWs &&
    !isAidlcRoot(workspace, detectedRoot) &&
    existsSync(join(repoDefaultSample, "aidlcx"))
  ) {
    workspace = repoDefaultSample;
    detectedRoot = preferredRoot || "aidlcx";
  }

  const fileCfg = readJsonSafe(join(workspace, ".tern-aidlc.json")) || {};

  const rootDir =
    overrides?.rootDir?.trim() ||
    envRoot ||
    (typeof fileCfg.rootDir === "string" && fileCfg.rootDir.trim() ? fileCfg.rootDir.trim() : "") ||
    detectedRoot;

  let commandPrefix =
    overrides?.commandPrefix?.trim() ||
    envPrefix ||
    (typeof fileCfg.commandPrefix === "string" && fileCfg.commandPrefix.trim()
      ? fileCfg.commandPrefix.trim()
      : "") ||
    `/${rootDir}`;

  if (!commandPrefix.startsWith("/")) {
    commandPrefix = `/${commandPrefix}`;
  }

  const cliBin =
    overrides?.cliBin?.trim() ||
    envCli ||
    (typeof fileCfg.cliBin === "string" && fileCfg.cliBin.trim() ? fileCfg.cliBin.trim() : "") ||
    rootDir;

  return {
    workspace,
    rootDir,
    rootPath: join(workspace, rootDir),
    commandPrefix,
    cliBin,
    port: overrides?.port || (Number.isFinite(envPort) && envPort > 0 ? envPort : 4320),
    agentCmd: overrides?.agentCmd || envAgentCmd || "omp",
  };
}
