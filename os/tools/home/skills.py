"""Read the personal skill registry from the installation, never from a target repository."""
import json
import os
import re


def catalog(system):
    root = system.parent
    registry = system / "registry/skills.json"
    shared = root / ".agents/skills"
    claude = root / ".claude/skills"
    for path in (registry, shared, claude):
        if path.is_symlink() or path.parent.is_symlink():
            raise ValueError(f"Personal skill path must be local: {path}")

    groups = json.loads(registry.read_text())
    if not isinstance(groups, dict):
        raise ValueError(f"Expected skill groups in {registry}")
    entries = {}
    for group, names in groups.items():
        if not re.fullmatch(r"[a-z][a-z-]*", group) or not isinstance(names, list):
            raise ValueError(f"Expected a group and a list of skills in {registry}")
        for name in names:
            if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or name in entries:
                raise ValueError(f"Invalid or duplicate skill name in {registry}")
            entries[name] = group
    if "home" not in entries:
        raise ValueError(f"Missing home skill in {registry}")

    for directory in (shared, claude):
        installed = {p.name for p in directory.iterdir() if p.is_symlink() or p.is_dir()}
        difference = installed.symmetric_difference(entries)
        if difference:
            raise ValueError(f"Check {directory} against {registry}: {', '.join(sorted(difference))}")

    rows = []
    for name, group in entries.items():
        folder, link = shared / name, claude / name
        if folder.is_symlink() or not link.is_symlink() or os.readlink(link) != f"../../.agents/skills/{name}":
            raise ValueError(f"Expected {link} to link directly to the local folder {folder}")
        skill = folder / "SKILL.md"
        for path in folder.rglob("*"):
            if path.is_symlink() or (path.name == "SKILL.md" and path != skill):
                raise ValueError(f"Unexpected link or nested skill: {path}")
        if not skill.is_file():
            raise ValueError(f"Missing personal skill: {skill}")
        # The catalog uses single-line names and descriptions in each skill's front matter.
        header = skill.read_text().split("---\n", 2)
        if len(header) != 3 or header[0] or f"name: {name}" not in header[1].splitlines():
            raise ValueError(f"Check the skill name in {skill}")
        description = next((line[13:].strip() for line in header[1].splitlines() if line.startswith("description: ")), "")
        if description.startswith('"'):
            description = json.loads(description)
        elif description.startswith("'") and description.endswith("'"):
            description = description[1:-1].replace("''", "'")
        if description in ("", "|", "|-", ">", ">-"):
            raise ValueError(f"Expected a one-line skill description in {skill}")
        rows.append({"name": name, "group": group, "description": description, "path": str(skill)})
    return rows
