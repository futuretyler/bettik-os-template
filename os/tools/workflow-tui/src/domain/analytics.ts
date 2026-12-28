import { isLive } from "./queries.ts"
import { addTokens, EMPTY_TOKENS, type DashboardSnapshot, type TimeWindow, type TokenUsage, type WorkflowRun } from "./types.ts"

/** One number on the strip of the Overview, compared with the period of the same length before the window. */
export interface Kpi {
  readonly label: string
  /** Null when the window has no data for it. */
  readonly value: number | null
  readonly format: "percent" | "tokens" | "minutes"
  /** What the value stands on, such as `9/40`. */
  readonly evidence: string
  /** Points for a rate, percent for a median. Null with nothing to compare. */
  readonly delta: number | null
  readonly deltaUnit: "%" | " pts"
  readonly upIsGood: boolean
  /** True when one of the two periods has fewer than 10 items, so the change can be noise. */
  readonly smallSample: boolean
}

export interface ChartBucket {
  readonly label: string
  readonly runs: number
  readonly tokens: TokenUsage
}

export interface WorkflowRow {
  readonly workflow: string
  readonly runs: number
  readonly active: number
  /** The failed part of the ended runs, in percent. */
  readonly failedRate: number | null
  /** The part of all input tokens, or of all runs when there are no tokens, from 0 to 1. */
  readonly share: number
  readonly p50Minutes: number | null
}

export interface ModelRow {
  readonly model: string
  readonly tokens: TokenUsage
  /** In percent. Null when no input of the model has a cache split. */
  readonly cacheHitRate: number | null
  /** The input against the input of the largest model, from 0 to 1. */
  readonly share: number
}

export interface StepTimeRow {
  readonly group: string
  readonly kind: string
  readonly waits: boolean
  readonly totalSeconds: number
  readonly p50Seconds: number
  readonly share: number
}

export interface ReasonRow {
  readonly reason: string
  readonly runs: number
  readonly inputTokens: number
}

export interface OverviewAnalytics {
  readonly window: TimeWindow
  /** The runs that started in the window. */
  readonly startedCount: number
  readonly activeCount: number
  readonly tokens: TokenUsage
  readonly kpis: readonly Kpi[]
  readonly buckets: readonly ChartBucket[]
  readonly workflows: readonly WorkflowRow[]
  readonly models: readonly ModelRow[]
  readonly failures: readonly ReasonRow[]
  /** Where the time of the `build-pr` runs went, longest first. */
  readonly buildSteps: readonly StepTimeRow[]
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const BUCKETS = 36

function median(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.round((sorted.length - 1) / 2)] ?? null
}

