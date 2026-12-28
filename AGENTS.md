# bettik-os

Keep project notes, decisions and evidence here. Keep code in each project's repository. Never add a public remote to your working personal home or install global rules. Start background jobs only through approved workflows.

Keep employer accounts, tools, data and schedules out of personal work (configure optional `workAccounts` and `workFolders` in `fleet/home.json`). Keep secrets out of notes and logs.

## Start here

Call `os`, `bloodflow` and `tui` by their full paths under `<home>/os/bin/`. Other copies can use a different account or database. Start with `os list` and `os status --json`.

Answer questions and handle small local tasks directly. Use the local [`$home` skill](.agents/skills/home/SKILL.md) for project setup, coordination, tasks and workflow results. Keep the coordinating thread in this checkout.

On days with approved changes, run `os machine record` once. Before large local builds or test runs, use `os machine preflight [TARGET]`. Respect the lower of its worker cap and the project's cap. Wait on `STOP`. Use [`$machine-health`](.agents/skills/machine-health/SKILL.md) for diagnostics, browser automation and cleanup.

For read-only requests, defer all changes, including notes, corrections and review checkpoints. Otherwise, when the owner identifies a mistake, correct it within scope and record it once. Follow the [learning guide](.agents/skills/home/references/learning.md) for corrections and when status shows a review due or findings to check.

## Personal skills

Use only this home's [registry](os/registry/skills.json) for custom skills. Run `<home>/os/bin/os skills NAME` and read the returned file, even when a global rule names another copy. Report a failed lookup. Do not fall back to a global copy.

For [code review](.agents/skills/code-review/SKILL.md), the personal task queue is the issue tracker. Use the approved task or direct request as the specification. Supply the base commit and the applicable project rules to the reviewers. For a review of uncommitted changes the base is `HEAD`.

## Limits on action

- Register only checkouts the owner selects. Setup grants no permission to start delivery.
- Respect the project owner, scope, pauses and dependencies. A suggested command or draft task grants no approval.
- Use `os gh TARGET` and `os git TARGET` for registered repositories. They select the project's GitHub account. Plain `gh` can use another login. `os git` uses the current project worktree when inside it and the registered checkout otherwise.
- When private snapshot publishing is configured in `fleet/home.json`, a request to commit this home includes publishing to private GitHub in the same turn unless the owner says to keep it local. Stage only the requested changes and run `<home>/os/bin/os commit-home -m "Message"` from the home root. For an existing commit, use `<home>/os/bin/os push-home`. Verify the published tree before reporting success. Resolve a failed push and retry without making another commit.
- In other repositories, push only when the owner asks. Comments and pull requests still need a request. Approved Bloodflow builds and watches merge ready, mergeable pull requests when CI passes or no checks run. Respect review gates and verify the head before merging. Only the owner approves workflow versions.

## Before reporting success

Check the result where it must work. Run the smallest relevant checks and review the diff for errors, data loss and unrelated changes. Report the result, any gap in the evidence and the next useful task.
