---
name: implement
description: Builds and verifies an approved task when explicitly assigned to implement it. The caller owns review and publication.
disable-model-invocation: true
---

# Implement an approved task

Read the approved task, the repository instructions, and any workflow brief. Identify your role, the expected result, and where to verify it. If the task cites a specification, read the relevant part.

1. Check the branch and working tree. Preserve unrelated edits.
2. Trace the affected call from the public interface to the code that owns the behavior. Check existing tests and nearby failure paths. For a migration or shared contract, check [affected callers](../explain/references/trace.md#what-else-could-break).
3. For TypeScript, apply [coding-standards](../coding-standards/SKILL.md) and only its relevant topics.
4. Follow [test-driven development](../tdd/SKILL.md) for each change in behavior. Update affected callers within scope.
5. Check each change through the caller before starting the next. Run focused tests and type checks as needed. Verify the actual result where the task requires it. Fix failures you caused and rerun the affected checks.

If several fixes fail the same check, test their shared assumption before trying another. Follow the checks assigned to your role, including a full suite when required.

The task, repository and workflow decide who reviews, commits, pushes and opens a pull request. This skill grants no additional permission.

Report the observed result, the commands and environment, and any gap in the evidence. If a check cannot run, give the exact command and the blocker.

[Sources for maintainers](references/sources.md)
