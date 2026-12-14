#!/usr/bin/env python3
"""Live Tern E2E verification suite for tern-aidlc-ui.
Proves the identical unmodified Luau plugin across two standalone adapters:
  Part A: Pure-Luau DeclarativeAdapter (zero external runtime, zero ports, real git repo)
  Part B: SampleServiceAdapter over zero-port --stdio pipe
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIR = ROOT / "plugin"
LOCAL_TERN = Path.home() / ".local" / "bin" / "tern"
TERN_BIN = os.environ.get("TERN_BIN") or (str(LOCAL_TERN) if LOCAL_TERN.exists() else "tern")
ATLAS = '.sf-main[data-surface="plugin.tern-aidlc-ui.atlas"]'
WB = '.sf-main[data-surface="plugin.tern-aidlc-ui.workbench"]'


class TernSession:
    def __init__(self, tmp: Path, cwd: Path, env_extra: dict[str, str], theme: str = "light"):
        self.tmp = tmp
        self.cwd = cwd
        stamp = int(time.time() * 1000)
        self.sock = tmp / f"win-{theme}-{stamp}.sock"
        self.daemon = tmp / f"host-{theme}-{stamp}.sock"
        self.cfg = tmp / f"cfg-{theme}-{stamp}"
        self.cfg.mkdir(parents=True, exist_ok=True)
        settings = {"theme": "Dark"} if theme == "dark" else {"theme_light": "light-catppuccin"}
        (self.cfg / "settings.json").write_text(json.dumps(settings))
        self.stderr_log = tmp / f"tern-{theme}-{stamp}.log"
        self.env = dict(
            os.environ,
            TERN_CONFIG_DIR=str(self.cfg),
            TERN_DAEMON_SOCKET=str(self.daemon),
            **env_extra,
        )
        self.proc = None

    def tern(self, *args: str) -> str:
        return subprocess.check_output([TERN_BIN, *args], cwd=self.tmp, env=self.env, text=True, timeout=15)

    def ctl(self, *args: str) -> str:
        return self.tern("ctl", "--control", str(self.sock), *args)

    def start(self, width: int = 1480, height: int = 1020):
        self.tern("plugin", "link", str(PLUGIN_DIR), "--json")
        self._log_fp = open(self.stderr_log, "w")
        self.proc = subprocess.Popen(
            [TERN_BIN, "--control", str(self.sock), "--dir", str(self.cwd)],
            env=self.env,
            cwd=self.tmp,
            stdout=subprocess.DEVNULL,
            stderr=self._log_fp,
        )
        for _ in range(90):
            if self.sock.exists() or self.proc.poll() is not None:
                break
            time.sleep(0.1)
        assert self.sock.exists() and self.proc.poll() is None, f"Tern failed:\n{self.stderr_log.read_text()}"
        self.ctl("window-focus", "on")
        self.ctl("reduce-motion", "on")
        self.ctl("resize", str(width), str(height))
        self.ctl("wait", "450")
        if "macOS permissions" in self.ctl("tree"):
            self.ctl("key", "Escape")
        plist = json.loads(self.tern("plugin", "list", "--json"))
        assert not plist.get("problems"), f"Tern plugin problems: {plist['problems']}"

    def nodes(self, selector: str = ".aidlc .sf-el"):
        return json.loads(self.ctl("tree", selector))["nodes"]

    def expect(self, text: str, selector: str = ".aidlc .sf-el", contains: bool = False, timeout: float = 5.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            for n in self.nodes(selector):
                t = n.get("text") or ""
                if (contains and text in t) or (not contains and t == text):
                    return n
            time.sleep(0.1)
        seen = [n.get("text") for n in self.nodes(selector) if n.get("text")][:40]
        raise AssertionError(f"Expected {text!r} in {selector}; saw: {seen}")

    def click(self, selector: str):
        self.ctl("click", selector)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                self.ctl("quit")
                self.proc.wait(timeout=2)
            except Exception:
                self.proc.kill()
                self.proc.wait()
        if hasattr(self, "_log_fp"):
            self._log_fp.close()
        subprocess.run(["pkill", "-f", str(self.daemon)], capture_output=True)


def init_git_repo(repo: Path):
    for args in [
        ["git", "init", "-q"],
        ["git", "config", "user.email", "test@example.invalid"],
        ["git", "config", "user.name", "Test"],
        ["git", "add", "."],
        ["git", "commit", "-q", "-m", "baseline"],
    ]:
        subprocess.check_call(args, cwd=repo)


def verify_part_a_pure_luau(tmp: Path):
    repo = tmp / "ref-repo"
    shutil.copytree(ROOT / "fixtures" / "reference-repo", repo)
    init_git_repo(repo)

    sess = TernSession(tmp, repo, {"TERN_AIDLC_MODE": "declarative", "TERN_AIDLC_WORKSPACE": str(repo)}, theme="light")
    try:
        sess.start()
        sess.ctl("plugins", "run", "plugin.tern-aidlc-ui.open-atlas")
        sess.expect("Reference AI-DLC")
        sess.expect("Checkout Burst Rate Limiter")
        sess.expect("38 untouched baseline subsystems hidden outside 1-hop blast radius")

        sess.click(f"{ATLAS} .node-card.dashed")
        sess.click(f"{ATLAS} .nav-strip .cta")
        sess.expect("Daily operations burst summary", f"{WB} .sf-el")
        sess.click(f"{WB} .prim-card:nth-child(2) .opt-btn:nth-of-type(1)")
        sess.ctl("wait", "250")
        sess.click(f"{WB} .prim-card:nth-child(3) .opt-btn:nth-of-type(1)")
        sess.ctl("wait", "250")
        q_disk = (repo / "aidlc-docs" / "inception" / "requirements-questions.md").read_text()
        assert "Preserve this header comment verbatim" in q_disk
        assert "log anonymized burst counts" in q_disk
        assert "closed-enum visual and threshold blueprint" in q_disk

        sess.click(f"{WB} .prim-card:nth-child(5) .seg-btn:nth-child(2)")
        sess.ctl("wait", "150")
        sess.click(f"{WB} .prim-card:nth-child(5) .cta")
        sess.ctl("wait", "200")
        sess.click(f"{WB} .prim-card:nth-child(5) .seg-btn:nth-child(3)")
        sess.ctl("wait", "150")
        sess.click(f"{WB} .prim-card:nth-child(5) .cta")
        sess.expect("3/3 verified", f"{WB} .sf-el")

        sess.click(f"{ATLAS} .role-bar .seg-btn:nth-child(2)")
        sess.click(f"{ATLAS} .zoom-bar .tab:nth-child(2)")
        sess.expect("Read-Only Billing Adapter", f"{ATLAS} .sf-el")
        sess.click(f"{ATLAS} .node-card.dashed")
        sess.click(f"{ATLAS} .nav-strip .soft:first-child")
        sess.ctl("wait", "250")
        assert len(sess.nodes(f"{ATLAS} .node-card.downstream")) >= 1
        assert len(sess.nodes(f"{ATLAS} .node-card.upstream")) >= 1

        sess.ctl("plugins", "run", "plugin.tern-aidlc-ui.sync-whiteboard")
        sess.ctl("wait", "500")
        sess.ctl("canvas", "wait")

        sess.ctl("tab", "prev")
        sess.click(f"{ATLAS} .role-bar .seg-btn:nth-child(3)")
        sess.click(f"{ATLAS} .zoom-bar .tab:nth-child(3)")
        sess.expect("Dual SHA-256 Lock Gate", f"{ATLAS} .sf-el")
        sess.click(f"{ATLAS} .lane-col:nth-child(2) .node-card")
        sess.expect("Lock Intent & Topology", f"{WB} .sf-el")
        sess.click(f"{WB} .prim-card .cta")
        sess.expect("Confirm Lock Intent & Topology", f"{WB} .sf-el")
        sess.click(f"{WB} .prim-card .cta")
        sess.expect("Sealed & Active", f"{WB} .sf-el")
        assert (repo / ".aidlc" / "lock-manifest.json").is_file()

        protected = repo / "src" / "protected_readonly.ts"
        protected.write_text("export const writeBackPermitted = true;\n")
        sess.ctl("plugins", "run", "plugin.tern-aidlc-ui.check-drift")
        sess.expect("MECHANICAL DRIFT INTERRUPT · UNIT PAUSED", f"{ATLAS} .sf-el", timeout=6.0)
        sess.expect("Offending Diff · src/protected_readonly.ts", f"{WB} .sf-el")

        sess.click(f"{ATLAS} .banner.crimson .soft")
        sess.ctl("wait", "600")
        assert "writeBackPermitted = false" in protected.read_text()

        sess.click(f"{ATLAS} .scrubber .rev-dot:first-of-type")
        sess.expect("Time-Scrubber Preview · Viewing historical revision r1", f"{ATLAS} .sf-el")
        print("[PASS] Part A: Pure-Luau DeclarativeAdapter E2E verified", flush=True)
    finally:
        sess.stop()


def verify_part_b_sample_stdio(tmp: Path):
    stdio_cmd = f"bun run {ROOT / 'adapters' / 'sample-service-adapter.ts'} --stdio"
    env_extra = {"TERN_AIDLC_MODE": "stdio", "TERN_AIDLC_STDIO_CMD": stdio_cmd}

    sess = TernSession(tmp, ROOT, env_extra, theme="light")
    try:
        sess.start()
        sess.ctl("plugins", "run", "plugin.tern-aidlc-ui.open-atlas")
        sess.expect("Service Mesh Engine", timeout=8.0)
        sess.expect("US-East · Core")
        sess.click(f"{ATLAS} .zoom-bar .tab:nth-child(2)")
        sess.expect("Event Sources", f"{ATLAS} .sf-el")
        sess.click(f"{ATLAS} .addendum-bar .pill-btn:nth-child(4)")
        sess.expect("Intent-to-Evidence Cryptographic Lineage", f"{ATLAS} .sf-el")
        sess.expect("NULL", f"{ATLAS} .sf-el")
        print("[PASS] Part B: SampleServiceAdapter (--stdio) E2E verified", flush=True)
    finally:
        sess.stop()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tern-aidlc-ui-e2e-", dir="/tmp") as scratch:
        tmp = Path(scratch)
        verify_part_a_pure_luau(tmp)
        verify_part_b_sample_stdio(tmp)
    print("\nALL LIVE TERN E2E VERIFICATIONS PASSED.")
