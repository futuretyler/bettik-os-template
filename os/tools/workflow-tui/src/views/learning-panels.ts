import { text, truncate, type Frame, type Rect } from "tui"
import { formatAge } from "../domain/format.ts"
import { APPROVAL_BLOCKERS, LAYERS, SOURCES, type Evidence, type Fix, type Lesson, type learningBoard } from "../domain/learning.ts"
import { drawPanel, fill } from "../render/chrome.ts"
import { toneInk, type Inks, type Tone } from "../render/theme.ts"
import { drawText, wrapText, type StyledLine } from "../render/viewport.ts"

/** Human-readable names for scopes that have no checkout. */
export const scopeName = (target: string) => target === "*" ? "All projects" : target === "@home" ? "Personal home" : target

/** Use the same units on the list, its totals and the selected lesson. */
export const amount = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`

const fixTone: Record<Fix["state"], Tone> = {
  approved: "blue", proposed: "amber", reopened: "red", shipped: "teal", deferred: "muted", rejected: "muted", superseded: "faint",
}

const status = (fix: Fix) => fix.state.charAt(0).toUpperCase() + fix.state.slice(1)

/** The list calls out a repeat even if a new proposal is waiting for a decision. */
function lessonStatus(row: Lesson): readonly [string, Tone] {
  if (!row.incidents) return ["To check", "amber"]
  if (row.fixes.some(fix => fix.state === "reopened")) return ["Reopened", "red"]
  if (row.escaped) return ["After merge", "red"]
  const decision = row.fixes.find(fix => fix.state === "proposed" || fix.state === "approved")
  if (decision) return [status(decision), fixTone[decision.state]]
  if (row.recurring) return ["Recurring", "amber"]
  const fix = row.fixes.find(item => item.state !== "superseded")
  if (fix && !(fix.state === "shipped" && row.open)) return [status(fix), fixTone[fix.state]]
  return row.attention ? ["Review", "amber"] : row.open ? ["Open", "blue"] : ["Closed", "teal"]
}

type Write = (value: string, tone?: Tone | "bold") => void

function osCommandOf(bloodflow: string): string {
  return bloodflow.endsWith("/bloodflow") ? `${bloodflow.slice(0, -"/bloodflow".length)}/os` : "os/bin/os"
}

function describeFix(fix: Fix, osCommand: string, write: Write): void {
  const scope = fix.workflow ? `${fix.workflow} v${fix.version}${fix.active ? " (active)" : ""}` : scopeName(fix.target)
  write("")
  write(`${status(fix)} #${fix.id} · ${LAYERS[fix.layer]} · ${scope} · ${fix.date.slice(0, 10)}`, fixTone[fix.state])
  write(fix.change, "bold")
  if (fix.reopened) write(`Reopened by finding #${fix.reopened.id} · ${scopeName(fix.reopened.target)} · ${fix.reopened.at.slice(0, 10)}`, "red")
  if (fix.monitoring) {
    const { runs, incidents } = fix.monitoring
    const uses = runs === null ? "" : runs === 0 ? " · No later runs" : ` · ${amount(runs, "later run")}`
    write(`${amount(incidents, "repeat")} since release${uses}`, incidents ? "red" : "muted")
  }
  write(`Check · ${fix.check}`)
  if (fix.replay) {
    const { passed, total, awaiting, blocker } = fix.replay
    const next = blocker === "replay_required" && awaiting ? `${awaiting} awaiting judgment`
      : blocker ? APPROVAL_BLOCKERS[blocker] : "Review the differences"
    write(`Replay checks · ${passed}/${total} passed · ${next}`, blocker ? "amber" : "blue")
    if (blocker) write(`${osCommand} eval check ${fix.workflow} --version ${fix.version}`, "muted")
  }
  if (fix.proof) write(`Proof · ${fix.proof}`)
  if (fix.ref && !fix.workflow) write(`Reference · ${fix.ref}`, "blue")
  if (fix.reason) write(`Decision · ${fix.reason}`)
  if (fix.skipped.length) write("Why stronger controls fell short", "muted")
  for (const skipped of fix.skipped) write(skipped, "muted")
}

