import { matchesShortcut, split, text, truncate, type Frame, type Rect } from "tui"
import { formatTokens } from "../domain/format.ts"
import { filterRuns, groupByPull, runFilters, type PullGroup, type RunFilter } from "../domain/queries.ts"
import type { DashboardSnapshot, Result, WorkflowRun } from "../domain/types.ts"
import { drawFrame, drawPanel, drawRunRow, fill } from "../render/chrome.ts"
import { toneInk, type Inks } from "../render/theme.ts"
import { clampIndex, createHitMap, createReportView, drawText, listOffset, wrapText } from "../render/viewport.ts"
import { drawInspector, drawPullInspector, stageMark, type InspectorPage, type InspectorState, type RunsHit } from "./inspector.ts"
import { editText, stepOfKey, type DashboardTab } from "./tab.ts"

export interface RunsTab extends DashboardTab {
  readonly selectRun: (runId: string) => void
}

const PAGES: Readonly<Record<string, InspectorPage>> = { s: "steps", v: "output", m: "report" }

const FIRST_RUN = `bloodflow has no run yet. Each workflow run shows here.

To start the first one, save the workflows and then review a pull request:

  os/bin/os install
  os/bin/bloodflow run pr-review --data '{"project":"<name>","pr":<number>}'

os/bin/os list shows the names of your projects.`

