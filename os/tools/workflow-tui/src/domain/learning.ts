import { findingNeedsTriage, lessonPriority, proposalNeedsAttention } from "../../../decision/index.mjs"
import { summarizeLearning } from "../../../home/ledger.mjs"

/** The discovery stage is separate from the prevention layer. */
export const SOURCES = {
  chat: "Chat",
  "agent-review": "Agent review",
  "human-review": "Human review",
  "after-merge": "After merge",
  workflow: "Workflow",
} as const

/** In order from the strongest control to the last resort. */
export const LAYERS = {
  codebase: "Codebase",
  "static-analysis": "Static analysis",
  verification: "Verification",
  bloodflow: "Bloodflow",
  prose: "Prose",
} as const

/** Current state of a prevention proposal. */
export const FIX_STATES = ["proposed", "approved", "shipped", "reopened", "deferred", "rejected", "superseded"] as const

export const APPROVAL_BLOCKERS = {
  classify: "Classify the corrections",
  superseded: "Version superseded",
  missing_proposal: "Missing proposal",
  replay_required: "More evidence needed",
} as const

/** A finding can be linked to a different run from the one that observed it. */
export interface Evidence {
  readonly id: number
  readonly at: string
  readonly target: string
  readonly source: keyof typeof SOURCES
  readonly state: "pending" | "recorded"
  readonly category: string | null
  readonly note: string
  readonly run: string | null
  readonly step: number | null
  readonly workflow: string | null
  readonly observedIn: string | null
  readonly observedStep: number | null
  readonly item: number | null
  readonly correction: number | null
  readonly closedBy: number | null
}

/** A proposed change, the evidence for its release and observations since release. */
export interface Fix {
  readonly id: number
  readonly category: string
  readonly target: string
  readonly layer: keyof typeof LAYERS
  readonly state: (typeof FIX_STATES)[number]
  readonly change: string
  readonly check: string
  readonly skipped: readonly string[]
  readonly reason: string
  readonly proof: string
  readonly ref: string
  readonly date: string
  readonly workflow: string | null
  readonly version: number | null
  readonly active: boolean
  readonly reopened: Evidence | null
  readonly replay: {
    readonly passed: number
    readonly total: number
    readonly awaiting: number
    readonly blocker: keyof typeof APPROVAL_BLOCKERS | null
  } | null
  readonly monitoring: { readonly runs: number | null; readonly incidents: number } | null
}

/** Read-only history from the same transaction as the run list. */
export interface LearningHistory {
  readonly legacy: number
  readonly entries: readonly Evidence[]
  readonly proposals: readonly Fix[]
}

/** A confirmed cause, or one observation awaiting review or classification. */
export interface Lesson {
  readonly key: string
  readonly title: string
  readonly evidence: readonly Evidence[]
  readonly projects: readonly string[]
  readonly fixes: readonly Fix[]
  readonly incidents: number
  readonly open: number
  readonly recurring: boolean
  readonly escaped: boolean
  readonly attention: boolean
}

/** Repository aliases belong to the same personal project. */
const projectOf = (target: string) => target.split(":", 1)[0] ?? target

function counts(fixes: readonly Fix[]) {
  return {
    proposed: fixes.filter(fix => fix.state === "proposed").length,
    shipped: fixes.filter(fix => fix.state === "shipped").length,
    reopened: fixes.filter(fix => fix.state === "reopened").length,
  }
}

/** Count one incident per real run or independent finding. Keep project aliases together. */
export function learningBoard(history: LearningHistory, scope: string | null, nowMs: number) {
  const projects = [...new Set(history.entries.map(item => projectOf(item.target)))].sort()
  const entries = scope === null ? history.entries : history.entries.filter(item => projectOf(item.target) === scope)
  const { classes, workflows } = summarizeLearning(entries, nowMs)
  const sources = new Map<string, Evidence[]>()
  const changes = new Map<string, Fix[]>()
  const pending: Lesson[] = []
  const incidents = new Set<string | number>()
  let corrections = 0
  for (const item of entries) {
    if (item.state === "recorded") {
      corrections++
      incidents.add(item.run ?? item.id)
    }
    if (findingNeedsTriage(item.state, item.category !== null)) {
      pending.push({
        key: `finding-${item.id}`, title: item.state === "pending" ? SOURCES[item.source] : "Unclassified",
        evidence: [item], projects: [projectOf(item.target)], fixes: [], incidents: 0, open: 0, recurring: false, escaped: false, attention: true,
      })
      continue
    }
    if (item.category === null) continue
    const group = sources.get(item.category) ?? []
    group.push(item)
    sources.set(item.category, group)
  }
  for (const fix of history.proposals) {
    const group = sources.get(fix.category)
    if (!group || (scope && fix.target !== "*" && projectOf(fix.target) !== scope)) continue
    if (scope && fix.workflow && !group.some(item => item.workflow === fix.workflow)) continue
    const fixes = changes.get(fix.category) ?? []
    fixes.push(fix)
    changes.set(fix.category, fixes)
  }
  const lessons: Lesson[] = []
  for (const group of classes) {
    const evidence = sources.get(group.category)
    if (!evidence) continue
    evidence.sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)
    const fixes = changes.get(group.category) ?? []
    const attention = group.recurring || group.escaped || fixes.some(fix => proposalNeedsAttention(fix.state)) ||
      evidence.some(item => item.closedBy === null && workflows.some(row => row.workflow === item.workflow))
    lessons.push({
      key: `class-${group.category}`, title: group.category, evidence, fixes, incidents: group.incidents,
      projects: [...new Set(evidence.map(item => projectOf(item.target)))].sort(),
      open: group.open, recurring: group.recurring, escaped: group.escaped, attention,
    })
  }
  const fixes = [...changes.values()].flat()
  const rows = [...lessons, ...pending.reverse()]
  const priority = (row: Lesson) => lessonPriority({
    hasReopened: row.fixes.some(fix => fix.state === "reopened"),
    escaped: row.escaped,
    attention: row.attention,
    openCount: row.open,
  })
  rows.sort((a, b) => priority(a) - priority(b))
  const layers = Object.entries(LAYERS).map(([key, label]) => ({ label, ...counts(fixes.filter(fix => fix.layer === key)) }))
  return { projects, rows, corrections, incidents: incidents.size, pending: pending.length, layers, ...counts(fixes) }
}
