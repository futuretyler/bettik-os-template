import { matchesShortcut, split, text, truncate, type Frame, type Key, type Rect } from "tui"
import type { WorkflowActions } from "./data/actions.ts"
import type { WorkflowStore } from "./data/store.ts"
import { computeAnalytics } from "./domain/analytics.ts"
import { needsPerson } from "./domain/queries.ts"
import { TIME_WINDOWS, type DashboardSnapshot, type Result, type TabId, type TimeWindow } from "./domain/types.ts"
import { drawCalibrationBar, drawPanel, drawRule, drawTabBox, fill } from "./render/chrome.ts"
import { CALIBRATION_BAR, makeInks, type Inks } from "./render/theme.ts"
import { createHitMap, drawText, wrapText } from "./render/viewport.ts"
import { createDialog } from "./views/dialog.ts"
import { createHomeTab } from "./views/home.ts"
import { createLearningTab } from "./views/learning.ts"
import { createNeedsYouTab } from "./views/needs-you.ts"
import { createOverviewTab } from "./views/overview.ts"
import { createRunsTab } from "./views/runs.ts"
import { createScorecardTab } from "./views/scorecard.ts"
import type { DashboardTab, TabHost } from "./views/tab.ts"

const LOGO = "bloodflow"

export interface DashboardOptions {
  readonly store: WorkflowStore
  readonly actions: WorkflowActions
  readonly window: TimeWindow
  readonly tab: TabId
  readonly onExit: () => void
}

export interface Dashboard {
  readonly view: (frame: Frame) => void
  readonly keys: (key: Key, frame: Frame) => boolean
  readonly reload: () => void
}

