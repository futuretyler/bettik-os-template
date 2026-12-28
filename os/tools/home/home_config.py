"""Load optional local home identity, work boundaries and private snapshot settings."""
from __future__ import annotations
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re


DEFAULT_HOME_NAME = "bettik-os"
TOP_KEYS = {"homeName", "ownerName", "workAccounts", "workFolders", "snapshot"}
SNAPSHOT_KEYS = {"account", "userId", "repo", "repoId", "branch", "email", "launchdLabel"}
REPO_PATTERN = re.compile(r"^[\w.-]+/[\w.-]+$")


@dataclass(frozen=True)
class SnapshotConfig:
    home_name: str
    account: str
    user_id: int
    repo: str
    repo_id: int
    branch: str
    email: str
    launchd_label: str

    @property
    def url(self):
        return f"https://github.com/{self.repo}.git"

    @property
    def branch_short(self):
        return self.branch.removeprefix("refs/heads/")


@dataclass(frozen=True)
class HomeConfig:
    home_name: str
    owner_name: str
    work_accounts: frozenset
    work_folders: tuple
    snapshot: SnapshotConfig | None


def _check_local_file(path):
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError("Keep home settings in a local file without links.")


def _nonempty_str(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Expected a non-empty string for {field} in fleet/home.json.")
    return value.strip()


def _positive_int(value, field):
    if type(value) is not int or value < 1:
        raise ValueError(f"Expected a positive integer for {field} in fleet/home.json.")
    return value


def _str_list(value, field):
    if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
        raise ValueError(f"Expected a list of non-empty strings for {field} in fleet/home.json.")
    return [item.strip() for item in value]


def config_path(installation, home):
    override = os.environ.get("PERSONAL_HOME_CONFIG")
    if override is not None:
        return Path(override).expanduser() if override.strip() else None
    for base in (Path(home), Path(installation)):
        candidate = base / "fleet/home.json"
        if candidate.is_symlink() or candidate.parent.is_symlink():
            raise ValueError("Keep home settings in a local file without links.")
        if candidate.exists():
            return candidate
    return None


def _parse_snapshot(raw, home_name):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("Expected an object or null for snapshot in fleet/home.json.")
    unknown = set(raw.keys()) - SNAPSHOT_KEYS
    if unknown:
        raise ValueError(f"Unknown snapshot keys in fleet/home.json: {', '.join(sorted(unknown))}.")
    account = _nonempty_str(raw.get("account"), "snapshot.account")
    user_id = _positive_int(raw.get("userId"), "snapshot.userId")
    repo = _nonempty_str(raw.get("repo"), "snapshot.repo")
    if not REPO_PATTERN.fullmatch(repo):
        raise ValueError("Expected owner/name for snapshot.repo in fleet/home.json.")
    repo_id = _positive_int(raw.get("repoId"), "snapshot.repoId")
    branch = _nonempty_str(raw.get("branch", "refs/heads/main"), "snapshot.branch")
    if not branch.startswith("refs/heads/"):
        raise ValueError("Expected a refs/heads/... branch for snapshot.branch in fleet/home.json.")
    default_email = f"{user_id}+{account}@users.noreply.github.com"
    email = _nonempty_str(raw.get("email", default_email), "snapshot.email")
    default_label = f"com.{account}.{home_name}.snapshot"
    launchd_label = _nonempty_str(raw.get("launchdLabel", default_label), "snapshot.launchdLabel")
    return SnapshotConfig(
        home_name=home_name,
        account=account,
        user_id=user_id,
        repo=repo,
        repo_id=repo_id,
        branch=branch,
        email=email,
        launchd_label=launchd_label,
    )


def load(installation, home):
    path = config_path(installation, home)
    data = {}
    if path is not None:
        _check_local_file(path)
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            raise ValueError(f"Cannot read {path} as JSON.") from None
        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object in fleet/home.json.")
        unknown = set(data.keys()) - TOP_KEYS
        if unknown:
            raise ValueError(f"Unknown keys in fleet/home.json: {', '.join(sorted(unknown))}.")
    home_name = _nonempty_str(data.get("homeName", DEFAULT_HOME_NAME), "homeName")
    owner_name = _nonempty_str(data.get("ownerName", "Owner"), "ownerName")
    accounts = frozenset(item.lower() for item in _str_list(data.get("workAccounts", []), "workAccounts"))
    configured_folders = _str_list(data.get("workFolders", []), "workFolders")
    folders = [Path.home() / ".bloodflow"]
    for item in configured_folders:
        resolved = Path(item).expanduser()
        if resolved not in folders:
            folders.append(resolved)
    snap = _parse_snapshot(data.get("snapshot"), home_name)
    return HomeConfig(
        home_name=home_name,
        owner_name=owner_name,
        work_accounts=accounts,
        work_folders=tuple(folders),
        snapshot=snap,
    )


def work_accounts(installation, home):
    return load(installation, home).work_accounts


def work_folders(installation, home):
    return load(installation, home).work_folders


def require_snapshot(installation, home):
    cfg = load(installation, home)
    if cfg.snapshot is None:
        raise ValueError(
            "Snapshot publishing is not configured. Add a snapshot section to fleet/home.json "
            "(see fleet/home.example.json)."
        )
    return cfg.snapshot


def snapshot_fingerprint(installation, home):
    cfg = load(installation, home)
    if cfg.snapshot is None:
        return b"snapshot:unconfigured"
    snap = cfg.snapshot
    payload = {
        "homeName": snap.home_name,
        "account": snap.account,
        "userId": snap.user_id,
        "repo": snap.repo,
        "repoId": snap.repo_id,
        "branch": snap.branch,
        "email": snap.email,
        "launchdLabel": snap.launchd_label,
    }
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
