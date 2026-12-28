---
name: tdd
description: Drives test-first development and regression fixes. Use for a failing test, a red-green cycle, or a check that must fail before the fix and pass afterward.
---

# Test one outcome at a time

Name the input, the interface the caller uses, and the result the caller must observe. If the approved task defines that boundary, use it without asking again.

Prefer one end-to-end test through that interface. Reuse existing coverage. Add a unit test only for an important case the end-to-end test cannot check well.

1. Write or select one test before changing the implementation. Get the expected result from the specification or an independent worked example. Check the output or visible effect. Avoid assertions about private calls.
2. Run the test on the unchanged code. Confirm that it fails for the expected reason. If it passes or fails for another reason, check the reproduction before changing code. If the behavior already works, leave the code alone.
3. Make the smallest change that fixes the cause. Keep the assertions intact.
4. Rerun the same test and confirm it passes. Run the nearest check for affected callers. Repeat for the next outcome.

If an automated test is unsafe or impractical, use the closest safe check, such as a command or a browser action. Run it before and after the change when possible.

Report what you observed before and after the change. If a test or check was unsafe or unavailable, explain why and name what remains unverified.

[Sources for maintainers](references/sources.md)
