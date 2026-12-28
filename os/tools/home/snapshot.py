"""Publish the current files from a disposable repository. Never write to the home index or its refs."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile

import decision_client
import home_config
from maintenance import read_db


def hourly_job(system, home=None):
    """Render only. A login agent waits for each foreground Bloodflow run to finish."""
    cfg = home_config.require_snapshot(system.parent, home or system.parent)
    return plistlib.dumps({
        "Label": cfg.launchd_label,
        "ProgramArguments": [
            str(system / "bin/bloodflow"),
            "run",
            "snapshot-home",
            "--data",
            json.dumps({"project": cfg.home_name}, separators=(",", ":")),
        ],
        "WorkingDirectory": str(system.parent),
        "StartCalendarInterval": {"Minute": 0},
        "EnvironmentVariables": {"PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"},
        "ProcessType": "Background",
    })


def execute(folder, args, cfg, *, token=None, data=None, local=False, error="Snapshot command failed."):
    # Only the API and Git transport receive the personal token. Don't inherit an account,
    # index, trace, filter, credential helper or URL rewrite from the caller.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    env.update(GH_HOST="github.com", GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1",
               GIT_TERMINAL_PROMPT="0", GIT_OPTIONAL_LOCKS="0", GIT_ALLOW_PROTOCOL="https",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull,
               GIT_AUTHOR_NAME=cfg.account, GIT_COMMITTER_NAME=cfg.account,
               GIT_AUTHOR_EMAIL=cfg.email, GIT_COMMITTER_EMAIL=cfg.email)
    if local:
        # File selection needs the user's excludes. The disposable repo and every
        # credentialed command still use isolated Git configuration.
        del env["GIT_CONFIG_GLOBAL"], env["GIT_CONFIG_SYSTEM"]
        env.update({k: os.environ[k] for k in ("GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "XDG_CONFIG_HOME") if k in os.environ})
    if token:
        env["GH_TOKEN"] = token
        if args[0] == "git":
            args = ["git", "-c", "credential.helper=!gh auth git-credential", *args[1:]]
    try:
        result = subprocess.run(args, cwd=folder, input=data or b"", capture_output=True, env=env, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError(error) from None
    if result.returncode:
        # A tool's diagnostic can contain sensitive content. Keep it out of Bloodflow's log.
        raise ValueError(error)
    return result.stdout


def github(folder, cfg):
    token = execute(folder, ["gh", "auth", "token", "--hostname", "github.com", "--user", cfg.account], cfg,
                    error=f"Sign in to GitHub as {cfg.account}.").strip().decode()
    if decision_client.decide("snapshotGithubIdentity", {"hasToken": bool(token)}) == "missing_token":
        raise ValueError("Missing personal GitHub credentials.")

    def api(path):
        return json.loads(execute(folder, ["gh", "api", path], cfg, token=token, error="Cannot verify the GitHub destination."))

    login = api("user")
    login_ok = login.get("login") == cfg.account
    user_id_ok = login.get("id") == cfg.user_id
    if decision_client.decide(
        "snapshotGithubIdentity",
        {"hasToken": True, "loginMatches": login_ok, "userIdMatches": user_id_ok},
    ) == "wrong_account":
        raise ValueError("Wrong GitHub account.")
    repo = api(f"repos/{cfg.repo}")
    identity = decision_client.decide(
        "snapshotGithubIdentity",
        {
            "hasToken": True,
            "loginMatches": login_ok,
            "userIdMatches": user_id_ok,
            "repoIdMatches": repo.get("id") == cfg.repo_id,
            "fullNameMatches": repo.get("full_name") == cfg.repo,
            "ownerIdMatches": repo.get("owner", {}).get("id") == cfg.user_id,
            "isPrivate": repo.get("private") is True,
            "visibilityPrivate": repo.get("visibility") == "private",
            "notArchived": repo.get("archived") is False,
            "defaultBranchMain": repo.get("default_branch") == cfg.branch_short,
            "canPush": repo.get("permissions", {}).get("push") is True,
        },
    )
    if identity != "allow":
        raise ValueError(f"Expected the private {cfg.repo} repository with write access on {cfg.branch_short}.")
    return token


def working_tree(home, folder, cfg):
    def local(*args):
        return execute(home, ["git", "-c", "core.fsmonitor=false", *args], cfg, local=True, error="Cannot read the home checkout.")

    is_home_root = Path(os.fsdecode(local("rev-parse", "--show-toplevel").strip())).resolve() == home
    on_main = local("symbolic-ref", "-q", "HEAD").strip() == cfg.branch.encode()
    no_conflicts = not local("ls-files", "-u")
    if decision_client.decide(
        "snapshotCheckoutReady",
        {"isHomeRoot": is_home_root, "onMain": on_main, "noConflicts": no_conflicts, "hasFiles": True},
    ) == "deny_checkout":
        raise ValueError(f"Snapshot requires the home checkout on {cfg.branch_short} without merge conflicts.")
    names = local("ls-files", "-co", "-z", "--deduplicate", "--exclude-standard").split(b"\0")
    paths = []
    has_sensitive = False
    has_external_link = False
    has_special = False
    for name in filter(None, names):
        source = home / os.fsdecode(name)
        if not source.is_symlink() and not source.exists():
            continue  # A tracked file was deleted on disk.
        leaf = source.name.lower()
        if (leaf in {".env", ".netrc", ".npmrc", ".pypirc", "id_rsa", "id_ed25519", "credentials.json", "checkout"}
                or leaf.startswith(".env.") or leaf.endswith((".pem", ".key", ".p12", ".pfx", ".sqlite", ".sqlite-wal", ".db"))):
            has_sensitive = True
            break
        if source.is_symlink() and (source.readlink().is_absolute() or home not in source.resolve().parents):
            has_external_link = True
            break
        if not source.is_symlink() and not source.is_file():
            has_special = True
            break
        paths.append(name)
    tree_decision = decision_client.decide(
        "snapshotCheckoutReady",
        {
            "isHomeRoot": is_home_root,
            "onMain": on_main,
            "noConflicts": no_conflicts,
            "hasSensitiveFile": has_sensitive,
            "hasExternalLink": has_external_link,
            "hasSpecialFile": has_special,
            "hasFiles": bool(paths),
        },
    )
    if tree_decision == "deny_sensitive_file":
        raise ValueError("A sensitive file is eligible. Remove it from Git and ignore it before publishing.")
    if tree_decision == "deny_external_link":
        raise ValueError("Ignore links outside the home before taking a snapshot.")
    if tree_decision == "deny_special_file":
        raise ValueError("Ignore nested repositories and special files before taking a snapshot.")
    if tree_decision == "deny_empty":
        raise ValueError("Refusing an empty snapshot.")
    # A fresh index in the disposable repo reads exactly the selected paths, including
    # links as links. No checkout, stash or git add runs against the user's index.
    execute(folder, ["git", "--work-tree", str(home), "--literal-pathspecs", "add", "-f",
                     "--pathspec-from-file=-", "--pathspec-file-nul"], cfg, data=b"\0".join(paths) + b"\0",
            error="Could not capture the working files. Check for concurrent edits.")
    # The new repository has no HEAD, so this scans the entire captured index. Its
    # empty working directory cannot provide a draft .gitleaks.toml or ignore file.
    execute(folder, ["gitleaks", "git", "--staged", "--ignore-gitleaks-allow", "--redact=100", "--no-banner", "."], cfg,
            error="Gitleaks blocked the snapshot or could not run. Inspect the files locally before retrying.")
    return execute(folder, ["git", "write-tree"], cfg).strip().decode()


def check_run(storage, description, cfg):
    """Only a live command of the currently approved version can send a snapshot."""
    run = os.environ.get("BLOODFLOW_RUN_ID")
    has_env = bool(run)
    is_first = os.environ.get("BLOODFLOW_STEP") == "1"
    if decision_client.decide("snapshotRunAuthorized", {"hasRunEnv": has_env, "isFirstStep": is_first}) == "deny_missing_env":
        raise ValueError("Publish through an approved snapshot-home run.")
    with read_db(storage / "bloodflow.sqlite") as db:
        row = db.execute("""
            SELECT r.workflow, r.status, r.source_run, r.version, json_extract(r.input,'$.project'),
                   v.description, s.request, s.result,
                   (SELECT version FROM approved_versions WHERE workflow=r.workflow ORDER BY id DESC LIMIT 1)
            FROM runs r
            LEFT JOIN versions v ON v.workflow=r.workflow AND v.number=r.version
            LEFT JOIN steps s ON s.run=r.id AND s.position=0
            WHERE r.id=?
        """, (run,)).fetchone()
    request = json.loads(row[6]) if row and row[6] else {}
    authorized = decision_client.decide(
        "snapshotRunAuthorized",
        {
            "hasRunEnv": has_env,
            "isFirstStep": is_first,
            "runFound": row is not None,
            "isSnapshotWorkflow": bool(row) and row[0] == "snapshot-home",
            "isRunning": bool(row) and row[1] == "running",
            "isLiveRun": bool(row) and row[2] is None,
            "stepOpen": bool(row) and row[6] is not None and row[7] is None,
            "descriptionMatches": bool(row) and row[5] == description,
            "targetIsHome": bool(row) and row[4] == cfg.home_name,
            "isActiveApprovedVersion": bool(row) and row[3] is not None and row[3] == row[8],
            "requestMatches": (request.get("kind"), request.get("name"), request.get("program"), request.get("args"))
            == ("command", "publish-snapshot", "os", ["snapshot", "--publish"]),
        },
    )
    if authorized != "allow":
        raise ValueError("An approved snapshot-home run matching the current publisher is required.")


def base_allowed(home, state, head, remote_tree, cfg):
    known = execute(home, ["git", "log", "--format=%T", cfg.branch], cfg).splitlines() if state is None else []
    return decision_client.decide(
        "snapshotBaseCheck",
        {
            "hasSavedState": state is not None,
            "headMatchesSaved": state is not None and head == state["head"],
            "headMatchesPending": state is not None and head == state.get("pending"),
            "remoteTreeOnLocalMain": remote_tree in known,
        },
    ) == "allow"


def remember(path, head, *, tree=None, pending=None):
    # Record both possible outcomes before sending. A lost reply is safe to retry.
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as staged:
        json.dump({"head": head, "tree": tree, "pending": pending}, staged)
    os.replace(staged.name, path)


def current_tip(folder, token, cfg):
    tip = execute(folder, ["git", "ls-remote", "--refs", "origin", cfg.branch], cfg, token=token,
                  error=f"Could not verify private origin/{cfg.branch_short}. Check the remote before retrying.")
    fields = tip.split()
    if len(fields) != 2 or fields[1] != cfg.branch.encode():
        raise ValueError(f"Expected one private origin/{cfg.branch_short} branch.")
    return fields[0].decode()


def capture(home, storage, *, publish, description, paths, installation=None):
    cfg = home_config.require_snapshot(installation or home, home)
    if publish:
        check_run(storage, description, cfg)
    tmp = tempfile.mkdtemp(prefix="bettik-snapshot-")
    try:
        folder = Path(tmp)
        execute(folder, ["git", "init", "--quiet", "-b", cfg.branch_short], cfg)
        tree = working_tree(home, folder, cfg)
        token = github(folder, cfg)
        execute(folder, ["git", "remote", "add", "origin", cfg.url], cfg)
        saved = storage / "snapshot-head.json"
        state = json.loads(saved.read_text()) if saved.is_file() else None
        # Most hourly checks need only the ref, never a download of the research files.
        tree_matches = state is not None and state.get("tree") == tree
        tip_matches = bool(publish and tree_matches and current_tip(folder, token, cfg) == state["head"])
        if decision_client.decide(
            "snapshotFastPath",
            {"publish": bool(publish), "hasSavedState": state is not None, "treeMatchesSaved": tree_matches, "tipMatchesSavedHead": tip_matches},
        ) == "skip_fetch_unchanged":
            return {"status": "unchanged", "changes": 0, "head": state["head"], "tree": tree}
        execute(folder, ["git", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch", "--depth=1", "--filter=blob:none", "--no-tags", "origin", cfg.branch], cfg, token=token,
                error=f"Cannot fetch private origin/{cfg.branch_short}.")
        head = execute(folder, ["git", "rev-parse", "FETCH_HEAD"], cfg).strip().decode()
        diff = execute(folder, ["git", "diff", "--no-renames", "--name-only", "-z", head, tree], cfg)
        has_changes = bool(diff)
        result = {"status": "ready" if has_changes else "unchanged", "changes": diff.count(b"\0"), "head": head, "tree": tree}
        if paths:
            result["paths"] = [os.fsdecode(name) for name in diff.split(b"\0") if name]
        base_ok = False
        if has_changes:
            remote_tree = execute(folder, ["git", "rev-parse", "FETCH_HEAD^{tree}"], cfg).strip()
            base_ok = base_allowed(home, state, head, remote_tree, cfg)
        action = decision_client.decide(
            "snapshotPublishAction",
            {"publish": bool(publish), "hasChanges": has_changes, "baseOk": base_ok},
        )
        if action == "preview_unchanged" or action == "preview_ready":
            return result
        if action == "record_unchanged":
            remember(saved, head, tree=tree)
            return result
        if action == "deny_diverged":
            raise ValueError(f"Private origin/{cfg.branch_short} changed independently. Compare both copies and reconcile the files first.")
        commit = execute(folder, ["git", "commit-tree", tree, "-p", head, "-m", f"Snapshot {cfg.home_name}"], cfg).strip().decode()
        token = github(folder, cfg)
        check_run(storage, description, cfg)
        remember(saved, head, pending=commit)
        execute(folder, ["git", "push", "origin", f"{commit}:{cfg.branch}"], cfg, token=token,
                error=f"Push did not confirm success. Inspect private origin/{cfg.branch_short}.")
        if decision_client.decide("verifyPush", current_tip(folder, token, cfg) == commit) != "confirmed":
            raise ValueError(f"The published commit does not match private origin/{cfg.branch_short}.")
        remember(saved, commit, tree=tree)
        return {**result, "status": "published", "head": commit}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
