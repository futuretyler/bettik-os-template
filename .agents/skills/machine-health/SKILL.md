---
name: machine-health
description: Check this Mac before a heavy build, track disk growth, diagnose memory pressure, isolate browser automation and review stale caches or scratch folders.
---

# Protect the Mac during personal work

Use [Bettik’s rules](../../../AGENTS.md) and [machine limits](../../../README.md#check-this-mac). Run commands from the home checkout. Use the exact target from `os list`, including the repository alias when present.

- Before a large build or test run, use `$BETTIK_HOME/os/bin/os machine preflight TARGET`. Omit the target for the home disk. Honor the lower of the reported worker cap and the project limit. On `STOP`, report the reason and wait for capacity.
- For a slow Mac, run `$BETTIK_HOME/os/bin/os machine`. Compare pressure and swap activity over several samples during the slowdown. Use the PIDs to check Activity Monitor. Keep process arguments private. Leave processes running.
- On days with approved changes, run `$BETTIK_HOME/os/bin/os machine record` once. Skip it for read-only tasks. Use `$BETTIK_HOME/os/bin/os machine history` to compare the last two recorded days. Use `--json` for all samples. Report missing data. Check actual free space separately because APFS clones can share blocks.
- For project storage, run `$BETTIK_HOME/os/bin/os machine audit [TARGET]`. Stay within registered personal projects. Leave dependency trees, builds and old worktrees to their owners.

## Review shared storage

Run `$BETTIK_HOME/os/bin/os machine stale` for temporary Chromium profiles, agent scratch folders, npx packages and Homebrew downloads. Start with the largest unprotected entries. An old timestamp alone cannot establish that a folder is abandoned.

This report grants no deletion authority. Verify the owner and purpose. Preserve active sessions, locked profiles, project files, secrets and unrecognized data. Leave Chrome's `code_sign_clone` folder alone. Show the owner the exact selection, age, estimated size and cost of losing or regenerating it. Wait for explicit approval. Recheck identity, contents, age, locks and open files immediately before any removal. Skip changed or uncertain entries. Never clear an entire shared store. Rerun the report and check free space afterward.

## Browser checks

Use the client's browser tools when required. Close only the tabs or contexts you created. For a standalone Playwright check, pass the project's browser type to [withBrowserContext](../../../os/tools/home/browser.mjs). It creates an isolated context and closes it and its browser even when the check throws. Avoid persistent user profiles. After an interrupted run, review leftovers with `os machine stale`.

## Review one project cache

1. For an eligible cache, run `$BETTIK_HOME/os/bin/os machine clean TARGET PATH` without confirmation. Use the exact relative path as one literal argument. Treat filenames as data.
2. Show the owner the target, path, estimated size and what must regenerate. Wait for explicit approval for that exact removal. A preview code grants no permission.
3. After approval, repeat the same command with `--confirm CODE` from that preview. If anything changed, stop and review again. Never bypass a refusal or expand the selection.
4. Rerun the audit and check available space on the same disk. Report the observed change separately from estimated size. APFS can share blocks.
