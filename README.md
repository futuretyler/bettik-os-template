# bettik-os (Template)

A personal engineering coordination home powered by [Bloodflow](os/tools/bloodflow/README.md) and a WebAssembly [Blood decision engine](os/tools/decision/README.md). Keep project notes, task queues, learning history and workflow approvals in one local checkout while each code repository keeps its own Git history.

> **Using this template:** Create your own **private** repository from this template, clone it locally (for example to `~/Dev/bettik-os`), and run the setup steps below. Keep your working personal home private.

## Quick start (macOS)

On Ubuntu, use the [Ubuntu quick start](#quick-start-ubuntu) instead.

Core setup needs **Git**, **Node.js 24+**, **pnpm**, **Python 3**, and the Blood and LLVM tools below. It does not need a GitHub login or a live T3 session.

### Install Blood and the linker

Use the official [Blood v0.0.22 release](https://github.com/anomalyco/blood/releases/tag/v0.0.22). Both checked-in Blood locks match that release; newer is not interchangeable (v0.0.23–v0.0.26 reject the locks at `pkg fetch`). Don't update the locks to get through setup.

Download the release archive for your OS and architecture and the release's `SHA256SUMS.txt`. The macOS asset is for Apple Silicon; there is no Intel macOS archive for this release. From the download directory, verify the selected archive before extracting it:

```sh
archive=blood-0.0.22-macos-arm64.tar.gz
awk -v archive="$archive" '$2 == archive || $2 == "*" archive' SHA256SUMS.txt | shasum -a 256 -c -
```

Proceed only if your archive reports `OK`. Keep the whole archive together when extracting: on a fresh Blood install, extract into `~/.blood/toolchains/v0.0.22`, link `~/.blood/default` to `toolchains/v0.0.22`, and link `~/.blood/bin/blood` to `../default/blood`. If you already have Blood, select the pinned toolchain in your existing install instead of overwriting it. Bettik calls `~/.blood/bin/blood` directly; adding `blood` to `PATH` alone is not enough. For a compiler in another place, set `BETTIK_BLOOD` to its absolute path.

Use LLVM Clang with a `wasm32` backend and LLD (`wasm-ld`). On macOS, use Homebrew `llvm` and `lld` if the system tools lack that backend (`BLOOD_CC` can point to Homebrew's `clang`). Blood also finds versioned names on `PATH`, such as `clang-19` and `wasm-ld-19`. For a linker elsewhere, set `BLOOD_WASM_LD` to its absolute executable path. If unset, the decision build wrapper can also find the linker bundled with an installed Rust toolchain via `~/.cargo/bin/rustc --print target-libdir` (look in `../bin/gcc-ld/wasm-ld` relative to that lib directory).

### Preflight before installing

From the checkout root, run this read-only check. It checks `BLOOD_WASM_LD` if set; otherwise it looks for the decision builder's Rust-bundled linker, then for `wasm-ld` or a versioned name such as `wasm-ld-19` on `PATH`. For other linker locations, set `BLOOD_WASM_LD` to the executable path. The probe does not compile or validate linker compatibility.

```sh
(
    preflight_rc=0
    os/tools/home/node.sh --version >/dev/null || preflight_rc=1

    blood=${BETTIK_BLOOD:-$HOME/.blood/bin/blood}
    if [ ! -f "$blood" ] || [ ! -x "$blood" ]; then
        printf 'Missing Blood compiler at %s\n' "$blood"
        preflight_rc=1
    elif version=$("$blood" --version); then
        case "$version" in
            "blood 0.0.22"|"blood 0.0.22 "*) ;;
            *) printf 'Wrong Blood version: %s (need v0.0.22)\n' "$version"; preflight_rc=1 ;;
        esac
    else
        printf 'Cannot run Blood compiler at %s\n' "$blood"
        preflight_rc=1
    fi

    linker=${BLOOD_WASM_LD:-wasm-ld}
    rustc="$HOME/.cargo/bin/rustc"
    if [ -z "${BLOOD_WASM_LD:-}" ] && [ -x "$rustc" ] &&
       target_libdir=$(cd os/tools/decision && RUSTUP_AUTO_INSTALL=0 "$rustc" --print target-libdir 2>/dev/null) &&
       [ -n "$target_libdir" ] && [ -x "$target_libdir/../bin/gcc-ld/wasm-ld" ]; then
        linker="$target_libdir/../bin/gcc-ld/wasm-ld"
    fi
    linker_path=$(command -v "$linker") || linker_path=
    if [ -z "$linker_path" ] && [ -z "${BLOOD_WASM_LD:-}" ]; then
        for version in 23 22 21 20 19 18 17 16; do
            linker_path=$(command -v "wasm-ld-$version") && break
        done
    fi
    if [ ! -f "$linker_path" ] || [ ! -x "$linker_path" ]; then
        printf 'Missing WebAssembly linker: %s (set BLOOD_WASM_LD)\n' "$linker"
        preflight_rc=1
    fi

    if [ ! -r os/registry/models.json ]; then
        printf 'Missing model registry: os/registry/models.json\n'
        preflight_rc=1
    fi

    python3 -B - <<'PY' || preflight_rc=1
from pathlib import Path
import sys

sys.path.insert(0, "os/tools/home")
from home_config import config_path, load

root = Path.cwd()
try:
    if config_path(root, root) is None:
        print("No fleet/home.json; using local defaults.")
    snapshot = load(root, root).snapshot
except ValueError as error:
    sys.exit(str(error))
print("Snapshot settings present (local only)." if snapshot else "Snapshots not configured (optional).")
PY
    exit "$preflight_rc"
)
```

### Set up the checkout

Start with the optional, gitignored local settings. This leaves an existing `fleet/home.json` alone. Review the model assignments in the tracked `os/registry/models.json` before staging workflows.

```sh
export BETTIK_HOME=~/Dev/bettik-os
cd "$BETTIK_HOME"
test -e fleet/home.json || cp fleet/home.example.json fleet/home.json
```

Fetch the locked dependencies:

```sh
(cd os/tools/bloodflow/lib && ~/.blood/bin/blood pkg fetch)
(cd os/tools/decision && ~/.blood/bin/blood pkg fetch)
pnpm --dir os/tools/workflow-tui install --frozen-lockfile
```

For local setup without T3 registration, build and check WASM explicitly, then stage workflows:

```sh
node os/tools/decision/build.mjs
node os/tools/decision/build.mjs --check
"$BETTIK_HOME/os/bin/os" install --workflows-only
```

This stages pending workflow versions without approving or running them.

### Smoke-test a notes-only workflow

After building WASM and fetching the locked Blood packages, run this from the root of a disposable checkout in a credential-free environment:

```sh
GIT_ALLOW_PROTOCOL=file node --test --test-name-pattern='^a notes-only project can plan research without a repository or GitHub$' os/tools/bloodflow/test/plan-delivery.test.mjs
```

Expect one passing test (exit 0). It runs `plan-delivery` for a temporary notes-only project and checks for a completed run and a report under `projects/research/reports/`. It uses a stand-in agent and message client: no real GitHub calls, provider credentials, or T3 CLI adapter. It does not use your project's notes or approve any versions in your regular database.

### Connect live services

For live T3 use, install T3 Code and make its CLI available at `~/.t3/bin/t3` or set `T3CODE_CLI_PATH`. Use the full install instead of the local-only commands above; it builds WASM, attempts T3 project registration, and stages the workflows:

```sh
"$BETTIK_HOME/os/bin/os" install
"$BETTIK_HOME/os/bin/os" doctor --full
```

`doctor --full` is a local check: it loads the built WASM and checks paths, configuration, the database and workflow versions. It expects `gh` on `PATH` when a GitHub repository is registered or snapshots are configured, but doesn't test GitHub authentication or permissions, T3 registration or provider/model availability, snapshot publishing, or whether the compiler and linker can rebuild WASM.

Registered GitHub workflows need authenticated `gh` and the correct repository/account permissions. Registered builds also need `/bin/zsh` and the repository's configured build tools. Snapshot publishing is separate: it needs its own private GitHub destination, an authenticated `gh` and Gitleaks; hourly scheduling uses launchd on macOS. The Mac machine checks below use macOS-specific probes.

Optional `fleet/home.json` fields:
- `workAccounts`: GitHub orgs or usernames that personal commands must never touch.
- `workFolders`: local directories (in addition to `~/.bloodflow`) blocked from personal commands.
- `snapshot`: optional private GitHub repository identity (`account`, `userId`, `repo`, `repoId`, `branch`, `email`, `launchdLabel`) for `os snapshot`, `os commit-home` and `os push-home`. Leave `"snapshot": null` until you want private snapshot publishing.

## Quick start (Ubuntu)

Use Ubuntu 26.04 LTS or 24.04 LTS on x86-64. A server without a desktop is enough. Blood needs an Intel Haswell or AMD Zen processor, or a newer one.

### Download

These steps need a network. Only `apt-get` needs root. Run everything else as your own user.

```sh
sudo apt-get update
sudo apt-get install --yes ca-certificates clang curl git lld python3
```

The `nodejs` package of both releases is too old. Install Node.js 24 and pnpm for your user:

```sh
mkdir -p ~/bettik-downloads ~/.local/node
cd ~/bettik-downloads
curl -fLO https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.gz
curl -fLO https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
sha256sum --check --ignore-missing SHASUMS256.txt &&
    tar -xzf node-v24.24.0-linux-x64.tar.gz -C ~/.local/node --strip-components=1
export PATH="$HOME/.local/node/bin:$PATH"
export BETTIK_NODE="$HOME/.local/node/bin/node"
npm install --global pnpm@10
```

Install the pinned Blood release. If you already have Blood, select this toolchain in your existing install instead.

```sh
curl -fLO https://github.com/anomalyco/blood/releases/download/v0.0.22/blood-0.0.22-linux-x86_64.tar.gz
curl -fLO https://github.com/anomalyco/blood/releases/download/v0.0.22/SHA256SUMS.txt
mkdir -p ~/.blood/toolchains/v0.0.22 ~/.blood/bin
sha256sum --check --ignore-missing SHA256SUMS.txt &&
    tar -xzf blood-0.0.22-linux-x86_64.tar.gz -C ~/.blood/toolchains/v0.0.22 &&
    ln -s toolchains/v0.0.22 ~/.blood/default &&
    ln -s ../default/blood ~/.blood/bin/blood
```

Clone your private copy of this template and fetch the locked dependencies:

```sh
export BETTIK_HOME=~/Dev/bettik-os
git clone YOUR_PRIVATE_REPOSITORY "$BETTIK_HOME"
cd "$BETTIK_HOME"
(cd os/tools/bloodflow/lib && ~/.blood/bin/blood pkg fetch)
(cd os/tools/decision && ~/.blood/bin/blood pkg fetch)
pnpm --dir os/tools/workflow-tui install --frozen-lockfile
```

### Install offline

The remaining steps need no network. Run the [preflight](#preflight-before-installing) from the checkout root. Then build the decision engine and stage the workflows:

```sh
test -e fleet/home.json || cp fleet/home.example.json fleet/home.json
node os/tools/decision/build.mjs
node os/tools/decision/build.mjs --check
os/bin/os install --workflows-only
```

The [notes-only smoke test](#smoke-test-a-notes-only-workflow) also works offline.

For live T3 use, set `T3CODE_CLI_PATH` if the T3 Code CLI is not at `~/.t3/bin/t3`. Then use the full install and `doctor --full` as in [Connect live services](#connect-live-services).

Registered builds run each check with `/bin/zsh -lc`. Install it with `sudo apt-get install --yes zsh` before you approve `build-pr`. On Ubuntu the machine checks below read only disk space, and the hourly snapshot job is for macOS.

### Name tools and folders in other places

Export these in `~/.profile` to keep them for login shells. A cron job, a service or `ssh HOST COMMAND` does not read that file, so set them there too.

| Variable | Default | When to set it |
|---|---|---|
| `BETTIK_NODE` | The first `node` on `PATH` | Another Node comes first. nvm changes `PATH` for interactive shells only, so other programs can find an old `/usr/bin/node` |
| `BETTIK_BLOOD` | `~/.blood/bin/blood` | Blood is in another place |
| `BLOOD_CC`, `BLOOD_WASM_LD` | The Clang and `wasm-ld` that Blood finds, including names such as `clang-19` | You want another version, or they are not on `PATH` |
| `T3CODE_CLI_PATH` | `~/.t3/bin/t3` | T3 Code installed its CLI in another place |
| `PERSONAL_BLOODFLOW_HOME` | `~/.bloodflow-personal` | Your home folder is read-only, or you want the database elsewhere |
| `XDG_CACHE_HOME` | `~/.cache` | Your home folder is read-only. Set it before `blood pkg fetch` and keep it set |

Use absolute paths.

## Check this Mac

Use the [machine health skill](.agents/skills/machine-health/SKILL.md) or run a foreground check. Each command accepts `--json`. Omit `TARGET` to check the home disk or audit all registered personal checkouts. Supply a project name or `PROJECT:ALIAS` to select one checkout.

```sh
$BETTIK_HOME/os/bin/os machine
$BETTIK_HOME/os/bin/os machine preflight
$BETTIK_HOME/os/bin/os machine audit
```

The first command shows available disk space, [memory pressure](https://support.apple.com/guide/activity-monitor/view-memory-usage-actmntr1004/mac), a short sample of swap activity and the top processes by CPU and resident memory. Look up PIDs in Activity Monitor. The command never requests process arguments or saves samples.

The fast preflight reads [fleet defaults](fleet/defaults.json). To override individual values on this Mac, create `fleet/local.json` with, for example, `{"maxWorkers": 1, "warnFreeGiB": 40}`. Git ignores this file. Use positive integers and keep `stopFreeGiB` below `warnFreeGiB`. Run `os doctor --full` to validate the settings.

| Result | Default conditions | Before a heavy build |
|---|---|---|
| Ready | At least 30 GiB available and normal memory pressure | Use at most two workers or the project's lower limit |
| Caution | Below 30 GiB, or warning or unknown memory pressure | Use one worker and narrow the checks |
| Stop | Below 10 GiB or critical memory pressure | Wait and check again. Preflight exits with status 1 |

The most restrictive result wins. These limits guide personal agents and callers of the command. They leave T3 settings, approved workflows and running processes alone.

### Track disk growth

```sh
$BETTIK_HOME/os/bin/os machine record
$BETTIK_HOME/os/bin/os machine history
$BETTIK_HOME/os/bin/os machine stale
```

Set `BETTIK_HOME` to your checkout path (e.g. `export BETTIK_HOME=~/Dev/bettik-os`). Run `record` on days when the task permits changes. The first call each local day measures free space and [selected folders](os/tools/home/machine_history.py) for developer tools, agents, simulators and temporary Chromium profiles. Later calls reuse that sample. The last 30 recorded days stay on this Mac in `~/.bloodflow-personal/machine-history.json` with dates and byte counts only. There is no timer. Read-only checks skip recording.

`history` ranks changes since the previous sample. Use `--json` for the full series. An incomplete scan appears as unknown. A missing cache counts as zero. Compare folder growth with the disk reading before estimating recoverable space. APFS can share blocks across files. The profile measurement excludes unrelated temporary files and [Chrome’s code-signing clones](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/mac/code_sign_clone_manager.h).

`stale` checks the newest modification in each recognized temporary Chromium profile or Claude and Codex scratch folder (2 days), npx installation (30 days) and [Homebrew download](https://docs.brew.sh/Manpage#cleanup-options-formulacask-) (120 days). It checks for open files and flags protected entries. Age does not prove disuse. This command only reports. Review the exact selection with the owner before any removal. It cannot accept a path or confirmation code.

For standalone Playwright checks, use the project's Playwright installation with the [browser helper](os/tools/home/browser.mjs). A fresh context keeps each check isolated. The helper closes the context and browser on success or failure. Other tools manage their own profiles.

```js
import { chromium } from 'playwright';
const { withBrowserContext } = await import(`${process.env.HOME}/Dev/bettik-os/os/tools/home/browser.mjs`);
await withBrowserContext(chromium, async context => {
    const page = await context.newPage();
    // Run the check here.
});
```

### Review a registered checkout

The storage audit ranks project-local caches, dependencies and builds by allocated size. The terminal shows the largest 25 entries. Use `--json` for all of them. It skips linked folders, nested repositories and other volumes. Hard links are excluded. APFS sharing can reduce actual savings. The audit also flags linked T3 and Bloodflow worktrees with directory timestamps at least a week old for owner review. It never fetches, prunes or scans shared package stores.

To preview a disposable cache, run `os machine clean TARGET PATH` from this home with the exact relative path from a **Cache preview** row. Cleanup supports `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__`, `.parcel-cache`, `.vite`, `.npm/_cacache` and `.nx/cache`. Other entries stay report-only. The directory must be ignored by Git, untracked and idle. A preview checks for open files, active working directories, links, common project manifests and sensitive filenames. It prints a code tied to the selection and its metadata.

**Only after explicit approval for that path**, repeat the preview command with `--confirm CODE`. This permanently removes the reviewed cache. A changed selection needs a new review. Run `os machine status TARGET` afterward to measure the result.

## Find a personal skill

Run `os skills` for the [catalog](os/registry/skills.json), `os skills NAME` for one absolute path or `os skills --json` for names, groups, descriptions and paths. These commands work from any checkout when called by full path.

```sh
$BETTIK_HOME/os/bin/os skills
$BETTIK_HOME/os/bin/os skills technical-writing
```

Each guide lives in [`.agents/skills/`](.agents/skills/). Claude reads the same files through relative links in [`.claude/skills/`](.claude/skills/). The T3 and Claude clients direct new personal workflow sessions to `os skills NAME`, including sessions in other repositories. Global skills may still appear in a client. Use the path from `os skills NAME` when names overlap.

The [code review procedure](.agents/skills/code-review/SKILL.md) is an unchanged [upstream snapshot](https://github.com/mattpocock/skills/tree/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/code-review). The [writing guides](.agents/skills/cw-scribe/references/guides.md) open through `cw-scribe`. Only the entry point appears in the registry.

Add a specialist only when a project needs it. Put the skill and its references in `.agents/skills/NAME/`, list its name once in the catalog and link `.claude/skills/NAME` to `../../.agents/skills/NAME`. Keep the name and description on one line each. Run `os doctor --full` and try a representative request. No global installation is needed.

## Start a project in T3 Code

Open a fresh thread in `bettik-os` for each project. Give `$home` the goal, what would prove success and any existing checkouts. A project can start with an idea alone.

> $home Set up a project called Prints. Choose a paper for the first print run. We are done when two proofs match. Start with notes only.

The thread checks the current state, asks for missing decisions and writes the first punchlist. It becomes the project manager, takes the name `PM: Prints` and pins itself. Setup leaves the task queue empty. Ask for delivery when you want to start work. Later, ask “What's next?” in that thread without naming the project again.

All projects set up here share the same home. The project record lives in `work/projects/prints/`. Open `tui --tab home` to see every project together. To continue in another thread, hand off the project first. Repeating setup in the owner thread preserves existing notes.

## Start with an idea or a checkout

To capture an idea or start a project by hand, use the individual commands below. For the full setup in T3, see [project setup](.agents/skills/home/references/setup.md).

```sh
"$home/os/bin/os" inbox "Compare paper samples"
"$home/os/bin/os" create prints --goal "Choose a paper" --done "Compare two proofs"
"$home/os/bin/os" decision prints "Which paper weight?"
```

To manage this project in T3, leave it unclaimed in the terminal. In a fresh personal home thread, ask `$home Set up the existing Prints project`. The thread keeps the notes and open questions.

Record the answer with `os decide ID "answer"`. To add code later, run `os add PATH --project prints --name shop`. Use `prints:shop` for that repository and `prints` for shared work. For a new project with a single checkout, `os add PATH --name shop` creates both. Only add a checkout you selected.

- `work/projects/NAME/` holds `project.md`, `punchlist.md`, `log.md`, task files and reports. Link investigations in `research/` and drafts in `writing/` from the project.
- Each checkout has a local `checkout` path and `settings.json` at the project root or under `repos/ALIAS/`. Fill `checks` with the commands that install dependencies and test a clean worktree, in order. For example, use `["npm ci", "npm test"]` when those commands match the project.
- Registration selects a personal GitHub login with push access, sets the checkout's Git credential helper and registers it with T3 Code. Use `os git TARGET status` and `os gh TARGET pr list`. Run `os doctor` after a move or login change. Repeating `os add` preserves existing notes.

Use `os doctor --full` to find GitHub repositories that still need build commands. You can plan work and keep notes before those commands are ready.

## Coordinate work

`os claim NAME` assigns one thread to the whole project. A terminal outside T3 uses the owner `local`. Transfer the work with `os handoff NAME THREAD --note "state and next action"`. Use `os claim NAME --from OWNER --note "reason"` to recover a lost owner.

1. Run `os task add TARGET --title "Outcome" --done "Observable proof"`. Use `--from IDEA` to route an inbox item, `--need ID` for each prerequisite and `--workflow NAME` for an agent task. Manual work is the default.
2. Read `os task show ID` and run `os task check ID`. Use `os task revise ID --done "Run npm test and expect zero failures."` to correct a draft. A revision keeps its ID and dependencies and clears approval. Approve it with `os task approve ID` when the brief and checks are right. A change to a Markdown file needs a fresh approval.
3. Run `os task start ID` for one task. Use `os dispatch NAME --detach --reply-to "$T3CODE_THREAD_ID"` in T3 to start eligible workflow tasks once. The queue has no timer. Each invocation uses the available slots.
4. Check the result. Run `os task finish ID --proof "Result and evidence"`. A build also requires a merged pull request with the reviewed head and a merge commit. Only finished tasks release dependent work.

After a fix from `pr-watch` or a separate build, run `pr-review` on the new commit before merging. A review of an earlier commit cannot release dependent tasks.

The queue checks the brief again before starting work. It flags unfinished instructions, placeholders and vague criteria. A build task also needs a verification step. Put it in the brief or the completion criteria. These checks read the text without running commands. See [task checks](.agents/skills/home/references/workflows.md#check-and-revise-a-task).

Use `os task block ID --reason "Cause" --next "Action"` and `os task unblock ID` for a draft or approved task. Inspect a failed run for partial changes before `os task retry ID --reason "What was checked"`. Retry makes the task eligible again.

`os pause all --except prints` pauses other projects, including future ones. `os resume all` keeps individual pauses in place. `os scope NAME manual` allows manual tasks only. `read` also allows planning, splitting, review without posting and verification. `all` permits builds and watches. These controls apply at workflow boundaries. Normal T3 threads keep their usual permissions. A step already in progress can finish. `os limit N` sets the maximum number of concurrent agent steps. The default is two.

### How the queue makes decisions

The [Blood decision engine](os/tools/decision/README.md) is the single authoritative home for deterministic orchestration policy across the queue, Bloodflow driver, learning ledger, scorecard, dashboard, `os/bin/os` GitHub operations, snapshot publication and machine health gates. It checks task transitions, prerequisites, project permissions, agent capacity, recovery after an interruption, [workflow outcome classification](os/tools/decision/outcomes.blood), [PR review validity](os/tools/decision/reviews.blood), [launch authorization and duplicate prevention](os/tools/decision/launch.blood), [learning and correction lifecycle](os/tools/decision/learning.blood), [GitHub operation safety](os/tools/decision/github.blood), [project governance](os/tools/decision/governance.blood), [snapshot publication safety](os/tools/decision/snapshot.blood) and [machine preflight and cache cleanup](os/tools/decision/machine.blood). The queue, weekly scorecard, PR watcher, Python CLI and dashboard consume the same rules. A ready task can still wait for its owner or a free slot. Before recording or restarting an agent step, the host checks permissions and counts active steps again inside the SQLite transaction.

The host ([`queue.mjs`](os/tools/home/queue.mjs), [`policy.mjs`](os/tools/home/policy.mjs), [`reviews.mjs`](os/tools/home/reviews.mjs), [`proposals.mjs`](os/tools/home/proposals.mjs), [`os/bin/os`](os/bin/os), [`snapshot.py`](os/tools/home/snapshot.py), [`machine.py`](os/tools/home/machine.py), [`storage.py`](os/tools/home/storage.py)) reads SQLite, checks approved task contents, detects dependency cycles, preserves Git's atomic `--force-with-lease` and ancestry safeguards, and supplies raw observations. It applies the Blood decision atomically and records the result. The [WebAssembly interface](os/tools/decision/bindings.blood) accepts only numbers and flags, with `caps: []` and no access to files, credentials, GitHub or SQLite. Python callers in `os/bin/os` and `os/tools/home/` talk to the same compiled WebAssembly module through [`bridge.mjs`](os/tools/decision/bridge.mjs) and [`decision_client.py`](os/tools/home/decision_client.py). See [`os/tools/decision/README.md`](os/tools/decision/README.md) for the full architecture and contributor guide.

`os install` builds the module locally. To rebuild just the decision rules, run `node os/tools/decision/build.mjs` from the home root. This leaves workflow versions alone. Bloodflow, queue commands and the dashboard load the module built for the current source. If it is missing, operations that need a decision stop with rebuild instructions. Restart long-running processes after rebuilding.

To check a change, run the Blood models and exercise the compiled module through the queue and workflow driver.

```sh
cd $BETTIK_HOME
node os/tools/decision/build.mjs
(cd os/tools/decision && ~/.blood/bin/blood test)
node --test --test-concurrency=2 os/tools/bloodflow/test/{decision,differential,launch,learning-lifecycle,github-safety,governance,snapshot-machine,execution,delivery,delivery-crash,clients,improve,contention,interruption,recover,queue,outcomes-reviews,home,boundary,evaluations,learning-versions,learning}.test.mjs
```

The [build model](os/tools/decision/model_tests.blood) explores a build with one prerequisite, including revision, retry, pauses and a replacement commit. It checks that a blocked build cannot start and that finishing requires a review of the merged commit.

The [contention model](os/tools/decision/contention_tests.blood) explores two callers competing to start a planner and a builder. It treats each SQLite transaction as one action. A handoff, pause, scope change or lower limit can block a new step while a running step finishes. The [integration test](os/tools/bloodflow/test/contention.test.mjs) starts two CLI processes against a temporary database with one slot. It checks that only the new owner can resume after a handoff and that each task runs its planner and sends its report once.

The [recovery model](os/tools/decision/recovery_tests.blood) follows one interrupted step and a second run competing for its slot. It checks when to wait, collect a saved result, retry or stop for inspection. The [interruption tests](os/tools/bloodflow/test/interruption.test.mjs) kill local test processes at different points and check that the host reports the right slot count and reuses saved answers.

The [evaluation model](os/tools/decision/evaluation_model_tests.blood) follows a proposed fix and a regression case from a previous release. It checks that a retry replaces earlier evidence, a rejected trial stays rejected and a failed regression blocks a new version. A previously approved version remains available for rollback.

The [outcome and review models](os/tools/decision/reviews_model_tests.blood) check that an unsuccessful workflow outcome cannot advance a task, an approval cannot authorize a different commit, an unreviewed correction cannot release dependent work and a stale review cannot override newer evidence or regress a tracked PR head. The [integration tests](os/tools/bloodflow/test/outcomes-reviews.test.mjs) exercise these rules through real workflow runs, retries, overlapping reviews, replacement commits and merges in disposable repositories.

The [launch](os/tools/decision/launch_model_tests.blood), [learning](os/tools/decision/learning_model_tests.blood), [GitHub safety](os/tools/decision/github_model_tests.blood), [governance](os/tools/decision/governance_model_tests.blood), [snapshot safety](os/tools/decision/snapshot_model_tests.blood) and [machine preflight and cache-cleanup](os/tools/decision/machine_model_tests.blood) models verify idempotent retries after lost acknowledgments, payload conflict detection, queue and watcher-fix boundaries, triage-before-confirmation, proposal approval/proof gates, rollback version attribution, concurrent GitHub writer protection, partial-failure reply recovery, multi-project ownership/pause/scope isolation, fail-closed snapshot identity/base/publish gates and two-step cache-cleanup confirmation invariants.

## How Bloodflow works

[Bloodflow](os/tools/bloodflow/README.md) runs repeatable work across your projects. The engine and [workflows](os/tools/bloodflow/workflows/) live in this repo. Each project keeps its own queue and reports.

- A **task** says what you want and how to check it. Add one through `$home` in T3 Code or `os task add` in the terminal.
- A **workflow** is a Blood program that decides which steps to take. It can ask a T3 agent to draft a plan or review code, run a command, write a report or pause for your answer.
- A **run** starts when you launch a workflow for a task. You approve each workflow version once and each task separately. The run keeps the version it started with.

Bloodflow saves the version, inputs and each step's request and result in `~/.bloodflow-personal/bloodflow.sqlite`. After each step, it runs the program from the top, supplying the saved results until it reaches the next step. That lets it [resume an interrupted run](#recover-a-run-or-improve-a-workflow) without repeating steps whose results it recorded.

The [execution state machine](os/tools/decision/execution.blood) decides whether to run a step, reuse a result, wait for an answer or end the run. It also decides when a driver can claim an interrupted run or retry a job. The [Node driver](os/tools/bloodflow/src/engine.mjs) runs the programs and performs the selected I/O. The [lifecycle model](os/tools/decision/execution_model_tests.blood) checks competing claims, stale answers and attempts to reopen finished runs.

The [delivery rules](os/tools/decision/delivery.blood) decide when a message can go out and when a retry needs confirmation. The [delivery model](os/tools/decision/delivery_model_tests.blood) checks that a second caller cannot take over a live send or resend a confirmed message.

### Try a planning task in T3 Code

In the [Prints project thread](#start-a-project-in-t3-code), ask for a draft.

> $home Draft a plan-delivery task for Prints. Plan how to compare two paper proofs under the same light. Include a pass/fail test for color and sharpness. Show me the task before starting.

1. Check the brief and completion criteria. When they're right, tell `$home` to approve and start the task. The thread gives you a task ID and a run ID.
2. [`plan-delivery`](os/tools/bloodflow/workflows/plan-delivery.blood) asks the planner to read the project notes and propose a plan. The workflow checks that each step includes a test. If a test is missing, the planner gets one chance to fix it. If the plan still fails the checks, the run stops without writing a report.
3. On success, the thread receives the report path under `work/projects/prints/reports/`. The run is `completed` and the task is in `review`. Read the plan. Would its tests catch a color shift or a blurry print? If so, ask `$home` to finish the task with the report path and what you verified.

To inspect the same run from a terminal, replace `TASK_ID` with the task number and `RUN_ID` with the `run` value from the first command.

```sh
"$home/os/bin/os" task show TASK_ID
"$home/os/bin/bloodflow" inspect RUN_ID
"$home/os/bin/bloodflow" inspect RUN_ID --step 2
```

The second command lists the steps and gives the plan's path in `run.output.reportPath`. In this example, step 2 shows the planner's prompt and first answer.

### Choose a workflow

`plan-delivery` works with project notes alone. `snapshot-home` runs for the home itself. The other workflows need a registered GitHub repository.

| Workflow | Result |
|---|---|
| `plan-delivery` | A plan for an idea or repository |
| `split-task` | Draft build tasks with prerequisites |
| `review-task` | A decision about whether to build |
| `build-pr` | A reviewed pull request with automatic merge, or a correction to an existing one |
| `pr-review` | A review report with optional posting after confirmation |
| `pr-watch` | Replies, fixes and automatic merge when ready |
| `verify-deploy` | Evidence against the acceptance criteria |
| `snapshot-home` | One checked snapshot of the home on private GitHub, when files changed |

See [tasks and workflows](.agents/skills/home/references/workflows.md) for inputs and commands. A split gives each unit a task number. Start the first approved unit from the queue. Verify the merged commit and record proof before starting a dependent unit.

For the project account's own pull requests, Bloodflow merges the checked head when GitHub allows it and CI passes or no checks run. Pending or failed CI, drafts, outstanding reviews, open review threads and conflicts prevent a merge. A new build rechecks CI after leaving draft. A watch waits for the pull request to settle. A separate correction still needs review of its new commit.

## Recover a run or improve a workflow

In the [dashboard](os/tools/workflow-tui/README.md), use `1` for usage, `2` for runs and `3` for questions and version approvals. Press `4` for project work, `5` for lessons or `6` for the weekly scorecard.

- Inspect a stopped run with `bloodflow inspect RUN`. Correct the cause before `bloodflow resume RUN --detach`. A surviving agent can finish and free its slot before you resume. The current owner can then collect its answer. If a step may have changed something and left no result, [check the destination before retrying](os/tools/bloodflow/README.md#go-on-after-a-stop). Cancelling a run can leave a T3 thread active.
- `bloodflow missed` lists unresolved deliveries. Wait while a message is `sending`. For `missed`, retry just that message with `bloodflow redeliver RUN --step N`. For `uncertain`, [check the original destination](os/tools/bloodflow/README.md#recover-a-message) before confirming the outcome.

## How the home learns

Open the [Learning tab](os/tools/workflow-tui/README.md#learning) with `tui --tab learning` or press `5` in the dashboard. It shows corrections, fixes and repeat incidents across all projects. Press `p` for one project or `/` to search.

Correct the agent in ordinary words. For example, “The report said the check passed, but you only checked that it ran.” The home agent saves the expected behavior and a reference to the incident. A question or a change of plan needs no entry.

[The home skill](.agents/skills/home/references/learning.md) checks the current personal thread for missed corrections on first use and again when you return after 24 hours. It needs access to the thread through T3. No timer reads conversations while the home is idle. Bloodflow also flags review findings, trusted comments and failed checks after a merge. An agent checks each one before it counts.

| Ask the home | Command |
|---|---|
| What needs attention across projects? | `os learn list` |
| Where did this happen and what changed? | `os learn show missing-proof` |
| Which mistakes recurred in a project? | `os lessons PROJECT --days 30` |
| What happened in a month? | `os lessons --month YYYY-MM` |

The agent first tries to prevent the mistake in code, then with static checks, tests, a Bloodflow check or written guidance. Each proposal explains why stronger controls cannot catch it. Review findings, human corrections and failures after a merge supply the evidence.

A [Bloodflow](os/tools/bloodflow/README.md) version linked to corrections needs a proposal and passing regression cases before you can approve it. Future versions must keep those cases passing. Replay uses saved results. Only an explicit `--fresh` request permits a new call through a restricted client. Replay never runs a new command. Other fixes need a decision and proof. A new confirmed occurrence reopens the fix.

The history lives in the same local database as the workflow runs. A backup includes both.

### Check a past mistake

Run `os eval list` to see confirmed cases and expected outcomes. Use `os eval check WORKFLOW --version N` to see the required replays, their verdicts and the command to try them. A changed answer must meet the expected outcome. The home can check a field in the output or save a reviewer's judgment about a particular trial. See [regression cases](.agents/skills/home/references/learning.md#regression-cases) for both paths and for checks outside a workflow.

Read `approval.eligible` to see whether you can approve the version. If it is false, `approval.reason` gives the first blocker. For example, `ready` can be true when all replay checks pass and `missing_proposal` still blocks approval. With no cases, `required` and `ready` are both false. You can still approve a first version. Checking a version leaves the active version unchanged.

### Compare two weeks

```sh
$BETTIK_HOME/os/bin/tui --tab scorecard
$BETTIK_HOME/os/bin/os scorecard
$BETTIK_HOME/os/bin/os scorecard --week current --json
```

The [weekly scorecard](os/tools/workflow-tui/README.md#weekly-scorecard) compares the last full week with the previous one. Use `[` and `]` to move between weeks, `p` to change projects and `?` for definitions. It shows review catches, mistakes found after merge, first attempts, repeats after fixes, interventions per finished task and results by workflow version and model. A dash means there is no sample.

## Commit and publish the home

In bettik-os, “commit” includes publishing to your configured private GitHub repository (`fleet/home.json`) unless you say “local only.” From the home root on `main`, stage the changes you want with Git, review them and run the following commands.

```sh
git diff --cached
$BETTIK_HOME/os/bin/os commit-home -m "Describe the change"
```

The command commits the index and waits for the approved `snapshot-home` workflow to publish a copy of that commit. Unstaged edits and untracked files stay out of this push. GitHub uses the personal noreply address and a separate commit history. The result includes the local commit (`local`), the GitHub commit (`head`) and their shared file tree (`tree`). An unchanged tree needs no new GitHub commit.

If publication fails, the local commit stays intact. Resolve the cause, confirm `git rev-parse HEAD` still identifies the commit you want and run `$BETTIK_HOME/os/bin/os push-home`. This also publishes an existing local commit. For a local-only commit, use plain `git commit`. An enabled hourly snapshot can still include those files.

## Hourly GitHub snapshots

The [snapshot workflow](os/tools/bloodflow/workflows/snapshot-home.blood) publishes to your configured private GitHub repository (`snapshot.repo` in `fleet/home.json`) on `main`. It includes **unfinished code, new files, edits and deletions** across the home. The version on disk wins over a staged version. Git ignores apply to new files. Keep private material outside this checkout or ignore it before creating it. A secret scan can miss sensitive content.

The [publisher](os/tools/home/snapshot.py) creates a temporary Git repository with its own `origin`. Each changed snapshot becomes one commit on top of GitHub's latest confirmed snapshot, using the personal noreply address. The local branch, index and Git configuration stay untouched. Your project checkouts and Bloodflow database stay separate. Continue to use [local backups](#back-up-the-home) for the database and local history.

### Preview and approve

Use a Mac with Git, Gitleaks, the home tools and a GitHub CLI login for your configured `snapshot.account`. The preview reads the private remote and shows changed paths without pushing.

```sh
home=$BETTIK_HOME
"$home/os/bin/os" snapshot --paths
"$home/os/bin/os" install --workflows-only
"$home/os/bin/tui" --tab needs-you
```

Review the publisher and the saved `snapshot-home` version. Only the owner approves it. Changing the publisher requires a new approval. Approval alone starts nothing. To publish once after approval, run the following command.

```sh
"$home/os/bin/bloodflow" run snapshot-home --data '{"project":"bettik-os"}'
```

Check `run.output.status` for `published` or `unchanged`. The `head` field identifies the confirmed GitHub commit. A second run with the same files creates no commit.

### Enable or stop the hourly check on macOS

After verifying a first run, use the [job definition](os/tools/home/snapshot.py) to load a login agent. It asks Bloodflow to run at minute zero of each hour while you are logged in. macOS combines missed times into one check after waking. The job starts no AI agents.

```sh
label=com.<account>.bettik-os.snapshot
job="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents"
"$home/os/bin/os" snapshot --plist > "$job" &&
  plutil -lint "$job" &&
  launchctl bootstrap "gui/$(id -u)" "$job"
launchctl print "gui/$(id -u)/$label"
```

Check recent runs with `"$home/os/bin/bloodflow" list snapshot-home`. A global pause applies to snapshots. If someone changed GitHub independently, compare both copies and save any local drafts before reconciling. Once the files match, run the workflow once to record the shared state. Never force-push to resolve a difference.

To stop future checks, unload the agent and remove its definition from the login folder.

```sh
job="$HOME/Library/LaunchAgents/com.<account>.bettik-os.snapshot.plist"
launchctl bootout "gui/$(id -u)" "$job" && rm "$job"
```

## Back up the home

Run `os backup` while work is quiet. Use `os verify-backup PATH` to check the saved files and database. Protect the backup like the original. It contains local notes, paths, configuration, run history and a bundle of committed home files. Linked files, environment files, uncommitted program changes, in-flight jobs and project repositories need separate care.

### Recover into an empty folder

Keep the old home and data. Verify the snapshot with `os verify-backup PATH`. Fetch the saved branch into a new repository so the backup does not become a remote.

```sh
backup=/absolute/path/to/the/verified/backup
new="$HOME/Dev/recovered-bettik-os"
data="$HOME/.bloodflow-personal-recovered"
(
  set -e
  mkdir -m 700 "$new" "$data"
  cd "$new"
  git init -b main
  git fetch "$backup/home.bundle" refs/heads/main
  git switch -c main FETCH_HEAD
  for folder in work research writing; do
    if test -d "$backup/$folder"; then cp -R "$backup/$folder/." "$folder/"; fi
  done
  cp "$backup/config.json" "$backup/bloodflow.sqlite" "$data/"
  node os/tools/decision/build.mjs
  pnpm --dir os/tools/workflow-tui install --frozen-lockfile
)
```

Update the paths in the restored `config.json` and project `checkout` files to point at the restored home and the correct repositories. Run the next checks in the same shell. The data folder setting applies to each command separately.

```sh
PERSONAL_BLOODFLOW_HOME="$data" "$new/os/bin/os" doctor --full
PERSONAL_BLOODFLOW_HOME="$data" "$new/os/bin/os" status
```

Before changing the active home, check unfinished work and any external effects. Use the setup steps above to restore the Blood packages before compiling new versions. Keep the personal data folder and program paths together when switching back to the usual location.

## Third-party skills

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution of vendored skills.
