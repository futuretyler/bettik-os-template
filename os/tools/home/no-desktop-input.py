"""Protect the focused window during T3 verify-deploy agent steps.

Codex and Claude send a JSON event to this script before a shell command.
Exit 2 denies the command. The script never runs the command it inspects.
"""

from contextlib import closing
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
from typing import Iterable, Optional, Sequence

SHELLS = {"bash", "dash", "fish", "ksh", "sh", "zsh"}
# Find command boundaries before shlex removes quotes and escapes.
SHELL_SYNTAX = re.compile(r"""\\.|'[^']*'|"(?:\\.|[^"\\])*"|([;&|()\n]+)""", re.DOTALL)
COMMAND_PREFIXES = {"if", "then", "elif", "else", "while", "until", "do", "!", "{"}
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")

KEYSTROKE_PROGRAMS = {"osascript", "osacompile", "cliclick", "xdotool", "ydotool", "wtype", "dotool"}
PROGRAM_PATTERN = "|".join(sorted(KEYSTROKE_PROGRAMS))
KEYSTROKE_WORDS = re.compile(
    rf"\b(?:{PROGRAM_PATTERN}|keystroke|key code|system events|tell application|applescript|"
    r"pyautogui|pynput|(?<![.\w])keyboard\.(?:typewrite|press|send|write)|"
    r"CGEvent(?:CreateKeyboardEvent|Post)|CGEventSource)\b",
    re.I,
)
INTERPRETERS = {"python", "python3", "node", "perl", "ruby", "php", "bun", "deno"}
SCRIPT_LIMIT = 1024 * 1024
WRITE_TARGET = re.compile(r"(?:^|[^0-9&])>>?(?!&)|<<")
WRITE_CODE = re.compile(rf"\b(?:{PROGRAM_PATTERN}|pyautogui|pynput|keystroke|key code|CGEvent)\b", re.I)
DENY = (
    "This command can send a key or click to the focused window. "
    "Use a browser tool bound to the intended tab."
)
T3_DB = Path(os.environ.get("T3_STATE_DB") or Path.home() / ".t3/userdata/statev2.sqlite")


