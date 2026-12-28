import type { DatabaseSync } from "node:sqlite"
import { readLearning } from "../../../home/dashboard.mjs"
import { safeNote } from "../../../home/safe-note.mjs"
import { APPROVAL_BLOCKERS, FIX_STATES, LAYERS, SOURCES, type Evidence, type Fix, type LearningHistory } from "../domain/learning.ts"
import { err, ok, type Result } from "../domain/types.ts"
import { asRecord, asText, parseJson } from "./record.ts"

const hidden = "[Private text hidden]"

/** Old corrections can predate the home privacy checks. Never echo terminal controls. */
export function learningText(value: unknown): string {
  const line = asText(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim()
  return safeNote(line) === null ? hidden : line
}

const identifier = (value: unknown) => typeof value === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && safeNote(value) ? value : null
const workflowName = (value: unknown) => typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value) ? value : null
const number = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null
const count = (value: unknown) => value === 0 ? 0 : number(value)
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : ""
const runId = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value) && safeNote(value) ? value : null
const target = (value: unknown) => value === "@home" || value === "*" ? value :
  typeof value === "string" && /^[a-z0-9]+(-[a-z0-9]+)*(:[a-z0-9]+(-[a-z0-9]+)*)?$/.test(value) ? value : null

function knownKey<T extends string>(key: unknown, labels: Readonly<Record<T, string>>): key is T {
  return typeof key === "string" && Object.hasOwn(labels, key)
}

function observation(value: unknown): Evidence | null {
  const row = asRecord(value)
  const { source, state } = row
  const id = number(row.id), at = date(row.at), name = target(row.target), category = identifier(row.category)
  if (!id || !at || !name || name === "*" || !knownKey(source, SOURCES)) return null
  if (state !== "recorded" && state !== "pending") return null
  if ((row.category !== null && !category) || (state === "pending" && category)) return null
  const run = runId(row.run)
  if (row.run !== null && !run) return null
  return {
    id, at, target: name, source, state, category, run, step: number(row.step), workflow: workflowName(row.workflow),
    note: state === "pending" ? "" : learningText(row.note) || hidden,
    observedIn: runId(row.observedIn), observedStep: number(row.observedStep), item: number(row.item),
    correction: number(row.correction), closedBy: number(row.closedBy),
  }
}

function prevention(value: unknown, findings: ReadonlyMap<number, Evidence>): Fix | null {
  const row = asRecord(value)
  const id = number(row.id), category = identifier(row.category), name = target(row.target)
  const state = FIX_STATES.find(item => item === row.state)
  const layer = row.layer, workflow = workflowName(row.workflow), version = number(row.version)
  const when = date(row.shippedAt ?? row.decisionAt ?? row.proposedAt)
  if (!id || !name || !state || !category || !when || !knownKey(layer, LAYERS)) return null
  if (layer === "bloodflow" ? !workflow || !version : row.workflow !== null || row.version !== null) return null
  const reopened = findings.get(number(row.reopenedBy) ?? 0) ?? null
  if (state === "reopened" && (!reopened || reopened.category !== category)) return null
  if (state === "shipped" || state === "reopened") {
    if (!date(row.shippedAt) || !asText(row.ref).trim() || !asText(row.proof).trim()) return null
  }
  const skipped = asRecord(row.skipped)
  const monitor = asRecord(row.monitoring)
  const runs = count(monitor.runs), incidents = count(monitor.incidents)
  const { trials, awaiting, approval } = asRecord(row.replay)
  const { eligible, reason } = asRecord(approval)
  const allowed = eligible === true && (reason === "eligible" || reason === "no_cases" || reason === "rollback")
  const blocker = eligible === false && knownKey(reason, APPROVAL_BLOCKERS) ? reason : null
  if (Array.isArray(trials) && !allowed && !blocker) return null
  const saved: unknown = workflow ? parseJson(row.proof) : null
  if (workflow && row.shippedAt && (!Array.isArray(saved) || !saved.length || !saved.every(id => runId(id)))) return null
  return {
    id, category, target: name, state, layer, date: when, workflow, version, reopened, active: row.active === true,
    change: learningText(row.change), check: learningText(row.check), reason: learningText(row.reason), ref: learningText(row.ref),
    proof: Array.isArray(saved) ? `${saved.length} saved replay${saved.length === 1 ? "" : "s"}` : learningText(row.proof),
    skipped: Object.entries(LAYERS).flatMap(([key, label]) => skipped[key] ? [`${label} · ${learningText(skipped[key])}`] : []),
    replay: Array.isArray(trials) ? { passed: trials.filter(item => asRecord(item).passed === true).length,
      total: trials.length, awaiting: count(awaiting) ?? 0, blocker } : null,
    monitoring: incidents === null ? null : { runs, incidents },
  }
}

/** Keep an unreadable ledger local to Learning. Other tabs can still show the runs. */
export function learningHistory(db: DatabaseSync | null): Result<LearningHistory, string> {
  if (!db) return ok({ entries: [], proposals: [], legacy: 0 })
  const invalid = err("Invalid learning records. Check the home database before you try again.")
  try {
    const data = asRecord(readLearning(db))
    const legacy = count(data.legacy)
    if (legacy === null || !Array.isArray(data.entries) || !Array.isArray(data.proposals)) return invalid
    const entries: Evidence[] = [], proposals: Fix[] = []
    for (const raw of data.entries) {
      const item = observation(raw)
      if (!item) return invalid
      entries.push(item)
    }
    const findings = new Map(entries.map(item => [item.id, item]))
    for (const raw of data.proposals) {
      const fix = prevention(raw, findings)
      if (!fix) return invalid
      proposals.push(fix)
    }
    return ok({ entries, proposals, legacy })
  } catch (cause) {
    if (cause instanceof SyntaxError) return invalid
    if (cause instanceof Error && asText(asRecord(cause).code).startsWith("ERR_SQLITE")) {
      return err("Couldn't read the learning tables. Press r to try again or ask $home to check the local history.")
    }
    return err("Couldn't assemble the learning report. Press r to try again.")
  }
}