/** The dashboard without a terminal, so that a test can draw it and press its keys. */
export function createDashboard({ store, actions, window: firstWindow, tab: firstTab, onExit }: DashboardOptions): Dashboard {
  const overview = createOverviewTab()
  const runs = createRunsTab(store.readReport)
  const tabs: readonly DashboardTab[] = [overview, runs, createNeedsYouTab(store.readReport), createHomeTab(), createLearningTab(), createScorecardTab()]
  const tabHits = createHitMap<DashboardTab>()
  let active = tabs.find((tab) => tab.id === firstTab) ?? overview
  let window = firstWindow
  let loaded: { readonly snapshot: DashboardSnapshot; readonly analytics: ReturnType<typeof computeAnalytics> } | null = null
  let loadError: string | null = null
  let toast: { readonly text: string; readonly kind: "info" | "ok" | "err"; readonly untilMs: number } | null = null
  let inks: Inks | null = null
  let lastFrame: Frame | null = null

  function reload(): void {
    const result = store.loadSnapshot()
    loadError = result.ok ? null : result.error
    if (result.ok) loaded = { snapshot: result.value, analytics: computeAnalytics(result.value, window) }
    for (const tab of tabs) tab.onReload?.()
    lastFrame?.redraw()
  }

  function say(message: string, kind: "info" | "ok" | "err" = "info"): void {
    toast = { text: message, kind, untilMs: Date.now() + 5000 }
    lastFrame?.redraw()
  }

  async function sayWhenDone(work: Promise<Result<string, string>>): Promise<void> {
    const result = await work
    say(result.ok ? result.value : result.error, result.ok ? "ok" : "err")
  }

  const dialog = createDialog({ actions, toast: say, reload, redraw: () => lastFrame?.redraw(), current: (id) => loaded?.snapshot.runs.find((run) => run.id === id) })
  const host: TabHost = {
    readOnly: actions.readOnly,
    bloodflow: actions.bloodflow,
    openRun(id) {
      runs.selectRun(id)
      active = runs
    },
    openPull(run) {
      if (run?.pull) void sayWhenDone(actions.openUrl(run.pull.url))
      else say("This run has no pull request.")
    },
    openThread: (threadId) => void sayWhenDone(actions.openThread(threadId)),
    ask: dialog.ask,
    toast: say,
  }

  function drawHeader(frame: Frame, header: Rect, look: Inks): void {
    text(frame, 2, header.y, LOGO, look.bold, header)
    const waiting = (loaded?.snapshot.runs.filter(needsPerson).length ?? 0) + (loaded?.snapshot.home.items.filter(item => item.kind === "decision" || item.kind === "message").length ?? 0)
    const working = loaded?.analytics.activeCount ?? 0
    const labels = tabs.map(tab => ({ tab, ...tab.label(loaded?.snapshot ?? null) }))
    const attention = labels.some(({ tab, alert }) => tab.id === "learning" && alert)
    const fallback = !loaded?.snapshot.learning.ok ? "Learning unavailable" : attention ? "Review lessons" : "All quiet"
    const status = loadError
      ? "Can't read the runs"
      : [waiting > 0 ? `${waiting} need you` : "", working > 0 ? `${working} at work` : ""].filter(Boolean).join(" · ") || fallback
    const x = header.columns - status.length - 2
    text(frame, x - 2, header.y, "●", loadError ? look.red : waiting > 0 || attention ? look.amber : working > 0 ? look.blue : look.teal, header)
    text(frame, x, header.y, status, look.faint, header)
    if (x - LOGO.length > CALIBRATION_BAR.length + 8) drawCalibrationBar(frame, LOGO.length + 4, header.y)

    tabHits.clear()
    const boxed = header.rows >= 6
    const compact = header.columns < labels.reduce((sum, label) => sum + label.text.length + 8, 3)
    const numbersOnly = compact && header.columns < labels.reduce((sum, label) => sum + label.text.length + 5, 3)
    const { x: pointerX, y: pointerY } = frame.pointer
    let left = 2
    labels.forEach(({ tab, text: name, alert }, index) => {
      const label = numbersOnly && tab !== active ? String(index + 1) : `${index + 1} ${name}`
      const rect = boxed ? { x: left, y: header.y + 2, columns: Math.max(14, label.length + 6), rows: 3 } : { x: left, y: header.y + 1, columns: label.length + (compact ? 2 : 4), rows: 1 }
      const hover = pointerX >= rect.x && pointerX < rect.x + rect.columns && pointerY >= rect.y && pointerY < rect.y + rect.rows
      const state = tab === active ? "active" : hover ? "hover" : alert ? "alert" : "plain"
      tabHits.add(rect, tab)
      if (boxed) drawTabBox(frame, rect, label, look, state)
      else {
        const styles = { active: look.bold, hover: look.inverted, alert: look.gold, plain: look.faint }
        text(frame, rect.x, rect.y, state === "active" ? `● ${label} ` : ` ${label} `, styles[state], header)
      }
      left += rect.columns + (compact ? 1 : 2)
    })
  }

  function drawFooter(frame: Frame, footer: Rect, look: Inks): void {
    const y = footer.y + footer.rows - 1
    const width = footer.columns - 4
    if (footer.rows > 1) drawRule(frame, 2, footer.y, width, look.border, "dashed", footer)
    if (toast && Date.now() < toast.untilMs) {
      const style = { ok: look.teal, err: look.redBold, info: look.blue }[toast.kind]
      text(frame, 2, y, truncate(toast.text, width), style, footer)
      return
    }
    const mode = actions.readOnly ? " READ-ONLY " : " LIVE "
    const time = loaded ? ` ${loaded.snapshot.loadDurationMs}ms ` : ""
    const right = footer.columns - 2 - mode.length - time.length - 1
    const prefix = `1-${tabs.length} tabs · `
    const room = Math.max(1, right - 4)
    text(frame, 2, y, truncate((prefix + active.hint(room - prefix.length)).toUpperCase(), room), look.faint, footer)
    text(frame, right, y, mode, actions.readOnly ? look.tag : look.greenFill, footer)
    text(frame, right + mode.length + 1, y, time, look.tag, footer)
  }

  function view(frame: Frame): void {
    lastFrame = frame
    inks ??= makeInks(frame)
    const look = inks
    const { columns, rows } = frame.rect
    fill(frame, frame.rect, look.plain)
    const [header, middle, footer] = split(frame.rect, "rows", [rows >= 30 && columns >= 114 ? 6 : 2, -1, rows >= 24 ? 2 : 1])
    if (!header || !middle || !footer) return
    const body = { x: 2, y: middle.y, columns: Math.max(1, columns - 4), rows: middle.rows }
    if (loadError !== null || loaded === null) {
      drawPanel(frame, body, look, "Can't read the runs")
      const lines = wrapText(`${loadError}\n\nr reads again, and q quits.`, body.columns - 4, look.muted)
      drawText(frame, { x: body.x + 2, y: body.y + 4, columns: body.columns - 4, rows: body.rows - 5 }, lines, 0)
    } else {
      active.render(frame, body, { ...loaded, look, host })
    }
    dialog.render(frame, body, look)
    drawHeader(frame, header, look)
    drawFooter(frame, footer, look)
  }

  function keys(key: Key, frame: Frame): boolean {
    // `ctrl+c` quits from everywhere, also from a dialog.
    if (matchesShortcut(key, "ctrl+c")) {
      onExit()
      return true
    }
    if (!key.mouse) toast = null
    if (dialog.isOpen()) {
      dialog.handleKey(key)
      return true
    }
    const context = loaded && loadError === null && inks ? { ...loaded, look: inks, host } : null
    if (key.mouse) {
      const tab = key.mouse.action === "press" && key.mouse.button === "left" ? tabHits.at(key.mouse.x, key.mouse.y) : null
      if (tab) active = tab
      return tab !== null || (context !== null && active.handleMouse(key.mouse, context))
    }
    if (context && active.takesAllKeys?.()) return active.handleKey(key, frame, context)

    const place = tabs.indexOf(active)
    const move = (by: number) => {
      active = tabs[(place + by + tabs.length) % tabs.length] ?? active
      return true
    }
    if (matchesShortcut(key, "q")) onExit()
    else if (key.name === "right") move(1)
    else if (key.name === "left") move(-1)
    else if (key.name === "char" && tabs[Number(key.text) - 1]) active = tabs[Number(key.text) - 1] ?? active
    else if (matchesShortcut(key, "r")) {
      reload()
      if (loadError === null) say("Read the runs again.", "ok")
    } else if (matchesShortcut(key, "t")) {
      window = TIME_WINDOWS[(TIME_WINDOWS.indexOf(window) + 1) % TIME_WINDOWS.length] ?? window
      if (loaded) loaded = { ...loaded, analytics: computeAnalytics(loaded.snapshot, window) }
      say(`The Overview window is ${window}.`)
    } else if (context && active.handleKey(key, frame, context)) return true
    else if (key.name === "tab") return move(key.shift ? -1 : 1)
    else return false
    return true
  }

  reload()
  return { view, keys, reload }
}
