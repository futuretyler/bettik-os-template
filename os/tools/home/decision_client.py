"""Persistent JSON-lines client connecting os/bin/os to the Blood WebAssembly decision engine."""
import atexit
import json
import subprocess
from pathlib import Path

_NODE = Path(__file__).resolve().with_name("node.sh")
_BRIDGE = Path(__file__).resolve().parents[1] / "decision/bridge.mjs"
_PROC = None


def _close():
    global _PROC
    proc, _PROC = _PROC, None
    if proc is None:
        return
    try:
        if proc.stdin:
            proc.stdin.close()
        proc.wait(timeout=2)
    except (OSError, subprocess.SubprocessError):
        proc.kill()


atexit.register(_close)


def _ensure():
    global _PROC
    if _PROC is not None and _PROC.poll() is None:
        return _PROC
    _PROC = subprocess.Popen(
        [str(_NODE), "--disable-warning=ExperimentalWarning", str(_BRIDGE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    return _PROC


def decide(fn, *args):
    """Invoke an allowlisted Blood decision function with typed facts (enums, counts, flags)."""
    proc = _ensure()
    try:
        proc.stdin.write(json.dumps({"fn": fn, "args": list(args)}) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
    except OSError as error:
        _close()
        raise ValueError(f"Decision engine bridge failed: {error}") from None
    if not line:
        err = proc.stderr.read().strip() if proc.stderr else ""
        _close()
        raise ValueError(err or "Decision engine bridge exited unexpectedly.")
    reply = json.loads(line)
    if not reply.get("ok"):
        raise ValueError(reply.get("error") or "Invalid decision engine call.")
    return reply["value"]