export function createRunsTab(readReport: (reportPath: string) => Result<string, string>): RunsTab {
  const report = createReportView(readReport)
  const hits = createHitMap<RunsHit>()
  const inspector: InspectorState = { page: "steps", scroll: 0, step: 0, stepOffset: 0, focused: false }
  let byPull = false
  let filter: RunFilter = "all"
  let search = ""
  let searching = false
  /** Null selects the first run of the list. A new run above it does not move the selection. */
  let selectedId: string | null = null
  let selectedGroup = 0
  let offset = 0
  /** True on a small screen, which shows the list or the inspector but not both. */
  let small = false

  function select(id: string | null): void {
    if (id === selectedId) return
    selectedId = id
    Object.assign(inspector, { scroll: 0, step: 0, stepOffset: 0, focused: false })
  }

  function showRun(id: string | null, searched = ""): void {
    byPull = false
    filter = "all"
    search = searched
    searching = false
    offset = 0
    inspector.focused = false
    select(id)
  }

  function listed(snapshot: DashboardSnapshot): { readonly runs: readonly WorkflowRun[]; readonly index: number; readonly run: WorkflowRun | null } {
    const runs = filterRuns(snapshot.runs, filter, search)
    const index = Math.max(0, runs.findIndex((run) => run.id === selectedId))
    return { runs, index, run: runs[index] ?? null }
  }

  function drawFilterBar(frame: Frame, rect: Rect, snapshot: DashboardSnapshot, look: Inks): void {
    drawFrame(frame, rect, look.border)
    const y = rect.y + 1
    const prompt = searching ? ` / ${search}▏ ` : search ? ` / ${search} ` : "/ search..."
    const right = rect.x + rect.columns - 28
    let x = rect.x + 2
    const put = (label: string, style: number) => {
      if (x + label.length < right) text(frame, x, y, label, style, rect)
      x += label.length + 1
    }
    put(byPull ? " [g] By PR " : " [g] Runs ", byPull ? look.inverted : look.tag)
    for (const name of byPull ? [] : runFilters(snapshot.runs)) {
      put(` ${name} `, name !== filter ? look.faint : name === "failed" ? look.redFill : name === "active" ? look.gold : look.inverted)
    }
    text(frame, right, y, truncate(prompt, 26), searching ? look.inverted : search ? look.blue : look.faint, rect)
  }

  function drawRunList(frame: Frame, rect: Rect, snapshot: DashboardSnapshot, runs: readonly WorkflowRun[], index: number, look: Inks): void {
    drawPanel(frame, rect, look, `Runs (${runs.length}/${snapshot.runs.length})`, "f filter · / search", !inspector.focused)
    const rows = rect.rows - 4
    offset = listOffset(index, offset, runs.length, rows)
    if (runs.length === 0) text(frame, rect.x + 2, rect.y + 3, "No run matches the filter and the search.", look.muted, rect)
    runs.slice(offset, offset + rows).forEach((run, row) => {
      const y = rect.y + 3 + row
      hits.add({ ...rect, y, rows: 1 }, { kind: "run", id: run.id })
      drawRunRow(frame, rect, y, run, snapshot.loadedAtMs, look, offset + row === index)
    })
  }

  function drawPullList(frame: Frame, rect: Rect, groups: readonly PullGroup[], look: Inks): void {
    drawPanel(frame, rect, look, `Pull requests (${groups.length})`, "build review watch verify", true)
    const rows = rect.rows - 4
    offset = listOffset(selectedGroup, offset, groups.length, rows)
    if (groups.length === 0) text(frame, rect.x + 2, rect.y + 3, "No run with a pull request matches the search.", look.muted, rect)
    groups.slice(offset, offset + rows).forEach((group, row) => {
      const y = rect.y + 3 + row
      const selected = offset + row === selectedGroup
      hits.add({ ...rect, y, rows: 1 }, { kind: "group", index: offset + row })
      if (selected) fill(frame, { x: rect.x + 1, y, columns: rect.columns - 2, rows: 1 }, look.selected.plain)
      text(frame, rect.x + 2, y, truncate(group.key, 18), toneInk(look, "blue", selected), rect)
      group.stages.forEach((run, index) => {
        const [mark, tone] = stageMark(run)
        text(frame, rect.x + 21 + index * 2, y, mark, toneInk(look, tone, selected), rect)
      })
      const count = `${group.runs.length} runs ${formatTokens(group.inputTokens).padStart(6)}`
      text(frame, rect.x + rect.columns - count.length - 2, y, count, toneInk(look, "faint", selected), rect)
      text(frame, rect.x + 30, y, truncate(group.title, Math.max(1, rect.columns - count.length - 33)), toneInk(look, "muted", selected), rect)
    })
  }

  return {
    id: "runs",
    label: () => ({ text: "Runs" }),
    hint: () => {
      if (byPull) return "↑↓ PR · Enter its runs · g runs · / search · q quit"
      if (inspector.focused) return "Tab back to runs · s/v/m pages · ↑↓ move · Enter open thread · c copy · q quit"
      return "↑↓ runs · Enter look · g by PR · f filter · / search · s/v/m pages · x cancel · u resume · o PR · c copy"
    },
    takesAllKeys: () => searching,
    selectRun(id) {
      showRun(id)
      Object.assign(inspector, { page: "steps", focused: true })
    },
    onReload: report.forget,

    render(frame, body, { snapshot, look }) {
      hits.clear()
      if (snapshot.runs.length === 0) {
        drawPanel(frame, body, look, "Runs")
        drawText(frame, { x: body.x + 2, y: body.y + 4, columns: body.columns - 4, rows: body.rows - 5 }, wrapText(FIRST_RUN, body.columns - 4, look.muted), 0)
        return
      }
      const [bar, , main] = split(body, "rows", [3, 1, -1])
      if (!bar || !main) return
      const wide = main.columns >= 112
      small = !wide && main.rows < 28
      const size = Math.floor((wide ? main.columns : main.rows) * 0.44)
      const [list, detail] = small ? [main, main] : split(main, wide ? "columns" : "rows", [size, -1], 1)
      if (!list || !detail) return
      drawFilterBar(frame, bar, snapshot, look)

      if (byPull) {
        const groups = groupByPull(snapshot.runs, search)
        selectedGroup = clampIndex(selectedGroup, groups.length)
        drawPullList(frame, list, groups, look)
        const group = groups[selectedGroup]
        if (small) return
        if (group) drawPullInspector(frame, detail, group, snapshot.loadedAtMs, hits, look)
        else drawPanel(frame, detail, look, "Pull request")
        return
      }
      const { runs, index, run } = listed(snapshot)
      select(run?.id ?? null)
      if (!small || !inspector.focused) drawRunList(frame, list, snapshot, runs, index, look)
      if (small && !inspector.focused) return
      if (run) drawInspector(frame, detail, run, inspector, report, hits, look)
      else drawPanel(frame, detail, look, "Run")
    },

    handleKey(key, frame, { snapshot, host }) {
      if (searching) {
        const edited = editText(search, key)
        if (key.name === "escape" || key.name === "enter") searching = false
        else if (edited !== null) {
          search = edited
          offset = 0
        }
        return true
      }
      const copy = (command: string) => {
        frame.copy(command)
        host.toast(`Copied: ${command}`, "ok")
      }
      const move = stepOfKey(key)

      if (matchesShortcut(key, "/")) {
        searching = true
        inspector.focused = false
        return true
      }
      if (matchesShortcut(key, "g")) {
        byPull = !byPull
        offset = 0
        return true
      }
      if (byPull) {
        const groups = groupByPull(snapshot.runs, search)
        const group = groups[selectedGroup]
        if (move !== 0) selectedGroup = clampIndex(selectedGroup + move, groups.length)
        // The space keeps the runs of `demo#50` out of those of `demo#5`.
        else if (key.name === "enter" && group) showRun(group.runs[0]?.id ?? null, `${group.key} `)
        else return false
        return true
      }

      const { runs, index, run } = listed(snapshot)
      const page = key.name === "char" && !key.ctrl && !key.alt ? PAGES[key.text ?? ""] : undefined
      const step = inspector.focused && inspector.page === "steps" ? run?.steps[inspector.step] : undefined
      if (run && (key.name === "tab" || (key.name === "enter" && !inspector.focused))) inspector.focused = !inspector.focused
      else if (key.name === "escape" && inspector.focused) inspector.focused = false
      else if (move !== 0 && step) inspector.step = clampIndex(inspector.step + move, run?.steps.length ?? 0)
      else if (move !== 0 && inspector.focused) inspector.scroll = Math.max(0, inspector.scroll + move)
      else if (move !== 0) select(runs[clampIndex(index + move, runs.length)]?.id ?? null)
      else if (key.name === "enter" && step) {
        if (step.isThread && step.session) host.openThread(step.session)
        else host.toast("This step has no thread in T3 Code.")
      } else if (key.name === "pagedown" || key.name === "pageup") inspector.scroll = Math.max(0, inspector.scroll + (key.name === "pagedown" ? 8 : -8))
      else if (matchesShortcut(key, "f")) {
        const filters = runFilters(snapshot.runs)
        filter = filters[(filters.indexOf(filter) + 1) % filters.length] ?? "all"
        offset = 0
        select(null)
      } else if (page) Object.assign(inspector, { page, scroll: 0, focused: small })
      else if (matchesShortcut(key, "o")) host.openPull(run)
      else if (matchesShortcut(key, "x") && run) host.ask({ kind: "cancel", run })
      else if (matchesShortcut(key, "u") && run) host.ask({ kind: "resume", run })
      else if (matchesShortcut(key, "c") && run) {
        if (step?.isThread) copy(`t3 thread show ${step.session}`)
        else copy(step?.session ?? `${host.bloodflow} inspect ${run.id}`)
      } else return false
      return true
    },

    handleMouse(mouse) {
      if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
        inspector.scroll = Math.max(0, inspector.scroll + (mouse.action === "scroll-down" ? 3 : -3))
        return true
      }
      const hit = mouse.action === "press" && mouse.button === "left" ? hits.at(mouse.x, mouse.y) : null
      if (hit?.kind === "run") {
        if (byPull) showRun(hit.id)
        else select(hit.id)
        inspector.focused = false
      } else if (hit?.kind === "group") selectedGroup = hit.index
      else if (hit?.kind === "step") Object.assign(inspector, { step: hit.index, focused: true })
      return hit !== null
    },
  }
}
