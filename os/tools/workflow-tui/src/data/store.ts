import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { CANCELLED, isDriver } from "../../../bloodflow/src/engine.mjs"
import { scorecards } from "../../../home/scorecard.mjs"
import {
  addTokens,
  EMPTY_TOKENS,
  err,
  ok,
  type DashboardSnapshot,
  type PendingVersion,
  type PullRequest,
  type Result,
  type RunState,
  type WorkflowRun,
  type WorkflowStep,
} from "../domain/types.ts"
import { asNumber, asRecord, asText, errorText, parseJson } from "./record.ts"
import { homeBoard } from "./home.ts"
import { learningHistory, learningText } from "./learning.ts"
import { readTurns, usageOfStep } from "./usage.ts"

export interface StoreOptions {
  /** The folder of bloodflow, with `bloodflow.sqlite`. */
  readonly home: string
  /** The database of T3 Code, which holds the tokens of each thread. */
  readonly threadsDb: string
  readonly projectsPath?: string
  readonly now?: () => number
}

export interface WorkflowStore {
  readonly loadSnapshot: () => Result<DashboardSnapshot, string>
  readonly readReport: (reportPath: string) => Result<string, string>
}

type Row = Readonly<Record<string, unknown>>

const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/
const LONG = 4000

/** The last part of a long text. The end of an output says what failed. */
const tail = (text: string): string => (text.length > LONG ? `[…] ${text.slice(-LONG)}` : text).trim()

const pretty = (json: unknown): string => (typeof json === "string" ? json : JSON.stringify(json, null, 2))

function describeStep(request: Row, result: Row | null): string {
  switch (request.kind) {
    case "command": {
      const args = Array.isArray(request.args) ? request.args.map(String) : []
      const said = result ? [`Exit code ${String(result.code)}`, tail(asText(result.stderr)), tail(asText(result.stdout))] : []
      return [`$ ${[asText(request.program), ...args].join(" ")}`, ...said].filter(Boolean).join("\n")
    }
    case "agent": {
      const answer = asText(result?.answer)
      return result ? asText(result.error) || tail(pretty(parseJson(answer) ?? answer)) : asText(request.title)
    }
    case "write":
      return asText(request.path)
    case "message":
      return [result?.sent === false ? `Not sent. ${asText(result.detail)}` : "", asText(request.text)].filter(Boolean).join("\n")
    case "ask":
      return [asText(request.question), result ? `Answer: ${asText(result.answer)}` : ""].filter(Boolean).join("\n\n")
    case "sleep":
      return `${asNumber(request.seconds)} seconds`
    default:
      return ""
  }
}

/** True for a step in which the run only waits: for a person, for a time, or for GitHub. */
function onlyWaits(request: Row): boolean {
  const polls = request.program === "os" && Array.isArray(request.args) && request.args.includes("--until")
  return request.kind === "ask" || request.kind === "sleep" || polls
}

function stepOf(row: Row): WorkflowStep {
  const request = asRecord(parseJson(row.request))
  const result = row.result === null ? null : asRecord(parseJson(row.result))
  const startedMs = Date.parse(asText(row.started_at))
  const endedMs = row.ended_at === null ? null : Date.parse(asText(row.ended_at))
  const failed = asText(result?.error) !== "" || (request.kind === "command" && result !== null && result.code !== 0)
  const name = asText(request.name)
  return {
    number: asNumber(row.position) + 1,
    name,
    group: name.replace(/-\d+(?=$|-fallback$)/, "-N"),
    kind: asText(request.kind),
    state: result === null ? "open" : failed ? "failed" : "done",
    waits: onlyWaits(request),
    startedMs,
    endedMs,
    durationSeconds: endedMs === null ? null : Math.max(0, (endedMs - startedMs) / 1000),
    detail: describeStep(request, result),
    session: asText(result?.session) || null,
    isThread: false,
    model: asText(result?.model) || null,
    tokens: EMPTY_TOKENS,
    tokensByModel: new Map(),
  }
}

/**
 * The pull request that a run is about: from its output, or from the `os` command that read or opened it. No other text
 * counts, because a stranger can write the address of another pull request in a title.
 */
function pullOf(output: Row, wanted: number, rows: readonly Row[]): PullRequest | null {
  const results = rows
    .filter((row) => {
      const { program, args } = asRecord(parseJson(row.request))
      return program === "os" && Array.isArray(args) && args[0] === (wanted > 0 ? "pr" : "open-pr")
    })
    .map((row) => asRecord(parseJson(asRecord(parseJson(row.result)).stdout)))
  for (const source of [output, ...results]) {
    const [url, repository = "", number] = PULL_URL.exec(asText(source.url)) ?? []
    if (url) return { url, repository, number: Number(number) }
  }
  return null
}

