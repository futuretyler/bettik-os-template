import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { mkdirSync, readFileSync } from "node:fs"
import { setImmediate as nextTurn } from "node:timers/promises"
import { test } from "node:test"
import { createTestApp } from "tui"
import { openStore } from "../../bloodflow/src/store.mjs"
import { createDashboard } from "../src/app.ts"
import { createActions } from "../src/data/actions.ts"
import { createStore, type WorkflowStore } from "../src/data/store.ts"
import { CALLS } from "../src/domain/queries.ts"
import { ok, type WorkflowRun } from "../src/domain/types.ts"
import { emptyWorld, filledWorld, RUNS, type World } from "./world.ts"

const world = filledWorld()

interface StartOptions {
  readonly at?: World
  readonly store?: WorkflowStore
  readonly readOnly?: boolean
  readonly size?: readonly [number, number]
  /** What each command does. The default is that it works. */
  readonly answer?: () => Promise<unknown>
}

/** The store of the world with other values for one run. */
function storeWith(id: string, values: () => Partial<WorkflowRun>): WorkflowStore {
  const store = createStore(world)
  const loadSnapshot = () => {
    const result = store.loadSnapshot()
    return result.ok ? ok({ ...result.value, runs: result.value.runs.map((run) => (run.id === id ? { ...run, ...values() } : run)) }) : result
  }
  return { ...store, loadSnapshot }
}

function start({ at = world, store = createStore(at), readOnly = false, size = [150, 44], answer = async () => {} }: StartOptions = {}) {
  const commands: string[][] = []
  let exits = 0
  const runner = (program: string, args: readonly string[]) => {
    commands.push([program, ...args])
    return answer()
  }
  const dashboard = createDashboard({
    store,
    actions: createActions({ readOnly, bloodflow: "bloodflow", threadsDb: at.threadsDb, runner }),
    window: "7d",
    tab: "overview",
    onExit: () => exits++,
  })
  const app = createTestApp({ columns: size[0], rows: size[1], view: dashboard.view, keys: dashboard.keys, mouse: true })
  return {
    commands,
    click(value: string) {
      const cell = app.find(value)
      assert.ok(cell, `Missing ${value}`)
      app.click(cell.x, cell.y)
    },
    reload: dashboard.reload,
    exits: () => exits,
    type: (value: string) => app.type(value),
    /** Presses each key, and lets a started command end. */
    async press(...keys: Parameters<typeof app.press>[0][]) {
      for (const key of keys) app.press(key)
      await nextTurn()
      await nextTurn()
    },
    screen: () => app.screen().join("\n"),
  }
}

