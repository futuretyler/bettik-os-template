import { matchesShortcut, truncate } from "tui"
import { activity, interventionDetail, modelDetail, perTask, ratio, type scorecards, workflowDetail } from "../../../home/scorecard.mjs"
import { drawPanel } from "../render/chrome.ts"
import type { Inks } from "../render/theme.ts"
import { drawText, wrapText, type StyledLine } from "../render/viewport.ts"
import { stepOfKey, type DashboardTab } from "./tab.ts"

type Report = ReturnType<ReturnType<typeof scorecards>["report"]>
type Week = Report["current"]

function linesFor({ current, previous }: Report, width: number, look: Inks, help: boolean): StyledLine[] {
  const lines: StyledLine[] = []
  const note = (value: string, style = look.muted) => lines.push(...wrapText(value, width, style))
  const valueWidth = width >= 70 ? 19 : 15
  const mainWidth = Math.min(width, 87)
  const labelWidth = Math.max(12, mainWidth - 2 * valueWidth)
  const row = (name: string, value: string, prior: string, style: number, extra = "") => {
    const label = truncate(name, labelWidth - 1)
    const cells = value.padStart(valueWidth) + prior.padStart(valueWidth)
    if (width < 45) {
      note(name, style)
      note(cells.trimStart(), look.plain)
      return
    }
    const detail = width > mainWidth + 8 && extra ? "    " + truncate(extra, width - mainWidth - 4) : ""
    lines.push({ text: label.padEnd(labelWidth) + cells + detail, style })
  }
  const { week } = current
  const heading = (title: string, detail = "") => row(title, week, previous.week, look.blue, detail)
  const metric = (label: string, render: (item: Week) => string, style = look.plain, detail = "") =>
    row(label, render(current), render(previous), style, detail)

  if (help) {
    note("How to read the week", look.bold)
    note("Weeks start Monday at local midnight. The first column is the selected week. The second is the week before.")
    note("Review catches and escapes count confirmed incidents by category and source run. Unclassified findings and dismissed comments stay out.")
    note("First attempt counts the first concluded attempt on each queued workflow task that advanced to review. Failed attempts stay in the denominator.")
    note("Repeat incidents are confirmed mistakes that returned after a fix in the same scope. Repeat runs count affected runs among all runs covered by workflow fixes.")
    note("Interventions count answered workflow questions and confirmed chat or human review corrections across every attempt of a task finished with proof that week.")
    note("Advanced means the result could move a task to review. A requested change or an unverified deployment can be a useful outcome even though it did not advance.")
    note("Each role and model gets one observation per run it participated in. Several models may share a run. These rates do not rank models.")
    note("Snapshots, replay trials, cancellations and unfinished runs are excluded. A dash means no sample. Later confirmations can change a past week.")
    return lines
  }

  if (!activity(current)) note("No project activity this week. Use [ for an earlier week or ] for a later one.", look.muted)
  if (!activity(current) && !activity(previous)) {
    note("")
    note("The first project run, confirmed mistake or finished workflow task will appear here.", look.plain)
    note("Snapshots and replays stay outside the scorecard. Press ? for definitions.")
    return lines
  }

  heading("OUTCOMES", "SELECTED WEEK")
  metric("Project runs", item => String(item.runs))
  metric("Finished tasks", item => String(item.interventions.completed))
  metric("First attempt", item => ratio(item.firstAttempt.passed, item.firstAttempt.total), look.bold, "Advanced on first try")
  metric("Review catches", item => String(item.beforeMerge))
  metric("After merge", item => String(item.afterMerge), current.afterMerge ? look.amber : look.plain)
  metric("Repeat incidents", item => ratio(item.repeats.repeated, item.repeats.incidents),
    current.repeats.repeated ? look.amber : look.plain, "After any matching fix")
  metric("Repeat runs", item => ratio(item.recurrence.incidents, item.recurrence.eligible),
    current.recurrence.incidents ? look.amber : look.plain, "Runs with a repeat")
  metric("Reopened fixes", item => String(item.reopened))
  metric("Interventions / task", item => perTask(item.interventions), look.plain, interventionDetail(current.interventions))
  if (current.other || previous.other) metric("Other incidents", item => String(item.other))
  const compare = <T extends { readonly advanced: number; readonly runs: number }>(
    title: string, rows: readonly T[], prior: readonly T[], name: (item: T) => string, detail: (item: T) => string,
  ) => {
    const left = new Map(rows.map(item => [name(item), item]))
    const right = new Map(prior.map(item => [name(item), item]))
    if (!left.size && !right.size) return
    note("")
    heading(title, "SELECTED WEEK")
    const rate = (item?: T) => item ? ratio(item.advanced, item.runs) : "—"
    for (const key of new Set([...left.keys(), ...right.keys()])) {
      const item = left.get(key)
      row(key, rate(item), rate(right.get(key)), item ? look.plain : look.muted, item ? detail(item) : "")
    }
  }
  compare("WORKFLOWS · ADVANCED", current.workflows, previous.workflows,
    item => `${item.workflow} v${item.version}`, workflowDetail)
  compare("MODELS · ADVANCED", current.models, previous.models,
    item => `${item.role} · ${item.model}`, modelDetail)
  note("")
  note("— no sample   ·   Models can share a run. Press ? for definitions.", look.faint)
  return lines
}

