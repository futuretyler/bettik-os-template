---
name: technical-writing
description: Use when writing, editing, or reviewing technical documentation, RFCs, READMEs, or commit messages.
---

# Write for the reader's task

Use [visual-pr](../visual-pr/SKILL.md) for pull request titles and descriptions. Leave editorial writing, product copy, and ordinary chat outside this skill.

Identify the reader and the question the text must answer. Check the relevant code, change, or test result. Follow the repository's format. Give each section one purpose.

- In a tutorial, name the result and show what the reader sees at each step.
- In a how-to guide, put prerequisites first. Number the steps and give a final check.
- In a reference, group facts, limits, and errors by the names readers can look up.
- In an explanation, give the reason for a decision and its costs.

In a README, show how to start and link to detailed guides. In a request for comments (RFC), separate proposals from decisions and name open questions. In a commit message, state what changed and why.

## Make one brief edit pass every time

1. Use plain words. Name the actor when known. Give one instruction per sentence. Put each condition or warning before the action.
2. Cut filler, unsupported praise, and references to the conversation. Keep the reason, the limits, and any real uncertainty.
3. Check exact names, commands, and values against the source. For test claims, state where the check ran, what it proved, and what remains unverified.

Use the [editing guide](references/editing.md) only when a passage needs more work. For a review, report the problem and suggest a correction. This skill grants no permission to edit files, commit, or publish.

[Sources for maintainers](references/sources.md)