test("each tab shows its part, and Enter goes from a run on the Overview to its steps", async () => {
  const app = start()
  assert.match(app.screen(), /3 need you · 2 at work/)
  assert.match(app.screen(), /BUILDS READY 100%/)
  assert.match(app.screen(), /WTCH  pr-watch\s+demo#5 Add a search box/)
  assert.match(app.screen(), /DONE  verify-deploy\s+demo#5 not_verified: Add a search box/)
  await app.press("w")
  assert.match(app.screen(), /Workflows .*\n[^]*Models/)

  await app.press("down", "enter")
  assert.match(app.screen(), /● 2 Runs/)
  assert.match(app.screen(), /STUK {2}verify-deploy v1 · ee55/)
  assert.match(app.screen(), /send\s+command\s+open/)

  await app.press("3")
  assert.match(app.screen(), /Needs you \(5\)/)
  assert.match(app.screen(), /Which colour has the header\?/)
  await app.press("right")
  assert.match(app.screen(), /● 4 Home/)
  await app.press("right")
  assert.match(app.screen(), /● 5 Learning/)
  await app.press("right")
  assert.match(app.screen(), /● 6 Scorecard/)
  await app.press("right")
  assert.match(app.screen(), /● 1 Overview/)
  await app.press("q")
  assert.equal(app.exits(), 1)
})

test("the Runs tab searches, filters, groups by pull request, and shows the output and the report", async () => {
  const app = start()
  await app.press("2", "/")
  app.type("ready")
  await app.press("enter")
  assert.match(app.screen(), /Runs \(1\/10\)/)
  assert.match(app.screen(), /1\.4M in \(15K out\)/)
  await app.press("v")
  assert.match(app.screen(), /"branch": "search"/)
  await app.press("m")
  assert.match(app.screen(), /The index is sound\. One test is missing\./)

  await app.press("s", "tab", "down", "enter", "escape", "o")
  const [thread, pull] = app.commands.map((command) => command.at(-1))
  assert.equal(thread, "t3code://threads/this-computer/thread-build")
  assert.equal(pull, "https://github.com/sample/demo/pull/5")

  await app.press("/", ...Array.from("ready", () => "backspace" as const), "enter", "f", "f")
  assert.match(app.screen(), /Runs \(2\/10\)/)
  await app.press("g")
  assert.match(app.screen(), /demo#5\s+✓ ● ● !/)
  await app.press("enter")
  assert.match(app.screen(), /Runs \(4\/10\)/)
})

test("an answer goes to bloodflow as one argument, and a failure keeps the typed text", async () => {
  let fails = true
  const app = start({
    size: [80, 24],
    answer: async () => {
      if (fails) throw Object.assign(new Error("exit 1"), { stderr: JSON.stringify({ message: `The run ${RUNS.waiting} does not wait for an answer to step 2. It is completed.` }) })
    },
  })
  await app.press("3", "enter", "enter")
  assert.deepEqual(app.commands, [])
  app.type("--blue; rm👍")
  await app.press("backspace", "enter")
  assert.match(app.screen(), /It is completed\./)
  assert.match(app.screen(), /> --blue; rm▏/)
  fails = false
  await app.press("enter")
  assert.deepEqual(app.commands.at(-1), ["bloodflow", "answer", RUNS.waiting, "--step", "2", "--value=--blue; rm", "--detach"])
  assert.doesNotMatch(app.screen(), /Enter sends the answer/)
})

test("first approval shows the saved workflow description and a command for that exact source", async () => {
  const at = emptyWorld()
  const store = openStore(at.home)
  const source = "/// Checks the build.\n/// Reports failures.\nnamespace workflow\n/// Other notes"
  store.addVersion("build-pr", { source, description: "files 0123456789ab", program: Buffer.from("x"), sha256: "x", toolchain: "x" }, [])
  store.close()

  const app = start({ at })
  await app.press("3")
  assert.match(app.screen(), /Checks the build\. Reports failures\./)
  assert.match(app.screen(), /bloodflow source build-pr --version 1/)
  assert.doesNotMatch(app.screen(), /files 0123456789ab|Other notes|namespace workflow/)
  assert.deepEqual(app.commands, [])
})

test("a resume, a second try with --force, a cancel and an approval each need a second key", async () => {
  const app = start()
  await app.press("3", "]", "u")
  assert.deepEqual(app.commands, [])
  await app.press("enter")
  await app.press("u", "f")
  assert.match(app.screen(), /can be done two times/)
  await app.press("escape", "down", "enter", "enter")
  await app.press("x", "enter")
  await app.press("]", "]", "]", "enter", "enter")
  assert.deepEqual(app.commands, [
    ["bloodflow", "resume", RUNS.stuck, "--detach"],
    ["bloodflow", "resume", RUNS.stuck, "--force", "--detach"],
    ["bloodflow", "cancel", RUNS.stuck],
    ["bloodflow", "approve", "build-pr", "--version", "2"],
  ])
})

test("a run that changed while its dialog was open gets no command, and the dialog says so", async () => {
  let values: Partial<WorkflowRun> = {}
  const app = start({ store: storeWith(RUNS.stuck, () => values) })
  await app.press("3", "]", "down", "enter")
  assert.match(app.screen(), /Enter does the step again/)
  // Someone resumed the run, and it stopped again in a later step.
  values = { steps: [] }
  await app.press("enter")
  assert.deepEqual(app.commands, [])
  assert.match(app.screen(), /changed while this dialog was open/)
})

test("a long question says that there is more, and PgDn shows it", async () => {
  const text = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}.`).join("\n")
  const app = start({ store: storeWith(RUNS.waiting, () => ({ question: { step: 2, text } })), size: [80, 24] })
  await app.press("3", "enter")
  assert.match(app.screen(), /more lines · PgDn/)
  assert.doesNotMatch(app.screen(), /Line 40\./)
  await app.press("pagedown", "pagedown", "pagedown", "pagedown")
  assert.match(app.screen(), /Line 40\./)
  assert.doesNotMatch(app.screen(), /more lines/)
})

test("a watch that calls a person is in Needs You, and Enter opens its pull request", async () => {
  const app = start({ store: storeWith(RUNS.watching, () => ({ message: "READY TO MERGE | demo#5 | Add a search box\nYou merge it." })) })
  assert.match(app.screen(), /4 need you/)
  await app.press("3", "]")
  assert.match(app.screen(), /Needs you \(6\)/)
  assert.match(app.screen(), /You merge it\./)
  await app.press("enter")
  assert.deepEqual(app.commands, [["open", "https://github.com/sample/demo/pull/5"]])
  await app.press("2", "g")
  assert.match(app.screen(), /demo#5\s+✓ ● \? !/)

  // A run that ended calls nobody, also when its last message was a call.
  const ended = start({ store: storeWith(RUNS.watching, () => ({ message: "NEEDS YOU | demo#5", state: "cancelled", endedMs: Date.now() })) })
  assert.match(ended.screen(), /3 need you/)

  const watcher = readFileSync(new URL("../../bloodflow/workflows/pr-watch.blood", import.meta.url), "utf8")
  for (const words of CALLS) assert.ok(watcher.includes(`"${words}"`), `pr-watch does not say ${words}`)
})

test("an action that runs takes no other key, so it starts one time", async () => {
  let finish = () => {}
  const app = start({ answer: () => new Promise<void>((resolve) => (finish = resolve)) })
  await app.press("2", "x", "enter", "enter", "escape", "enter")
  assert.equal(app.commands.length, 1)
  assert.match(app.screen(), /bloodflow is at work/)
  finish()
  await app.press("down")
  assert.doesNotMatch(app.screen(), /bloodflow is at work/)
})

test("a run in the wrong state gets a reason and no dialog", async () => {
  const app = start()
  await app.press("2", "u", "enter")
  assert.deepEqual(app.commands, [])
  await app.press("f", "f", "x")
  assert.match(app.screen(), /nothing is left to cancel/)
})

test("the read-only mode opens no dialog, and starts no command without one", async () => {
  const app = start({ readOnly: true })
  for (const keys of [["3", "enter"], ["x"], ["]", "u"], ["down", "enter"], ["2", "x"]] as const) {
    await app.press(...keys)
    assert.match(app.screen(), /The dashboard is read-only/)
    await app.press("enter")
  }
  assert.deepEqual(app.commands, [])
  const { perform } = createActions({ readOnly: true, bloodflow: "bloodflow", threadsDb: "", runner: async () => {} })
  assert.equal((await perform({ kind: "cancel", runId: RUNS.stuck })).ok, false)
})

test("the dashboard opens only https links", async () => {
  const opened: string[] = []
  const { openUrl } = createActions({ readOnly: false, bloodflow: "bloodflow", threadsDb: "", runner: async (_program, [target = ""]) => opened.push(target) })
  for (const url of ["file:///etc/hosts", "-a Calculator", "https://github.com/sample/demo/pull/5"]) await openUrl(url)
  assert.deepEqual(opened, ["https://github.com/sample/demo/pull/5"])
})

test("a new installation says how to start the first run", async () => {
  const app = start({ at: emptyWorld(), size: [80, 24] })
  assert.match(app.screen(), /All quiet/)
  assert.match(app.screen(), /no token count/)
  await app.press("2")
  assert.match(app.screen(), /os\/bin\/os install/)
  await app.press("3")
  assert.match(app.screen(), /ALL CLEAR/)
  await app.press("5")
  assert.match(app.screen(), /● 5 Learning/)
  assert.match(app.screen(), /No corrections yet/)
  assert.match(app.screen(), /\$home/)
  assert.match(app.screen(), /Verification/)
  assert.match(app.screen(), /Q QUIT/)
})

test("a database that cannot be read shows the reason, and r reads again", async () => {
  const good = createStore(world)
  let broken = true
  const app = start({ store: { ...good, loadSnapshot: () => (broken ? { ok: false, error: "The disk is gone." } : good.loadSnapshot()) } })
  assert.match(app.screen(), /The disk is gone\./)
  broken = false
  await app.press("r")
  assert.match(app.screen(), /BUILDS READY/)

  // An open dialog takes the keys, so it stays on the screen.
  await app.press("3", "enter")
  broken = true
  app.reload()
  assert.match(app.screen(), /Enter sends the answer/)
})

test("a small terminal shows the list or the run, and each tab fits", async () => {
  const app = start({ size: [80, 24] })
  await app.press("2")
  assert.match(app.screen(), /Runs \(10\/10\)/)
  await app.press("down", "down", "enter")
  assert.doesNotMatch(app.screen(), /Runs \(10\/10\)/)
  assert.match(app.screen(), /colour\s+ask/)
  await app.press("v")
  assert.equal(app.screen().match(/Which colour has the header/g)?.length, 1)
  await app.press("3")
  assert.match(app.screen(), /1 of 5/)
  assert.match(app.screen(), /▸ Answer/)
  await app.press("down", "enter")
  assert.match(app.screen(), /colour\s+ask/)
})

function homeCommands(at: World) {
  const registry = path.join(at.home, "personal")
  mkdirSync(path.join(registry, "work/projects"), { recursive: true })
  return (...args: string[]) => {
    const command = fileURLToPath(new URL("../../../bin/os", import.meta.url))
    const result = spawnSync(command, args, { cwd: registry, env: { ...process.env, PERSONAL_HOME: registry, PERSONAL_BLOODFLOW_HOME: at.home, T3CODE_THREAD_ID: "me" }, encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
  }
}

test("Home shows project decisions, dependencies and missed messages, with a separate retry action", async () => {
  const at = filledWorld()
  const os = homeCommands(at)
  os("create", "demo")
  os("claim", "demo")
  os("decision", "demo", "Which paper?")
  os("task", "add", "demo", "--title", "Samples", "--done", "Two colours")
  os("task", "add", "demo", "--title", "Print", "--done", "Proof", "--need", "1")
  os("inbox", "Try embossing")
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db.prepare("UPDATE home_tasks SET state='review',run=? WHERE id=1").run(RUNS.completed)
  db.prepare("UPDATE runs SET reply_to='caller' WHERE id=?").run(RUNS.completed)
  db.prepare("INSERT INTO steps VALUES (?,5,?,?,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)").run(
    RUNS.completed, JSON.stringify({ kind: "message", name: "notification", text: "Done" }), JSON.stringify({ sent: false, detail: "Offline" }),
  )
  db.close()
  const app = start({ at })
  await app.press("4")
  for (const expected of [/Which paper\?/, /Try embossing/, /Samples · review/, /Print/, /Needs 1/, /demo/, /Missed message/i]) assert.match(app.screen(), expected)
  await app.press("m")
  assert.match(app.screen(), /Retry delivery/)
  assert.deepEqual(app.commands, [])
  await app.press("enter")
  assert.deepEqual(app.commands, [["bloodflow", "redeliver", RUNS.completed, "--step", "6"]])
  const safe = start({ at, readOnly: true, size: [82, 26] })
  await safe.press("4", "m")
  assert.match(safe.screen(), /read-only/)
  assert.deepEqual(safe.commands, [])
  const receipts = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  receipts.prepare("INSERT INTO deliveries VALUES (?,5,1,'uncertain',NULL,CURRENT_TIMESTAMP)").run(RUNS.completed)
  receipts.close()
  const uncertain = start({ at })
  await uncertain.press("4")
  assert.match(uncertain.screen(), /Check the original thread/)
  assert.doesNotMatch(uncertain.screen(), /redeliver .*--step 6/)
  await uncertain.press("m", "enter")
  assert.deepEqual(uncertain.commands, [])
  os("decide", "1", "Cotton")
  app.reload()
  assert.doesNotMatch(app.screen(), /Which paper\?/)
})

test("Learning groups corrections by incident across projects, tracks a fix and opens the source run", async () => {
  const at = filledWorld()
  const os = homeCommands(at)
  const learn = (...args: string[]) => os("learn", ...args)
  os("create", "demo")
  os("create", "zine")
  learn("classify", "1", "--category", "missing-proof")
  learn("record", "--event", "same-report", "--run", RUNS.completed, "--category", "missing-proof", "--value", "Name the test and result.")
  learn("record", "--event", "other-project", "--project", "zine", "--category", "missing-proof", "--value", "Compare paper samples.")
  learn("propose", "missing-proof", "--shared", "--layer", "verification", "--change", "Require the comparison.",
    "--skip", "codebase=An external tool makes the report.", "--skip", "static-analysis=Only a real print can be compared.",
    "--check", "Reject an empty comparison.")

  const app = start({ at, readOnly: true })
  await app.press("5")
  for (const pattern of [/All projects/, /3 corrections/, /2 incidents/, /missing-proof/, /Recurring/i, /Proposed/i, /Verification/, /Require the comparison/, /Compare paper samples/]) {
    assert.match(app.screen(), pattern)
  }
  assert.match(app.screen(), /Projects · demo, zine/)
  assert.match(app.screen(), /Prevention/)
  assert.match(app.screen(), /Verification +1 +0 +0/)
  app.click("1 proposed")
  assert.match(app.screen(), /\[f\] Proposed/)
  await app.press("escape", "]")
  assert.match(app.screen(), /Name the test and result/)
  await app.press("[")
  assert.match(app.screen(), /Compare paper samples/)
  app.click("[p]")
  assert.match(app.screen(), /2 corrections/)
  assert.match(app.screen(), /1 incident\b/)
  assert.doesNotMatch(app.screen(), /Compare paper samples|2 incidents|Projects · demo, zine/)
  await app.press("o")
  assert.match(app.screen(), /● 2 Runs/)
  assert.match(app.screen(), /build-pr v1 · ad99/)

  learn("decide", "1", "approve")
  learn("finish", "1", "--ref", "print.test.ts", "--proof", "Both reports matched.")
  app.reload()
  await app.press("5", "p", "p")
  assert.match(app.screen(), /Shipped/i)
  assert.match(app.screen(), /Both reports matched/)
  assert.match(app.screen(), /print.test.ts/)
  assert.match(app.screen(), /Only a real print can be compared/)
  learn("record", "--event", "again", "--project", "zine", "--category", "missing-proof",
    "--source", "after-merge", "--value", "Check the final paper sample.")
  app.reload()
  assert.match(app.screen(), /Reopened/i)
  assert.match(app.screen(), /After merge/i)
  assert.match(app.screen(), /1 repeat\b/)
  assert.match(app.screen(), /Reopened by finding #4 · zine/)
  assert.match(app.screen(), /Verification +0 +0 +1/)
  const short = start({ at, size: [56, 16] })
  await short.press("5", "enter")
  const pages = [short.screen()]
  for (let i = 0; i < 6; i++) {
    await short.press("pagedown")
    pages.push(short.screen())
  }
  assert.match(pages.join("\n"), /Check the final paper sample/)
  assert.match(pages.join("\n"), /Both reports matched/)
  assert.deepEqual(app.commands, [])
})

test("Learning keeps unconfirmed reviews apart, hides private text and handles a narrow terminal", async () => {
  const at = filledWorld()
  const file = path.join(at.home, "bloodflow.sqlite")
  const app = start({ at, size: [80, 24] })
  const before = readFileSync(file)
  await app.press("5")
  assert.match(app.screen(), /1 .*correction.*import/i)
  assert.deepEqual(readFileSync(file), before)
  const os = homeCommands(at)
  os("create", "demo")
  os("status", "--json")
  const db = new DatabaseSync(file)
  const secret = "someone" + "@example.com"
  db.prepare("UPDATE corrections SET text=?").run(secret)
  db.prepare(`INSERT INTO home_findings(event,target,source,detector,observed_step,item,state,occurred_at,actor)
    VALUES ('review','demo','agent-review',?,3,1,'pending',?,'me')`).run(RUNS.completed, new Date().toISOString())
  db.close()
  const saved = readFileSync(file)
  const approval = start({ at })
  await approval.press("3", "]", "]", "]", "]")
  assert.match(approval.screen(), /Corrections that it is for/)
  assert.ok(!approval.screen().includes(secret))
  app.reload()
  assert.match(app.screen(), /2 to check/i)
  const compact = start({ at, readOnly: true, size: [50, 24] })
  await compact.press("5")
  assert.match(compact.screen(), /All projects.*All lessons.*Search/)
  assert.match(compact.screen(), /Q QUIT/)
  assert.match(app.screen(), /Q QUIT/)
  assert.doesNotMatch(app.screen(), /…\s+READ-ONLY/)
  assert.match(app.screen(), /Agent review/i)
  assert.match(app.screen(), /Unclassified/i)
  app.click("Agent review")
  assert.match(app.screen(), /Step 3/i)
  await app.press("escape", "down", "enter")
  assert.ok(!app.screen().includes(secret))
  assert.match(app.screen(), /hidden/i)
  await app.press("escape", "r")
  assert.deepEqual(readFileSync(file), saved)
  os("learn", "dismiss", "2", "--reason", "A question about the print.")
  app.reload()
  assert.doesNotMatch(app.screen(), /Agent review/i)
  assert.match(app.screen(), /1 to check/i)
  assert.deepEqual(app.commands, [])
})

test("Learning shows a missing proposal even when all replays pass", async () => {
  const at = filledWorld({ withCompletedTrial: true })
  // This version addresses two corrections on one run. Only the first has a proposal.
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db.exec(`INSERT INTO corrections(run,text,created_at,version)
    SELECT run,'State the result.',created_at,version FROM corrections WHERE id=1`)
  db.close()
  const os = homeCommands(at)
  os("create", "demo")
  for (const [id, category] of [["1", "missing-proof"], ["2", "missing-result"]] as const) {
    os("learn", "classify", id, "--category", category)
    os("eval", "expect", id, "--path", "/summary", "--equals", JSON.stringify("The search box is in. The search test passed."))
  }
  os("learn", "propose", "missing-proof", "--layer", "bloodflow", "--workflow", "build-pr", "--version", "2",
    "--skip", "codebase=The report comes from a tool.", "--skip", "static-analysis=The result changes at runtime.",
    "--skip", "verification=Every run needs a check.", "--change", "Collect the test result.", "--check", "Explain the result.")
  const app = start({ at })
  await app.press("5")
  assert.match(app.screen(), /Replay checks · 1\/1 passed/)
  assert.match(app.screen(), /Missing proposal/)
  assert.doesNotMatch(app.screen(), /Review the differences/)
})

test("Learning shows the saved replay result and distinguishes approval from evidence of later use", async () => {
  const at = filledWorld({ withCompletedTrial: true, build: "build--doc" })
  const os = homeCommands(at)
  os("create", "demo")
  os("learn", "classify", "1", "--category", "missing-proof")
  os("learn", "propose", "missing-proof", "--layer", "bloodflow", "--workflow", "build--doc", "--version", "2",
    "--skip", "codebase=The report comes from a tool.", "--skip", "static-analysis=The result changes at runtime.",
    "--skip", "verification=Every run needs a check.", "--change", "Collect the test result.", "--check", "Explain the result.")
  const app = start({ at })
  await app.press("5")
  assert.match(app.screen(), /build--doc v2/)
  assert.match(app.screen(), /Replay.*0\/1/i)
  assert.match(app.screen(), /1 awaiting judgment/i)
  os("eval", "expect", "1", "--path", "/summary", "--equals", JSON.stringify("The search box is in. The search test passed."))
  app.reload()
  assert.match(app.screen(), /Replay.*1\/1/i)
  assert.match(app.screen(), /Review the differences/)
  assert.match(app.screen(), /Proposed/i)
  assert.doesNotMatch(app.screen(), /Test the new report/)
  const result = spawnSync(fileURLToPath(new URL("../../../bin/bloodflow", import.meta.url)), ["approve", "build--doc", "--version", "2"], {
    env: { ...process.env, PERSONAL_BLOODFLOW_HOME: at.home }, encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  app.reload()
  assert.match(app.screen(), /Shipped/i)
  assert.match(app.screen(), /No later runs/i)
  assert.match(app.screen(), /Bloodflow +0 +1 +0/)
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db.exec("UPDATE home_proposals SET proof=NULL, shipped_at=NULL")
  db.close()
  app.reload()
  assert.match(app.screen(), /Can't read learning history/)
  assert.doesNotMatch(app.screen(), /Shipped #1/)
  assert.deepEqual(app.commands, [])
})

test("Learning keeps the selected cause on refresh, can search and filter, and isolates damaged history", async () => {
  const at = emptyWorld()
  const os = homeCommands(at)
  os("create", "atlas")
  const record = (name: string, text: string) => os("learn", "record", "--project", "atlas", "--category", name, "--event", name, "--value", text)
  record("missing-map", "Include the map key.")
  const app = start({ at })
  await app.press("5")
  record("stale-source", "Verify the survey date.")
  app.reload()
  assert.match(app.screen(), /Include the map key/)
  await app.press("/")
  app.type("survey")
  await app.press("enter")
  assert.match(app.screen(), /Verify the survey date/)
  assert.doesNotMatch(app.screen(), /missing-map/)
  await app.press("escape", "f")
  assert.match(app.screen(), /No matches/i)
  await app.press("escape")
  assert.match(app.screen(), /missing-map/)
  os("learn", "propose", "missing-map", "--project", "atlas", "--layer", "codebase", "--change", "Generate the key.", "--check", "Print the legend.")
  app.reload()
  assert.doesNotMatch(app.screen(), /All quiet/)
  await app.press("f", "f")
  assert.match(app.screen(), /Generate the key/)
  assert.doesNotMatch(app.screen(), /stale-source/)
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db.exec("DROP TABLE home_examples")
  db.close()
  app.reload()
  assert.match(app.screen(), /Can't read learning history/)
  await app.press("4")
  assert.match(app.screen(), /Personal home/)
})

test("Learning keeps the evidence selected during a refresh and identifies the review step separately", async () => {
  const at = filledWorld()
  const os = homeCommands(at)
  os("create", "demo")
  os("learn", "classify", "1", "--category", "missing-proof")
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db.prepare(`INSERT INTO home_findings(event,target,source,detector,observed_step,item,state,occurred_at,actor)
    VALUES ('review','demo','agent-review',?,3,1,'pending',?,'me')`).run(RUNS.completed, new Date().toISOString())
  db.close()
  os("learn", "classify", "2", "--run", RUNS.completed, "--step", "2", "--category", "missing-proof", "--value", "Compare the outputs.")
  const app = start({ at })
  await app.press("5")
  assert.match(app.screen(), /Step 2/)
  assert.match(app.screen(), /Review · Step 3 · Item 1/)
  await app.press("/")
  app.type("which test")
  await app.press("enter")
  assert.match(app.screen(), /Say which test proves the change/)
  await app.press("escape", "]")
  assert.match(app.screen(), /Compare the outputs/)
  os("learn", "record", "--event", "later", "--run", RUNS.failed, "--category", "missing-proof", "--value", "Check that mail was sent.")
  app.reload()
  assert.match(app.screen(), /Compare the outputs/)
  await app.press("o")
  assert.match(app.screen(), /build-pr v1 · ad99/)
})

test("Scorecard browses full weeks, models and projects on an unchanged database", async () => {
  const at = filledWorld()
  const file = path.join(at.home, "bloodflow.sqlite")
  const db = new DatabaseSync(file)
  db.exec("UPDATE runs SET started_at='2026-03-06T09:00:00Z', ended_at='2026-03-06T09:05:00Z' WHERE ended_at IS NOT NULL")
  db.close()
  const saved = readFileSync(file)
  const store = createStore({ ...at, now: () => Date.parse("2026-03-11T14:00:00Z") })
  const app = start({ at, store, readOnly: true })
  app.click("6 Scorecard")
  assert.match(app.screen(), /Weekly scorecard/i)
  assert.match(app.screen(), /2026-W10.*2026-W09/)
  assert.match(app.screen(), /build-pr v1.*100%.*1\/1/)
  // Two failed runs and one completed verification with a negative verdict.
  assert.match(app.screen(), /verify-deploy v1.*0%.*0\/3/)
  assert.match(app.screen(), /model-a.*0 errors in 1 call\b/)
  assert.match(app.screen(), /First attempt\s+—/)
  assert.doesNotMatch(app.screen(), /build-pr v2|NaN|Infinity/)
  await app.press("p", "[")
  assert.match(app.screen(), /demo/)
  assert.match(app.screen(), /2026-W09.*2026-W08/)
  assert.match(app.screen(), /No project activity/)
  await app.press("]", "]", "]")
  assert.match(app.screen(), /2026-W11.*in progress/i)
  assert.match(app.screen(), /2026-W10/)
  await app.press("r")
  assert.deepEqual(app.commands, [])
  assert.deepEqual(readFileSync(file), saved)
  await app.press("?")
  assert.match(app.screen(), /How to read the week/)
  await app.press("escape")
  assert.doesNotMatch(app.screen(), /How to read the week/)
  for (const columns of [60, 80, 96, 112]) {
    const compact = start({ at, store, size: [columns, 24] })
    await compact.press("6")
    assert.match(compact.screen(), /6 Scorecard/)
    assert.match(compact.screen(), /First attempt/)
    assert.match(compact.screen(), /Q QUIT/)
    await compact.press("pagedown", "pagedown", "pagedown")
    assert.match(compact.screen(), /model-b/)
  }
})

test("Scorecard explains a fresh home without manufacturing rates or writing a database", async () => {
  const at = emptyWorld()
  const app = start({ at, size: [80, 24] })
  await app.press("6")
  assert.match(app.screen(), /No project activity/)
  assert.doesNotMatch(app.screen(), /NaN|Infinity|0%/)
  assert.deepEqual(app.commands, [])
})

test("Home reflects Blood PR review validity without home_build_reviews and Runs classifies snapshot-home outcomes", async () => {
  const at = filledWorld()
  const os = homeCommands(at)
  os("create", "demo")
  os("claim", "demo")
  const db = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  // Remove any legacy SQL view and seed an original build whose commit was rejected by a later pr-review.
  db.exec("DROP VIEW IF EXISTS home_build_reviews")
  db.prepare(`INSERT INTO home_tasks(id,target,title,criteria,workflow,input,state,attempts,run,pr,head)
    VALUES (1,'demo','Search box','Run tests','build-pr','{"project":"demo","task":"Search box"}','review',1,?,5,'abc')`).run(RUNS.completed)
  db.prepare(`INSERT INTO runs(id,workflow,version,input,status,title,output,started_at,ended_at)
    VALUES ('rev-reject','pr-review',1,'{"project":"demo","pr":5}','completed','Review demo#5','{"verdict":"request_changes","head":"abc"}','2026-03-06T10:00:00Z','2026-03-06T10:01:00Z')`).run()
  db.prepare(`INSERT INTO home_runs(run,target,actor,resource,parent) VALUES ('rev-reject','demo','me','pr-review:1',NULL)`).run()
  db.prepare(`INSERT INTO versions(workflow,number,source,description,program,sha256,toolchain,created_at)
    VALUES ('snapshot-home',1,'','Snapshot home',X'00','x','x','2026-03-06T09:00:00Z')`).run()
  db.prepare(`INSERT INTO runs(id,workflow,version,input,status,title,output,started_at,ended_at)
    VALUES ('snap-ok','snapshot-home',1,'{"project":"bettik-os"}','completed','Snapshot bettik-os','{"status":"published","changes":1,"head":"123","tree":"456"}','2026-03-06T11:00:00Z','2026-03-06T11:00:05Z')`).run()
  db.close()

  const app = start({ at, readOnly: true })
  await app.press("4")
  assert.match(app.screen(), /Run pr-review on demo#5 before merging/)
  await app.press("2")
  assert.match(app.screen(), /DONE\s+snapshot-home\s+bettik-os Snapshot bettik-os/)
  assert.doesNotMatch(app.screen(), /published:/)

  // Record a newer approving pr-review on commit abc; Home clears the review blocker.
  const db2 = new DatabaseSync(path.join(at.home, "bloodflow.sqlite"))
  db2.prepare(`INSERT INTO runs(id,workflow,version,input,status,title,output,started_at,ended_at)
    VALUES ('rev-approve','pr-review',1,'{"project":"demo","pr":5}','completed','Review demo#5','{"verdict":"approve","head":"abc"}','2026-03-06T10:05:00Z','2026-03-06T10:06:00Z')`).run()
  db2.prepare(`INSERT INTO home_runs(run,target,actor,resource,parent) VALUES ('rev-approve','demo','me','pr-review:2',NULL)`).run()
  db2.close()

  app.reload()
  await app.press("4")
  assert.doesNotMatch(app.screen(), /Run pr-review on demo#5 before merging/)
})
