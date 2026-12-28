import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { createStore } from "../src/data/store.ts"
import { computeAnalytics } from "../src/domain/analytics.ts"
import { filterRuns, groupByPull, needsYou, subjectOf } from "../src/domain/queries.ts"
import type { DashboardSnapshot, WorkflowRun } from "../src/domain/types.ts"
import { emptyWorld, filledWorld, RUNS } from "./world.ts"

const world = filledWorld()

function load(options: Parameters<typeof createStore>[0]): DashboardSnapshot {
  const result = createStore(options).loadSnapshot()
  assert.ok(result.ok, result.ok ? "" : result.error)
  return result.value
}

const snapshot = load(world)
const run = (id: string): WorkflowRun => {
  const found = snapshot.runs.find((item) => item.id === id)
  assert.ok(found)
  return found
}

test("each run has its state, and a trial is not in the list", () => {
  const states = Object.fromEntries(snapshot.runs.map(({ id, state }) => [id, state]))
  assert.deepEqual(states, {
    [RUNS.waiting]: "waiting",
    [RUNS.running]: "running",
    [RUNS.watching]: "watching",
    [RUNS.interrupted]: "interrupted",
    [RUNS.stuck]: "stuck",
    [RUNS.failed]: "failed",
    [RUNS.retried]: "failed",
    [RUNS.cancelled]: "cancelled",
    [RUNS.completed]: "completed",
    [RUNS.refused]: "completed",
  })
})

test("a run shows its pull request, report, question and steps", () => {
  const built = run(RUNS.completed)
  assert.equal(built.pull?.url, "https://github.com/sample/demo/pull/5")
  assert.equal(subjectOf(built), "demo#5")
  assert.equal(built.outcome, "ready")
  assert.equal(built.reportPath, world.reportPath)
  assert.equal(built.activeSeconds, 29 * 60)
  assert.deepEqual(built.steps.map(({ number, group, state }) => [number, group, state]).slice(0, 3), [[1, "checks-N", "failed"], [2, "build", "done"], [3, "review-N", "done"]])
  assert.match(built.steps[0]?.detail ?? "", /^\$ npm test\nExit code 1\n1 test failed/)
  assert.deepEqual(run(RUNS.waiting).question, { step: 2, text: "Which colour has the header?\nThe plan has blue and black." })
  // No text of this run has the address of the pull request, but its input has the number.
  assert.equal(subjectOf(run(RUNS.stuck)), "demo#3")
})

test("a step counts the turns of its thread and of the helpers of that thread, but no later turn", () => {
  const [, build, review] = run(RUNS.completed).steps
  assert.equal(build?.isThread, true)
  assert.equal(build?.tokens.input, 1_400_000)
  assert.deepEqual([...(build?.tokensByModel.keys() ?? [])], ["model-a", "model-b"])
  assert.equal(review?.isThread, false)
})

test("the queue has the runs that need a person first, no failure that a later run repeats, and new versions last", () => {
  const queue = needsYou(snapshot).map((item) => (item.kind === "run" ? item.run.id : `${item.version.workflow} ${item.version.number}`))
  assert.deepEqual(queue, [RUNS.waiting, RUNS.stuck, RUNS.interrupted, RUNS.failed, "build-pr 2"])
  assert.deepEqual(snapshot.pendingVersions[0]?.corrections, ["Say which test proves the change."])
})

test("the runs of one pull request are one group with a run for each stage, and no title of a stranger changes the address", () => {
  const [group, ...others] = groupByPull(snapshot.runs, "")
  assert.equal(others.length, 0)
  assert.deepEqual(group?.stages.map((stage) => stage?.id ?? null), [RUNS.completed, RUNS.running, RUNS.watching, RUNS.refused])
  // The space after a number ends it, so the runs of another pull request stay out.
  const other = { ...run(RUNS.running), pullNumber: 50, title: "Review demo#50: Another search" }
  assert.deepEqual(filterRuns([run(RUNS.running), other], "all", "demo#5 "), [run(RUNS.running)])
})

test("the numbers count the ended runs and compare them with the period before", () => {
  // The same runs, two days earlier. One of them is not ready.
  const earlier = snapshot.runs.filter((item) => item.endedMs !== null).map((item) => ({ ...item, startedMs: item.startedMs - 36 * 3_600_000, outcome: null }))
  const { kpis, failures, buildSteps, workflows, startedCount } = computeAnalytics({ ...snapshot, runs: [...snapshot.runs, ...earlier] }, "24h")
  assert.equal(startedCount, 10)
  assert.deepEqual(
    kpis.map(({ label, value, evidence, delta }) => [label, value === null ? null : Math.round(value), evidence, delta === null ? null : Math.round(delta)]),
    [["BUILDS READY", 100, "1/1", 100], ["FAILED", 50, "2/4", 0], ["TOKENS/PR", 2_800_000, "1 PR", 0], ["BUILD MIN", 29, "1 build", 0]],
  )
  assert.deepEqual(failures, [{ reason: "step look", runs: 2, inputTokens: 0 }])
  assert.equal(buildSteps[0]?.group, "build")
  assert.equal(workflows.find((row) => row.workflow === "pr-review")?.failedRate, null)
})

test("no database is an empty dashboard, and the store makes no file", () => {
  const empty = emptyWorld()
  const { runs, pendingVersions } = load(empty)
  assert.deepEqual([runs, pendingVersions], [[], []])
  assert.equal(existsSync(empty.home), false)
})

test("reading a damaged project registry with no run database returns a recoverable error", () => {
  const at = emptyWorld()
  const projectsPath = path.join(path.dirname(at.home), "not-a-folder")
  writeFileSync(projectsPath, "invalid")
  const result = createStore({ ...at, projectsPath }).loadSnapshot()
  assert.equal(result.ok, false)
  assert.match(result.ok ? "" : result.error, /not-a-folder/)
})

test("a database of a newer format is an error with the file", () => {
  const { home, threadsDb } = emptyWorld()
  mkdirSync(home)
  const db = new DatabaseSync(path.join(home, "bloodflow.sqlite"))
  db.exec("PRAGMA user_version = 3")
  db.close()
  const result = createStore({ home, threadsDb }).loadSnapshot()
  assert.match(result.ok ? "" : result.error, /bloodflow\.sqlite has format 3/)
})

test("the runs show without tokens when T3 Code has no database or another form", () => {
  const other = path.join(path.dirname(world.threadsDb), "other.sqlite")
  const db = new DatabaseSync(other)
  db.exec("CREATE TABLE something (id TEXT)")
  db.close()
  const noDatabase = path.join(path.dirname(world.threadsDb), "text.sqlite")
  writeFileSync(noDatabase, "not a database")
  for (const threadsDb of [other, noDatabase, "/no/such/file"]) {
    const { runs } = load({ home: world.home, threadsDb })
    assert.deepEqual([runs.length, runs.some((item) => item.tokens.input > 0)], [snapshot.runs.length, false])
  }
})
