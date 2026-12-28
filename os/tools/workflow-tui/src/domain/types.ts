import type { LearningHistory } from "./learning.ts"
import type { scorecards } from "../../../home/scorecard.mjs"

/** An expected failure is a value, so each caller handles it. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E }

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value }
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error }
}

export const TIME_WINDOWS = ["24h", "7d", "all"] as const
export type TimeWindow = (typeof TIME_WINDOWS)[number]

export const TAB_IDS = ["overview", "runs", "needs-you", "home", "learning", "scorecard"] as const
export type TabId = (typeof TAB_IDS)[number]

/**
 * What a run does now. The states of bloodflow, and three that the dashboard adds: `watching` is a running run whose
 * open step only waits, `interrupted` is a running run with no live process, and `cancelled` is a failed run that a
 * person ended.
 */
export type RunState =
  | "running"
  | "watching"
  | "waiting"
  | "interrupted"
  | "stuck"
  | "failed"
  | "cancelled"
  | "completed"

export interface TokenUsage {
  /** All input tokens. T3 Code has no cache split for some of them, so this can be more than `cached` and `uncached` together. */
  readonly input: number
  readonly cached: number
  readonly uncached: number
  readonly output: number
  readonly turns: number
  /** Turns with no complete token count. With one or more of them, the other fields are lower bounds. */
  readonly incompleteTurns: number
}

export const EMPTY_TOKENS: TokenUsage = { input: 0, cached: 0, uncached: 0, output: 0, turns: 0, incompleteTurns: 0 }

export function addTokens(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    cached: a.cached + b.cached,
    uncached: a.uncached + b.uncached,
    output: a.output + b.output,
    turns: a.turns + b.turns,
    incompleteTurns: a.incompleteTurns + b.incompleteTurns,
  }
}

export interface WorkflowStep {
  /** The number that the commands of bloodflow use. The first step is 1. */
  readonly number: number
  readonly name: string
  /** The name without its count, such as `repair-N` for `repair-2`. */
  readonly group: string
  readonly kind: string
  readonly state: "done" | "failed" | "open"
  /** True when the run only waits in this step. */
  readonly waits: boolean
  readonly startedMs: number
  readonly endedMs: number | null
  readonly durationSeconds: number | null
  /** What the step asked for and what came back, for a person. Long texts are cut. */
  readonly detail: string
  /** The session of an agent. With the T3 Code client it is the ID of a thread. */
  readonly session: string | null
  /** True when T3 Code has a thread with this ID. */
  readonly isThread: boolean
  readonly model: string | null
  readonly tokens: TokenUsage
  readonly tokensByModel: ReadonlyMap<string, TokenUsage>
}

export interface PullRequest {
  readonly url: string
  readonly repository: string
  readonly number: number
}

export interface WorkflowRun {
  readonly id: string
  readonly workflow: string
  readonly version: number
  readonly title: string
  readonly state: RunState
  readonly detail: string | null
  /** The input as bloodflow keeps it. Two runs with the same input are two tries of the same job. */
  readonly input: string
  readonly startedMs: number
  readonly updatedMs: number
  readonly endedMs: number | null
  /** The time from start to end, without the time in which the run waited for an answer. Null for a live run. */
  readonly activeSeconds: number | null
  readonly project: string | null
  /** The number of the input, or of the pull request that the run opened. */
  readonly pullNumber: number | null
  /** Null until the run read or opened the pull request. */
  readonly pull: PullRequest | null
  /** The one word of the output that says how it went, such as `approve`. */
  readonly outcome: string | null
  readonly output: string | null
  /** The last message to the caller. */
  readonly message: string | null
  readonly reportPath: string | null
  readonly question: { readonly step: number; readonly text: string } | null
  readonly tokens: TokenUsage
  readonly models: readonly string[]
  readonly steps: readonly WorkflowStep[]
}

/** The newest version of a workflow, when nobody approved it yet. New runs use the active version until then. */
export interface PendingVersion {
  readonly workflow: string
  readonly number: number
  readonly activeNumber: number | null
  readonly description: string
  readonly createdMs: number
  /** The corrections that this version is for. */
  readonly corrections: readonly string[]
  readonly trials: number
}

/** An actionable message, a task link or a project record from the personal home. */
export type HomeItem = {
  readonly title: string
  readonly detail: string
  readonly urgent: boolean
} & (
  | { readonly kind: "message"; readonly runId: string; readonly step: number; readonly retry: boolean }
  | { readonly kind: "task"; readonly runId: string | null }
  | { readonly kind: "project" | "decision" | "idea" }
)

/** Project and task state from the same snapshot as the workflow runs. */
export interface HomeBoard {
  readonly items: readonly HomeItem[]
  readonly note: string
}

export interface DashboardSnapshot {
  readonly home: HomeBoard
  readonly learning: Result<LearningHistory, string>
  readonly scorecard: Result<ReturnType<typeof scorecards>, string>
  readonly loadedAtMs: number
  readonly loadDurationMs: number
  readonly runs: readonly WorkflowRun[]
  readonly pendingVersions: readonly PendingVersion[]
}
