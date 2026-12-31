# bloodflow

bloodflow runs workflows on this computer and keeps each run in one database. A workflow is one file of [Blood](https://github.com/anomalyco/blood) code.

You improve a workflow from its own runs. You correct a step of a past run, write a new version, and try that version on past runs. When a person approves the version, new runs use it.

This is the copy for personal projects. Start it as `os/bin/bloodflow`. That program keeps the runs in `~/.bloodflow-personal`, apart from each other bloodflow on this computer, and it puts `os/bin/os` into the PATH of the workflows. This page writes `bloodflow` for it.

The personal launcher loads [project rules](../home/policy.mjs) and a [task queue](../home/queue.mjs) when it opens the database. It checks ownership, scope and pauses on starts and resumes, and reserves capacity before new agent steps. The same database binds a task to its run. A generic launcher cannot open a managed database.

A client communicates over standard input and output. A client that can start a command can start a run, and it gets the result as JSON. The config says which client runs the agent of a step and which client gets the messages, so a workflow names neither.

## Set up bloodflow

Follow the quick start for [macOS](../../../README.md#quick-start-macos) or [Ubuntu](../../../README.md#quick-start-ubuntu). A full installation builds the [Blood decision engine](../../../README.md#how-the-queue-makes-decisions) and does the following.

- It adds this workspace to T3 Code.
- It writes `~/.bloodflow-personal/config.json` when there is none. The file says that T3 Code runs each agent and gets each message, and that `os/registry/models.json` has the model of each role.
- It saves each changed workflow as a pending version. A shared library change affects every workflow. A person must approve even the first version.

`os/bin/os install --workflows-only` still stages changed workflows and creates the local config if absent, but skips both the WASM build and T3 project registration. Build the decision engine separately on a fresh checkout.

You can give a role another client. `agents` holds one client for each role that a workflow names, and a role with no entry uses `default`. The `default` of `os install` finds the model in `os/registry/models.json`, so add each new role to that file:

```json
{
  "agents": {
    "default": { "command": ["node", "/path/to/bloodflow/clients/t3.mjs", "--models", "/path/to/models.json", "--project", "/path/to/a/project"] },
    "watcher": { "command": ["node", "/path/to/bloodflow/clients/claude.mjs", "--model", "claude-sonnet-4-6"] }
  },
  "messages": { "command": ["node", "/path/to/bloodflow/clients/t3.mjs"] }
}
```

## Write a workflow

A workflow is one function that reads from top to bottom. It asks bloodflow for each step, and bloodflow does the step and records the request and the result.

```blood
/// Explains why a build failed, from the end of its log.
namespace workflow

@derive(std.Json)
pub struct Input {
    log: str
    /// A field with a default is optional in the input.
    lines: str = "200"
}

@derive(std.Json)
pub struct Output { cause: Cause, summary: str }

/// The answer of the agent. The agent sees each `///` text of a field.
@derive(flow.Shape, std.Json)
pub struct Answer {
    cause: Cause
    /// One sentence for the person who opens the build page.
    summary: str
}

@derive(flow.Shape, std.Json, Copy, Eq)
@std.Json(rename_all: "kebab-case")
pub enum Cause { CodeFault, FlakyTest, BrokenMachine, Unclear }

pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    f.set_title("Explain ${input.log}")
    let log = f.command(flow.Command {
        name: "read-log"
        program: "/usr/bin/tail"
        args: ["-n", input.lines.clone(), input.log.clone()]
        read_only: true
    })?
    if log.code != 0 { fail flow.failed("The log cannot be read: ${log.stderr.trim()}") }

    let (cause, summary) = match f.agent<Answer>(flow.Agent {
        name: "explain"
        role: "watcher"
        title: "Explain a failed build"
        prompt: "Why did this build fail? Use only this log, and run no tool.\n\n${log.stdout}"
        read_only: true
    })? {
        .Done { value, .. } => (value.cause, value.summary.clone()),
        .Failed { reason, .. } => (Cause.Unclear, "No answer: ${reason}"),
    }
    let _ = f.message("tell-caller", "${input.log}: ${summary}")?
    Output { cause, summary }
}
```

[`lib/flow.blood`](lib/flow.blood) describes each step: `command`, `agent`, `write`, `message`, `ask` and `sleep`. Each `.blood` file in `lib/` is a part of each workflow, so a workflow for a personal project also has these:

| File | What it gives |
|---|---|
| [`lib/project.blood`](lib/project.blood) | The settings of a project, its pull requests, its Git, a question to a person, and the path of a report. These steps go through `os/bin/os`, which uses the GitHub login of the project. `os/bin/os --help` lists its commands |
| [`lib/review.blood`](lib/review.blood) | One review of a pull request. The agent gives findings, and code gives the verdict |
| [`lib/secrets.blood`](lib/secrets.blood) | Takes secrets and e-mail addresses out of a text |

[`plan-delivery.blood`](workflows/plan-delivery.blood) is a short example of a full workflow.

Obey these rules:

- **Use a step for each effect.** bloodflow runs the function again from its start after each step, with the recorded results. The compiler refuses a workflow that reads a file, the clock or the network by itself.
- **Get the time and the ID of the run from `f.run`.** Its fields are `started_at`, `id` and `reply_to`, the address for the messages. For a later time, use a `command` step that runs `date`.
- **Set `read_only: true` only on a step that changes nothing.** Bloodflow can repeat it after an interruption. Normal T3 permissions stay in effect. A replay requires a saved result for every command.
- **Decide in code what an answer means.** An agent that fails gives `.Failed`, and a program that fails gives a `code` other than 0. Neither ends the run.
- **Keep secrets out of requests and results.** The database holds all of them.
- **Let agents only read, or commit in their own worktree.** Code does each push, comment and reply, through `os/bin/os`. Check the remote state before `resume --force`. A step can succeed even if its reply was lost.
- **Give the text of a stranger to no agent that can change something.** Anybody can write on a public repository. `trusted` of a post says who has access.

These facts about Blood save time:

- `blood guide language` and `blood guide std` explain the language. The files `std.sig` and `pkg.sig` in `~/.blood/default/share/skill/` list the signature of each library function.
- A parameter is borrowed. Write `.clone()` when you put one of its fields in a new value.
- A list that you add to needs a type: `let lines: Vec<str> = []`.
- `@std.Json(rename_all: "camelCase")` on `Input` or `Output` changes the names of its fields in JSON. `deny_unknown_fields` refuses an input with a misspelled name.
- Put no rename on a struct that an agent answers. The schema would ask for `is_good`, and the workflow would look for `isGood`. A rename on an enum is safe.
- The answer of an agent can hold `str`, `bool`, `i64`, `u64`, `f64`, `Vec`, `Option`, structs, and enums with no fields.
- A `"""` string can have many lines, and `${...}` works in it. In an `r"` string, `${...}` and `\` are plain text.
- The package `regex` is available. In `regex.compile_pcre`, `\b` and `\w` count `é` as a letter.
- In a string, `$NAME` and `${NAME}` both insert a value. Write `$$` for a dollar sign.

This example uses the standalone engine because it takes a log path without a project. Use a separate test folder for the database and client configuration. The personal launcher expects `project` in each workflow input.

```sh
export BLOODFLOW_HOME="$(mktemp -d)"
engine="$BETTIK_HOME/os/tools/bloodflow/src/cli.mjs"
node "$engine" add explain-build --file explain-build.blood
node "$engine" inspect explain-build
```

After checking the source, the person operating this test database can approve version 1 with `node "$engine" approve explain-build --version 1`. Configure a test client in `$BLOODFLOW_HOME/config.json` before using `node "$engine" run explain-build --data '{"log":"/tmp/build.log"}'`.

`run` returns when the run ends, or when it waits for an answer. With `--detach` it returns at once, and `bloodflow inspect <run>` shows the state. `--reply-to <ADDRESS>` gives the address for the messages. For the T3 Code client, the address is a thread ID.

Each command prints one JSON document. When it has a `next`, that is the command to use next. The exit code is 0 when all is good, 1 for a fault or a run that failed or is stuck, and 2 for a wrong command. A fault is JSON on stderr, with `reason`, `message` and `next`.

## Improve a workflow

The following example uses an isolated database. Replace `bloodflow` with `node "$engine"`.

For a registered project, use the [personal learning loop](../../../.agents/skills/home/references/learning.md#regression-cases) and the programs in `$BETTIK_HOME/os/bin/`. Each version linked to a correction needs a proposal for each class. Run `os eval check WORKFLOW --version N` for the required replay command. It includes cases protected by previous approvals and recent controls. Each corrected result must change and satisfy an automatic check or a recorded review. Changed controls also need a review. Only the owner approves a version.

1. Look at a run with `bloodflow inspect <run>`, and at one step with `--step <NUMBER>`.
2. Record what is wrong: `bloodflow correct <run> --step 2 --value 'A timeout is a broken machine, not a flaky test.'` Leave out `--step` to correct the result of the run.
3. Get the source of the active version: `bloodflow source explain-build > explain-build.blood`. Change the file.
4. Save the new version with the number of the correction: `bloodflow add explain-build --file explain-build.blood --corrects 1`. The active version stays in effect until approval.
5. Try the new version on the corrected run: `bloodflow try explain-build --version 2`. Add `--limit 10` to also try it on the last ten runs that ended.
6. The owner reviews the trials and activates the new version with `bloodflow approve explain-build --version 2`. Approving an older version rolls back future runs.

For a workflow in `workflows/`, change its file there in step 3, and run `os/bin/os install --workflows-only --corrects 1` in step 4. `os install` saves what is in `workflows/`. So a correction that you save from another file is lost with the next version.

Use `--category NAME` to group similar corrections. In the personal home, `os lessons --days 30` also counts corrections outside a run. Notes on one run count as one incident. A repeated failure is still a failure.

A trial compares a new version with a completed or failed run of the same workflow. Bloodflow checks every run in the batch before starting the first trial. It records each comparison in the database.

- **The past run asked for the same thing.** The trial uses the first exact match after the last result it reused. If the same request occurred twice, each occurrence can supply one result.
- **A new `write`, `message` or `sleep`.** The trial goes on as if the step was done.
- **A new command** stops the trial with `unknown`. This also applies to commands marked `read_only`.
- **A new agent request** needs `--fresh`, `read_only: true` and a restricted client. A fresh call can cost money. The bundled clients use local Codex or Claude with restricted tools. Unsupported roles such as the configured Gemini roles cannot open a new T3 thread. A trial can continue only its own restricted sessions. A custom client must explicitly declare `"restrictedReplay": true` and enforce the restriction itself.
- **A new `ask`.** The trial stops with the status `unknown`. Only a person can answer.

`sameResult` is true when the new version gives the same output, files and messages. `resultChanges` and `stepChanges` list each difference, and they cut a long text. `bloodflow inspect <trial> --step <NUMBER>` shows the full text. When a file differs, look at the later steps too: a step that reads this file still has the result from the old file.

The TUI, `os/bin/tui`, shows each version that waits for approval. For the trials and the changes to the source there is a page: `bloodflow serve` shows it at `http://127.0.0.1:4816/`. There a person also corrects a step. Only this computer can open the page, and it has no login: while it is open, each program on this computer can use it.

## Go on after a stop

| Status | Meaning | What to do |
|---|---|---|
| `running` | A process works on the run | Wait |
| `waiting` | The run asks a person a question | `bloodflow answer <run> --step <NUMBER> --value '<TEXT>'` |
| `interrupted` | The process stopped, such as after a restart of the computer | `bloodflow resume <run>` |
| `stuck` | bloodflow cannot go on by itself. `detail` says why, such as a role with no client or a file that it cannot write | Correct the cause, then `bloodflow resume <run>` |
| `unknown` | A trial needs a result that the past run does not have | Try `--fresh` for a restricted agent call. A missing command result needs a separate run |
| `completed`, `failed` | The end | |

Use `bloodflow cancel <run>` to stop a run and its local job. If another driver claims the run during cancellation, inspect the run again. An agent can keep working in its T3 Code thread until you stop it there.

A local job can outlive the process driving its run. The [Blood recovery rules](../decision/engine.blood) use the evidence the host finds on disk and in the process list.

| Evidence | What happens on resume |
|---|---|
| A job is starting or still running | Wait for it. A live agent keeps its slot even if the driver stops. |
| The job saved a result | Collect it once, even with `--force`. The agent slot is already free. |
| The job stopped without a result and the step is `read_only` | Retry after checking current permissions and agent capacity. |
| A message stopped without a result | Record an uncertain delivery, even with `--force`. [Check the destination](#recover-a-message) before retrying. |
| Another job stopped without a result and may have changed something | Stop for inspection. Check the destination, such as the pull request. Use `bloodflow resume <run> --force` only if repeating the step is safe. |

After a handoff, the new owner resumes the run. A forced retry still requires permission and an available slot for an agent. An unfinished file `write` repeats with the saved text. A `sleep` continues from its original start time.

## Recover a message

Run `$BETTIK_HOME/os/bin/bloodflow missed`. Use the run ID and step number from the list. In the table, `bloodflow` means that same launcher.

| Status | What to do |
|---|---|
| `sending` | Wait. The sender can finish even if the process that launched it stopped. |
| `missed` | Run `bloodflow redeliver RUN --step N` to retry the message alone. |
| `uncertain` | Check the original destination. If the message arrived, use `bloodflow redeliver RUN --step N --confirm-sent` to record success. If you verified it never arrived, use `--confirm-unsent` to send it again. If you cannot tell, leave it unresolved. |

Check `bloodflow missed` again. Successful deliveries disappear from the list. A retry saves a separate receipt so trials still see the original result. A trial or a run without a reply address never sends a retry.

## Connect a client

A client is a command. It reads one JSON request from stdin, writes one JSON answer to stdout, and ends with code 0. bloodflow stops it when the time of the step is over.

An agent step sends this request:

| Field | Meaning |
|---|---|
| `role`, `title`, `prompt` | The text from the workflow |
| `schema` | The JSON Schema of the answer |
| `directory` | The folder to work in. Empty: the home folder, or the folder that the options of the client name |
| `revision` | When not empty: make a new Git worktree of `directory` from this revision, and work there |
| `session` | When not empty: continue this session, in its own folder |
| `readOnly` | The workflow asks the agent to leave the project unchanged. Ordinary T3 calls keep normal permissions |
| `restricted` | A new replay call requires client-enforced restrictions. Reject the call if those restrictions are unavailable |

The client answers with `{"answer": <value of the schema>, "session": "<text>", "model": "<text>"}`. To report a failure, it answers with `error` in place of `answer`, or it writes the reason to stderr and ends with another code. `session` is any text that the client can use later to continue.

A message step sends `{"to":"address","text":"message"}`. A manual retry adds `"retry":true`. Clients return 0 on delivery and 75 for an uncertain result. Timeouts and missing exit codes also count as uncertain. Other nonzero exit codes indicate a missed delivery.

Two clients are in [`clients/`](clients):

- `t3.mjs` starts a thread in T3 Code for each agent step, and sends messages to a thread. T3 Code takes a message to a thread with an open question card as the answer, and the card closes with no choice. An initial send waits up to three hours for the card to close. A manual retry checks once. Both stop if the card stays open or the destination cannot be checked. Its options go to `t3 thread start`. `--models <FILE>` takes the model of each role from a file such as `os/registry/models.json`. `--project <FOLDER>` is the project for a step that names no folder. When the time of a step is over, its thread goes on in T3 Code.
- `claude.mjs` starts a session with `claude -p`. Its options go to `claude`. It sends no messages. It makes worktrees in `~/.bloodflow-personal/worktrees`. When it makes one, it removes each one that is a week old and has no changes, so the session of that worktree cannot go on.

## What bloodflow does not have

- A scheduler. The personal home limits active agent steps to two by default. Use `os limit N` to change the limit and `os dispatch` to start a batch.
- Events of a pull request. `os/bin/os pr <PROJECT> <NUMBER> --until change` reads GitHub each 30 seconds instead.
- Steps at the same time. bloodflow does one step after the other.
- Values that runs share. A workflow keeps them in a file, such as `reports/pr-8-last-review.json` of `pr-review`.
- A server. A run with a long wait keeps one process alive, and after a restart of the computer a person continues it with `resume`.

## Where the data is

`~/.bloodflow-personal` holds the files of bloodflow. Only your user can read the files that bloodflow makes. Do not put them in Git.

| File or folder | Content |
|---|---|
| `config.json` | The clients |
| `bloodflow.sqlite` | The source and the program of each version, and the input, the requests and the results of each run |
| `readers/` | Local restricted replay sessions |
| `backups/` | Verified copies made by `os backup` |
| `jobs/` | The input and the output of each step that is not finished |
| `programs/` | A copy of each program that ran. bloodflow makes it again from the database |
| `worktrees/` | The worktrees of the Claude Code client |
| `background.log` | The output of the runs with `--detach` |

## Change bloodflow

Put run transitions, replay rules and retry decisions in the [Blood execution state machine](../decision/execution.blood). Both launchers load it from the same WebAssembly module. The driver supplies counts and flags, including whether the workflow consumed its history and repeated any open request exactly. Request text, results and credentials stay outside that interface.

The store checks each transition while holding the SQLite write lock. It saves a person's answer and the change from waiting to running together. If the transaction fails, the question stays open. The [execution tests](test/execution.test.mjs) cover this rollback, version pinning, repeated requests and which agent sessions a trial can continue.

The personal home uses the [Blood evaluation rules](../decision/evaluation.blood) to score replay evidence and check whether a version can be approved. The host reads the latest trials, compares saved outputs and supplies the facts. On approval it checks eligibility again inside the transaction that records the decision and its proof. Only a person can activate a version.

[Workflow outcome classification](../decision/outcomes.blood) and [PR review validity](../decision/reviews.blood) also live in Blood. The queue, weekly scorecard, PR watcher (`os pr --until change`) and dashboard read raw SQLite evidence through [`../home/reviews.mjs`](../home/reviews.mjs) and [`../home/outcomes.mjs`](../home/outcomes.mjs) and apply the same WebAssembly decisions, without relying on SQL policy views.

Run `node os/tools/decision/build.mjs` from the home root after changing the state machine. This rebuilds the runtime shared by existing runs and new ones. Each run keeps its original workflow program.

`npm --prefix os/tools/bloodflow test` runs all tests. They need zsh, Gitleaks 8.19 or newer and the dashboard packages. The tests of the workflows use the real `os`, bloodflow, Blood and Git, and stand-ins for GitHub ([`test/gh.mjs`](test/gh.mjs)) and for the agents ([`test/agent.mjs`](test/agent.mjs)). [`test/world.mjs`](test/world.mjs) makes the folder that a test works in.

After an update of the Blood compiler, run `blood pkg lock` in `lib/`.

| File | Task |
|---|---|
| [`src/cli.mjs`](src/cli.mjs) | The commands |
| [`../decision/execution.blood`](../decision/execution.blood) | Run states, workflow replies, replay eligibility and job retries |
| [`../decision/delivery.blood`](../decision/delivery.blood) | Delivery outcomes, T3 question checks, confirmation and retry decisions |
| [`../decision/evaluation.blood`](../decision/evaluation.blood) | Regression cases, replay scores, manual judgments and version approval |
| [`../decision/outcomes.blood`](../decision/outcomes.blood) | Workflow outcome acceptance and task settlement action |
| [`../decision/reviews.blood`](../decision/reviews.blood) | PR commit review validity, stale head-update guards, watcher review checks and merge completion |
| [`../decision/launch.blood`](../decision/launch.blood) | Launch authorization, idempotent request keys, duplicate prevention and watcher parent checks |
| [`../decision/learning.blood`](../decision/learning.blood) | Pending signal qualification, finding triage, prevention layers, proposals, reopening and scorecard rules |
| [`../decision/github.blood`](../decision/github.blood) | CI aggregation, polling stabilization, push/PR/comment/reply safety and account boundaries |
| [`../decision/governance.blood`](../decision/governance.blood) | Ownership claims, handoffs, takeovers, pauses, exceptions, scopes and capacity limits |
| [`../decision/snapshot.blood`](../decision/snapshot.blood) | Snapshot identity, approved-run gating, divergence protection and pending-push recovery |
| [`../decision/machine.blood`](../decision/machine.blood) | Fleet preflight worker caps and two-step cache-cleanup safety gates |
| [`src/delivery.mjs`](src/delivery.mjs) | Reads sender evidence, runs the client and saves retry receipts |
| [`../decision/bindings.blood`](../decision/bindings.blood), [`../decision/index.mjs`](../decision/index.mjs), [`../decision/bridge.mjs`](../decision/bridge.mjs) | WebAssembly interface between Blood, Node and the Python `os` host |
| [`src/engine.mjs`](src/engine.mjs) | Supplies observations to Blood and performs the selected effects |
| [`src/program.mjs`](src/program.mjs) | Compiles a workflow, and asks its program for the next step |
| [`src/store.mjs`](src/store.mjs) | The database |
| [`src/jobs.mjs`](src/jobs.mjs) | The programs of steps, which go on when bloodflow stops |
| [`src/stdin.mjs`](src/stdin.mjs) | Starts a program with a text as its input. The clients use it too |
| [`src/views.mjs`](src/views.mjs), [`src/page.mjs`](src/page.mjs), [`src/serve.mjs`](src/serve.mjs) | What the commands and the page show |
| [`lib/`](lib) | The Blood code around each workflow |

The commands print JSON in each mode, because agents and scripts call them. Only `help` and `source` print text. A person uses the page.
