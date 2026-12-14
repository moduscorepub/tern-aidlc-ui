import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Structural repository hygiene check:
 * Ensures zero absolute home directory paths, private key headers, or hardcoded credentials
 * exist anywhere in tracked repository source files.
 */

const ROOT = resolve(import.meta.dir, "..");
const SKIP_DIRS = new Set([".git", "node_modules", "screenshots", "dist", "__pycache__"]);
const SKIP_FILES = new Set(["tern.d.luau", "bun.lock"]);

const FORBIDDEN_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "macOS absolute home path", re: /\/Users\/[A-Za-z0-9._-]+/ },
  { label: "Linux absolute home path", re: /\/home\/[A-Za-z0-9._-]+/ },
  { label: "Private key material", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: "GitHub personal/OAuth token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
];

function scan(dir: string, hits: string[]) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      scan(full, hits);
    } else if (st.isFile()) {
      const rel = relative(ROOT, full);
      const raw = readFileSync(full, "utf-8");
      const lines = raw.split("\n");
      lines.forEach((line, idx) => {
        for (const pat of FORBIDDEN_PATTERNS) {
          if (pat.re.test(line)) {
            hits.push(`${rel}:${idx + 1} [${pat.label}]: ${line.trim()}`);
          }
        }
      });
    }
  }
}

const hits: string[] = [];
scan(ROOT, hits);
if (hits.length > 0) {
  console.error("Repository hygiene audit failed:\n" + hits.join("\n"));
  process.exit(1);
}
console.log("[PASS] Repository hygiene audit: 0 absolute paths or secret patterns found.");
