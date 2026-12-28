"""Read-only review of shared cache and scratch locations. No user-supplied paths."""
import os
import re
import stat
import subprocess
import time
import unicodedata

from machine import amount
from machine_history import LABELS, browser_profiles, directories, roots
from storage import DIRECTORY, MANIFESTS, protected_item


DAYS = {"npx": 30, "brew": 120, "codexTemp": 2, "claudeTemp": 2, "temporary": 2}
LOCKS = {"SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"}


def canonical(name):
    return unicodedata.normalize("NFD", name).casefold()


def open_files():
    """Include cwd and mapped files. Do not print or persist any process details."""
    try:
        files = subprocess.run(["/usr/sbin/lsof", "-nP", "-F0n", "-u", str(os.getuid())],
                               cwd="/", env={"LC_ALL": "C"}, capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if files.returncode or files.stderr:
        return None
    names = set()
    for field in files.stdout.split(b"\0"):
        field = field.lstrip(b"\n")
        if field.startswith(b"n/"):
            path = os.fsdecode(field[1:])
            if path.startswith(("/var/", "/tmp/")):
                path = "/private" + path
            names.add(canonical(path))
    return names or None


def candidates(key, root):
    if key == "brew":
        for path in root.iterdir():
            if re.fullmatch(r"[0-9a-f]{64}--.+", path.name) and not path.name.endswith(".incomplete"):
                yield path
        return
    if key == "temporary":
        yield from browser_profiles(root)
        return
    for path in directories(root):
        if key == "npx":
            manifest = path / "package.json"
            if re.fullmatch("[0-9a-f]{16}", path.name) and not manifest.is_symlink() and manifest.is_file():
                yield path
        elif key == "codexTemp":
            if path.name.startswith(("git-", "plugins-")):
                yield path
        elif key == "claudeTemp" and path.name.startswith("-"):
            for session in directories(path):
                scratch = session / "scratchpad"
                if not scratch.is_symlink() and scratch.is_dir():
                    yield scratch


def inspect(path, key, now, opened):
    """Check the newest entry in a tree. An old root can contain an active session."""
    top = path.lstat()
    threshold = now - DAYS[key] * 86400
    if top.st_mtime > threshold:
        return
    newest, size, reason = top.st_mtime, 0, None

    def visit(parent, name):
        nonlocal newest, size, reason
        fd = os.open(name, DIRECTORY, dir_fd=parent)
        try:
            current = os.fstat(fd)
            if current.st_dev != top.st_dev or current.st_uid != os.getuid():
                raise OSError
            git_markers = set()
            with os.scandir(fd) as entries:
                for item in entries:
                    info = item.stat(follow_symlinks=False)
                    if item.name in LOCKS:
                        reason = "Browser lock or debugging port"
                        continue
                    newest = max(newest, info.st_mtime)
                    if newest > threshold:
                        return
                    lower = item.name.casefold()
                    if lower in ("head", "objects", "refs"):
                        git_markers.add(lower)
                    if key in ("codexTemp", "claudeTemp"):
                        reason = reason or protected_item(lower, info, top.st_dev, cache=True)
                    if info.st_dev != top.st_dev or info.st_uid != os.getuid():
                        reason = "Different owner or mounted volume"
                    elif lower == ".git":
                        reason = "Contains a repository"
                    elif lower.startswith(".env") or lower in {".npmrc", "credentials.json", "id_rsa", "bookmarks"}:
                        reason = "Contains protected data"
                    elif key != "npx" and lower in MANIFESTS:
                        reason = "Contains project files"
                    elif stat.S_ISDIR(info.st_mode):
                        visit(fd, item.name)
                    elif stat.S_ISREG(info.st_mode):
                        if info.st_nlink == 1:
                            size += info.st_blocks * 512
                    elif not (key == "npx" and stat.S_ISLNK(info.st_mode)):
                        reason = "Contains a link or special file"
            if len(git_markers) == 3:
                reason = "Contains a bare repository"
        finally:
            os.close(fd)

    if key == "brew":
        if not stat.S_ISREG(top.st_mode) or top.st_uid != os.getuid() or top.st_nlink != 1:
            return
        size = top.st_blocks * 512
    else:
        visit(None, path)
    if newest > threshold or (size == 0 and not reason):
        return
    # A sibling task file or a process in the session root can still own a scratchpad.
    scope = path.parent if key == "claudeTemp" else path
    prefix = canonical(str(scope))
    if opened is None:
        reason = "Cannot verify open files"
    elif any(p == prefix or p.startswith(prefix + "/") for p in opened):
        reason = "Files in use"
    # Do not print project names or session IDs from the two scratch roots.
    label = path.name if key in ("npx", "temporary") else f"inode-{top.st_ino}"
    return {"category": key, "key": label, "ageDays": int((now - newest) // 86400),
            "allocatedBytes": size, "protection": reason}


def audit():
    entries, warnings = [], set()
    opened = open_files()
    if opened is None:
        warnings.add("Open-file check unavailable. Keep all entries.")
    now = time.time()
    for key, root in roots().items():
        if key not in DAYS:
            continue
        warning = f"Incomplete scan of {LABELS[key]}."
        try:
            if root.resolve() != root:
                warnings.add(warning)
                continue
            if not root.exists():
                continue
            if root.stat().st_uid != os.getuid():
                warnings.add(warning)
                continue
            for path in candidates(key, root):
                try:
                    row = inspect(path, key, now, opened)
                    if row:
                        entries.append(row)
                except OSError:
                    warnings.add(warning)
        except (OSError, RuntimeError):
            warnings.add(warning)
    entries.sort(key=lambda row: (-row["allocatedBytes"], row["category"], row["key"]))
    return {"entries": entries, "warnings": sorted(warnings)}


def describe(report):
    print("Review only. Age and open-file checks cannot prove a cache is disposable.")
    for key in DAYS:
        group = [row for row in report["entries"] if row["category"] == key]
        review = [row for row in group if not row["protection"]]
        size = sum(row["allocatedBytes"] for row in review)
        print(f"{LABELS[key]}   {len(review)} to review ({amount(size)})   {len(group) - len(review)} protected")
    for row in report["entries"][:25]:
        print(f"{amount(row['allocatedBytes']):>10}  {row['ageDays']}d  {row['category']}  "
              f"{row['key']}  {row['protection'] or 'Review'}")
    if len(report["entries"]) > 25:
        print("Showing the largest 25 entries. Use --json for the rest.")
    for warning in report["warnings"]:
        print(warning)