def _verify_agent(event: dict) -> bool:
    # Shared app servers supply a native session ID instead of a T3 thread ID.
    names = {os.environ.get("T3CODE_THREAD_ID", "")}
    for payload in (event, event.get("tool_input")):
        if isinstance(payload, dict):
            for key in ("thread_id", "session_id"):
                value = payload.get(key)
                if isinstance(value, str) and value:
                    names.add(value)
    names.discard("")
    if not names:
        return False
    try:
        with closing(sqlite3.connect(T3_DB.absolute().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
            for name in names:
                if db.execute(
                    "SELECT 1 FROM workflow_steps s JOIN workflow_runs r ON r.run_id = s.run_id "
                    "WHERE s.kind = 'agent' AND r.workflow = 'verify-deploy' AND s.thread_id = ?",
                    (name,),
                ).fetchone():
                    return True
            for name in names:
                if db.execute(
                    "SELECT 1 FROM orchestration_v2_projection_provider_threads p "
                    "JOIN workflow_steps s ON s.thread_id = p.thread_id "
                    "JOIN workflow_runs r ON r.run_id = s.run_id "
                    "WHERE s.kind = 'agent' AND r.workflow = 'verify-deploy' "
                    "AND json_extract(p.payload_json, '$.nativeThreadRef.nativeId') = ?",
                    (name,),
                ).fetchone():
                    return True
    except sqlite3.Error:
        # Preserve the existing fallback. A native session ID alone cannot identify a workflow.
        return any(name.startswith("workflow:") for name in names)
    return False


def _is_tracked(name: str) -> bool:
    # Inspect generated helpers, including untracked scripts inside a checkout.
    folder = os.path.dirname(os.path.abspath(name))
    try:
        answer = subprocess.run(
            ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", folder,
             "ls-files", "--error-unmatch", "--", os.path.abspath(name)],
            capture_output=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return answer.returncode == 0


def _script_text(path_name: str, cwd: str) -> str:
    name = path_name if os.path.isabs(path_name) else os.path.join(cwd, path_name)
    if not os.path.isfile(name) or _is_tracked(name):
        return ""
    try:
        if os.path.getsize(name) > SCRIPT_LIMIT:
            return ""
        with open(name, encoding="utf-8", errors="replace") as f:
            return f.read(SCRIPT_LIMIT)
    except OSError:
        return ""


def _tokenize(command: str) -> list:
    lexer = shlex.shlex(command, posix=True, punctuation_chars="<>")
    lexer.whitespace_split = True
    lexer.commenters = ""
    part = []
    for token in lexer:
        if not part and token in COMMAND_PREFIXES:
            continue
        part.append(token)
    return part


def _command_parts(command: str) -> Iterable:
    start = 0
    for match in SHELL_SYNTAX.finditer(command):
        if match[1]:
            yield _tokenize(command[start:match.start()])
            start = match.end()
    yield _tokenize(command[start:])


def _skip_options(arguments: Sequence, options_with_values: Sequence = ()) -> list:
    index = 0
    valued = set(options_with_values)
    while index < len(arguments):
        argument = arguments[index]
        if ASSIGNMENT.match(argument):
            index += 1
            continue
        if argument == "--":
            return list(arguments[index + 1:])
        if argument in valued:
            index += 2
            continue
        if argument.startswith("-"):
            index += 1
            continue
        return list(arguments[index:])
    return []


def _shell_script(arguments: Sequence) -> Optional[str]:
    for index, argument in enumerate(arguments):
        if argument.startswith("-") and "c" in argument[1:] and index + 1 < len(arguments):
            return arguments[index + 1]
    return None


def _is_helper(cwd: str, name: str) -> bool:
    return os.sep not in name and os.path.isfile(os.path.join(cwd, name))


def _check_part(part: Sequence, depth: int, cwd: str) -> Optional[str]:
    command = _skip_options(part)
    if not command:
        return None

    executable = os.path.basename(command[0])
    arguments = command[1:]

    if executable in {"command", "exec", "nohup"}:
        return _check_part(_skip_options(arguments), depth, cwd)
    if executable in {"sudo", "doas"}:
        wrapped = _skip_options(arguments, ("-C", "-D", "-g", "-p", "-R", "-r", "-T", "-t", "-u", "--chdir", "--group", "--prompt", "--user"))
        return _check_part(wrapped, depth, cwd)
    if executable == "env":
        return _check_part(_skip_options(arguments, ("-C", "-S", "-u", "--chdir", "--split-string", "--unset")), depth, cwd)
    if executable in {"nice", "time"}:
        return _check_part(_skip_options(arguments, ("-n", "--adjustment", "-f", "--format", "-o", "--output")), depth, cwd)
    if executable == "xargs":
        wrapped = _skip_options(arguments, ("-E", "-I", "-L", "-n", "-P", "-s", "--eof", "--max-args", "--max-chars", "--max-lines", "--max-procs", "--replace"))
        return _check_part(wrapped, depth, cwd)

    if executable in KEYSTROKE_PROGRAMS:
        return DENY
    if executable in INTERPRETERS and any(KEYSTROKE_WORDS.search(argument) for argument in arguments):
        return DENY
    if executable in SHELLS:
        script = _shell_script(arguments)
        if script:
            return classify_command(script, depth + 1, cwd)
        path = _skip_options(arguments)
        if path and KEYSTROKE_WORDS.search(_script_text(path[0], cwd)):
            return DENY
    if executable in INTERPRETERS and arguments and not arguments[0].startswith("-"):
        if KEYSTROKE_WORDS.search(_script_text(arguments[0], cwd)):
            return DENY
    if executable == "eval" and arguments:
        return classify_command(" ".join(arguments), depth + 1, cwd)
    if (os.sep in command[0] or _is_helper(cwd, command[0])) and KEYSTROKE_WORDS.search(_script_text(command[0], cwd)):
        return DENY
    return None


def classify_command(command: str, depth: int = 0, cwd: Optional[str] = None) -> Optional[str]:
    if depth > 4:
        return "The nested shell commands exceeded the safety inspection limit."
    folder = cwd or os.getcwd()
    try:
        for part in _command_parts(command):
            reason = _check_part(part, depth, folder)
            if reason:
                return reason
    except ValueError:
        return "The shell command could not be parsed safely."
    if WRITE_TARGET.search(command) and WRITE_CODE.search(command):
        return DENY
    return None


def _command_from_payload(payload: object) -> Optional[str]:
    if not isinstance(payload, dict):
        return None
    tool_input = payload.get("tool_input")
    if not isinstance(tool_input, dict):
        tool_input = payload
    command = tool_input.get("command", tool_input.get("cmd"))
    if isinstance(command, str):
        return command
    if isinstance(command, list):
        return " ".join(shlex.quote(str(item)) for item in command)
    return None


def check(event: dict) -> Optional[str]:
    if not _verify_agent(event):
        return None
    command = _command_from_payload(event)
    if command is None:
        return None
    cwd = event.get("cwd")
    if isinstance(event.get("tool_input"), dict):
        cwd = event["tool_input"].get("workdir") or cwd
    return classify_command(command, cwd=cwd if isinstance(cwd, str) and cwd else None)


if __name__ == "__main__":
    try:
        event = json.load(sys.stdin)
        if not isinstance(event, dict):
            raise ValueError("Expected a hook event")
        reason = check(event)
    except (OSError, ValueError):
        reason = "The desktop guard could not read its input."
    if reason:
        print(reason, file=sys.stderr)
        sys.exit(2)
