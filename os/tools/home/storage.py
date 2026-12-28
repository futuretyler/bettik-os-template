"""Inventory personal checkouts and review a single disposable cache at a time."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import time
import unicodedata

import decision_client
from machine import amount


KINDS = {
    "build": {".next", ".nuxt", ".svelte-kit", ".build", "build", "Build", "DerivedData", "dist", "out",
              "coverage", "target", ".output"},
    "dependencies": {"node_modules", ".venv", "venv", "Pods"},
    "cache": {".npm/_cacache", ".yarn/cache", ".pnpm-store", ".nx/cache", ".gradle/caches", ".turbo",
              ".pytest_cache", ".mypy_cache", ".ruff_cache", ".parcel-cache", ".vite", "__pycache__"},
}
DISPOSABLE = {".pytest_cache", ".ruff_cache", ".mypy_cache", "__pycache__", ".parcel-cache",
              ".vite", ".npm/_cacache", ".nx/cache"}
MANIFESTS = {"package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
             "pyproject.toml", "setup.py", "requirements.txt", "uv.lock", "pipfile", "poetry.lock",
             "cargo.toml", "cargo.lock", "package.swift", "package.resolved", "go.mod", "pom.xml"}
LEAVES = {name.split("/")[-1].casefold() for names in KINDS.values() for name in names}
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def kind_of(path):
    pair = f"{path.parent.name}/{path.name}"
    return next((kind for kind, names in KINDS.items() if path.name in names or pair in names), None)


def disposable(path):
    return path.name in DISPOSABLE or f"{path.parent.name}/{path.name}" in DISPOSABLE


PROTECTION_MESSAGES = {
    "other_owner_or_volume": "Other owner or mounted volume",
    "nested_repo": "Contains a nested repository or mount",
    "manifest": "Contains a project manifest or lockfile",
    "protected_data": "Contains protected data",
    "link_or_special": "Contains links, shared files or special files",
    "git_tracked": "Contains Git-tracked files",
    "not_git_ignored": "Directory is not ignored by Git",
}


def protected_item(name, info, device, *, cache):
    name = name.casefold()
    code = decision_client.decide(
        "cacheEntryProtection",
        {
            "sameDevice": info.st_dev == device,
            "sameOwner": info.st_uid == os.getuid(),
            "isCacheKind": bool(cache),
            "isManifest": name in MANIFESTS or name.endswith((".xcodeproj", ".xcworkspace")),
            "isProtectedData": name.startswith(".env")
            or name in {".git", ".npmrc", ".netrc", "credentials.json", "id_rsa", "id_ed25519"}
            or name.endswith((".key", ".pem", ".p12", ".pfx", ".sqlite", ".db")),
            "isDir": stat.S_ISDIR(info.st_mode),
            "isPlainSingleLinkFile": stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
            "isNestedRepo": False,
            "isGitTracked": False,
            "isGitIgnored": True,
        },
    )
    return PROTECTION_MESSAGES.get(code)


def nested_repository(fd):
    try:
        os.stat(".git", dir_fd=fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def git(root, *args, data=None, allow_missing=False):
    try:
        result = subprocess.run(["git", "-C", root, "-c", "core.fsmonitor=false", *args],
                                input=data, capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError("Could not check local Git metadata.") from None
    if result.returncode and not (allow_missing and result.returncode == 1):
        raise ValueError("Could not check local Git metadata.")
    return result.stdout


def protections(root, entries):
    """Check both the index and the last commit, including a staged deletion."""
    paths = {row["path"] for row in entries}
    if not paths:
        return
    head = git(root, "rev-parse", "--verify", "--quiet", "HEAD", allow_missing=True)
    files = git(root, "ls-files", "--cached", "-z", *(["--with-tree=HEAD"] if head else []))

    # A case or Unicode spelling difference on macOS must not hide a tracked file.
    def key(path):
        return unicodedata.normalize("NFD", path).casefold()

    tracked = set()
    for raw in files.split(b"\0"):
        parts = key(os.fsdecode(raw)).split("/")
        tracked.update("/".join(parts[:i + 1]) for i, part in enumerate(parts) if part in LEAVES)
    data = b"".join(os.fsencode("./" + path + "/") + b"\0" for path in paths)
    matches = git(root, "check-ignore", "--stdin", "-z", data=data, allow_missing=True)
    ignored = {os.fsdecode(p).removeprefix("./").rstrip("/") for p in matches.split(b"\0")}
    for row in entries:
        if key(row["path"]) in tracked:
            row["protection"] = "Contains Git-tracked files"
        elif row["path"] not in ignored:
            row["protection"] = "Directory is not ignored by Git"


def inventory(root, target):
    """Count allocated blocks once per outermost match. Never descend through links."""
    device = root.stat().st_dev
    entries, warnings = [], []

    def walk(folder, name, parent=None, row=None):
        fd = os.open(name, DIRECTORY, dir_fd=parent)
        try:
            if os.fstat(fd).st_dev != device or (parent is not None and nested_repository(fd)):
                if row:
                    row["protection"] = "Contains a nested repository or mount"
                return
            with os.scandir(fd) as scan:
                for item in scan:
                    current = row
                    try:
                        if item.name.casefold() == ".git" or (not row and not item.is_dir(follow_symlinks=False)):
                            continue
                        info = item.stat(follow_symlinks=False)
                        if row:
                            row["protection"] = row["protection"] or protected_item(
                                item.name, info, device, cache=row["kind"] == "cache")
                            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                                row["allocatedBytes"] += info.st_blocks * 512
                        if not stat.S_ISDIR(info.st_mode) or info.st_dev != device:
                            continue
                        child = folder / item.name
                        if not row and (kind := kind_of(child)):
                            current = {"target": target, "path": str(child), "kind": kind, "allocatedBytes": 0,
                                       "protection": protected_item(item.name, info, device, cache=kind == "cache")}
                            entries.append(current)
                        walk(child, item.name, fd, current)
                    except OSError:
                        if current:
                            current["protection"] = "Incomplete measurement"
                        warnings.append(f"{target} had an unreadable or changing directory. Sizes may be incomplete.")
        finally:
            os.close(fd)

    walk(Path(), root)
    protections(root, entries)
    for row in entries:
        row["canPreview"] = not row["protection"] and disposable(Path(row["path"]))
    return entries, warnings


def old_worktrees(root, target, store):
    """Only look at directory ages for linked trees Git identifies in personal client locations."""
    managed = (store / "worktrees", Path.home() / ".t3/worktrees")
    records = git(root, "worktree", "list", "--porcelain", "-z").split(b"\0\0")
    for rec in records[1:]:  # The primary checkout is always first.
        if not rec.startswith(b"worktree "):
            continue
        path = Path(os.fsdecode(rec.split(b"\0", 1)[0][9:]))
        if path == root or ".." in path.parts or not any(base in path.parents for base in managed):
            continue
        if path.resolve() != path or not path.is_dir():
            continue
        days = int((time.time() - path.stat().st_mtime) // 86400)
        if days >= 7:
            yield {"target": target, "path": str(path), "ageDays": days}


def audit(names, resolve, selected, store):
    result = {"repositories": [], "entries": [], "worktrees": [], "warnings": []}
    for name in names:
        try:
            root = resolve(name)
            entries, warnings = inventory(root, name)
            trees = list(old_worktrees(root, name, store))
        except (OSError, ValueError):
            if selected:
                raise ValueError("Cannot audit this checkout. Select a registered personal repository and check os doctor.") from None
            result["warnings"].append(f"Skipped {name}. Check its registration and Git metadata with os doctor.")
            continue
        result["repositories"].append(name)
        result["entries"].extend(entries)
        result["worktrees"].extend(trees)
        result["warnings"].extend(warnings)
    result["entries"].sort(key=lambda row: (-row["allocatedBytes"], row["target"], row["path"]))
    result["warnings"] = list(dict.fromkeys(result["warnings"]))
    return result


def describe(report):
    count = len(report["repositories"])
    print(f"Read-only audit of {count} personal checkout{'s' if count != 1 else ''}.")
    if not report["entries"]:
        print("No matching directories." if count else "No registered checkouts scanned. Run os list to check registration.")
    else:
        print("Allocated sizes are estimates. APFS can share blocks. Hard-linked files are excluded.")
        for row in report["entries"][:25]:
            label = "Cache preview" if row["canPreview"] else "Manual review"
            if row["protection"]:
                label = "Protected — " + row["protection"]
            print(f"{amount(row['allocatedBytes']):>10}  {row['kind']:<12}  {row['target']}  {json.dumps(row['path'])}  {label}")
        if len(report["entries"]) > 25:
            print(f"Showing the largest 25 of {len(report['entries'])} entries. Use --json for the full inventory.")
        if any(row["canPreview"] for row in report["entries"]):
            print("Preview a cache with os machine clean TARGET PATH. Approval is separate.")
    if report["worktrees"]:
        print("Review with the owning client. Directory age alone cannot establish inactivity.")
        for tree in report["worktrees"]:
            print(f"{tree['ageDays']} days  {tree['target']}  {json.dumps(tree['path'])}")
    for warning in report["warnings"]:
        print(warning)


def probe_idle(folder, parents):
    # A server may be running in the project without holding any cache files open.
    # Exclude our own directory descriptors. They pin the path during the check.
    for args in (["-a", "-p", f"^{os.getpid()}", "-d", "cwd", *parents], ["+D", folder]):
        try:
            usage = subprocess.run(["/usr/sbin/lsof", "-nP", "-Fp", *args], cwd="/", capture_output=True,
                                   timeout=20, env={"LC_ALL": "C"})
        except (OSError, subprocess.TimeoutExpired):
            return False, False
        if usage.stdout:
            return True, True
        if usage.returncode != 1 or usage.stderr:
            return False, False
    return True, False


def clean(root, target, path, confirm):
    """Bind approval to the reviewed tree. Delete only its exact entries, relative to open directories."""
    relative = Path(path)
    path_eligible = decision_client.decide(
        "cachePathEligible",
        {
            "isRelative": not relative.is_absolute(),
            "canonicalStr": str(relative) == path,
            "isDisposableKind": disposable(relative),
            "hasTraversalOrGit": any(part.casefold() in ("..", ".git") for part in relative.parts),
            "insideTrackedKind": any(kind_of(p) for p in relative.parents),
        },
    )
    if not path_eligible:
        raise ValueError("Choose one supported, project-relative cache from the audit.")
    folder = root / relative
    parents = [root / p for p in reversed(relative.parents)]
    device = root.stat().st_dev
    files = {}
    size = 0

    def visit(parent, name, key, remove=False):
        nonlocal size
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        reason = protected_item(name, info, device, cache=True)
        if reason:
            raise ValueError(reason + ". Keep this cache.")
        signature = (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_ctime_ns, info.st_mtime_ns)
        if remove:
            if files.get(key) != signature:
                raise ValueError("The cache changed during cleanup. Inspect the remaining files.")
        else:
            files[key] = signature
        if stat.S_ISDIR(info.st_mode):
            child = os.open(name, DIRECTORY, dir_fd=parent)
            try:
                if not os.path.samestat(info, os.fstat(child)):
                    raise ValueError("Directory changed during cleanup. Inspect the remaining files.")
                for item in sorted(os.listdir(child)):
                    visit(child, item, key + "/" + item, remove)
            finally:
                os.close(child)
            if remove:
                os.rmdir(name, dir_fd=parent)
        elif key != path:
            if remove:
                os.unlink(name, dir_fd=parent)
            else:
                size += info.st_blocks * 512
        else:
            raise ValueError("Choose a cache directory.")

    with ExitStack() as stack:
        parent = os.open(root, DIRECTORY)
        stack.callback(os.close, parent)
        for part in relative.parts[:-1]:
            parent = os.open(part, DIRECTORY, dir_fd=parent)
            stack.callback(os.close, parent)
            if os.fstat(parent).st_dev != device or nested_repository(parent):
                raise ValueError("Keep nested repositories and mounted volumes.")
        row = {"target": target, "path": path, "protection": None}
        protections(root, [row])
        if row["protection"]:
            raise ValueError(row["protection"])
        visit(parent, relative.name, path)
        digest = hashlib.sha256(json.dumps([str(root), target, files]).encode()).hexdigest()[:16]
        has_confirm = confirm is not None
        confirm_matches = has_confirm and confirm == digest
        # Check confirmation match before invoking lsof
        pre = decision_client.decide(
            "decideCacheClean",
            {
                "pathEligible": path_eligible,
                "hasConfirm": has_confirm,
                "confirmMatches": confirm_matches,
                "idleCheckOk": True,
                "inUse": False,
                "gitProtectedBefore": False,
                "gitProtectedAfter": False,
                "treeProtected": False,
                "treeChangedDuringRemove": False,
            },
        )
        if pre == "deny_confirm_mismatch":
            raise ValueError("The preview does not match. Review this cache again.")
        idle_ok, in_use = probe_idle(folder, parents)
        git_after = False
        if has_confirm and idle_ok and not in_use:
            # Git may have changed while lsof traversed the cache.
            protections(root, [row])
            git_after = bool(row["protection"])
        decision = decision_client.decide(
            "decideCacheClean",
            {
                "pathEligible": path_eligible,
                "hasConfirm": has_confirm,
                "confirmMatches": confirm_matches,
                "idleCheckOk": idle_ok,
                "inUse": in_use,
                "gitProtectedBefore": False,
                "gitProtectedAfter": git_after,
                "treeProtected": False,
                "treeChangedDuringRemove": False,
            },
        )
        if decision == "deny_idle_check_failed":
            raise ValueError("Could not check open files. Keep this cache.")
        if decision == "deny_in_use":
            raise ValueError("The cache or its project is in use. Keep it.")
        if decision == "deny_protected_after_recheck":
            raise ValueError(row["protection"])
        if decision == "remove":
            visit(parent, relative.name, path, remove=True)
        return {"target": target, "path": path, "allocatedBytes": size, "removed": decision == "remove",
                "confirm": digest if decision == "preview" else None}