function describeEvidence(item: Evidence, write: Write): void {
  const identity = `Finding #${item.id}` + (item.correction ? ` · Correction #${item.correction}` : "")
  write(`${scopeName(item.target)} · ${SOURCES[item.source]} · ${item.at.slice(0, 10)}`, "blue")
  const prefix = `[${item.category}] `
  if (item.note) write(item.note.startsWith(prefix) ? item.note.slice(prefix.length) : item.note, "bold")
  write(`${identity}${item.closedBy ? ` · Closed by #${item.closedBy}` : ""}`, "muted")
  if (item.run) {
    const step = item.step ? ` · Step ${item.step}` : ""
    write(`[o] ${item.workflow ?? "Run"} ${item.run.slice(0, 8)}${step}`)
  }
  if (item.observedIn) {
    const same = item.observedIn === item.run
    const origin = same ? "Review" : `Observed in ${item.observedIn.slice(0, 8)}`
    const step = item.observedStep && (!same || item.step !== item.observedStep) ? ` · Step ${item.observedStep}` : ""
    write(`${origin}${step} · Item ${item.item}`, "muted")
  }
  if (!item.category) {
    write("")
    write(item.state === "pending"
      ? "Ask $home to check this finding against the original work. It counts only after confirmation."
      : "Ask $home to classify this correction. It has no category yet.", "amber")
  }
}

/** Show one observation at a time and the full history of proposed and verified changes. */
export function drawLesson(frame: Frame, rect: Rect, look: Inks, row: Lesson, index: number, scroll: number, bloodflow = ""): number {
  const osCommand = osCommandOf(bloodflow)
  const width = Math.max(1, rect.columns - 4)
  const lines: StyledLine[] = []
  const write: Write = (value, tone = "plain") => {
    for (const line of wrapText(value, width, look[tone])) lines.push(line)
  }
  if (row.incidents) {
    write(`${amount(row.evidence.length, "correction")} · ${amount(row.incidents, "incident")} · ${row.open} open`)
    if (row.projects.length > 1) write(`Projects · ${row.projects.map(scopeName).join(", ")}`, "muted")
    if (row.escaped) write("After merge · Check the release", "red")
    if (row.recurring) write("Recurring · Separate open incidents in the last 7 days", "amber")
    write("")
  }
  const item = row.evidence[index]
  if (item) {
    write(row.evidence.length > 1 ? `Evidence ${index + 1}/${row.evidence.length} · [ ] switch` : "Evidence", "muted")
    describeEvidence(item, write)
  }
  for (const fix of row.fixes) describeFix(fix, osCommand, write)
  if (!row.fixes.length && row.incidents) {
    write("")
    write("No prevention proposal yet.", "muted")
    write("Codebase → Static analysis → Verification → Bloodflow → Prose", "muted")
  }
  const content = { x: rect.x + 2, y: rect.y + 3, columns: width, rows: Math.max(0, rect.rows - 4) }
  const first = drawText(frame, content, lines, scroll)
  const note = lines.length > content.rows ? `${first + 1}–${first + content.rows}/${lines.length} · PgUp/Dn` : lessonStatus(row)[0]
  drawPanel(frame, rect, look, row.title, note)
  return first
}

/** Compare the selected scope’s proposals, releases and repeats by prevention layer. */
export function drawPrevention(frame: Frame, rect: Rect, board: ReturnType<typeof learningBoard>, look: Inks): void {
  drawPanel(frame, rect, look, "Prevention", "Proposed  Shipped Reopened")
  const x = rect.x + rect.columns - 2
  board.layers.forEach((layer, index) => {
    const y = rect.y + index + 3
    text(frame, rect.x + 2, y, layer.label, look.plain, rect)
    const count = (n: number, right: number, ink: number) => text(frame, right - String(n).length, y, String(n), n ? ink : look.faint, rect)
    count(layer.proposed, x - 18, look.blue)
    count(layer.shipped, x - 9, look.teal)
    count(layer.reopened, x, look.red)
  })
}

/** A selectable cause or finding, with scope and age on the next line. */
export function drawLessonRow(frame: Frame, rect: Rect, row: Lesson, current: boolean, now: number, look: Inks): void {
  const item = row.evidence[0]
  if (!item) return
  const [label, tone] = lessonStatus(row)
  const age = formatAge(Date.parse(item.at), now)
  const x = rect.x + 1
  if (current) fill(frame, rect, look.selected.plain)
  text(frame, x, rect.y, label.toUpperCase(), toneInk(look, tone, current), rect)
  text(frame, x + 13, rect.y, truncate(row.title, Math.max(1, rect.columns - 15)), toneInk(look, "plain", current), rect)
  const where = row.projects.length > 1 ? amount(row.projects.length, "project") : scopeName(item.target)
  const what = row.incidents ? amount(row.incidents, "incident") : `Finding #${item.id}`
  const layer = row.fixes[0]?.layer
  const summary = `${where} · ${what}`
  const sub = layer && summary.length + LAYERS[layer].length + age.length + 7 <= rect.columns ? `${summary} · ${LAYERS[layer]}` : summary
  text(frame, x, rect.y + 1, truncate(sub, Math.max(1, rect.columns - age.length - 4)), toneInk(look, "muted", current), rect)
  text(frame, rect.x + rect.columns - age.length - 1, rect.y + 1, age, toneInk(look, "faint", current), rect)
}

/** Explain an empty selection or a local failure without obscuring the other tabs. */
export function drawMessage(frame: Frame, rect: Rect, look: Inks, title: string, body: string): void {
  drawPanel(frame, rect, look, title)
  const content = { x: rect.x + 2, y: rect.y + 4, columns: Math.max(1, rect.columns - 4), rows: Math.max(0, rect.rows - 5) }
  drawText(frame, content, wrapText(body, content.columns, look.plain), 0)
}

/** Show the capture rules without inserting examples into a new home. */
export function drawEmpty(frame: Frame, body: Rect, look: Inks): void {
  drawPanel(frame, body, look, "No corrections yet", "All projects")
  const width = Math.max(1, body.columns - 4)
  const lines = [
    ...wrapText("Correct $home in your own words. It groups similar mistakes across your projects and tracks what changed.", width, look.plain),
    ...wrapText("The home checks review findings before they count.", width, look.muted),
  ]
  const x = body.x + 2
  drawText(frame, { x, y: body.y + 4, columns: width, rows: Math.max(0, body.rows - 5) }, lines, 0)
  const y = body.y + 5 + lines.length
  if (y + 1 >= body.y + body.rows - 1) return
  text(frame, x, y, truncate("Where can the mistake be stopped?", width), look.bold, body)
  const reasons: Readonly<Record<string, string>> = {
    codebase: "Make the mistake impossible by design.",
    "static-analysis": "Reject it during the build.",
    verification: "Catch it with a repeatable test.",
    bloodflow: "Require a check on every workflow run.",
    prose: "Write a rule when judgment is needed.",
  }
  Object.entries(LAYERS).forEach(([layer, label], i) => {
    const line = y + 2 + i
    if (line >= body.y + body.rows - 1) return
    text(frame, x, line, `0${i + 1}`, look.blue, body)
    text(frame, x + 4, line, label, look.plain, body)
    const why = reasons[layer]
    if (why && width > 34) text(frame, x + 23, line, truncate(why, width - 23), look.muted, body)
  })
}
