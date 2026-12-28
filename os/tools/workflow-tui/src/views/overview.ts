import { createTransition, matchesShortcut, split, text, truncate, type Frame, type Rect } from "tui"
import type { OverviewAnalytics } from "../domain/analytics.ts"
import { formatDuration, formatTokens } from "../domain/format.ts"
import { recentRuns } from "../domain/queries.ts"
import type { WorkflowRun } from "../domain/types.ts"
import { drawBar, drawPanel, drawRule, drawRunRow } from "../render/chrome.ts"
import { drawKpiStripScene, drawTokenVolumeScene } from "../render/overview-scenes.ts"
import type { Inks } from "../render/theme.ts"
import { clampIndex, createHitMap } from "../render/viewport.ts"
import { stepOfKey, type DashboardTab } from "./tab.ts"

interface PanelRow {
  readonly name: string
  /** From 0 to 1. */
  readonly share: number
  readonly style: number
  readonly cells: readonly string[]
}

interface Panel {
  readonly title: string
  /** The names of the columns. A column has 7 characters. */
  readonly columns: readonly string[]
  readonly rows: readonly PanelRow[]
  readonly empty: string
}

const percent = (value: number | null): string => (value === null ? "—" : `${Math.round(value)}%`)

function panelsOf({ failures, buildSteps, workflows, models }: OverviewAnalytics, look: Inks): readonly Panel[] {
  const most = Math.max(1, ...failures.map((row) => row.runs))
  const longest = Math.max(1, ...buildSteps.map((row) => row.totalSeconds))
  const hours = buildSteps.reduce((sum, row) => sum + row.totalSeconds, 0) / 3600
  const waits = buildSteps.filter((row) => row.waits).reduce((sum, row) => sum + row.share, 0)
  return [
    {
      title: "Why runs failed",
      columns: ["runs", "tokens"],
      empty: "No run failed in this window.",
      rows: failures.map((row) => ({ name: row.reason, share: row.runs / most, style: look.red, cells: [String(row.runs), formatTokens(row.inputTokens)] })),
    },
    {
      title: buildSteps.length > 0 ? `Build time ${hours.toFixed(1)}h · ${percent(waits * 100)} waits` : "Build time",
      columns: ["total", "%", "p50"],
      empty: "No step of build-pr ended in this window.",
      rows: buildSteps.map((row) => ({
        name: row.group,
        share: row.totalSeconds / longest,
        style: row.waits ? look.amber : row.kind === "agent" ? look.blue : look.teal,
        cells: [formatDuration(row.totalSeconds), percent(row.share * 100), formatDuration(row.p50Seconds)],
      })),
    },
    {
      title: "Workflows",
      columns: ["runs", "failed", "share", "p50"],
      empty: "No run in this window.",
      rows: workflows.map((row) => ({
        name: row.workflow,
        share: row.share,
        style: row.active > 0 ? look.amber : look.blue,
        cells: [String(row.runs), percent(row.failedRate), percent(row.share * 100), row.p50Minutes === null ? "—" : `${row.p50Minutes.toFixed(1)}m`],
      })),
    },
    {
      title: "Models",
      columns: ["input", "cached"],
      empty: "T3 Code has no token count for this window.",
      rows: models.map((row) => ({
        name: row.model,
        share: row.share,
        style: row.cacheHitRate === null || row.cacheHitRate >= 85 ? look.blue : look.amber,
        cells: [formatTokens(row.tokens.input), percent(row.cacheHitRate)],
      })),
    },
  ]
}

function drawPanelRows(frame: Frame, rect: Rect, { title, columns, rows, empty }: Panel, look: Inks): void {
  const cells = (values: readonly string[]) => values.map((value) => value.padStart(7)).join("")
  drawPanel(frame, rect, look, title, cells(columns))
  if (rows.length === 0) text(frame, rect.x + 2, rect.y + 3, truncate(empty, rect.columns - 4), look.muted, rect)
  const right = rect.x + rect.columns - 2 - columns.length * 7
  const barWidth = Math.min(16, Math.floor((right - rect.x) / 3))
  rows.slice(0, Math.max(0, rect.rows - 4)).forEach((row, index) => {
    const y = rect.y + 3 + index
    text(frame, rect.x + 2, y, truncate(row.name, right - barWidth - rect.x - 3), look.plain, rect)
    drawBar(frame, right - barWidth, y, barWidth, row.share, row.style, look.line, rect)
    text(frame, right, y, cells(row.cells), look.muted, rect)
  })
}

export function createOverviewTab(): DashboardTab {
  const chartPeak = createTransition(1_000_000, { duration: 500 })
  const hits = createHitMap<string>()
  let selected = 0
  let firstPanel = 0
  let panelsShown = 1
  let listed: readonly WorkflowRun[] = []

  return {
    id: "overview",
    label: () => ({ text: "Overview" }),
    hint: () => "↑↓ run · Enter open · w next panels · t window · r reload · q quit",

    render(frame, body, { snapshot, analytics, look }) {
      const listRows = body.rows >= 28 ? 10 : body.rows >= 20 ? 7 : 0
      const [top, , middle, , bottom] = split(body, "rows", [body.rows >= 26 ? 4 : 3, 1, -1, listRows ? 1 : 0, listRows])
      if (!top || !middle || !bottom) return
      const beside = body.columns >= 132 ? [-1, 56] : [-1]
      const [chart, upper] = split(middle, "columns", beside, 1)
      const [list, lower] = split(bottom, "columns", beside, 1)

      drawKpiStripScene(frame, top, analytics, look)
      if (chart) drawTokenVolumeScene(frame, chart, chartPeak, analytics, look)

      const panels = panelsOf(analytics, look)
      const places = [upper, lower].filter((rect) => rect !== undefined && rect.rows > 4)
      panelsShown = Math.max(1, places.length)
      places.forEach((rect, index) => {
        const panel = panels[(firstPanel + index) % panels.length]
        if (rect && panel) drawPanelRows(frame, rect, panel, look)
      })

      hits.clear()
      listed = recentRuns(snapshot.runs, Math.max(0, listRows - 2))
      selected = clampIndex(selected, listed.length)
      if (!list || listRows === 0) return
      text(frame, list.x, list.y, "Runs", look.bold, list)
      drawRule(frame, list.x, list.y + 1, list.columns, look.rule, "dashed", list)
      if (listed.length === 0) text(frame, list.x + 2, list.y + 2, "No run yet. The Runs tab says how to start one.", look.muted, list)
      listed.forEach((run, index) => {
        const y = list.y + 2 + index
        hits.add({ ...list, y, rows: 1 }, run.id)
        drawRunRow(frame, list, y, run, snapshot.loadedAtMs, look, index === selected)
      })
    },

    handleKey(key, _frame, { host }) {
      const step = stepOfKey(key)
      const run = listed[selected]
      if (step !== 0) selected = clampIndex(selected + step, listed.length)
      else if (matchesShortcut(key, "w")) firstPanel += panelsShown
      else if (key.name === "enter" && run) host.openRun(run.id)
      else return false
      return true
    },

    handleMouse(mouse, { host }) {
      const run = mouse.action === "press" && mouse.button === "left" ? hits.at(mouse.x, mouse.y) : null
      if (run !== null) host.openRun(run)
      return run !== null
    },
  }
}
