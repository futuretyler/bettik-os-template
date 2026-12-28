---
name: home
description: Manage personal projects in bettik-os. Use for project setup, status, ideas, handoffs, pauses, approved work, workflow results and corrections.
---

# Coordinate personal projects

Follow the [personal home rules](../../../AGENTS.md). Use the current `os status --json` result to choose the next action.

## Choose the next action

- To create a project or make this thread its manager, follow [project setup](references/setup.md) in a dedicated home thread. Stay in that thread. A question about setup starts nothing.
- For “What needs me?”, lead with the most urgent decision. Check open decisions, blocked tasks, waiting or interrupted runs, missed messages, learning proposals and pending workflow versions. Name each blocker and its owner.
- Capture an unassigned idea with `os inbox "idea"`. Use `os create NAME --goal "goal" --done "test"` only for standalone notes. On request, attach a selected checkout to an existing project with `os add PATH --project NAME --name ALIAS`.
- Follow [the learning guide](references/learning.md) for corrections, `learning.review.due`, pending findings, recurring mistakes, flagged workflows or reopened fixes. Check only the current personal thread.
- Use `os learn list` for open fixes, `os eval list` for regression cases and `os lessons --month YYYY-MM` for history. Compare weekly outcomes with `os scorecard [PROJECT]`. Include the sample sizes.

## Find the project

Use `os locate PATH` for a folder. For an unnamed follow-up, use the single project whose `owner` matches `actor`. If the match is unclear, resolve it before acting.

Check `os status PROJECT --json` for the owner, handoff, open questions, missed messages, results and proof. Read `project.md`, `punchlist.md` and recent `log.md` entries in `work/projects/PROJECT/`. All repositories in the project share these notes and one owner.

Use `os project TARGET` for settings and checkout details. `TARGET` is `PROJECT` or `PROJECT:ALIAS` for a named repository. If there is a checkout, read its instructions, check Git status and verify the notes against the code. Preserve local edits.

## Own and direct work

- Claim unowned work with `os claim PROJECT`. If another thread owns it, wait for a handoff. The owner transfers authority with `os handoff PROJECT THREAD --note "state, evidence, next action"` and stops directing work. If the owner is gone, use `os claim PROJECT --from OWNER --note "reason"` only when the owner requests takeover.
- Record an open decision with `os decision PROJECT "question"`. Present one question and a recommendation. Save the owner's choice once with `os decide ID "answer"`.
- To pause everything except one project, use `os pause all --except PROJECT`. Run `os resume all` to clear the global pause. Individual pauses remain. A running step can finish.
- For plans, queued tasks, delivery, run messages or recovery, follow [tasks and workflows](references/workflows.md).

## Keep the project record

Update the state in `project.md`. Link research, drafts, task IDs and reports from the notes. Move completed items from `punchlist.md` to a dated entry in `log.md` with the check, result and any gap.
