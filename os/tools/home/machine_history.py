"""Local, daily size samples for fixed storage categories. Never save filenames."""
from datetime import date
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import tempfile

from machine import amount, read


# Keep the trees disjoint. In particular, don't count all of /var/folders:
# the X directory contains code-sign clones that can share an entire app.
FOLDERS = {
    "blood": ("Blood compiler cache", ".cache/blood"),
    "npx": ("npx packages", ".npm/_npx"),
    "npm": ("npm downloads", ".npm/_cacache"),
    "uv": ("uv cache", ".cache/uv"),
    "brew": ("Homebrew downloads", "Library/Caches/Homebrew/downloads"),
    "claude": ("Claude projects", ".claude/projects"),
    "codex": ("Codex sessions", ".codex/sessions"),
    "codexTemp": ("Codex scratch", ".codex/.tmp"),
    "t3": ("T3 user data", ".t3/userdata"),
    "simulators": ("Simulator devices", "Library/Developer/CoreSimulator/Devices"),
    "deviceSupport": ("iOS device support", "Library/Developer/Xcode/iOS DeviceSupport"),
    "derivedData": ("Xcode builds", "Library/Developer/Xcode/DerivedData"),
}
LABELS = {key: value[0] for key, value in FOLDERS.items()}
LABELS.update(temporary="Temporary Chromium profiles", claudeTemp="Claude temporary files",
              runtime="iOS simulator runtimes")


def roots():
    home = Path.home()
    paths = {key: home / relative for key, (_, relative) in FOLDERS.items()}
    # An alternate HOME must not expose the logged-in user's temporary files.
    if home == Path(pwd.getpwuid(os.getuid()).pw_dir) and os.uname().sysname == "Darwin":
        paths["runtime"] = Path("/System/Library/AssetsV2/com_apple_MobileAsset_iOSSimulatorRuntime")
        paths["claudeTemp"] = Path("/private/tmp") / f"claude-{os.getuid()}"
        value = read("/usr/bin/getconf", "DARWIN_USER_TEMP_DIR")
        if value.startswith(("/var/folders/", "/private/var/folders/")) and value.endswith("/T/"):
            paths["temporary"] = Path("/private" + value if value.startswith("/var/") else value)
    return paths


def directories(path):
    device = path.stat().st_dev
    with os.scandir(path) as items:
        for item in items:
            if item.is_dir(follow_symlinks=False):
                info = item.stat(follow_symlinks=False)
                if info.st_uid == os.getuid() and info.st_dev == device:
                    yield Path(item.path)


def browser_profiles(root):
    for path in directories(root):
        if not re.fullmatch(r"(tmp\.|playwright_chromiumdev_profile-)[a-zA-Z0-9_-]{6,16}", path.name):
            continue
        try:
            if (stat.S_ISDIR((path / "Default").lstat().st_mode)
                    and stat.S_ISREG((path / "Local State").lstat().st_mode)
                    and stat.S_ISREG((path / "Default/Preferences").lstat().st_mode)):
                yield path
        except FileNotFoundError:
            continue


def allocated(key, path):
    # A missing cache starts at zero. A linked or only partially readable one is unknown.
    try:
        if path.resolve() != path:
            return None
        if not stat.S_ISDIR(path.lstat().st_mode):
            return None
    except FileNotFoundError:
        return 0
    except (OSError, RuntimeError):
        return None
    try:
        targets = list(browser_profiles(path)) if key == "temporary" else [path]
        if not targets:
            return 0
        result = subprocess.run(["/usr/bin/du", "-P", "-x", "-s", "-k", "-c", *targets],
                                capture_output=True, timeout=90, env={"LC_ALL": "C"})
        if not result.returncode and not result.stderr:
            return int(result.stdout.splitlines()[-1].split()[0]) * 1024
    except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
        pass
    return None


def load(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as source:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                    or info.st_nlink != 1 or info.st_size > 128 * 1024):
                raise ValueError
            samples = json.load(source)
        if not isinstance(samples, list) or len(samples) > 30:
            raise ValueError
        last = date.min
        for row in samples:
            if not isinstance(row, dict) or row.keys() != {"date", "availableBytes", "sizes"}:
                raise ValueError
            day = date.fromisoformat(row["date"])
            sizes = row["sizes"]
            if (day <= last or row["date"] != day.isoformat() or not isinstance(sizes, dict)
                    or sizes.keys() - LABELS.keys() or type(row["availableBytes"]) is not int
                    or row["availableBytes"] < 0 or any(value is not None and
                    (type(value) is not int or value < 0) for value in sizes.values())):
                raise ValueError
            last = day
        return samples
    except FileNotFoundError:
        return []
    except (TypeError, ValueError, OSError, RecursionError):
        raise ValueError("Cannot read local machine history safely. Check machine-history.json.") from None


def history(store, folder, record):
    path = store / "machine-history.json"
    recorded = False
    if record:
        store.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Serialize simultaneous first checks without holding the project database open.
        fd = os.open(store, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            samples = load(path)
            today = date.today().isoformat()
            if not samples or samples[-1]["date"] < today:
                sizes = {key: allocated(key, root) for key, root in roots().items()}
                disk = os.statvfs(folder)
                samples = samples[-29:] + [{"date": today, "sizes": sizes,
                                          "availableBytes": disk.f_frsize * disk.f_bavail}]
                with tempfile.NamedTemporaryFile(dir=store, delete=False) as out:
                    try:
                        out.write(json.dumps(samples).encode())
                        out.flush()
                        os.replace(out.name, path)
                    except BaseException:
                        Path(out.name).unlink(missing_ok=True)
                        raise
                recorded = True
        finally:
            os.close(fd)
    else:
        samples = load(path)
    changes, free_change = [], None
    if len(samples) >= 2:
        before, after = samples[-2:]
        free_change = after["availableBytes"] - before["availableBytes"]
        for key, size in after["sizes"].items():
            previous = before["sizes"].get(key)
            if previous is not None and size is not None and previous != size:
                changes.append({"category": key, "changeBytes": size - previous})
        changes.sort(key=lambda row: -row["changeBytes"])
    return {"recorded": recorded, "samples": samples, "changes": changes, "freeChangeBytes": free_change}


def signed(delta):
    return ("+" if delta > 0 else "-" if delta < 0 else "") + amount(abs(delta))


def describe(report):
    samples = report["samples"]
    if not samples:
        print("No storage samples. Run os machine record to start.")
        return
    latest = samples[-1]
    print(f"{latest['date']}   {amount(latest['availableBytes'])} free   {len(samples)} recorded day{'s' if len(samples) != 1 else ''}")
    if len(samples) == 1:
        print("First sample. A later day will show changes.")
        for key, size in latest["sizes"].items():
            if size:
                print(f"{amount(size):>12}  {LABELS[key]}")
    else:
        print(f"Free space since {samples[-2]['date']}   {signed(report['freeChangeBytes'])}")
        print("Folder changes" if report["changes"] else "No change in folders measured on both days.")
        for row in report["changes"]:
            print(f"{signed(row['changeBytes']):>13}  {LABELS[row['category']]}")
    for sample in samples[-2:]:
        for key, size in sample["sizes"].items():
            if size is None:
                print(f"Incomplete scan   {sample['date']}   {LABELS[key]}")
    print("Folder sizes can include shared APFS blocks. Use the disk reading for actual free space.")
