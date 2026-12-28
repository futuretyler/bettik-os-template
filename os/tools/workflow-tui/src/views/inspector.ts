import { text, truncate, type Frame, type Rect } from "tui"
import { formatDuration, formatTokens } from "../domain/format.ts"
import { badOutcome, needsPerson, STAGES, type PullGroup } from "../domain/queries.ts"
import type { WorkflowRun, WorkflowStep } from "../domain/types.ts"
import { drawBadge, drawBar, drawFrame, drawPanel, drawRule, drawRunRow, fill } from "../render/chrome.ts"
import { ink, PALETTE, toneInk, type Inks, type Tone } from "../render/theme.ts"
import { drawText, listOffset, wrapText, type HitMap, type ReportView, type StyledLine } from "../render/viewport.ts"

export type InspectorPage = "steps" | "output" | "report"

/** What the person chose in the inspector. The draw functions put the values back inside their limits. */
export interface InspectorState {
  page: InspectorPage
  scroll: number
  step: number
  stepOffset: number
  /** True while the arrow keys move in the inspector, not in the list. */
  focused: boolean
}

export type RunsHit =
  | { readonly kind: "run"; readonly id: string }
  | { readonly kind: "group"; readonly index: number }
  | { readonly kind: "step"; readonly index: number }

const STEP_MARKS: Readonly<Record<WorkflowStep["state"], readonly [string, Tone]>> = {
  done: ["●", "teal"],
  open: ["◐", "amber"],
  failed: ["✕", "red"],
}

/** Draws the chosen step in full: its facts, and what it asked for and got. */
function drawStepDetail(frame: Frame, rect: Rect, step: WorkflowStep, focused: boolean, look: Inks): void {
  drawRule(frame, rect.x, rect.y, rect.columns, focused ? look.plain : look.rule, "dashed", rect)
  const keys = !focused ? "" : step.isThread ? "Enter opens the thread · c copies" : step.session ? "c copies the session" : ""
  text(frame, rect.x, rect.y + 1, truncate(`${step.number}. ${step.name} (${step.kind})`, rect.columns - keys.length - 2), look.bold, rect)
  text(frame, rect.x + rect.columns - keys.length, rect.y + 1, keys, look.teal, rect)
  const { input, uncached, output } = step.tokens
  const facts = [
    formatDuration(step.durationSeconds),
    step.model,
    input > 0 ? `${formatTokens(input)} in (${formatTokens(uncached)} not cached), ${formatTokens(output)} out` : null,
    step.session,
  ]
  text(frame, rect.x, rect.y + 2, truncate(facts.filter(Boolean).join(" · "), rect.columns), look.muted, rect)
  const body = { ...rect, y: rect.y + 3, rows: rect.rows - 3 }
  drawText(frame, body, wrapText(step.detail || "No text.", rect.columns, step.state === "failed" ? look.red : look.plain), 0)
}

function drawSteps(frame: Frame, rect: Rect, run: WorkflowRun, state: InspectorState, hits: HitMap<RunsHit>, look: Inks): void {
  const { steps } = run
  const detailRows = rect.rows >= 12 ? Math.max(7, Math.floor(rect.rows / 3)) : 0
  const listRows = rect.rows - detailRows
  state.step = Math.max(0, Math.min(steps.length - 1, state.step))
  state.stepOffset = listOffset(state.step, state.stepOffset, steps.length, listRows)
  if (steps.length === 0) text(frame, rect.x, rect.y, "This run has no step yet.", look.muted, rect)

  const longest = Math.max(1, ...steps.map((step) => (step.kind === "ask" ? 0 : (step.durationSeconds ?? 0))))
  const barWidth = Math.max(0, Math.min(14, rect.columns - 62))
  steps.slice(state.stepOffset, state.stepOffset + listRows).forEach((step, row) => {
    const index = state.stepOffset + row
    const y = rect.y + row
    const chosen = index === state.step
    const selected = chosen && state.focused
    hits.add({ ...rect, y, rows: 1 }, { kind: "step", index })
    if (selected) fill(frame, { ...rect, y, rows: 1 }, look.selected.plain)
    const [mark, tone] = STEP_MARKS[step.state]
    text(frame, rect.x, y, mark, toneInk(look, tone, selected), rect)
    text(frame, rect.x + 2, y, truncate(step.name, 22), chosen && !selected ? look.blue : toneInk(look, "plain", selected), rect)
    text(frame, rect.x + 25, y, truncate(step.kind, 7), toneInk(look, "faint", selected), rect)
    text(frame, rect.x + 32, y, formatDuration(step.durationSeconds).padStart(7), toneInk(look, "muted", selected), rect)
    const barTone = step.waits ? "amber" : "blue"
    drawBar(frame, rect.x + 40, y, barWidth, Math.min(1, (step.durationSeconds ?? 0) / longest), toneInk(look, barTone, selected), selected ? look.selected.faint : look.line, rect)
    const x = rect.x + 41 + barWidth
    if (step.tokens.input > 0) text(frame, x, y, formatTokens(step.tokens.input).padStart(6), toneInk(look, "teal", selected), rect)
    const note = step.model ?? step.detail.split("\n")[0] ?? ""
    const room = rect.x + rect.columns - x - 8
    if (room > 3) text(frame, x + 8, y, truncate(note, room), toneInk(look, "faint", selected), rect)
  })

  const step = steps[state.step]
  if (step && detailRows > 0) drawStepDetail(frame, { ...rect, y: rect.y + listRows, rows: detailRows }, step, state.focused, look)
}

