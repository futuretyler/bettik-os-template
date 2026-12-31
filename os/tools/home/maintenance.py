"""Local snapshots and installation checks. Neither runs a workflow."""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time
import skills


def read_db(file):
    return closing(sqlite3.connect(file.resolve().as_uri() + "?mode=ro", uri=True))


def checksum(file):
    digest = hashlib.sha256()
    with file.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify(folder):
    folder = folder.expanduser().resolve()
    index = folder / "manifest.json"
    if index.is_symlink():
        raise ValueError("The backup manifest cannot be a link.")
    manifest = json.loads(index.read_text())
    if not isinstance(manifest, dict) or not isinstance(manifest.get("files"), dict) or manifest.get("format") != 1:
        raise ValueError("Expected a personal home backup.")
    for name, expected in manifest["files"].items():
        file = folder / name
        if not name or file.resolve() != file or folder not in file.parents or not file.is_file() or checksum(file) != expected:
            raise ValueError(f"Missing or changed backup file: {name}")
    if "bloodflow.sqlite" in manifest["files"]:
        with read_db(folder / "bloodflow.sqlite") as db:
            if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("The backup database failed its integrity check.")
    return {"path": str(folder), "files": len(manifest["files"]), "verified": True}


def backup(home, storage, run):
    destination = storage / "backups"
    if destination.is_symlink() or any(folder in destination.resolve().parents for folder in [home / "work", home / "research", home / "writing"]):
        raise ValueError("Choose a separate personal storage directory.")
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    with tempfile.TemporaryDirectory(dir=destination) as temporary:
        staging = Path(temporary) / stamp
        staging.mkdir(mode=0o700)
        for name in ("work", "research", "writing"):
            root = home / name
            if not root.is_dir() or root.is_symlink():
                continue
            for parent, dirs, files in os.walk(root):
                dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "__pycache__") and not (Path(parent) / d).is_symlink()]
                for filename in files:
                    source = Path(parent) / filename
                    if source.is_symlink() or not source.is_file() or filename.startswith(".env"):
                        continue
                    target = staging / source.relative_to(home)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source, target)
        if (home / ".git").is_dir():
            run(["git", "-C", str(home), "bundle", "create", str(staging / "home.bundle"), "--all"])
            run(["git", "-C", str(home), "bundle", "verify", str(staging / "home.bundle")])
        config = storage / "config.json"
        if config.is_file() and not config.is_symlink():
            shutil.copyfile(config, staging / "config.json")
        database = storage / "bloodflow.sqlite"
        if database.exists():
            with read_db(database) as live, closing(sqlite3.connect(staging / database.name)) as saved:
                live.backup(saved)
        files = {str(path.relative_to(staging)): checksum(path) for path in sorted(staging.rglob("*")) if path.is_file()}
        (staging / "manifest.json").write_text(json.dumps({"format": 1, "files": files}, indent=2) + "\n")
        report = verify(staging)
        staging.rename(destination / stamp)
        return {**report, "path": str(destination / stamp)}


def health(system, storage, launcher, run, sources, publishes):
    issues = []
    node = os.environ.get("BETTIK_NODE") or "node"
    blood = os.environ.get("BETTIK_BLOOD") or str(Path.home() / ".blood/bin/blood")
    # A registered GitHub repository needs gh too. The check of the projects comes first and asks for it.
    for program in (node, "git", *(["gh"] if publishes else []), blood, launcher):
        if not shutil.which(program):
            issues.append(f"Missing program: {program}")
    if shutil.which(node) and int(run([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
        issues.append("The dashboard needs Node 24 or newer.")
    if not (system / "tools/workflow-tui/node_modules/tui").is_dir():
        issues.append("Install the dashboard packages with pnpm --dir os/tools/workflow-tui install.")
    models = json.loads((system / "registry/models.json").read_text())
    roles = {"builder", "builder_fallback", "planner", "reviewer", "reviewer_fallback", "splitter", "task_reviewer", "watcher", "verifier"}
    for role in sorted(roles):
        choice = models.get(role, {}).get("primary", {})
        if not all(choice.get(key) for key in ("model", "instanceId", "label")) or not isinstance(choice.get("options"), list):
            issues.append(f"No complete model selection for {role}.")
    file = storage / "config.json"
    config = json.loads(file.read_text()) if file.is_file() else {}
    clients = config.get("agents", {})
    for name in sorted(roles | {"messages"}):
        client = config.get("messages") if name == "messages" else clients.get(name, clients.get("default"))
        command = client.get("command") if isinstance(client, dict) else None
        if not isinstance(command, list) or not command or not all(isinstance(arg, str) for arg in command):
            issues.append(f"Missing client for {name} in {file}.")
        elif not shutil.which(node if command[0] == "node" else command[0]):
            issues.append(f"Missing client program: {command[0]}")
        elif any(Path(arg).is_absolute() and not Path(arg).exists() for arg in command[1:]):
            issues.append(f"The {name} command names a missing path.")
    try:
        print(f"{len(skills.catalog(system))} personal skills. Local paths verified.")
    except (OSError, ValueError) as error:
        issues.append(str(error))
    pending = 0
    database = storage / "bloodflow.sqlite"
    if not database.is_file():
        issues.append("No personal database. Run os install.")
    else:
        with read_db(database) as db:
            if db.execute("PRAGMA quick_check").fetchone()[0] != "ok" or db.execute("PRAGMA foreign_key_check").fetchone():
                issues.append("The personal database failed its integrity check.")
            if db.execute("PRAGMA user_version").fetchone()[0] != 2:
                raise ValueError("Open the personal database with os status to update its format.")
            for path, description in sources:
                row = db.execute("SELECT number,description FROM versions WHERE workflow=? ORDER BY number DESC LIMIT 1", (path.stem,)).fetchone()
                active = db.execute("SELECT version FROM approved_versions WHERE workflow=? ORDER BY id DESC LIMIT 1", (path.stem,)).fetchone()
                if not row or row[1] != description:
                    issues.append(f"Stage {path.name} with os install --workflows-only.")
                if row and not db.execute("SELECT 1 FROM approved_versions WHERE workflow=? AND version=?", (path.stem, row[0])).fetchone():
                    pending += 1
                print(f"{path.stem}  active {active[0] if active else 'none'}  latest {row[0] if row else 'none'}")
    trees = storage / "worktrees"
    if trees.is_dir() and not trees.is_symlink():
        for tree in sorted(trees.iterdir()):
            if tree.is_symlink() or not tree.is_dir() or time.time() - tree.stat().st_mtime < 7 * 86_400:
                continue
            print(f"Worktree older than one week. Inspect before removal. {tree.name}")
    if issues:
        raise ValueError("\n".join(dict.fromkeys(issues)))
    print(f"Local installation OK. {pending} pending workflow versions. No remote checks.")
