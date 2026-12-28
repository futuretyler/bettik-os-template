import { acceptedResult } from "../../../home/outcomes.mjs"
import type { DashboardSnapshot, PendingVersion, RunState, WorkflowRun } from "./types.ts"

/** A filter of the Runs tab: `all`, `active`, `failed` or the name of a workflow. */
export type RunFilter = string

const DAY_MS = 86_400_000
/** A failure is worth a look for two days. After that the run is only in the Runs tab. */
const RECENT_FAILURE_MS = 2 * DAY_MS

/** The first words of a message with which `pr-watch` calls a person. The run goes on, so its state does not show it. */
export const CALLS = ["NEEDS YOU", "READY TO MERGE"] as const

/** True while a person must do something: answer, resume, or act on the last message of a live run. */
export function needsPerson(run: WorkflowRun): boolean {
  const calls = isLive(run) && CALLS.some((words) => run.message?.startsWith(words))
  return run.state === "waiting" || run.state === "stuck" || run.state === "interrupted" || calls
}

export function isLive(run: WorkflowRun): boolean {
  return run.endedMs === null
}

/** The short name of what a run is about, such as `demo#5`. */
export function subjectOf(run: WorkflowRun): string | null {
  const name = run.project ?? run.pull?.repository.split("/")[1] ?? null
  return run.pullNumber ? `${name ?? ""}#${run.pullNumber}` : name
}

/** The title after the subject, for a row that shows the subject by itself. A title is like `Build demo#5: Add a search`. */
export function shortTitle(run: WorkflowRun): string {
  const start = `${subjectOf(run)}: `
  const at = run.title.indexOf(start)
  return at < 0 ? run.title : run.title.slice(at + start.length)
}

/** The outcome of a completed run that did not reach its goal, such as `request_changes`, or null. */
export function badOutcome(run: WorkflowRun): string | null {
  if (run.state !== "completed" || run.outcome === null) return null
  return acceptedResult(run.workflow, "completed", {
    status: run.outcome,
    verdict: run.outcome,
    state: run.outcome,
  }) ? null : run.outcome
}

function matchesFilter(run: WorkflowRun, filter: RunFilter): boolean {
  if (filter === "all") return true
  if (filter === "active") return isLive(run)
  if (filter === "failed") return run.state === "failed"
  return run.workflow === filter
}

/** The filters in their order: workflows with a live run first, then the last used. */
export function runFilters(runs: readonly WorkflowRun[]): readonly RunFilter[] {
  const rank = (list: readonly WorkflowRun[]) => (list.some(isLive) ? Infinity : Math.max(...list.map((run) => run.startedMs)))
  const workflows = [...Map.groupBy(runs, (run) => run.workflow)]
    .sort(([a, runsA], [b, runsB]) => (rank(runsA) === rank(runsB) ? a.localeCompare(b) : rank(runsB) - rank(runsA)))
    .map(([workflow]) => workflow)
  return ["all", "active", "failed", ...workflows]
}

export function filterRuns(runs: readonly WorkflowRun[], filter: RunFilter, search: string): readonly WorkflowRun[] {
  const wanted = search.trimStart().toLowerCase()
  return runs.filter((run) => {
    const texts = [run.id, run.workflow, run.title, subjectOf(run), run.pull?.repository, run.state, run.outcome, run.detail]
    return matchesFilter(run, filter) && `${texts.join(" ")} `.toLowerCase().includes(wanted)
  })
}

// A watcher waits for days, so the watchers alone can fill the list.
function attention(run: WorkflowRun): number {
  return needsPerson(run) ? 3 : run.state === "running" ? 2 : isLive(run) ? 1 : 0
}

/** The runs for the Overview: those that need a person, then the running ones, then the watchers, then the ended ones. */
export function recentRuns(runs: readonly WorkflowRun[], limit: number): readonly WorkflowRun[] {
  return runs.toSorted((a, b) => attention(b) - attention(a) || b.updatedMs - a.updatedMs).slice(0, limit)
}

export type NeedsYouItem =
  | { readonly kind: "run"; readonly run: WorkflowRun }
  | { readonly kind: "version"; readonly version: PendingVersion }

/** What waits for a person: questions and calls, stopped runs, new failures, and then new versions. */
export function needsYou(snapshot: DashboardSnapshot): readonly NeedsYouItem[] {
  const { runs, loadedAtMs } = snapshot
  const order: Partial<Record<RunState, number>> = { waiting: 0, stuck: 1, interrupted: 1, failed: 2 }
  // A later run with the same input is another try, so nobody has to look at the first failure.
  const triedAgain = (run: WorkflowRun) =>
    runs.some((other) => other.workflow === run.workflow && other.input === run.input && other.startedMs > run.startedMs)
  const listed = runs
    .filter((run) => needsPerson(run) || (run.state === "failed" && loadedAtMs - run.updatedMs < RECENT_FAILURE_MS && !triedAgain(run)))
    .sort((a, b) => (order[a.state] ?? 0) - (order[b.state] ?? 0) || b.updatedMs - a.updatedMs)
  return [
    ...listed.map((run) => ({ kind: "run" as const, run })),
    ...snapshot.pendingVersions.map((version) => ({ kind: "version" as const, version })),
  ]
}

/** The workflows that follow each other on one pull request. */
export const STAGES = [
  { label: "build", workflow: "build-pr" },
  { label: "review", workflow: "pr-review" },
  { label: "watch", workflow: "pr-watch" },
  { label: "verify", workflow: "verify-deploy" },
] as const

/** The runs on one pull request, newest first. */
export interface PullGroup {
  readonly key: string
  readonly title: string
  readonly runs: readonly WorkflowRun[]
  /** The last run of each stage. */
  readonly stages: readonly (WorkflowRun | null)[]
  readonly inputTokens: number
  readonly activeSeconds: number
}

export function groupByPull(runs: readonly WorkflowRun[], search: string): readonly PullGroup[] {
  const wanted = search.trim().toLowerCase()
  const withPull = runs.filter((run) => run.pull !== null).sort((a, b) => b.startedMs - a.startedMs)
  return [...Map.groupBy(withPull, (run) => run.pull?.url ?? "")]
    .map(([url, group]) => {
      const first = group[0]
      return {
        key: (first && subjectOf(first)) ?? url,
        title: first ? shortTitle(first) : url,
        runs: group,
        stages: STAGES.map(({ workflow }) => group.find((run) => run.workflow === workflow) ?? null),
        inputTokens: group.reduce((sum, run) => sum + run.tokens.input, 0),
        activeSeconds: group.reduce((sum, run) => sum + (run.activeSeconds ?? 0), 0),
      }
    })
    .filter((group) => `${group.key} ${group.runs.map((run) => run.title).join(" ")}`.toLowerCase().includes(wanted))
}
