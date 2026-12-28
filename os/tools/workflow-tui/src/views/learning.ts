import { matchesShortcut, split, text, truncate, type Frame, type Rect } from "tui"
import { learningBoard, LAYERS, SOURCES, type Evidence, type Lesson } from "../domain/learning.ts"
import type { DashboardSnapshot } from "../domain/types.ts"
import { drawPanel, fill } from "../render/chrome.ts"
import type { Inks } from "../render/theme.ts"
import { clampIndex, createHitMap, listOffset } from "../render/viewport.ts"
import { amount, drawEmpty, drawLesson, drawLessonRow, drawMessage, drawPrevention, scopeName } from "./learning-panels.ts"
import { editText, stepOfKey, type DashboardTab } from "./tab.ts"

type Board = ReturnType<typeof learningBoard>
type Hit = "project" | "filter" | "search" | "detail" | number | { readonly filter: Filter }
const filters = ["All lessons", "Needs attention", "Proposed", "Shipped", "Reopened", "To check", "Recurring"] as const

type Filter = (typeof filters)[number]

function matchesEvidence(item: Evidence, query: string): boolean {
  return [item.note, scopeName(item.target), SOURCES[item.source], item.workflow ?? "", `#${item.id}`]
    .some(value => value.toLowerCase().includes(query))
}

function matches(row: Lesson, filter: Filter, query: string): boolean {
  if (filter === "Needs attention" && !row.attention) return false
  if (filter === "To check" && row.incidents) return false
  if (filter === "Recurring" && !row.recurring) return false
  if (filter === "Proposed" || filter === "Shipped" || filter === "Reopened") {
    if (!row.fixes.some(fix => fix.state === filter.toLowerCase())) return false
  }
  if (!query) return true
  const contains = (value: string) => value.toLowerCase().includes(query)
  return contains(row.title) ||
    row.evidence.some(item => matchesEvidence(item, query)) ||
    row.fixes.some(fix => [fix.change, fix.check, fix.proof, fix.ref, LAYERS[fix.layer], fix.workflow ?? ""].some(contains))
}

function totals(board: Board, look: Inks) {
  return [
    [amount(board.corrections, "correction"), look.bold, "All lessons"],
    [amount(board.incidents, "incident"), look.plain, "All lessons"],
    [`${board.pending} to check`, board.pending ? look.amber : look.muted, "To check"],
    [`${board.proposed} proposed`, board.proposed ? look.blue : look.muted, "Proposed"],
    [`${board.shipped} shipped`, board.shipped ? look.teal : look.muted, "Shipped"],
    [`${board.reopened} reopened`, board.reopened ? look.red : look.muted, "Reopened"],
  ] as const
}

