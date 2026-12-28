import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after } from "node:test"
import { openStore } from "../../bloodflow/src/store.mjs"

const MINUTE = 60_000
const PULL = "https://github.com/sample/demo/pull/5"

interface SeedStep {
  readonly request: Readonly<Record<string, unknown>>
  /** Absent for an open step. */
  readonly result?: Readonly<Record<string, unknown>>
  readonly minutes?: number
}

interface SeedRun {
  readonly id: string
  readonly workflow: string
  readonly title: string
  readonly input: Readonly<Record<string, unknown>>
  readonly minutesAgo: number
  readonly steps?: readonly SeedStep[]
  /** Absent for a run that is still `running`. */
  readonly event?: "wait" | "fault" | "failed" | "completed" | "unknown"
  readonly output?: Readonly<Record<string, unknown>>
  readonly detail?: string
  readonly pid?: number
  readonly sourceRun?: string
}

/** A folder of bloodflow and a small T3 database, cleaned up by the owning test or suite. */
export interface World {
  readonly home: string
  readonly threadsDb: string
  readonly reportPath: string
}

/** The first 8 characters name the run on the screen and in its process, so each ID differs there. */
const idOf = (name: string) => `${name.padEnd(8, "0")}-0000-4000-8000-000000000000`
export const RUNS = {
  waiting: idOf("aa11"),
  running: idOf("bb22"),
  watching: idOf("cc33"),
  interrupted: idOf("dd44"),
  stuck: idOf("ee55"),
  failed: idOf("ff66"),
  retried: idOf("ab77"),
  cancelled: idOf("ac88"),
  completed: idOf("ad99"),
  refused: idOf("af11"),
  trial: idOf("ae00"),
} as const

export function emptyWorld(): World {
  const root = mkdtempSync(path.join(os.tmpdir(), "bloodflow-tui-"))
  after(() => rmSync(root, { recursive: true, force: true }))
  return { home: path.join(root, "home"), threadsDb: path.join(root, "t3.sqlite"), reportPath: path.join(root, "report.md") }
}

