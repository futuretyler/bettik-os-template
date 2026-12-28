import { fileURLToPath } from 'node:url';

// Project worktrees do not inherit the home checkout's skill directory.
export function initialPrompt(prompt, session) {
    if (session || !process.env.BLOODFLOW_RUN_ID) return prompt;
    const os = fileURLToPath(new URL('../../../bin/os', import.meta.url));
    return `For custom skills use only "${os}" skills NAME and read the returned file. Report failed lookups. Do not use global copies.
For code-review, the personal task queue is the issue tracker and the task is the specification. Use the supplied base and project rules. Use "${os}" git TARGET and "${os}" gh TARGET for registered repositories. Stay within this step's permissions.
Before large local builds or tests, run "${os}" machine preflight TARGET. Respect the lower of its worker cap and the project's cap. Wait on STOP.
When the task permits changes, run "${os}" machine record once per workday. For browser automation, use machine-health and close only the contexts you create.

${prompt}`;
}