function stateOf(row: Row, open: WorkflowStep | undefined): RunState {
  const status = asText(row.status)
  if (status === "running") {
    const driver = { id: asText(row.id), pid: typeof row.pid === "number" ? row.pid : null }
    return !isDriver(driver) ? "interrupted" : open?.waits ? "watching" : "running"
  }
  if (status === "failed") return row.detail === CANCELLED ? "cancelled" : "failed"
  return status === "waiting" || status === "stuck" ? status : "completed"
}

function runOf(row: Row, stepRows: readonly Row[]): WorkflowRun {
  const steps = stepRows.map(stepOf)
  const requests = stepRows.map((step) => asRecord(parseJson(step.request)))
  const input = asRecord(parseJson(row.input))
  const output = asText(row.output)
  const result = asRecord(parseJson(output))
  const last = steps.at(-1)
  const open = last?.state === "open" ? last : undefined
  const state = stateOf(row, open)
  const startedMs = Date.parse(asText(row.started_at))
  const endedMs = row.ended_at === null ? null : Date.parse(asText(row.ended_at))
  const seconds = endedMs === null ? null : Math.max(0, (endedMs - startedMs) / 1000)
  const asked = steps.filter((step) => step.kind === "ask").reduce((sum, step) => sum + (step.durationSeconds ?? 0), 0)
  const reports = requests.filter(({ kind, path: file }) => kind === "write" && asText(file).endsWith(".md")).map(({ path: file }) => asText(file))
  const report = asText(result.reportPath) || reports.at(-1)
  const pull = pullOf(result, asNumber(input.pr), stepRows)
  return {
    id: asText(row.id),
    workflow: asText(row.workflow),
    version: asNumber(row.version),
    title: asText(row.title) || asText(row.workflow),
    state,
    detail: asText(row.detail) || null,
    input: asText(row.input),
    startedMs,
    updatedMs: endedMs ?? Math.max(startedMs, last?.endedMs ?? last?.startedMs ?? 0),
    endedMs,
    activeSeconds: seconds === null ? null : Math.max(0, seconds - asked),
    project: asText(input.project) || null,
    pullNumber: asNumber(input.pr) || pull?.number || null,
    pull,
    outcome: asText(result.verdict) || asText(result.state) || asText(result.status) || (result.ready === true ? "ready" : null),
    output: output ? pretty(parseJson(output)) : null,
    message: asText(requests.findLast(({ kind }) => kind === "message")?.text) || null,
    reportPath: report ? path.resolve(os.homedir(), report) : null,
    question: state === "waiting" && open ? { step: open.number, text: asText(requests.at(-1)?.question) } : null,
    tokens: EMPTY_TOKENS,
    models: [],
    steps,
  }
}

const PENDING_VERSIONS = `
  SELECT workflow, number, description, substr(source, 1, 1024) AS header, created_at,
    (SELECT version FROM approved_versions WHERE workflow = v.workflow ORDER BY id DESC LIMIT 1) AS active,
    (SELECT count(*) FROM runs WHERE workflow = v.workflow AND version = v.number AND source_run IS NOT NULL) AS trials,
    (SELECT json_group_array(text) FROM corrections JOIN runs ON runs.id = run
      WHERE runs.workflow = v.workflow AND corrections.version = v.number) AS corrections
  FROM versions v
  WHERE number = (SELECT max(number) FROM versions WHERE workflow = v.workflow)
    AND NOT EXISTS (SELECT 1 FROM approved_versions WHERE workflow = v.workflow AND version = v.number)
  ORDER BY created_at`

function versionDescription(row: Row): string {
  const description = asText(row.description)
  if (!/^files [a-f0-9]{12}$/.test(description)) return description
  const summary: string[] = []
  for (const line of asText(row.header).split(/\r?\n/)) {
    if (!line.startsWith("///")) break
    summary.push(line.slice(3).trim())
  }
  return summary.join(" ")
}

function versionOf(row: Row): PendingVersion {
  const corrections = parseJson(row.corrections)
  return {
    workflow: asText(row.workflow),
    number: asNumber(row.number),
    activeNumber: row.active === null ? null : asNumber(row.active),
    description: versionDescription(row),
    createdMs: Date.parse(asText(row.created_at)),
    corrections: Array.isArray(corrections) ? corrections.map(learningText) : [],
    trials: asNumber(row.trials),
  }
}