/** Browse corrections and their fixes. Only the original run can be opened from here. */
export function createLearningTab(): DashboardTab {
  const hits = createHitMap<Hit>()
  const boards = new Map<string | null, Board>()
  let scope: string | null = null
  let filter: Filter = "All lessons"
  let search = ""
  let searching = false
  let expanded = false
  let small = false
  let empty = true
  let key: string | null = null
  let offset = 0
  let selectedFinding: number | null = null
  let scroll = 0
  let page = 1

  function boardFor(snapshot: DashboardSnapshot, project: string | null): Board | null {
    if (!snapshot.learning.ok) return null
    const existing = boards.get(project)
    if (existing) return existing
    const board = learningBoard(snapshot.learning.value, project, snapshot.loadedAtMs)
    boards.set(project, board)
    return board
  }

  function choose(row: Lesson | undefined): void {
    const next = row?.key ?? null
    if (key === next) return
    key = next
    selectedFinding = null
    scroll = 0
  }

  // A new correction can sort ahead of the selected one on any refresh.
  function evidenceIndex(row: Lesson): number {
    const selected = row.evidence.findIndex(item => item.id === selectedFinding)
    if (selected >= 0) return selected
    const query = search.trim().toLowerCase()
    return query ? Math.max(0, row.evidence.findIndex(item => matchesEvidence(item, query))) : 0
  }

  function listed(board: Board) {
    const query = search.trim().toLowerCase()
    const rows = board.rows.filter(row => matches(row, filter, query))
    const index = Math.max(0, rows.findIndex(row => row.key === key))
    return { rows, index, row: rows[index] }
  }

  function control(hit: Exclude<Hit, number | "detail">, board: Board): void {
    if (typeof hit === "object") filter = hit.filter
    if (hit === "project") scope = board.projects[scope === null ? 0 : board.projects.indexOf(scope) + 1] ?? null
    if (hit === "filter") filter = filters[(filters.indexOf(filter) + 1) % filters.length] ?? "All lessons"
    searching = hit === "search"
    expanded = false
    choose(undefined)
    offset = 0
  }

  function drawControls(frame: Frame, body: Rect, board: Board, look: Inks): Rect {
    let x = body.x
    const y = body.y
    const compact = body.columns < 48
    const chip = (hit: Hit, label: string, active: boolean, limit: number) => {
      const value = truncate(compact ? label : ` ${label} `, Math.max(1, limit))
      const rect = { x, y, columns: value.length, rows: 1 }
      hits.add(rect, hit)
      text(frame, x, y, value, active ? look.inverted : look.tag, body)
      x += rect.columns + 1
    }
    const limit = compact ? Math.floor((body.columns - 10) / 2) : Math.max(18, Math.floor(body.columns / 3))
    chip("project", `[p] ${scope === null ? "All projects" : scopeName(scope)}`, scope !== null, limit)
    chip("filter", `[f] ${filter}`, filter !== "All lessons", limit)
    chip("search", `/ ${searching ? search + "▏" : search || "Search"}`, searching || !!search, body.x + body.columns - x)
    if (body.x + body.columns - x > 13) text(frame, body.x + body.columns - 11, y, "All history", look.muted, body)
    x = body.x
    let line = y + 2
    for (const [label, style, mode] of totals(board, look)) {
      if (x > body.x && x + label.length > body.x + body.columns) {
        x = body.x
        line++
      }
      hits.add({ x, y: line, columns: label.length, rows: 1 }, { filter: mode })
      text(frame, x, line, label, style, body)
      x += label.length + 2
    }
    return { ...body, y: line + 2, rows: body.y + body.rows - line - 2 }
  }

  return {
    id: "learning",
    label(snapshot) {
      const board = snapshot && boardFor(snapshot, null)
      return { text: "Learning", alert: !!snapshot && (!board || board.rows.some(row => row.attention)) }
    },
    onReload: () => boards.clear(),
    takesAllKeys: () => searching,
    hint(columns) {
      if (empty) return "r refresh · q quit"
      if (searching) return columns >= 39 ? "Type to search · Enter keep · Esc clear" : "Esc clear"
      if (expanded && columns < 20) return "Esc back · PgDn"
      if (expanded) return columns >= 42 ? "Esc back · [ ] evidence · o run · PgUp/Dn" : "Esc back · PgUp/Dn"
      if (columns < 20) return "Enter · q quit"
      if (columns < 41) return "Enter view · q quit"
      if (small || columns < 65) return "↑↓ move · Enter view · Esc clear · q quit"
      return "↑↓ select · Enter expand · [ ] evidence · o run · PgDn · q quit"
    },

    render(frame, body, { snapshot, host, look }) {
      hits.clear()
      const history = snapshot.learning
      small = body.columns < 96
      empty = !history.ok || !history.value.entries.length
      if (empty) {
        searching = expanded = false
        scope = null
        search = ""
        filter = "All lessons"
        choose(undefined)
      }
      if (!history.ok) return drawMessage(frame, body, look, "Can't read learning history", history.error)
      if (history.value.legacy) return drawMessage(frame, body, look, "Learning",
        `${amount(history.value.legacy, "saved correction")} ready to import. Open $home once, then press r. This screen leaves the database unchanged.`)
      if (empty) return drawEmpty(frame, body, look)
      const board = boardFor(snapshot, scope)
      if (!board) return
      const { rows, row, index } = listed(board)
      choose(row)
      const main = drawControls(frame, body, board, look)
      if (main.rows < 6 || body.columns < 30) {
        hits.clear()
        fill(frame, body, look.plain)
        text(frame, body.x, body.y, truncate("Use a larger terminal.", body.columns), look.amber, body)
        return
      }
      if (!row) return drawMessage(frame, main, look, "No matches", "Press Esc to show all lessons and projects.")
      const evidence = evidenceIndex(row)
      selectedFinding = row.evidence[evidence]?.id ?? null
      const [left, detail] = expanded || small ? [main, main] : split(main, "columns", [Math.floor(main.columns * 0.42), -1], 1)
      if (!left || !detail) return
      if (!expanded) {
        const hasFixes = board.proposed + board.shipped + board.reopened > 0
        const [list, summary] = left.columns >= 46 && left.rows >= 21 && hasFixes ? split(left, "rows", [-1, 9]) : [left]
        if (!list) return
        if (summary) drawPrevention(frame, summary, board, look)
        drawPanel(frame, list, look, "Lessons", `${index + 1}/${rows.length} · Enter details`, true)
        const visible = Math.floor((list.rows - 4) / 2)
        offset = listOffset(index, offset, rows.length, visible)
        rows.slice(offset, offset + visible).forEach((item, i) => {
          const rect = { x: list.x + 1, y: list.y + 3 + i * 2, columns: list.columns - 2, rows: 2 }
          hits.add(rect, offset + i)
          drawLessonRow(frame, rect, item, offset + i === index, snapshot.loadedAtMs, look)
        })
      }
      if (expanded || !small) {
        hits.add(detail, "detail")
        page = Math.max(1, detail.rows - 4)
        scroll = drawLesson(frame, detail, look, row, evidence, scroll, host.bloodflow)
      }
    },

    handleKey(input, _frame, { snapshot, host }) {
      const board = boardFor(snapshot, scope)
      if (!board || !board.projects.length) return false
      if (searching) {
        if (input.name === "escape") search = ""
        if (input.name === "enter" || input.name === "escape") searching = false
        else {
          const next = editText(search, input)
          if (next !== null) {
            search = next.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 120)
            selectedFinding = null
            scroll = 0
          }
        }
        return true
      }
      const { rows, row, index } = listed(board)
      const delta = stepOfKey(input)
      if (delta) choose(rows[clampIndex(index + delta, rows.length)])
      else if (matchesShortcut(input, "p")) control("project", board)
      else if (matchesShortcut(input, "f")) control("filter", board)
      else if (matchesShortcut(input, "/")) control("search", board)
      else if (input.name === "escape") {
        if (expanded) expanded = false
        else {
          scope = null
          filter = "All lessons"
          search = ""
        }
      } else if (!row) return false
      else if (input.name === "enter") expanded = !expanded
      else if (input.name === "pageup" || input.name === "pagedown") {
        if (small && !expanded) expanded = true
        else scroll = Math.max(0, scroll + (input.name === "pageup" ? -page : page))
      } else if (input.text === "[" || input.text === "]") {
        const n = row.evidence.length
        const next = (evidenceIndex(row) + (input.text === "[" ? n - 1 : 1)) % n
        selectedFinding = row.evidence[next]?.id ?? null
        if (small) expanded = true
        scroll = 0
      } else if (matchesShortcut(input, "o")) {
        const id = row.evidence[evidenceIndex(row)]?.run
        if (id && snapshot.runs.some(run => run.id === id)) host.openRun(id)
        else host.toast("This observation has no saved run.")
      } else return false
      return true
    },

    handleMouse(mouse, { snapshot }) {
      const board = boardFor(snapshot, scope)
      if (!board) return false
      const hit = hits.at(mouse.x, mouse.y)
      const { rows, index } = listed(board)
      if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
        const delta = mouse.action === "scroll-up" ? -1 : 1
        if (hit === "detail") scroll = Math.max(0, scroll + delta * Math.min(page, 3))
        else choose(rows[clampIndex(index + delta, rows.length)])
      } else if (mouse.action !== "press" || mouse.button !== "left" || hit === null) return false
      else if (typeof hit === "number") {
        choose(rows[hit])
        if (small) expanded = true
      } else if (hit === "detail") expanded = !expanded
      else control(hit, board)
      return true
    },
  }
}