/** Compare local calendar weeks without running jobs, calling agents or writing to the store. */
export function createScorecardTab(): DashboardTab {
  let offset = -1
  let scope: string | null = null
  let scroll = 0
  let help = false
  let cached: Report | null = null
  function reset() {
    cached = null
    scroll = 0
  }
  return {
    id: "scorecard",
    label: () => ({ text: "Scorecard" }),
    hint: columns => [
      "[ ] week · p project · ↑↓ scroll · ? definitions · r refresh · q quit",
      "[ ] week · p project · ↑↓ · ? help · q quit",
      "[ ] week · p project · ? · q quit",
      "[ ] · p · ? · q quit",
    ].find(line => line.length <= columns) ?? "q quit",
    onReload: () => { cached = null },
    render(frame, body, { snapshot, look }) {
      const data = snapshot.scorecard
      if (!data.ok) {
        drawPanel(frame, body, look, "Can't read the scorecard")
        drawText(frame, { x: body.x + 2, y: body.y + 3, columns: body.columns - 4, rows: body.rows - 4 },
          wrapText(data.error, body.columns - 4, look.amber), 0)
        return
      }
      if (scope && !data.value.projects.includes(scope)) scope = null
      cached ??= data.value.report(offset, scope)
      const { current, previous } = cached
      const dates = `${current.week}${current.partial ? " in progress" : ""} vs ${previous.week}`
      const title = `Weekly scorecard · ${scope ?? "All projects"}`
      const width = Math.max(1, body.columns - 4)
      const stacked = title.length + dates.length + 2 >= width
      drawPanel(frame, body, look, title, stacked ? "" : dates, true)
      const lines = linesFor(cached, width, look, help)
      if (stacked) lines.unshift({ text: dates, style: look.blue })
      scroll = drawText(frame, { x: body.x + 2, y: body.y + 3, columns: width, rows: Math.max(0, body.rows - 4) }, lines, scroll)
    },
    handleKey(key, _frame, { snapshot }) {
      const delta = stepOfKey(key)
      if (delta) scroll += delta
      else if (key.name === "pagedown" || key.name === "pageup") scroll += key.name === "pagedown" ? 8 : -8
      else if (key.text === "[" || key.text === "]") {
        offset = Math.min(0, offset + (key.text === "[" ? -1 : 1))
        reset()
      } else if (matchesShortcut(key, "p") && snapshot.scorecard.ok) {
        const projects = snapshot.scorecard.value.projects
        scope = projects[scope ? projects.indexOf(scope) + 1 : 0] ?? null
        reset()
      } else if (key.text === "?" || (help && key.name === "escape")) {
        help = !help
        scroll = 0
      } else return false
      return true
    },
    handleMouse(mouse) {
      if (mouse.action !== "scroll-up" && mouse.action !== "scroll-down") return false
      scroll += mouse.action === "scroll-up" ? -3 : 3
      return true
    },
  }
}
