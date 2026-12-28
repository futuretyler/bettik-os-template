---
name: visual-pr
description: Draft or revise a pull request title or description from the change and the repository template. Covers the reviewer-facing text only.
---

# Describe a pull request

Use the requested change and the intended base. For an existing pull request, check its current diff and description. For a local draft, include the requested local changes. Distinguish proposed work from what the diff contains. Verify the behavior, constraints, and test claims against the available evidence.

- For a title, name the result in the repository's format. Include a required ticket key when known. For a title alone, stop there.
- For a body, preserve the repository template and any required workflow sections. Put the [change description](references/pr_description_template.md) inside its description section. Without a repository template, use the change description as the body.
- Apply ticket rules only where they govern the project. Flag missing information. Never invent a ticket, test, or rollout result.

Check every claim against the change. In a body, check that **Why the change** is one sentence. Give the caller the requested text. A drafting request grants no permission to save a file, create tickets, commit, push, or open or edit a pull request. The caller handles any separately authorized action.

[Sources for maintainers](references/sources.md)
