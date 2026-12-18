#!/usr/bin/env python3
"""Live Tern 0.9.33 E2E verification for tern-aidlc-ui (AI-DLC 1.0.55)."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_SRC = ROOT / "fixtures" / "sample-workspace"
LOCAL_TERN = Path.home() / ".local" / "bin" / "tern"
TERN_BIN = os.environ.get("TERN_BIN") or (str(LOCAL_TERN) if LOCAL_TERN.exists() else "tern")


def run_e2e(tmp: Path, custom_root: str = "aidlcx", custom_prefix: str = "/aidlcx"):
    ws = tmp / "workspace"
    shutil.copytree(FIXTURE_SRC, ws)
    if custom_root != "aidlcx":
        (ws / "aidlcx").rename(ws / custom_root)

    sock = tmp / "win.sock"
    cfg = tmp / "cfg"
    cfg.mkdir()
    (cfg / "settings.json").write_text(json.dumps({"theme_dark": "dark-catppuccin"}))

    env = dict(
        os.environ,
        TERN_CONFIG_DIR=str(cfg),
        TERN_DAEMON_SOCKET=str(tmp / "host.sock"),
        TERN_AIDLC_WORKSPACE=str(ws),
        TERN_AIDLC_ROOT=custom_root,
        TERN_AIDLC_PREFIX=custom_prefix,
    )

    window = None

    def tern(*args):
        return subprocess.check_output([TERN_BIN, *args], cwd=ws, env=env, text=True, timeout=20)

    def ctl(*args):
        return tern("ctl", "--control", str(sock), *args)

    def nodes(selector=".aidlc .sf-el"):
        return json.loads(ctl("tree", selector))["nodes"]

    def expect_text(needle: str, selector=".aidlc .sf-el", contains: bool = False):
        for _ in range(40):
            for node in nodes(selector):
                txt = str(node.get("text") or "")
                if (contains and needle in txt) or (not contains and txt == needle):
                    return node
            time.sleep(0.1)
        seen = [str(n.get("text") or "") for n in nodes(selector) if n.get("text")]
        raise AssertionError(f"Missing {needle!r} in {selector}. Seen sample: {seen[:25]}")

    try:
        tern("plugin", "link", str(ROOT / "plugin"), "--json")
        window = subprocess.Popen([TERN_BIN, "--control", str(sock), "--dir", str(ws)], env=env, cwd=ws)
        for _ in range(90):
            if sock.exists() or window.poll() is not None:
                break
            time.sleep(0.1)
        assert sock.exists(), "Tern failed to start control socket"

        ctl("window-focus", "on")
        ctl("reduce-motion", "on")
        ctl("resize", "1460", "1000")
        ctl("wait", "400")
        if "macOS permissions" in ctl("tree"):
            ctl("key", "Escape")

        plist = json.loads(tern("plugin", "list", "--json"))
        assert not plist.get("problems"), f"Plugin load problems: {plist['problems']}"
        plugin_entry = next((p for p in plist.get("plugins", []) if p.get("id") == "tern-aidlc-ui"), None)
        assert plugin_entry and plugin_entry.get("status") == "ready", f"Plugin not ready: {plugin_entry}"

        # 1. Open AI-DLC Run Control block
        ctl("plugins", "run", "plugin.tern-aidlc-ui.open-run")
        expect_text("AI-DLC")
        expect_text("261217-checkout-retry", contains=True)
        expect_text("build")
        expect_text("HUMAN STOP · PRESENT-GATE")
        expect_text("Accept and build on its own")
        expect_text("Specification and Plan")
        expect_text("contract-change-gate", contains=True)

        # 2. Losslessly answer Q1 in requirements-analysis-questions.md
        q_path = ws / custom_root / "spaces/default/intents/261217-checkout-retry/inception/requirements-analysis/requirements-analysis-questions.md"
        before_q = q_path.read_text(encoding="utf-8")
        assert "<!-- Preserved comment: do not drop during patching -->" in before_q
        ctl("click", "button[aria-label='A. Full jitter (uniform 0..cap)']")
        time.sleep(0.4)
        after_q = q_path.read_text(encoding="utf-8")
        assert "[Answer]: A - Full jitter (uniform 0..cap)" in after_q, f"Failed to patch [Answer]: in {q_path}"
        assert "<!-- Preserved comment: do not drop during patching -->" in after_q, "Comment was lost during patch!"
        assert "[Answer]: A - Structured logger and OpenTelemetry counter" in after_q, "Q2 answer was altered!"

        # 3. Verify Jump button uses configured command prefix
        expect_text(f"Jump ({custom_prefix} --stage requirements-analysis)")

        # 4. Toggle Audit drawer & confirm real audit event renders
        ctl("click", "button[aria-label^='Audit (']")
        expect_text("Audit Log & Engine Health")
        expect_text("STAGE_AWAITING_APPROVAL")

        # 5. Switch to Map & Units tab and draw real Whiteboard
        ctl("click", "button[aria-label='Map & Units']")
        expect_text("Run Stage Graph (build)")
        expect_text("Units & Dependencies (2)")
        expect_text("U1 · Idempotency Store Guard")
        expect_text("Space CodeKB Maps (default)")
        ctl("click", "button[aria-label='Draw on Whiteboard']")
        ctl("wait", "450")
        ctl("canvas", "wait")

        print(f"[PASS] Live Tern 0.9.33 E2E passed (rootDir={custom_root}, prefix={custom_prefix})!", flush=True)
    finally:
        if window and window.poll() is None:
            try:
                ctl("quit")
                window.wait(timeout=2)
            except Exception:
                window.kill()
                window.wait()
        subprocess.run(["pkill", "-f", env["TERN_DAEMON_SOCKET"]], capture_output=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tern-aidlc-e2e-", dir="/tmp") as s1:
        run_e2e(Path(s1), custom_root="aidlcx", custom_prefix="/aidlcx")
    with tempfile.TemporaryDirectory(prefix="tern-aidlc-custom-", dir="/tmp") as s2:
        run_e2e(Path(s2), custom_root="custom-dlc", custom_prefix="/custom-dlc")