/** The cached input in percent of the input that has a cache split. */
export function cacheHitPercent({ cached, uncached }: TokenUsage): number | null {
  return cached + uncached > 0 ? (cached / (cached + uncached)) * 100 : null
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
const tokensOf = (runs: readonly WorkflowRun[]) => runs.map((run) => run.tokens).reduce(addTokens, EMPTY_TOKENS)

function rate(label: string, upIsGood: boolean, now: readonly boolean[], before: readonly boolean[]): Kpi {
  const percent = (list: readonly boolean[]) => (list.length > 0 ? (list.filter(Boolean).length / list.length) * 100 : null)
  const [value, was] = [percent(now), percent(before)]
  return {
    label,
    value,
    format: "percent",
    evidence: `${now.filter(Boolean).length}/${now.length}`,
    delta: value !== null && was !== null ? value - was : null,
    deltaUnit: " pts",
    upIsGood,
    smallSample: Math.min(now.length, before.length) < 10,
  }
}

function middle(label: string, format: "tokens" | "minutes", unit: string, now: readonly number[], before: readonly number[]): Kpi {
  const [value, was] = [median(now), median(before)]
  return {
    label,
    value,
    format,
    evidence: `${now.length} ${unit}${now.length === 1 ? "" : "s"}`,
    delta: value !== null && was ? ((value - was) / was) * 100 : null,
    deltaUnit: "%",
    upIsGood: false,
    smallSample: Math.min(now.length, before.length) < 10,
  }
}

function buildKpis(all: readonly WorkflowRun[], now: readonly WorkflowRun[], before: readonly WorkflowRun[]): readonly Kpi[] {
  // A run that a person cancelled says nothing about the workflow.
  const ended = (runs: readonly WorkflowRun[]) => runs.filter((run) => run.state === "completed" || run.state === "failed")
  const builds = (runs: readonly WorkflowRun[]) => ended(runs).filter((run) => run.workflow === "build-pr")
  const failed = (runs: readonly WorkflowRun[]) => ended(runs).map((run) => run.state === "failed")
  const ready = (runs: readonly WorkflowRun[]) => builds(runs).map((run) => run.outcome === "ready")
  const minutes = (runs: readonly WorkflowRun[]) => builds(runs).map((run) => (run.activeSeconds ?? 0) / 60)
  // The tokens of a pull request are those of all its runs, also the later ones.
  const perPull = (runs: readonly WorkflowRun[]) => {
    const built = new Set(builds(runs).flatMap((run) => run.pull?.url ?? []))
    return [...built].map((url) => tokensOf(all.filter((run) => run.pull?.url === url)).input).filter((input) => input > 0)
  }
  return [
    rate("BUILDS READY", true, ready(now), ready(before)),
    rate("FAILED", false, failed(now), failed(before)),
    middle("TOKENS/PR", "tokens", "PR", perPull(now), perPull(before)),
    middle("BUILD MIN", "minutes", "build", minutes(now), minutes(before)),
  ]
}

/** The first sentence of a reason, so the failures of one kind are one row. */
function reasonOf(run: WorkflowRun): string {
  const step = run.detail?.match(/^The step (\S+) ended/)?.[1]
  return step ? `step ${step}` : (run.detail?.match(/^[^\n]*?[.:](?=\s|$)/)?.[0] ?? run.detail ?? "no reason")
}

function stepTimes(runs: readonly WorkflowRun[]): readonly StepTimeRow[] {
  const steps = runs.flatMap((run) => run.steps).filter((step) => step.durationSeconds !== null)
  const total = Math.max(1, sum(steps.map((step) => step.durationSeconds ?? 0)))
  return [...Map.groupBy(steps, (step) => step.group)]
    .map(([group, members]) => {
      const seconds = members.map((step) => step.durationSeconds ?? 0)
      const { kind = "", waits = false } = members[0] ?? {}
      return { group, kind, waits, totalSeconds: sum(seconds), p50Seconds: median(seconds) ?? 0, share: sum(seconds) / total }
    })
    .sort((a, b) => b.totalSeconds - a.totalSeconds)
}

function rankWorkflows(runs: readonly WorkflowRun[], input: number): readonly WorkflowRow[] {
  return [...Map.groupBy(runs, (run) => run.workflow)]
    .map(([workflow, group]) => {
      const ended = group.filter((run) => run.state === "completed" || run.state === "failed")
      return {
        workflow,
        runs: group.length,
        active: group.filter(isLive).length,
        failedRate: ended.length > 0 ? (ended.filter((run) => run.state === "failed").length / ended.length) * 100 : null,
        share: input > 0 ? tokensOf(group).input / input : group.length / runs.length,
        p50Minutes: median(ended.map((run) => (run.activeSeconds ?? 0) / 60)),
      }
    })
    .sort((a, b) => b.share - a.share || b.runs - a.runs)
}

function rankModels(runs: readonly WorkflowRun[]): readonly ModelRow[] {
  const byModel = new Map<string, TokenUsage>()
  for (const [model, tokens] of runs.flatMap((run) => run.steps).flatMap((step) => [...step.tokensByModel])) {
    byModel.set(model, addTokens(byModel.get(model) ?? EMPTY_TOKENS, tokens))
  }
  const most = Math.max(1, ...[...byModel.values()].map((tokens) => tokens.input))
  return [...byModel]
    .map(([model, tokens]) => ({ model, tokens, cacheHitRate: cacheHitPercent(tokens), share: tokens.input / most }))
    .sort((a, b) => b.tokens.input - a.tokens.input)
}

function fillBuckets(runs: readonly WorkflowRun[], fromMs: number, toMs: number, window: TimeWindow): readonly ChartBucket[] {
  const width = (toMs - fromMs) / BUCKETS
  const place = (run: WorkflowRun) => Math.max(0, Math.min(BUCKETS - 1, Math.floor((run.startedMs - fromMs) / width)))
  const byBucket = Map.groupBy(runs, place)
  return Array.from({ length: BUCKETS }, (_, index) => {
    const at = new Date(fromMs + index * width)
    const two = (value: number) => String(value).padStart(2, "0")
    const label = window === "24h" ? `${two(at.getHours())}:${two(at.getMinutes())}` : `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}h`
    const group = byBucket.get(index) ?? []
    return { label, runs: group.length, tokens: tokensOf(group) }
  })
}

/** Computes each number of the Overview. A live run counts also when it started before the window. */
export function computeAnalytics({ runs: all, loadedAtMs: nowMs }: DashboardSnapshot, window: TimeWindow): OverviewAnalytics {
  const span = window === "24h" ? DAY_MS : 7 * DAY_MS
  const fromMs = window === "all" ? Math.min(nowMs - span, ...all.map((run) => run.startedMs)) : nowMs - span
  const started = all.filter((run) => run.startedMs >= fromMs)
  const runs = all.filter((run) => run.startedMs >= fromMs || isLive(run))
  // "all" has no period before it.
  const before = window === "all" ? [] : all.filter((run) => run.startedMs >= fromMs - span && run.startedMs < fromMs)
  const tokens = tokensOf(runs)
  const failures = [...Map.groupBy(started.filter((run) => run.state === "failed"), reasonOf)]
    .map(([reason, group]) => ({ reason, runs: group.length, inputTokens: tokensOf(group).input }))
    .sort((a, b) => b.runs - a.runs || b.inputTokens - a.inputTokens)
  return {
    window,
    startedCount: started.length,
    activeCount: runs.filter((run) => run.state === "running" || run.state === "watching").length,
    tokens,
    kpis: buildKpis(all, started, before),
    buckets: fillBuckets(runs, fromMs, nowMs, window),
    workflows: rankWorkflows(runs, tokens.input),
    models: rankModels(runs),
    failures,
    buildSteps: stepTimes(started.filter((run) => run.workflow === "build-pr")),
  }
}
