"""Foreground Mac health checks. No saved samples or process arguments."""
import json
import os
import re
import subprocess
import time

import decision_client


GIB = 1024 ** 3
SWAP_UNITS = {"K": 1024, "M": 1024 ** 2, "G": GIB, "T": 1024 ** 4}


def limits(installation, home):
    keys = {"warnFreeGiB", "stopFreeGiB", "maxWorkers"}
    values = {}
    for path in (installation / "fleet/defaults.json", home / "fleet/local.json"):
        if decision_client.decide(
            "machineLimitsValid",
            {"anySymlink": path.is_symlink() or path.parent.is_symlink(), "hasAllKeys": True, "noExtraKeys": True,
             "allPositiveInts": True, "stopFreeGiB": 1, "warnFreeGiB": 2, "maxWorkers": 1},
        ) == "deny_symlink":
            raise ValueError("Keep fleet settings in local files without links.")
        if path.name == "local.json" and not path.exists():
            continue
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            raise ValueError(f"Cannot read fleet/{path.name} as JSON.") from None
        valid_dict = isinstance(data, dict)
        no_extra = valid_dict and not (data.keys() - keys)
        all_pos = valid_dict and all(type(v) is int and 1 <= v <= 0x7fffffff for v in data.values())
        check = decision_client.decide(
            "machineLimitsValid",
            {"hasAllKeys": True, "noExtraKeys": no_extra, "allPositiveInts": all_pos,
             "stopFreeGiB": 1, "warnFreeGiB": 2, "maxWorkers": 1, "anySymlink": False},
        )
        if check != "allow":
            raise ValueError(f"Use only positive integers for {', '.join(sorted(keys))} in fleet/{path.name}.")
        values.update(data)
    final_check = decision_client.decide(
        "machineLimitsValid",
        {
            "hasAllKeys": values.keys() == keys,
            "noExtraKeys": True,
            "allPositiveInts": True,
            "stopFreeGiB": values.get("stopFreeGiB", 0),
            "warnFreeGiB": values.get("warnFreeGiB", 0),
            "maxWorkers": values.get("maxWorkers", 0),
            "anySymlink": False,
        },
    )
    if final_check != "allow":
        raise ValueError("Fleet settings need maxWorkers and stopFreeGiB below warnFreeGiB.")
    return values


def read(*args):
    try:
        return subprocess.run(args, check=True, text=True, capture_output=True,
                              timeout=3, env={"LC_ALL": "C"}).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def swap_counters():
    sample = read("/usr/bin/vm_stat")
    size = re.search(r"page size of (\d+) bytes", sample)
    counts = dict(re.findall(r"^(Swapins|Swapouts):\s+(\d+)", sample, re.M))
    if size and len(counts) == 2:
        return {name: int(value) * int(size[1]) for name, value in counts.items()}


def details(memory):
    first = swap_counters()
    start = time.monotonic()
    ram = read("/usr/sbin/sysctl", "-n", "hw.memsize")
    swap = read("/usr/sbin/sysctl", "-n", "vm.swapusage")
    used = re.search(r"\bused\s*=\s*(\d+(?:\.\d+)?)\s*([KMGT])", swap)
    memory.update(physicalBytes=int(ram) if ram.isdigit() else None,
                  swapUsedBytes=int(float(used[1]) * SWAP_UNITS[used[2]]) if used else None,
                  sampleSeconds=None, swapInBytes=None, swapOutBytes=None)
    # Only numeric fields for this user. Command lines may contain private paths or secrets.
    rows = []
    for line in read("/bin/ps", "-U", str(os.getuid()), "-o", "pid=,%cpu=,rss=").splitlines():
        try:
            pid, cpu, rss = line.split()
            rows.append({"pid": int(pid), "cpuPercent": float(cpu), "residentBytes": int(rss) * 1024})
        except ValueError:
            continue
    if first:
        time.sleep(max(0, 1 - (time.monotonic() - start)))
        last = swap_counters()
        if last and all(last[k] >= first[k] for k in first):
            memory.update(sampleSeconds=round(time.monotonic() - start, 2),
                          swapInBytes=last["Swapins"] - first["Swapins"],
                          swapOutBytes=last["Swapouts"] - first["Swapouts"])
    return {col: sorted(rows, key=lambda row: row[col], reverse=True)[:3] for col in ("cpuPercent", "residentBytes")}


def preflight(available, total, level, policy):
    # macOS exports dispatch pressure flags. See sysctl_memorystatus_vm_pressure_level in
    # https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_memorystatus_notify.c
    pressure = {"1": "normal", "2": "warning", "4": "critical"}.get(level, "unknown")
    below_stop = available < policy["stopFreeGiB"] * GIB
    below_warn = available < policy["warnFreeGiB"] * GIB
    decision = decision_client.decide(
        "machinePreflight",
        {
            "belowStopDisk": below_stop,
            "belowWarnDisk": below_warn,
            "pressure": pressure,
            "maxWorkers": policy["maxWorkers"],
        },
    )
    reasons = []
    if below_warn:
        limit = policy["stopFreeGiB"] if below_stop else policy["warnFreeGiB"]
        reasons.append(f"Free disk space is below {limit} GiB.")
    if pressure != "normal":
        reasons.append(f"Memory pressure is {pressure}.")
    return {
        "limits": policy,
        "disk": {"availableBytes": available, "totalBytes": total},
        "memory": {"pressure": pressure},
        "state": decision["state"],
        "workers": decision["workers"],
        "reasons": reasons,
    }


def health(folder, policy, full=False):
    volume = os.statvfs(folder)
    level = read("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level")
    report = preflight(volume.f_frsize * volume.f_bavail, volume.f_frsize * volume.f_blocks, level, policy)
    if full:
        report["processes"] = details(report["memory"])
    return report


def amount(size):
    if size is None:
        return "unavailable"
    if size >= GIB:
        return f"{size / GIB:.1f} GiB"
    if size >= 1024 ** 2:
        return f"{size / 1024 ** 2:.1f} MiB"
    return f"{size / 1024:.0f} KiB"


def describe(report):
    disk, memory = report["disk"], report["memory"]
    cap = report["workers"]
    advice = "Wait before building" if cap == 0 else f"Use at most {cap} build worker{'s' if cap != 1 else ''}"
    print(f"{report['state'].upper()}   {advice}")
    print(f"Disk   {amount(disk['availableBytes'])} available of {amount(disk['totalBytes'])}")
    print(f"Memory pressure   {memory['pressure']}")
    for reason in report["reasons"]:
        print(reason)
    if "processes" in report:
        print(f"RAM   {amount(memory['physicalBytes'])}   Swap used   {amount(memory['swapUsedBytes'])}")
        if memory["sampleSeconds"]:
            print(f"Swap in {memory['sampleSeconds']} s   {amount(memory['swapInBytes'])} in, {amount(memory['swapOutBytes'])} out")
        else:
            print("Swap activity unavailable")
        for col, label in (("cpuPercent", "CPU"), ("residentBytes", "Resident memory")):
            top = []
            for row in report["processes"][col]:
                metric = amount(row[col]) if col == "residentBytes" else f"{row[col]:.1f}%"
                top.append(f"PID {row['pid']} ({metric})")
            print(label, "  ".join(top) or "unavailable", sep="   ")