/** Reads the runs of bloodflow. It opens each database read-only and writes nothing. */
export function createStore({ home, threadsDb, projectsPath, now = Date.now }: StoreOptions): WorkflowStore {
  const file = path.join(home, "bloodflow.sqlite")
  // A run that ended does not change, so its steps are read one time.
  const ended = new Map<string, WorkflowRun>()

  function readRuns(db: DatabaseSync): readonly WorkflowRun[] {
    // A run with a `source_run` is a trial of a new version.
    const rows = db.prepare("SELECT * FROM runs WHERE source_run IS NULL ORDER BY started_at DESC, rowid DESC").all().map(asRecord)
    const fresh = rows.map((row) => asText(row.id)).filter((id) => !ended.has(id))
    const steps = db
      .prepare("SELECT * FROM steps WHERE run IN (SELECT value FROM json_each(?)) ORDER BY position")
      .all(JSON.stringify(fresh))
      .map(asRecord)
    const byRun = Map.groupBy(steps, (step) => asText(step.run))
    return rows.map((row) => {
      const id = asText(row.id)
      const run = ended.get(id) ?? runOf(row, byRun.get(id) ?? [])
      if (run.endedMs !== null) ended.set(id, run)
      return run
    })
  }

  /** Adds the tokens and the models. T3 Code can count a turn after the end of the run, so this is read each time. */
  function withUsage(runs: readonly WorkflowRun[]): readonly WorkflowRun[] {
    const sessions = new Set(runs.flatMap((run) => run.steps.flatMap((step) => step.session ?? [])))
    const turns = readTurns(threadsDb, [...sessions])
    return runs.map((run) => {
      const steps = run.steps.map((step) => {
        const known = step.session === null ? undefined : turns.get(step.session)
        if (!known) return step
        const tokensByModel = usageOfStep(known, step.startedMs, step.endedMs)
        return { ...step, isThread: true, tokensByModel, tokens: [...tokensByModel.values()].reduce(addTokens, EMPTY_TOKENS) }
      })
      return {
        ...run,
        steps,
        tokens: steps.map((step) => step.tokens).reduce(addTokens, EMPTY_TOKENS),
        models: [...new Set(steps.flatMap((step) => step.model ?? []))],
      }
    })
  }

  function readScores(db: DatabaseSync | null, at: number): DashboardSnapshot["scorecard"] {
    try {
      return ok(scorecards(db, at))
    } catch {
      return err("Check the dates and results in the personal workflow database.")
    }
  }

  function loadSnapshot(): Result<DashboardSnapshot, string> {
    const started = performance.now()
    const loadedAtMs = now()
    let db: DatabaseSync | null = null
    try {
      if (!fs.existsSync(file)) {
        return ok({ home: homeBoard(null, projectsPath), learning: learningHistory(null), scorecard: readScores(null, loadedAtMs),
          runs: [], pendingVersions: [], loadedAtMs, loadDurationMs: Math.round(performance.now() - started) })
      }
      db = new DatabaseSync(file, { readOnly: true, timeout: 2000 })
      db.exec("BEGIN")
      const format = asNumber(asRecord(db.prepare("PRAGMA user_version").get()).user_version)
      if (format !== 1 && format !== 2) return err(`${file} has format ${format}, and this dashboard reads formats 1 and 2.`)
      const runs = readRuns(db)
      const home = homeBoard(db, projectsPath)
      const versions = format === 1 ? "WITH approved_versions AS (SELECT * FROM approvals) " + PENDING_VERSIONS : PENDING_VERSIONS
      const pendingVersions = db.prepare(versions).all().map(asRecord).map(versionOf)
      return ok({ home, learning: learningHistory(db), scorecard: readScores(db, loadedAtMs),
        runs: withUsage(runs), pendingVersions, loadedAtMs, loadDurationMs: Math.round(performance.now() - started) })
    } catch (cause) {
      return err(`Couldn't read ${file}. ${errorText(cause)}`)
    } finally {
      db?.close()
    }
  }

  function readReport(reportPath: string): Result<string, string> {
    try {
      return ok(fs.readFileSync(reportPath, "utf8"))
    } catch (cause) {
      return err(`Couldn't read the report. ${errorText(cause)}`)
    }
  }

  return { loadSnapshot, readReport }
}
