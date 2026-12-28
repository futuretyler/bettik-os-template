import { setCell, text, truncate, type Frame, type Rect, type Transition } from "tui"
import { cacheHitPercent, type Kpi, type OverviewAnalytics } from "../domain/analytics.ts"
import { formatTokens } from "../domain/format.ts"
import { drawPanel, drawRule, drawSheet } from "./chrome.ts"
import { ink, PALETTE, type Inks } from "./theme.ts"

const BRAILLE_BASE = 0x2800
// Bitmask for each dot inside a 2×4 braille cell, indexed by (subRow * 2 + subCol).
const BRAILLE_DOTS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80] as const

const GRID_LINE_COLOR = 0x2c2c2c
const AXIS_COLOR = 0x404040
const FILL_BLUE_COLOR = 0x003d6e
const FILL_TEAL_COLOR = 0x004731

/** Plots a Bresenham line segment into a per-cell braille bitmask + owner buffer. */
function plotBrailleLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cols: number,
  rows: number,
  masks: Uint8Array,
  owners: Uint8Array,
  ownerId: number,
): void {
  const maxX = cols * 2 - 1
  const maxY = rows * 4 - 1
  let x = Math.max(0, Math.min(maxX, Math.round(x0)))
  let y = Math.max(0, Math.min(maxY, Math.round(y0)))
  const endX = Math.max(0, Math.min(maxX, Math.round(x1)))
  const endY = Math.max(0, Math.min(maxY, Math.round(y1)))
  const dx = Math.abs(endX - x)
  const dy = -Math.abs(endY - y)
  const sx = x < endX ? 1 : -1
  const sy = y < endY ? 1 : -1
  let err = dx + dy

  for (;;) {
    const cellIdx = (y >> 2) * cols + (x >> 1)
    const dotBit = BRAILLE_DOTS[((y & 3) << 1) | (x & 1)] ?? 0
    masks[cellIdx] = (masks[cellIdx] ?? 0) | dotBit
    owners[cellIdx] = ownerId
    if (x === endX && y === endY) {
      break
    }
    const e2 = err * 2
    if (e2 >= dy) {
      err += dy
      x += sx
    }
    if (e2 <= dx) {
      err += dx
      y += sy
    }
  }
}

/** The value of a series between two of its points. */
function sampleSeries(values: readonly number[], position: number): number {
  const low = Math.floor(position)
  const from = values[low] ?? 0
  return from + ((values[low + 1] ?? from) - from) * (position - low)
}

function formatKpiValue({ value, format }: Kpi): string {
  if (value === null) return "—"
  return format === "tokens" ? formatTokens(value) : `${value.toFixed(0)}${format === "percent" ? "%" : "m"}`
}

/** Draws one number for each column, and below it what it stands on and its change against the period before. */
export function drawKpiStripScene(f: Frame, rect: Rect, analytics: OverviewAnalytics, look: Inks): void {
  text(f, rect.x, rect.y, "Results", look.bold, rect)

  // T3 Code has no token count for some turns, so the total is then a lower bound.
  const { input, turns, incompleteTurns } = analytics.tokens
  const counted = turns > 0 ? Math.round(((turns - incompleteTurns) / turns) * 100) : 100
  const tokens = incompleteTurns > 0 ? `≥${formatTokens(input)} tok (${Math.min(99, counted)}% of turns)` : `${formatTokens(input)} tok`
  const summary = `${analytics.window} · ${analytics.startedCount} runs · ${tokens}`
  const left = rect.x + rect.columns - summary.length
  if (left > rect.x + 16) text(f, left, rect.y, summary, look.faint, rect)
  drawRule(f, rect.x, rect.y + 1, rect.columns, look.faint, "dots", rect)

  // A slot needs 19 columns, so a narrow terminal shows fewer numbers.
  const shown = analytics.kpis.slice(0, Math.max(1, Math.floor(rect.columns / 19)))
  const slotWidth = Math.floor(rect.columns / shown.length)
  shown.forEach((kpi, index) => {
    const x = rect.x + index * slotWidth
    const label = `${kpi.label} `
    text(f, x, rect.y + 2, truncate(label, slotWidth - 1), look.faint, rect)
    text(f, x + label.length, rect.y + 2, formatKpiValue(kpi), look.bold, rect)
    if (rect.rows < 4) return
    text(f, x, rect.y + 3, kpi.evidence, look.faint, rect)
    if (kpi.delta === null) return
    const delta = ` ${kpi.delta >= 0 ? "▲" : "▼"}${Math.min(999, Math.abs(kpi.delta)).toFixed(0)}${kpi.deltaUnit}`
    const isNoise = kpi.smallSample || Math.abs(kpi.delta) < 1
    const good = kpi.delta >= 0 === kpi.upIsGood
    text(f, x + kpi.evidence.length, rect.y + 3, delta, isNoise ? look.muted : good ? look.teal : look.red, rect)
  })
}