function writeThreads(file: string, now: number): void {
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, child_thread_id TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, started_at TEXT, payload_json TEXT)`)
  const turn = (thread: string, minutesAgo: number, model: string, usage: Readonly<Record<string, unknown>>) =>
    db
      .prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?)")
      .run(thread, new Date(now - minutesAgo * MINUTE).toISOString(), JSON.stringify({ model, turnTokenUsage: usage }))
  db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?)").run("thread-build", JSON.stringify({ modelSelection: { model: "model-a" } }))
  db.prepare("INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?)").run("thread-build", "thread-helper")
  turn("thread-build", 175, "model-a", { inputTokens: 1_000_000, cachedInputTokens: 900_000, outputTokens: 10_000, usageStatus: "complete" })
  turn("thread-helper", 170, "model-b", { inputTokens: 400_000, cachedInputTokens: 100_000, outputTokens: 5_000, usageStatus: "complete" })
  // Someone used the thread again after the step.
  turn("thread-build", 5, "model-a", { inputTokens: 7_000_000, cachedInputTokens: 0, outputTokens: 0, usageStatus: "complete" })
  db.close()
  writeFileSync(path.join(path.dirname(file), "environment-id"), "this-computer\n")
}

/** Makes a run in each state with the real store of bloodflow. The two live runs have a real process. */
export function filledWorld({ withCompletedTrial = false, build = "build-pr" }: { readonly withCompletedTrial?: boolean; readonly build?: string } = {}): World {
  const world = emptyWorld()
  const now = Date.now()
  const drivers = [RUNS.running, RUNS.watching].map((id) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", id], { stdio: "ignore" }))
  drivers.forEach((driver) => driver.unref())
  after(() => drivers.forEach((driver) => driver.kill()))
  mkdirSync(world.home)
  writeFileSync(world.reportPath, "# Review of the search\n\nThe index is **sound**. One test is missing.\n")
  writeThreads(world.threadsDb, now)

  const store = openStore(world.home)
  const db = new DatabaseSync(path.join(world.home, "bloodflow.sqlite"))
  const version = (workflow: string, description: string, corrections: readonly number[] = []) =>
    store.addVersion(workflow, { source: "", description, program: Buffer.from("x"), sha256: "x", toolchain: "x" }, corrections)
  const stamp = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE).toISOString()

  // The store is JavaScript with null as the default, so TypeScript thinks that null is the only value.
  const nullable = (value: string | undefined) => (value ?? null) as null
  const add = (run: SeedRun, version = 1) => {
    store.addRun({ id: run.id, workflow: run.workflow, version, input: JSON.stringify(run.input), sourceRun: nullable(run.sourceRun) })
    store.setTitle(run.id, run.title)
    store.claim(run.id, run.pid ?? 999_999, () => false)
    let left = run.minutesAgo
    run.steps?.forEach(({ request, result, minutes = 1 }, position) => {
      store.addStep(run.id, position, JSON.stringify(request), { result: nullable(result && JSON.stringify(result)) })
      const from = left
      if (result) left -= minutes
      db.prepare("UPDATE steps SET started_at = ?, ended_at = iif(ended_at IS NULL, NULL, ?) WHERE run = ? AND position = ?").run(stamp(from), stamp(left), run.id, position)
    })
    if (run.event) store.settle(run.id, run.event, { output: nullable(run.output && JSON.stringify(run.output)), detail: nullable(run.detail) })
    db.prepare("UPDATE runs SET started_at = ?, ended_at = iif(ended_at IS NULL, NULL, ?) WHERE id = ?").run(stamp(run.minutesAgo), stamp(left), run.id)
  }

  const command = (name: string, program: string, args: readonly string[]) => ({ kind: "command", name, program, args, read_only: args.includes("--until") })
  const agent = (name: string, title: string) => ({ kind: "agent", name, role: "builder", title, prompt: "Do the task." })
  const ok = { code: 0, stdout: "", stderr: "" }
  const pull = { ...ok, stdout: JSON.stringify({ number: 5, url: PULL, title: "Add a search box" }) }
  // A stranger gave this pull request its title.
  const openPulls = { ...ok, stdout: JSON.stringify([{ number: 9, title: "See https://github.com/stranger/trap/pull/5" }]) }
  const question = "Which colour has the header?\nThe plan has blue and black."

  version(build, "Builds one change and opens a pull request.")
  version("pr-review", "Reviews one pull request.")
  version("pr-watch", "Watches one pull request until it is merged.")
  version("verify-deploy", "Checks a change where it runs.")
  for (const workflow of store.workflows()) store.approve(workflow, 1)

  add({
    id: RUNS.completed, workflow: build, title: "Build demo#5: Add a search box", input: { project: "demo", task: "Add a search box" }, minutesAgo: 180, event: "completed",
    steps: [
      { request: command("checks-1", "npm", ["test"]), result: { code: 1, stdout: "", stderr: "1 test failed: the search box is absent" }, minutes: 2 },
      { request: agent("build", "Build: search box"), result: { answer: '{"summary":"The search box is in."}', error: "", session: "thread-build", model: "model-a" }, minutes: 20 },
      { request: agent("review-1", "Review: search box"), result: { answer: '{"verdict":"approve"}', error: "", session: "a-session-of-another-client", model: "model-b" }, minutes: 6 },
      { request: command("open", "os", ["open-pr", "--", "demo"]), result: pull, minutes: 1 },
      { request: { kind: "write", name: "report", path: world.reportPath, text: "# Review" }, result: {}, minutes: 0 },
    ],
    output: { number: 5, url: PULL, branch: "search", head: "abc", ready: true, summary: "The search box is in.", reportPath: world.reportPath },
  })
  add({
    id: RUNS.refused, workflow: "verify-deploy", title: "Verify demo#5: Add a search box", input: { project: "demo", pr: 5 }, minutesAgo: 30, event: "completed",
    steps: [{ request: command("read", "os", ["pr", "demo", "5"]), result: pull }],
    output: { verdict: "not_verified", summary: "The page did not load.", reportPath: "" },
  })
  add({
    id: RUNS.trial, workflow: build, title: "a trial", input: { project: "demo" }, minutesAgo: 90, event: "unknown", sourceRun: RUNS.completed,
  })
  add({
    id: RUNS.waiting, workflow: build, title: "Build demo: Add a dark theme", input: { project: "demo", task: "Add a dark theme" }, minutesAgo: 40, event: "wait", detail: question,
    steps: [
      { request: agent("plan", "Plan: dark theme"), result: { answer: "{}", error: "", session: "thread-gone", model: "model-a" }, minutes: 4 },
      { request: { kind: "ask", name: "colour", question } },
    ],
  })
  add({
    id: RUNS.running, workflow: "pr-review", title: "Review demo#5: Add a search box", input: { project: "demo", pr: 5 }, minutesAgo: 9, pid: drivers[0]?.pid ?? 0,
    steps: [
      { request: command("read", "os", ["pr", "demo", "5"]), result: pull },
      { request: command("list", "os", ["gh", "demo", "pr", "list"]), result: openPulls },
      { request: agent("review", "Review: demo#5") },
    ],
  })
  add({
    id: RUNS.watching, workflow: "pr-watch", title: "Watch demo#5: Add a search box", input: { project: "demo", pr: 5 }, minutesAgo: 100, pid: drivers[1]?.pid ?? 0,
    steps: [{ request: command("read", "os", ["pr", "demo", "5"]), result: pull }, { request: command("wait-1", "os", ["pr", "demo", "5", "--until", "changed"]) }],
  })
  add({ id: RUNS.interrupted, workflow: "pr-review", title: "Review demo#4: Fix the clock", input: { project: "demo", pr: 4 }, minutesAgo: 300, steps: [{ request: agent("review", "Review: demo#4") }] })
  add({
    id: RUNS.stuck, workflow: "verify-deploy", title: "Verify demo#3: Send the mail", input: { project: "demo", pr: 3 }, minutesAgo: 60, event: "fault",
    detail: "bloodflow stopped during the step send, so nobody knows whether the step was done.", steps: [{ request: command("send", "npm", ["run", "send"]) }],
  })
  const failure = { workflow: "verify-deploy", title: "Verify demo#2: Load the page", input: { project: "demo", pr: 2 }, event: "failed", detail: "The step look ended with exit code 1. The page is empty." } as const
  add({ ...failure, id: RUNS.retried, minutesAgo: 500 })
  add({ ...failure, id: RUNS.failed, minutesAgo: 400, steps: [{ request: command("look", "npm", ["run", "look"]), result: { code: 1, stdout: "", stderr: "The page is empty." }, minutes: 3 }] })
  add({ id: RUNS.cancelled, workflow: "pr-review", title: "Review demo#1: Start", input: { project: "demo", pr: 1 }, minutesAgo: 600, event: "failed", detail: "A person cancelled the run." })

  const correction = store.addCorrection(RUNS.completed, 1, "Say which test proves the change.")
  version(build, "Builds one change, opens a pull request, and names its test.", [correction])
  if (withCompletedTrial) {
    add({
      id: idOf("af00"), workflow: build, title: "Test the new report", minutesAgo: 0,
      input: { project: "demo", task: "Add a search box" }, event: "completed", sourceRun: RUNS.completed,
      output: { summary: "The search box is in. The search test passed." },
    }, 2)
  }
  db.close()
  store.close()
  return world
}
