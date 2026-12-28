import { matchesShortcut, split, text, truncate } from "tui"
import { drawPanel, fill } from "../render/chrome.ts"
import { toneInk } from "../render/theme.ts"
import { clampIndex, createHitMap, drawText, listOffset, wrapText } from "../render/viewport.ts"
import { stepOfKey, type DashboardTab } from "./tab.ts"

/** Project work and decisions persist across the run history time windows. */
export function createHomeTab(): DashboardTab {
  const hits = createHitMap<number>()
  let selected = 0
  let offset = 0
  let scroll = 0

  function choose(index: number, count: number): void {
    selected = clampIndex(index, count)
    scroll = 0
  }

  return {
    id: "home",
    label: snapshot => ({ text: "Home", alert: snapshot?.home.items.some(item => item.urgent) ?? false }),
    hint: () => "↑↓ select · Enter run · m retry message · PgDn details",
    render(frame, body, { snapshot, look, host }) {
      const { items, note } = snapshot.home
      hits.clear()
      selected = clampIndex(selected, items.length)
      const item = items[selected]
      if (!item) {
        drawPanel(frame, body, look, "Personal home", note)
        const about = "Start a project with os create NAME, or save an idea with os inbox \"idea\"."
        drawText(frame, { x: body.x + 2, y: body.y + 4, columns: body.columns - 4, rows: Math.max(0, body.rows - 5) }, wrapText(about, body.columns - 4, look.muted), 0)
        return
      }

      const wide = body.columns >= 90
      const [list, detail] = wide
        ? split(body, "columns", [Math.round(body.columns * 0.56), -1])
        : split(body, "rows", [Math.ceil(body.rows * 0.56), -1])
      if (!list || !detail) return
      drawPanel(frame, list, look, "Personal home", note, true)
      const visible = Math.max(0, list.rows - 5)
      offset = listOffset(selected, offset, items.length, visible)
      items.slice(offset, offset + visible).forEach((row, index) => {
        const active = index + offset === selected
        const rect = { x: list.x + 1, y: list.y + index + 4, rows: 1, columns: list.columns - 2 }
        hits.add(rect, index + offset)
        if (active) fill(frame, rect, look.selected.plain)
        text(frame, rect.x + 1, rect.y, row.urgent ? "●" : row.kind === "project" ? "◆" : "·", toneInk(look, row.urgent ? "amber" : "teal", active), rect)
        text(frame, rect.x + 3, rect.y, truncate(row.title, Math.max(1, rect.columns - 4)), toneInk(look, "plain", active), rect)
      })

      const runId = "runId" in item && item.runId
      drawPanel(frame, detail, look, item.kind.toUpperCase(), `${selected + 1}/${items.length}`)
      const width = Math.max(1, detail.columns - 4)
      const sections = [item.detail]
      if (runId) sections.push(`Run ${runId}`)
      if (item.kind === "message" && item.retry) sections.push(`${host.bloodflow} redeliver ${item.runId} --step ${item.step}`)
      const lines = sections.flatMap(section => [...wrapText(section, width, look.plain), { text: "", style: look.plain }])
      scroll = drawText(frame, { x: detail.x + 2, y: detail.y + 4, columns: width, rows: Math.max(0, detail.rows - 5) }, lines, scroll)
    },
    handleKey(key, _frame, { snapshot, host }) {
      const { items } = snapshot.home
      const item = items[selected]
      const delta = stepOfKey(key)
      if (delta) choose(selected + delta, items.length)
      else if (key.name === "pagedown") scroll += 5
      else if (key.name === "pageup") scroll = Math.max(0, scroll - 5)
      else if (key.name === "enter" && item && "runId" in item && item.runId) host.openRun(item.runId)
      else if (matchesShortcut(key, "m") && item?.kind === "message") {
        const run = snapshot.runs.find(candidate => candidate.id === item.runId)
        if (run && item.retry) host.ask({ kind: "redeliver", run, step: item.step })
        else host.toast("Check the original thread and the delivery state first.")
      } else return false
      return true
    },
    handleMouse(mouse, { snapshot }) {
      if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
        choose(selected + (mouse.action === "scroll-up" ? -1 : 1), snapshot.home.items.length)
        return true
      }
      const index = mouse.action === "press" && mouse.button === "left" ? hits.at(mouse.x, mouse.y) : null
      if (index === null) return false
      choose(index, snapshot.home.items.length)
      return true
    },
  }
}
