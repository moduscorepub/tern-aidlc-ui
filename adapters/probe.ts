import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Non-destructive Workspace Probe CLI.
 * Scans any target repository (including a custom or diverged AI-DLC fork) and emits
 * a Day-1 Read-Only Observer `.aidlc/adapter-mapping.json` draft without modifying
 * existing repository files.
 *
 * Usage:
 *   bun run probe <target-repo-dir> [--write]
 */

function walkShallow(dir: string, maxDepth = 4, depth = 0, out: string[] = []): string[] {
  if (depth > maxDepth || !existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules" || name === "dist" || name === "target") continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkShallow(full, maxDepth, depth + 1, out);
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function detectCliBinaries(): string[] {
  const candidates = ["aidlc", "tern"];
  const found: string[] = [];
  for (const bin of candidates) {
    const res = Bun.spawnSync(["which", bin], { stdout: "pipe", stderr: "ignore" });
    if (res.exitCode === 0) found.push(bin);
  }
  return found;
}

function detectQuestionFormat(files: string[], root: string) {
  for (const abs of files) {
    const rel = relative(root, abs);
    if (!/\.(md|markdown)$/i.test(rel)) continue;
    if (!/question|clarif|decision|intake/i.test(rel)) continue;
    const raw = readFileSync(abs, "utf-8").slice(0, 65536);
    if (/\[Answer\]:/i.test(raw)) {
      return {
        questionsFile: rel,
        questionHeading: "^##+%s+Q(%d+)[:.]%s*(.+)$",
        optionBullet: "^%-%s*%[([ xX])%]%s*(.+)$",
        answerMarker: "^%[Answer%]:%s*(.*)$",
      };
    }
  }
  return null;
}

function detectStateFile(files: string[], root: string): string | null {
  for (const abs of files) {
    const rel = relative(root, abs);
    if (/aidlc.*state\.(json|md|yaml|yml)$/i.test(rel)) return rel;
  }
  return null;
}

function detectProtectedFences(files: string[], root: string) {
  const fences: Array<{ glob: string; policy: "read_only_fence" }> = [];
  for (const abs of files) {
    const rel = relative(root, abs);
    if (/(readonly|read_only|protected)/i.test(rel)) {
      fences.push({ glob: rel, policy: "read_only_fence" });
    }
  }
  return fences.slice(0, 12);
}

function main() {
  const args = process.argv.slice(2);
  const targetArg = args.find((a) => !a.startsWith("--"));
  const shouldWrite = args.includes("--write");

  if (!targetArg) {
    console.error("Usage: bun run probe <target-repo-dir> [--write]");
    process.exit(1);
  }

  const targetRoot = resolve(targetArg);
  if (!existsSync(targetRoot)) {
    console.error(`Target directory does not exist: ${targetRoot}`);
    process.exit(1);
  }

  const files = walkShallow(targetRoot, 4);
  const bins = detectCliBinaries();
  const qFmt = detectQuestionFormat(files, targetRoot);
  const stateFile = detectStateFile(files, targetRoot);
  const defaultFences = detectProtectedFences(files, targetRoot);

  const mapping = {
    schema: 1,
    engineDisplayName: "Workspace AI-DLC",
    writeMode: "read_only_observer",
    discovery: {
      cliCandidatesDetected: bins,
      questionsFile: qFmt?.questionsFile ?? "aidlc-docs/inception/requirements-questions.md",
      stateFile: stateFile ?? "aidlc-docs/aidlc-state.json",
    },
    parsers: {
      questionPattern: qFmt
        ? {
            questionHeading: qFmt.questionHeading,
            optionBullet: qFmt.optionBullet,
            answerMarker: qFmt.answerMarker,
          }
        : {
            questionHeading: "^##+%s+Q(%d+)[:.]%s*(.+)$",
            optionBullet: "^%-%s*%[([ xX])%]%s*(.+)$",
            answerMarker: "^%[Answer%]:%s*(.*)$",
          },
      regimeMap: {
        inception: ["init", "detect", "ideation", "requirements", "stories", "design", "planning"],
        construction: ["units", "bolts", "functional", "codegen", "build", "test"],
        operations: ["release", "ops", "audit", "deploy"],
      },
      unknownStageFallback: {
        regime: "inception",
        renderAs: "artifact_slot",
      },
    },
    topology: {
      autoScanRepo: true,
      overlayFile: ".aidlc/topology.overlay.json",
      defaultFences,
      ignoredGeneratedPaths: ["bun.lock", "package-lock.json", "**/*.tsbuildinfo", ".aidlc/**", "aidlc-docs/**"],
    },
  };

  console.log("=== AI-DLC WORKSPACE PROBE REPORT (NON-DESTRUCTIVE) ===");
  console.log(`Target:         ${targetRoot}`);
  console.log(`Files scanned:  ${files.length}`);
  console.log(`CLI binaries:   ${bins.join(", ") || "none"}`);
  console.log(`State file:     ${stateFile ?? "(none detected — fallback template)"}`);
  console.log(`Questions file: ${qFmt?.questionsFile ?? "(none detected — fallback template)"}`);
  console.log(`Auto fences:    ${defaultFences.length}`);
  console.log("\nDraft adapter-mapping.json (writeMode: read_only_observer):");
  console.log(JSON.stringify(mapping, null, 2));

  if (shouldWrite) {
    const outDir = join(targetRoot, ".aidlc");
    const outPath = join(outDir, "adapter-mapping.json");
    if (existsSync(outPath)) {
      console.error(`\nRefusing to overwrite existing ${outPath}. Remove or back it up first.`);
      process.exit(1);
    }
    mkdirSync(outDir, { recursive: true });
    writeFileSync(outPath, JSON.stringify(mapping, null, 2) + "\n", "utf-8");
    console.log(`\nWrote Day-1 Read-Only Observer mapping to ${outPath}`);
    console.log(`Launch in Tern:\n  TERN_AIDLC_MODE=declarative TERN_AIDLC_WORKSPACE=${targetRoot} tern`);
  } else {
    console.log("\nDry-run only (0 bytes written). Pass --write to save .aidlc/adapter-mapping.json.");
  }
}

main();