/** What the run says, from the most to the least useful: why it stopped, its message, its output and its agents. */
function outputLines(run: WorkflowRun, width: number, look: Inks): readonly StyledLine[] {
  const answers = run.steps.filter((step) => step.kind === "agent" && step.state !== "open")
  const parts: readonly (readonly [string, string | null])[] = [
    ["Detail", run.question ? null : run.detail],
    ["Question", run.question?.text ?? null],
    ["Message", run.message],
    ["Output", run.output],
    ...answers.map((step) => [`Answer of ${step.name}`, step.detail] as const),
  ]
  const lines = parts.flatMap(([title, body]) =>
    body ? [{ text: title, style: look.bold }, ...wrapText(body, width, look.plain), { text: "", style: look.plain }] : [],
  )
  return lines.length > 0 ? lines : [{ text: "This run has no text yet.", style: look.muted }]
}

export function drawInspector(frame: Frame, rect: Rect, run: WorkflowRun, state: InspectorState, report: ReportView, hits: HitMap<RunsHit>, look: Inks): void {
  const inner = rect.columns - 4
  drawFrame(frame, rect, state.focused ? look.plain : look.border)
  text(frame, rect.x + 2, rect.y + 1, truncate(run.title, inner), look.bold, rect)

  drawBadge(frame, rect.x + 2, rect.y + 2, run, look, false, rect)
  const { input, output } = run.tokens
  const right = [formatDuration(run.activeSeconds), input > 0 ? `${formatTokens(input)} in (${formatTokens(output)} out)` : ""].filter(Boolean).join(" · ")
  text(frame, rect.x + 9, rect.y + 2, truncate(`${run.workflow} v${run.version} · ${run.id}`, inner - right.length - 9), look.muted, rect)
  text(frame, rect.x + 2 + inner - right.length, rect.y + 2, right, look.blue, rect)

  const subject = run.pull ? `${run.pull.repository}#${run.pull.number}` : run.project
  const facts = truncate([subject, run.outcome, ...run.models].filter(Boolean).join(" · "), inner)
  const style = run.pull ? ink(frame, PALETTE.BLUE, PALETTE.SHEET, { underline: true, link: run.pull.url }) : look.blue
  text(frame, rect.x + 2, rect.y + 3, facts, style, rect)
  drawRule(frame, rect.x + 2, rect.y + 4, inner, look.rule, "dashed", rect)

  const pages: readonly (readonly [InspectorPage, string])[] = [
    ["steps", ` [s] Steps (${run.steps.length}) `],
    ["output", " [v] Output "],
    ["report", run.reportPath ? " [m] Report " : " [m] No report "],
  ]
  let x = rect.x + 2
  for (const [page, label] of pages) {
    text(frame, x, rect.y + 5, label, state.page === page ? look.inverted : look.faint, rect)
    x += label.length + 1
  }

  const content = { x: rect.x + 2, y: rect.y + 7, columns: inner, rows: rect.rows - 8 }
  if (content.rows < 1) return
  if (state.page === "steps") drawSteps(frame, content, run, state, hits, look)
  else if (state.page === "output") state.scroll = drawText(frame, content, outputLines(run, inner, look), state.scroll)
  else state.scroll = report.draw(frame, content, run.reportPath, state.scroll, look.muted)
}

/** The mark for the last run of a stage. A completed run with a bad outcome, such as a review that asks for changes, gets no `✓`. */
export function stageMark(run: WorkflowRun | null): readonly [string, Tone] {
  switch (run?.state) {
    case undefined:
      return ["·", "faint"]
    case "completed":
      return badOutcome(run) ? ["!", "red"] : ["✓", "teal"]
    case "running":
    case "watching":
      return needsPerson(run) ? ["?", "amber"] : ["●", "blue"]
    case "waiting":
    case "interrupted":
      return ["?", "amber"]
    default:
      return ["✕", "red"]
  }
}

export function drawPullInspector(frame: Frame, rect: Rect, group: PullGroup, nowMs: number, hits: HitMap<RunsHit>, look: Inks): void {
  const summary = `${group.runs.length} runs · ${formatTokens(group.inputTokens)} in · ${formatDuration(group.activeSeconds)}`
  drawPanel(frame, rect, look, `${group.key} ${group.title}`, summary)
  let x = rect.x + 2
  STAGES.forEach(({ label }, index) => {
    const [mark, tone] = stageMark(group.stages[index] ?? null)
    text(frame, x, rect.y + 3, `${mark} ${label}`, look[tone], rect)
    x += label.length + 4
  })
  group.runs.slice(0, Math.max(0, rect.rows - 6)).forEach((run, index) => {
    const y = rect.y + 5 + index
    hits.add({ ...rect, y, rows: 1 }, { kind: "run", id: run.id })
    drawRunRow(frame, rect, y, run, nowMs, look, false)
  })
}