/** Draws the hoverable dual-series Token Volume chart with high-res 2×4 braille curves and hairline axes. */
export function drawTokenVolumeScene(
  f: Frame,
  rect: Rect,
  chartPeak: Transition,
  analytics: OverviewAnalytics,
  look: Inks,
): void {
  const axisX = rect.x + 8
  const plotLeft = axisX + 1
  const plotCols = rect.columns - 11
  const plotTop = rect.y + 3
  const plotRows = rect.rows - 6
  const axisRow = plotTop + plotRows

  const { buckets } = analytics
  const hasPlot = plotCols >= 8 && plotRows >= 4
  const inputSeries = buckets.map((bucket) => bucket.tokens.input)
  const cachedSeries = buckets.map((bucket) => bucket.tokens.cached)

  const title = `Token volume · ${analytics.window}`
  drawPanel(f, rect, look, title)
  let x = rect.x + rect.columns - 19
  if (x > rect.x + title.length + 3) {
    for (const [style, label] of [[look.blue, "Input"], [look.teal, "Cached"]] as const) {
      text(f, x, rect.y + 1, "●", style, rect)
      text(f, x + 2, rect.y + 1, label, look.muted, rect)
      x += label.length + 4
    }
  }

  if (analytics.tokens.turns === 0) {
    text(f, rect.x + 2, rect.y + 3, truncate("T3 Code has no token count for the runs of this window.", rect.columns - 4), look.muted, rect)
    return
  }
  if (!hasPlot) return

  chartPeak.to(Math.ceil((Math.max(100_000, ...inputSeries) * 1.15) / 1_000_000) * 1_000_000)
  const peak = Math.max(1, chartPeak.update(f))

  const gridStyle = ink(f, GRID_LINE_COLOR)
  const axisStyle = ink(f, AXIS_COLOR)
  const inputLineStyle = ink(f, PALETTE.BLUE)
  const cachedLineStyle = ink(f, PALETTE.TEAL)
  const fillBlueStyle = ink(f, FILL_BLUE_COLOR)
  const fillTealStyle = ink(f, FILL_TEAL_COLOR)
  const crosshairStyle = ink(f, PALETTE.RULE)

  // 1. Hairline horizontal gridlines and Y-axis spine + tick labels
  const gridRows = new Set<number>()
  const gridCount = Math.min(4, Math.max(2, Math.floor(plotRows / 3)))
  for (let step = 0; step < gridCount; step++) {
    const rowOffset = Math.round((step * (plotRows - 1)) / gridCount)
    const y = plotTop + rowOffset
    if (gridRows.has(y)) continue
    gridRows.add(y)
    const label = formatTokens(peak * (1 - rowOffset / Math.max(1, plotRows - 1)))
    text(f, Math.max(rect.x + 1, axisX - label.length - 1), y, label, look.faint, rect)
    drawRule(f, plotLeft, y, plotCols, gridStyle, "dashed", rect)
  }

  for (let r = 0; r < plotRows; r++) {
    const y = plotTop + r
    text(f, axisX, y, gridRows.has(y) ? "┤" : "│", axisStyle, rect)
  }
  text(f, axisX - 2, axisRow, "0", look.faint, rect)
  text(f, axisX, axisRow, "└", axisStyle, rect)
  drawRule(f, plotLeft, axisRow, plotCols, axisStyle, "solid", rect)

  // 2. X-axis ticks & labels
  const labelRow = axisRow + 1
  const labelCount = plotCols >= 48 ? 4 : 2
  for (let i = 0; i < labelCount; i++) {
    const share = labelCount > 1 ? i / (labelCount - 1) : 0
    const bucketIdx = Math.min(
      buckets.length - 1,
      Math.round(share * (buckets.length - 1)),
    )
    const bucket = buckets[bucketIdx]
    if (!bucket) continue
    const tickX = plotLeft + Math.round(share * Math.max(0, plotCols - 1))
    text(f, tickX, axisRow, "┬", axisStyle, rect)
    const labelX = plotLeft + Math.round(share * Math.max(0, plotCols - bucket.label.length))
    if (labelRow < rect.y + rect.rows - 1) {
      text(f, labelX, labelRow, bucket.label, look.faint, rect)
    }
  }

  // 3. High-resolution 2×4 braille curves + subtle regular drafting dot stipple underneath
  const pxW = plotCols * 2
  const pxH = plotRows * 4
  const cellCount = plotCols * plotRows
  const lineMasks = new Uint8Array(cellCount)
  const lineOwners = new Uint8Array(cellCount) // 1 = cached (teal), 2 = input (blue)
  const fillMasks = new Uint8Array(cellCount)
  const fillOwners = new Uint8Array(cellCount) // 1 = cached stipple, 2 = input stipple

  const yOf = (val: number): number => {
    const clamped = Math.max(0, Math.min(1, val / peak))
    return Math.round((1 - clamped) * (pxH - 1))
  }

  const maxIdx = Math.max(1, inputSeries.length - 1)
  let prevInY = 0
  let prevCaY = 0

  for (let px = 0; px < pxW; px++) {
    const pos = pxW > 1 ? (px / (pxW - 1)) * maxIdx : 0
    const inVal = sampleSeries(inputSeries, pos)
    const caVal = sampleSeries(cachedSeries, pos)
    const inY = yOf(inVal)
    const caY = yOf(caVal)

    // Subtle regular drafting dot stipple (every 2px horizontally, every 2px vertically)
    if ((px & 1) === 0) {
      for (let py = inY + 2; py < pxH; py++) {
        if ((py & 1) === 1) {
          const cellIdx = (py >> 2) * plotCols + (px >> 1)
          const dotBit = BRAILLE_DOTS[((py & 3) << 1) | (px & 1)] ?? 0
          fillMasks[cellIdx] = (fillMasks[cellIdx] ?? 0) | dotBit
          fillOwners[cellIdx] = py >= caY ? 1 : 2
        }
      }
    }

    if (px === 0) {
      plotBrailleLine(px, caY, px, caY, plotCols, plotRows, lineMasks, lineOwners, 1)
      plotBrailleLine(px, inY, px, inY, plotCols, plotRows, lineMasks, lineOwners, 2)
    } else {
      plotBrailleLine(px - 1, prevCaY, px, caY, plotCols, plotRows, lineMasks, lineOwners, 1)
      plotBrailleLine(px - 1, prevInY, px, inY, plotCols, plotRows, lineMasks, lineOwners, 2)
    }
    prevInY = inY
    prevCaY = caY
  }

  // Flush braille cells: crisp curve lines take priority over stipple, stipple sits cleanly over grid
  for (let r = 0; r < plotRows; r++) {
    for (let c = 0; c < plotCols; c++) {
      const idx = r * plotCols + c
      const lMask = lineMasks[idx] ?? 0
      if (lMask > 0) {
        const style = lineOwners[idx] === 2 ? inputLineStyle : cachedLineStyle
        setCell(f.cells, plotLeft + c, plotTop + r, BRAILLE_BASE + lMask, style)
        continue
      }
      const fMask = fillMasks[idx] ?? 0
      if (fMask > 0) {
        const style = fillOwners[idx] === 2 ? fillBlueStyle : fillTealStyle
        setCell(f.cells, plotLeft + c, plotTop + r, BRAILLE_BASE + fMask, style)
      }
    }
  }

  // 4. Right-edge endpoint marker + interactive hover crosshair & tooltip
  const lastInY = yOf(inputSeries[inputSeries.length - 1] ?? 0)
  text(f, plotLeft + plotCols - 1, plotTop + (lastInY >> 2), "●", look.blue, rect)

  const pointer = f.pointer
  const at = pointer.x - plotLeft
  if (
    pointer.x < 0 ||
    at < 0 ||
    at >= plotCols ||
    pointer.y < plotTop ||
    pointer.y >= plotTop + plotRows
  ) {
    return
  }

  const pos = plotCols > 1 ? (at / (plotCols - 1)) * maxIdx : 0
  const hoverInRow = plotTop + (yOf(sampleSeries(inputSeries, pos)) >> 2)
  const hoverCaRow = plotTop + (yOf(sampleSeries(cachedSeries, pos)) >> 2)

  for (let r = 0; r < plotRows; r++) {
    text(f, plotLeft + at, plotTop + r, "│", crosshairStyle, rect)
  }
  text(f, plotLeft + at, hoverCaRow, "●", look.teal, rect)
  text(f, plotLeft + at, hoverInRow, "●", look.bold, rect)

  const bucketIdx = Math.min(
    buckets.length - 1,
    Math.round((at / Math.max(1, plotCols - 1)) * (buckets.length - 1)),
  )
  const bucket = buckets[bucketIdx]
  if (!bucket) {
    return
  }
  const tipX = at + 30 < plotCols ? plotLeft + at + 3 : Math.max(plotLeft, plotLeft + at - 29)
  const noSplit = bucket.tokens.input - bucket.tokens.cached - bucket.tokens.uncached
  const tipRows = noSplit > 0 ? 7 : 6
  const tipY = Math.max(plotTop, Math.min(axisRow - tipRows, hoverInRow - 3))
  const tipRect: Rect = { x: tipX, y: tipY, columns: 27, rows: tipRows }
  drawSheet(f, tipRect, look)
  text(f, tipX + 2, tipY + 1, truncate(`${bucket.label} · ${bucket.runs} runs`, 23), look.bold, tipRect)
  text(f, tipX + 2, tipY + 2, "●", look.blue, tipRect)
  text(f, tipX + 4, tipY + 2, "Input", look.muted, tipRect)
  text(f, tipX + 18, tipY + 2, formatTokens(bucket.tokens.input).padStart(7), look.plain, tipRect)
  text(f, tipX + 2, tipY + 3, "●", look.teal, tipRect)
  text(f, tipX + 4, tipY + 3, "Cached", look.muted, tipRect)
  text(f, tipX + 18, tipY + 3, formatTokens(bucket.tokens.cached).padStart(7), look.plain, tipRect)
  const cacheHit = cacheHitPercent(bucket.tokens)
  const cachePct = cacheHit === null ? "—" : `${cacheHit.toFixed(0)}%`
  text(f, tipX + 4, tipY + 4, "Cache hit", look.faint, tipRect)
  text(f, tipX + 18, tipY + 4, cachePct.padStart(7), look.teal, tipRect)
  if (noSplit > 0) {
    text(f, tipX + 4, tipY + 5, "No cache data", look.faint, tipRect)
    text(f, tipX + 18, tipY + 5, formatTokens(noSplit).padStart(7), look.plain, tipRect)
  }
}
