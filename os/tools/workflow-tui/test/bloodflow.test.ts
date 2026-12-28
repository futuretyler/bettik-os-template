import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createActions } from "../src/data/actions.ts"
import { createStore } from "../src/data/store.ts"
import { filledWorld, RUNS } from "./world.ts"

const bin = (name: string) => fileURLToPath(new URL(`../../../bin/${name}`, import.meta.url))
const world = filledWorld({ withCompletedTrial: true })

test("the real bloodflow takes each command of the dashboard", async () => {
  process.env.PERSONAL_BLOODFLOW_HOME = world.home
  const store = createStore(world)
  const actions = createActions({ readOnly: false, bloodflow: bin("bloodflow"), threadsDb: world.threadsDb })
  const read = () => {
    const result = store.loadSnapshot()
    assert.ok(result.ok)
    return result.value
  }

  assert.deepEqual(await actions.perform({ kind: "cancel", runId: RUNS.interrupted }), { ok: true, value: "The run is cancelled." })
  assert.equal(read().runs.find((run) => run.id === RUNS.interrupted)?.state, "cancelled")
  const approve = () => actions.perform({ kind: "approve", workflow: "build-pr", version: 2 })
  const refused = await approve()
  assert.match(refused.ok ? "" : refused.error, /classify/i)
  assert.equal(read().pendingVersions.length, 1)

  // This imported correction predates the home ledger. Use the personal commands to review it.
  const learn = (...args: readonly string[]) => execFileSync(bin("os"), ["learn", ...args], {
    env: { ...process.env, PERSONAL_HOME: world.home }, cwd: world.home,
  })
  learn("classify", "1", "--category", "missing-proof")
  learn("propose", "missing-proof", "--layer", "bloodflow", "--workflow", "build-pr", "--version", "2",
    "--skip", "codebase=The report uses an external result.", "--skip", "static-analysis=The test runs during delivery.",
    "--skip", "verification=The workflow must collect proof on each run.",
    "--change", "Name the test in the report.", "--check", "Check for the search test in the new report.")
  const unjudged = await approve()
  assert.match(unjudged.ok ? "" : unjudged.error, /eval/)
  execFileSync(bin("os"), ["eval", "expect", "1", "--path", "/summary", "--equals",
    JSON.stringify("The search box is in. The search test passed.")], {
    env: { ...process.env, PERSONAL_HOME: world.home }, cwd: world.home,
  })
  assert.equal((await approve()).ok, true)
  assert.deepEqual(read().pendingVersions, [])

  // These two are refused after bloodflow read its arguments, so they start no run.
  const answer = await actions.perform({ kind: "answer", runId: RUNS.waiting, step: 9, value: "--blue" })
  assert.match(answer.ok ? "" : answer.error, /step/i)
  const resume = await actions.perform({ kind: "resume", runId: RUNS.completed, force: true })
  assert.match(resume.ok ? "" : resume.error, /It is completed/)
})

test("os/bin/tui gives its options to the dashboard", () => {
  const help = spawnSync(bin("tui"), ["--tab", "learning", "--help"], { encoding: "utf8" })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--read-only/)
  assert.match(help.stdout, /--tab .*learning/)
  for (const [args, reason] of [[["--tab", "other"], /--tab takes overview/], [["--refresh", "often"], /--refresh takes/], [["--fps", "0"], /--fps takes/], [["--db", "x"], /--db/]] as const) {
    const { status, stderr } = spawnSync(bin("tui"), args, { encoding: "utf8" })
    assert.equal(status, 2)
    assert.match(stderr, reason)
  }
})
