import { createMarkdown, drawLines, text, wrap, type Frame, type Rect } from "tui"
import type { Result } from "../domain/types.ts"
import { MARKDOWN_THEME } from "./theme.ts"

export interface StyledLine {
  readonly text: string
  readonly style: number
}

/** The places on the screen that a click selects. */
export interface HitMap<T> {
  readonly clear: () => void
  readonly add: (rect: Rect, value: T) => void
  readonly at: (x: number, y: number) => T | null
}

export function createHitMap<T>(): HitMap<T> {
  const hits: { readonly rect: Rect; readonly value: T }[] = []
  return {
    clear: () => void (hits.length = 0),
    add: (rect, value) => void hits.push({ rect, value }),
    at: (x, y) =>
      hits.findLast(({ rect }) => x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows)?.value ?? null,
  }
}

export function clampIndex(index: number, count: number): number {
  return Math.max(0, Math.min(count - 1, index))
}

/** The first row to show, so that the selected row is on the screen and the list has no empty end. */
export function listOffset(selected: number, offset: number, count: number, rows: number): number {
  const visible = Math.max(1, rows)
  const shown = Math.min(selected, Math.max(offset, selected - visible + 1))
  return Math.max(0, Math.min(count - visible, shown))
}

/** Wraps each line of a text apart, so the line breaks of the text stay. */
export function wrapText(value: string, width: number, style: number): readonly StyledLine[] {
  // `wrap` gives nothing for an empty line.
  return value.split("\n").flatMap((line) => (line.trim() ? wrap(line, Math.max(1, width)) : [""]).map((part) => ({ text: part, style })))
}

const clampScroll = (scroll: number, count: number, rows: number) => Math.max(0, Math.min(count - Math.max(1, rows), scroll))

/** Draws the lines that fit, and gives back the scroll position that the text allows. */
export function drawText(frame: Frame, rect: Rect, lines: readonly StyledLine[], scroll: number): number {
  const first = clampScroll(scroll, lines.length, rect.rows)
  lines.slice(first, first + rect.rows).forEach((line, index) => text(frame, rect.x, rect.y + index, line.text, line.style, rect))
  return first
}

type MarkdownLines = ReturnType<ReturnType<typeof createMarkdown>["lines"]>

export interface ReportView {
  readonly draw: (frame: Frame, rect: Rect, reportPath: string | null, scroll: number, muted: number) => number
  /** Makes the next draw read the file again. */
  readonly forget: () => void
}

/** Shows a Markdown report. It keeps the last one, because reading and wrapping it for each frame is slow. */
export function createReportView(readReport: (reportPath: string) => Result<string, string>): ReportView {
  let kept: { readonly path: string; readonly width: number; readonly lines: Result<MarkdownLines, string> } | null = null
  return {
    draw(frame, rect, reportPath, scroll, muted) {
      if (reportPath === null) {
        text(frame, rect.x, rect.y, "This run wrote no report.", muted, rect)
        return 0
      }
      if (kept?.path !== reportPath || kept.width !== rect.columns) {
        const report = readReport(reportPath)
        const lines = report.ok ? { ok: true as const, value: createMarkdown(frame.styles, MARKDOWN_THEME).lines(report.value, rect.columns) } : report
        kept = { path: reportPath, width: rect.columns, lines }
      }
      if (!kept.lines.ok) return drawText(frame, rect, wrapText(kept.lines.error, rect.columns, muted), scroll)
      const first = clampScroll(scroll, kept.lines.value.length, rect.rows)
      drawLines(frame, rect, kept.lines.value, first)
      return first
    },
    forget: () => void (kept = null),
  }
}
