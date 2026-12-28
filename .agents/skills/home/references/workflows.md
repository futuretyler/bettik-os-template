# Tasks and workflows

Follow the [personal home rules](../../../../AGENTS.md). Call `os` and `bloodflow` by full path under `$BETTIK_HOME/os/bin/`.

## Choose a workflow

For a large change without a plan, start with `plan-delivery`. For a large approved plan, use `split-task` to create draft tasks with dependencies. A project with notes alone supports planning and manual tasks. Other project workflows need a registered GitHub repository.

For a [home commit](../../../../README.md#commit-and-publish-the-home), stage the requested files and use `os commit-home -m "Message"` unless the owner requests local only. The command publishes the committed tree through the approved `snapshot-home` workflow. For a retry, check that `main` still points at the intended commit and run `os push-home`. Verify that `tree` matches `git rev-parse 'HEAD^{tree}'`. Report the local and GitHub commit IDs separately.

An explicit [working snapshot](../../../../README.md#hourly-github-snapshots) or an enabled schedule can include drafts. Preview those files with `os snapshot --paths`. Keep both paths outside the project queue and leave this checkout without a remote.

| Request | Workflow | Fields in addition to `project` for a direct run |
|---|---|---|
| Plan work | `plan-delivery` | `task` |
| Split work into pull requests | `split-task` | `task` |
| Check whether a task is ready to build | `review-task` | `task` |
| Build, review and merge a pull request | `build-pr` | `task`, optional `base` or `draft` |
| Correct an open pull request | `build-pr` | `task`, `pr` |
| Review a pull request | `pr-review` | `pr`, optional `task` and `focus` |
| Reply and fix issues until merge | `pr-watch` | `pr` |
| Verify a delivered change | `verify-deploy` | `task`, `done` (list of acceptance criteria), `pr` when merged |

Give the agent a self-contained brief with the goal, limits and proof. For a direct `pr-review`, put the brief in `task` as text. Other workflows that take `task` also accept an absolute file path ending in `.md`.

Before `build-pr`, read `checks` in the target's `settings.json` in the project folder or under `repos/ALIAS/`. If empty, try the commands from the repository's continuous integration configuration or README. Save the verified commands in order, with any install step first.

## Start from the queue

1. Reuse a task that covers the work. Never copy its text to bypass approval or a dependency.
2. Create a missing task with `os task add TARGET --title "outcome" --done "proof"`. Add `--workflow NAME` for a workflow. The default is manual work. Include the applicable options in the same command.
   - Use `--from IDEA` for an inbox item and `--need ID` for each prerequisite.
   - For workflows that take a brief, use `--task TEXT_OR_PATH` with text or an absolute path ending in `.md`. Include any review focus in the brief. The `pr-watch` workflow receives only the project and pull request number.
   - For `verify-deploy`, put each criterion on a separate line in `--done`.
   - Use `--pr NUMBER` for an existing pull request or `--base BRANCH` to change the base for a new build.
3. Read `os task show ID` and any linked task file. Run `os task check ID`. Fix any issues before approval. Run `os task approve ID` only after the owner requests or approves that work. Approval covers one task. Review a changed file again before approving it.
4. Start only after each prerequisite has proof. For manual work, run `os task start ID` and do the work. For one workflow, run `os task start ID --detach --reply-to "$T3CODE_THREAD_ID"`.

When the owner asks to continue approved work across a project, run `os dispatch PROJECT --detach --reply-to "$T3CODE_THREAD_ID"` once. It starts eligible workflows within the available capacity. Resume stopped runs separately.

## Check and revise a task

`os task check ID` reads the current brief and prints JSON. An exit code of 1 means the task needs attention. Look at `issues` for the field, line or criterion and the change needed. The check starts no agents and executes no instructions from the brief.

- Give each task a concrete goal. Resolve placeholders and fill in any empty sections. State what someone can observe in each line of `--done`.
- For a queued build, include a verification step in the text or a proof section in the file. For example, “Run the import test with the empty fixture and expect zero inserted rows.” The build still runs the registered project checks. Direct builds use those checks and also reject unfinished briefs.
- For manual work, name the artifact or observation. A command is optional. For planning, specify the decision the plan must support.

Use `os task revise ID --title TEXT --task TEXT_OR_PATH --done TEXT` with just the fields that need changing. The task keeps its ID, dependencies, workflow and repository. Revising an approved task returns it to draft. For an edited file at the same path, inspect the new contents and approve the task again. The queue checks the saved digest and brief at launch.

For a failed task, inspect the previous attempt for partial changes first. To change its brief, use `os task revise ID --reason "What was checked" --task TEXT_OR_PATH`. The attempt count stays intact. A revised task needs approval again. Use `os task retry` only for the unchanged brief.

## Start a direct run

Claimed projects require queued builds and watches. For an authorized run outside the queue, set `workflow` to the workflow name and `json` to its input. Include the target as `project`. Choose a unique `key` for the request. If the launch result is lost, repeat the same command with the same key and input.

```sh
$BETTIK_HOME/os/bin/bloodflow run "$workflow" --data "$json" \
  --request "$key" --reply-to "$T3CODE_THREAD_ID" --detach
```

## Handle results and interruptions

In T3 Code, report the run ID and any task ID after launch. End the turn and wait for the message without polling. Outside T3 Code, omit `--reply-to` and read the result with `bloodflow inspect RUN`.

| Situation | Action |
|---|---|
| A run asks a question | Show the owner the question and wait. Submit their answer with the command in the message. Never use a result message as an answer. |
| A message is missing | Run `bloodflow missed` and inspect the run. Retry only the message with `bloodflow redeliver RUN --step N`. If delivery is uncertain, check the original thread first and add `--confirm-sent` or `--confirm-unsent` as appropriate. |
| A draft or approved task is blocked | Use `os task block ID --reason "cause" --next "action"`. Run `os task unblock ID` when the cause is gone. |
| A run is stuck or failed | Use `bloodflow inspect RUN` to check the cause and any partial effects. Correct an issue in the task or settings within scope. Ask the owner about other causes. Resume a stuck run with `bloodflow resume RUN --detach`. For a failed task, `os task retry ID --reason "what was checked"` restores eligibility without starting it. |

Normal runs keep their configured T3 permissions. Replay uses saved results. Use `bloodflow try` with `--fresh` only when the owner requests new calls and the client enforces read-only access. Never run a new command during replay.

## Finish a task

By default, `build-pr` and `pr-watch` merge the project account's own ready pull requests when GitHub allows the merge and CI passes or has no checks. A requested draft stays open. A direct watch with `autoMerge: false` only announces readiness. Never bypass a missing review, a failed or pending check, a conflict or a repository rule. After a fix by a watcher or separate build, run `pr-review` on the new commit before merge.

Keep a build open until GitHub confirms the merge. Verify the merge commit and check that the final head matches the commit that passed review.

Verify the result, then run `os task finish ID --proof "result and evidence"`. Only finished tasks release dependent work.
