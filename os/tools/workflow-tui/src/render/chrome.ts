import { setCell, text, truncate, type Frame, type Rect } from "tui"
import { formatAge, formatTokens } from "../domain/format.ts"
import { badOutcome, shortTitle, subjectOf } from "../domain/queries.ts"
import type { WorkflowRun } from "../domain/types.ts"
import { BADGES, CALIBRATION_BAR, ink, toneInk, type Inks } from "./theme.ts"

const RULES = { dots: "⣿", dashed: "┄", solid: "─" } as const

function put(frame: Frame, x: number, y: number, glyph: string, style: number): void {
  if (x < 0 || y < 0 || x >= frame.rect.columns || y >= frame.rect.rows) return
  setCell(frame.cells, x, y, glyph.codePointAt(0) ?? 0x20, style)
}

/** Covers `rect` with one style, so the colour of the terminal does not show. */
export function fill(frame: Frame, rect: Rect, style: number): void {
  const blank = " ".repeat(Math.max(0, rect.columns))
  for (let y = rect.y; y < rect.y + rect.rows; y++) text(frame, rect.x, y, blank, style, rect)
}

export function drawCalibrationBar(frame: Frame, x: number, y: number): void {
  CALIBRATION_BAR.forEach((color, index) => {
    if (color !== null) put(frame, x + index, y, "■", ink(frame, color))
  })
}

export function drawRule(frame: Frame, x: number, y: number, width: number, style: number, kind: keyof typeof RULES, clip: Rect): void {
  text(frame, x, y, RULES[kind].repeat(Math.max(0, width)), style, clip)
}

export function drawFrame(frame: Frame, rect: Rect, style: number): void {
  if (rect.columns < 2 || rect.rows < 2) return
  const line = "─".repeat(rect.columns - 2)
  const bottom = rect.y + rect.rows - 1
  text(frame, rect.x, rect.y, `┌${line}┐`, style)
  for (let y = rect.y + 1; y < bottom; y++) {
    text(frame, rect.x, y, "│", style)
    text(frame, rect.x + rect.columns - 1, y, "│", style)
  }
  text(frame, rect.x, bottom, `└${line}┘`, style)
}

/** Draws a frame with a title, a note on the right, and a rule below them. The content starts 3 rows down. */
export function drawPanel(frame: Frame, rect: Rect, look: Inks, title: string, note = "", focused = false): void {
  drawFrame(frame, rect, focused ? look.plain : look.border)
  const inner = rect.columns - 4
  text(frame, rect.x + 2, rect.y + 1, truncate(title, Math.max(1, inner)), look.bold, rect)
  if (title.length + note.length + 2 < inner) text(frame, rect.x + 2 + inner - note.length, rect.y + 1, note, look.faint, rect)
  drawRule(frame, rect.x + 2, rect.y + 2, inner, look.rule, "dashed", rect)
}

function drawShadow(frame: Frame, { x, y, columns, rows }: Rect, style: number): void {
  for (let row = y + 1; row < y + rows; row++) put(frame, x + columns, row, "▌", style)
  for (let column = x + 1; column < x + columns; column++) put(frame, column, y + rows, "▀", style)
  put(frame, x + columns, y + rows, "▘", style)
}

/** Draws an empty sheet above the rest of the screen. */
export function drawSheet(frame: Frame, rect: Rect, look: Inks): void {
  fill(frame, rect, look.plain)
  drawFrame(frame, rect, look.plain)
  drawShadow(frame, rect, look.shadow)
}

/** Draws a button of 3 rows for a tab. */
export function drawTabBox(frame: Frame, rect: Rect, label: string, look: Inks, state: "active" | "plain" | "hover" | "alert"): void {
  const filled = state === "hover" ? look.inverted : state === "alert" ? look.gold : null
  fill(frame, rect, filled ?? look.plain)
  if (filled === null) drawFrame(frame, rect, look.plain)
  const shown = state === "active" ? `● ${label}` : label
  const x = rect.x + Math.floor((rect.columns - shown.length) / 2)
  text(frame, x, rect.y + 1, shown, filled ?? look.plain, rect)
  if (state === "active") text(frame, x, rect.y + 1, "●", look.red, rect)
  drawShadow(frame, rect, look.shadow)
}

/** Draws a bar on a dim track. Any amount above zero shows. */
export function drawBar(frame: Frame, x: number, y: number, width: number, share: number, style: number, track: number, clip: Rect): void {
  const full = Math.max(0, width)
  const filled = Math.min(full, Math.max(share > 0 ? 1 : 0, Math.round(share * full)))
  text(frame, x, y, "█".repeat(filled), style, clip)
  text(frame, x + filled, y, "░".repeat(full - filled), track, clip)
}

export function drawBadge(frame: Frame, x: number, y: number, run: WorkflowRun, look: Inks, selected: boolean, clip: Rect): void {
  const { label, fill: style } = BADGES[run.state]
  text(frame, x, y, ` ${label} `, style === "faint" ? toneInk(look, "faint", selected) : look[style], clip)
}

/** Draws one run on one row: its state, workflow, subject, bad outcome and title, and on the right its tokens and its age. */
export function drawRunRow(frame: Frame, rect: Rect, y: number, run: WorkflowRun, nowMs: number, look: Inks, selected: boolean): void {
  if (selected) fill(frame, { x: rect.x + 1, y, columns: rect.columns - 2, rows: 1 }, look.selected.plain)
  drawBadge(frame, rect.x + 2, y, run, look, selected, rect)
  text(frame, rect.x + 9, y, truncate(run.workflow, 13), toneInk(look, "plain", selected), rect)
  const tokens = rect.columns >= 80 && run.tokens.input > 0 ? formatTokens(run.tokens.input) : ""
  const right = `${tokens}${formatAge(run.updatedMs, nowMs).padStart(9)}`
  text(frame, rect.x + rect.columns - right.length - 2, y, right, toneInk(look, "faint", selected), rect)
  const room = rect.columns - right.length - 26
  const outcome = badOutcome(run)
  let at = 0
  for (const [part, tone] of [[subjectOf(run), "blue"], [outcome && `${outcome}:`, "red"], [shortTitle(run), "muted"]] as const) {
    if (!part || room - at < 4) continue
    const shown = truncate(part, room - at)
    text(frame, rect.x + 23 + at, y, shown, toneInk(look, tone, selected), rect)
    at += shown.length + 1
  }
}
