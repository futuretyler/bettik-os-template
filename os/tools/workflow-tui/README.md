# bloodflow-tui

A terminal dashboard for Bloodflow and the personal home. It shows runs, decisions and lessons across projects. It needs Node.js 24 and pnpm.

## Start it

```sh
pnpm --dir os/tools/workflow-tui install
os/bin/tui
```

`os/bin/tui --help` shows the options. `--read-only` turns off each action.

The dashboard reads the project names in `work/projects/` and opens `~/.bloodflow-personal/bloodflow.sqlite` for reading. Each change goes through `os/bin/bloodflow`. `PERSONAL_BLOODFLOW_HOME` names another folder, for the dashboard and for its commands.

Token counts come from `~/.t3/userdata/statev2.sqlite`, which T3 Code owns and can change. When the dashboard can't read it, everything else still works. `T3_STATE_DB` names another file.

## The tabs

Use `1` through `6`, the left and right arrows or a click to change tabs. Press `t` to change the Overview time window, `r` to refresh or `q` to quit.

**Overview** compares the window with the period before it. At 132 columns or more it also has two panels, and `w` shows the next two: why runs failed, where the time of `build-pr` goes, workflows, and models. A `≥` before the token total means that some turns have no full count.

**Runs** has each run and its steps.

| Key | What it does |
|---|---|
| `f`, `/` | Filters, searches |
| `g` | Groups the runs by pull request |
| `s`, `v`, `m` | Shows the steps, the output or the report |
| `Enter`, `Tab` | Moves into the run. On a step, `Enter` opens its thread in T3 Code |
| `o` | Opens the pull request |
| `c` | Copies a command that shows the run or the thread |

In the groups, `✓` is a stage that reached its goal, `!` is one that ended without it, such as a review that asks for changes, `●` works, `?` waits for you, and `✕` failed or stopped. The lists show the outcome of a `!` run in red.

**Needs You** has the open questions, the calls of `pr-watch` such as `READY TO MERGE`, the runs that stopped, the failures of the last two days, and the versions that wait for approval. `[` and `]` change the item. The arrows and `Enter` choose what to do. Before approval, use the displayed `bloodflow source` command to read the saved version. Approval applies to new runs. It starts no work.

In both tabs, `x` cancels a run and `u` resumes it. Each action opens a dialog and starts with a second key. `PgDn` shows the rest of a long question. When the run changed while the dialog was open, a resume or an answer starts nothing and the dialog says why. A resume with `--force` does the open step again, so its work can be done two times.

**Home** shows project owners, pauses, open decisions, ideas, tasks, prerequisites, available agent capacity and missed messages. A task in `review` still needs proof. Use `os task show ID` for its full brief.

On a missed message press `m`, then confirm to retry the message alone. For an uncertain delivery check the original thread first. Use `bloodflow redeliver RUN --step N --confirm-sent` to record success or `--confirm-unsent` to retry. An open question prevents delivery. The [home guide](../../../README.md) lists the project commands.

### Learning

Press `5` or start directly with `$BETTIK_HOME/os/bin/tui --tab learning`. The tab reads the full history across projects. It keeps decisions and workflow approvals in their usual places.

| Key | What it does |
|---|---|
| `p` | Cycle through projects with evidence and return to all projects. Each project includes its repositories. |
| `f` | Cycle through lessons that need attention, proposals, shipped fixes, reopened fixes, items to check and recurring mistakes. |
| `/` | Search for a cause, project, correction, workflow or fix. Press `Enter` to keep the search. |
| `↑`, `↓`, `Enter` | Select a lesson and expand its details. A narrow terminal starts with the list. |
| `[`, `]` | Read the previous or next piece of evidence for this lesson. |
| `PgUp`, `PgDn` | Scroll through the change, skipped controls, proof and later results. |
| `o` | Open the selected observation’s run in **Runs**, when available. |
| `Esc` | Leave the expanded view or clear the filters. |

The totals cover the selected project across all dates. Click a total to filter the list by status. Search and status filters keep the totals in view. On wide terminals, **Prevention** shows proposed, shipped and reopened fixes by layer.

Multiple corrections on one run count as one incident. Unchecked findings wait for confirmation. An unclassified correction counts as a correction and still needs a category.

**Recurring** means at least two separate open incidents in seven days. **Reopened** means a confirmed mistake returned after a fix. A shared fix shows its results across projects. Replay checks count passing trials and show how many judgments remain. Review the [required cases](../../../.agents/skills/home/references/learning.md#regression-cases) before approving a version. Zero later runs gives no evidence from use.

When the database has older corrections, open `$home` once to import them. Then press `r`. See [Learn from corrections](../../../.agents/skills/home/references/learning.md) for the review steps.

### Weekly scorecard

Press `6` or run `$BETTIK_HOME/os/bin/tui --tab scorecard`. The left column covers the last full Monday through Sunday in local time. The right column covers the week before it. Press `[` or `]` to change weeks, `p` to cycle through projects, `↑` or `↓` to scroll, and `?` for definitions. The current week is marked in progress.

| Measure | What counts |
|---|---|
| Review catches and after merge | A confirmed mistake counts once per category and source run in the week it occurred. A report without a run stands alone. A chat correction without a known review stage goes under other incidents. |
| First attempt | Of first attempts on queued workflow tasks that ended this week, how many advanced to review. A retry leaves the first result intact. |
| Repeat incidents | Of confirmed incidents, how many repeated a class after a matching fix in any prevention layer. A fix confined to another repository does not count. |
| Repeat runs | Of runs covered by a shipped workflow fix, how many repeated a mistake that fix addressed. The run must have started after shipment on a covered version. |
| Reopened fixes | Fixes whose recorded trigger was a confirmed incident this week. |
| Interventions per task | Answered workflow questions and confirmed chat or human review corrections linked to all attempts of queued workflow tasks finished with proof this week, divided by the number of those tasks. Conversations outside these records are invisible. |
| Workflows and models | Share of ended runs that advanced under the queue rules. For example, a verifier must return `verified`. A review that requests changes can be useful even though it did not advance. Each participating role and model counts once per run. Several models can share a result. |

The report excludes snapshots, replay trials, unfinished runs and cancellations. A dash means there is no sample. Confirming a finding later can change a past week. Use the counts to judge the sample size before comparing rates.

For the same figures in the terminal, run `$BETTIK_HOME/os/bin/os scorecard [PROJECT] [--week current|YYYY-Www] [--json]`. A project includes its repositories. Use `PROJECT:ALIAS` for one repository.

## The states

| Tag | Meaning |
|---|---|
| `LIVE` | Runs now |
| `WTCH` | Runs, and only waits for a time or for GitHub |
| `WAIT` | Has a question for you |
| `INTR` | Its process is gone |
| `STUK` | bloodflow stopped it and says why |
| `FAIL`, `CANC`, `DONE` | Ended: failed, cancelled by a person, completed |

The dashboard leaves out trials of a new version. `bloodflow serve` shows them.

## Test it

```sh
pnpm --dir os/tools/workflow-tui typecheck
pnpm --dir os/tools/workflow-tui test
```
