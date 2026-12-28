import { matchesShortcut, split, text, truncate, type Frame, type Rect } from "tui"
import { formatAge } from "../domain/format.ts"
import { needsYou, subjectOf, type NeedsYouItem } from "../domain/queries.ts"
import type { PendingVersion, Result, WorkflowRun } from "../domain/types.ts"
import { drawPanel, fill } from "../render/chrome.ts"
import { toneInk, type Inks, type Tone } from "../render/theme.ts"
import { clampIndex, createHitMap, createReportView, drawText, listOffset, wrapText, type StyledLine } from "../render/viewport.ts"
import { stepOfKey, type DashboardTab, type TabHost } from "./tab.ts"

interface Choice {
  readonly label: string
  readonly about: string
  readonly changes: boolean
  readonly run: (host: TabHost) => void
}

type Hit = { readonly kind: "item" | "choice"; readonly index: number }

function choicesOf(item: NeedsYouItem): readonly Choice[] {
  if (item.kind === "version") {
    const { version } = item
    return [{ label: "Approve", about: `New runs then use version ${version.number}.`, changes: true, run: (host) => host.ask({ kind: "approve", version }) }]
  }
  const { run } = item
  const ask = (kind: "answer" | "resume" | "force" | "cancel") => (host: TabHost) => host.ask({ kind, run })
  const open: Choice = { label: "Open the run", about: "Shows its steps in the Runs tab.", changes: false, run: (host) => host.openRun(run.id) }
  const cancel: Choice = { label: "Cancel", about: "Ends the run.", changes: true, run: ask("cancel") }
  switch (run.state) {
    case "waiting":
      return [{ label: "Answer", about: "Type the answer, and the run goes on.", changes: true, run: ask("answer") }, open, cancel]
    case "running":
    case "watching":
      return [{ label: "Open the pull request", about: "Shows it in the browser.", changes: false, run: (host) => host.openPull(run) }, open, cancel]
    case "failed":
      return [open]
    default:
      return [
        { label: "Resume", about: "Goes on after the last finished step.", changes: true, run: ask("resume") },
        { label: "Resume with --force", about: "Does the open step again, so its work can be done two times.", changes: true, run: ask("force") },
        open,
        cancel,
      ]
  }
}

const MARKS: Readonly<Partial<Record<string, readonly [string, Tone]>>> = { waiting: ["●", "amber"], running: ["●", "amber"], watching: ["●", "amber"], interrupted: ["■", "amber"], stuck: ["■", "red"], failed: ["✕", "red"] }

function osCommandOf(bloodflow: string): string {
  return bloodflow.endsWith("/bloodflow") ? `${bloodflow.slice(0, -"/bloodflow".length)}/os` : "os/bin/os"
}

function versionLines({ workflow, number, description, activeNumber, corrections, trials }: PendingVersion, bloodflow: string, width: number, look: Inks): readonly StyledLine[] {
  const section = (title: string, body: string) => [{ text: title, style: look.bold }, ...wrapText(body, width, look.plain), { text: "", style: look.plain }]
  const osCommand = osCommandOf(bloodflow)
  return [
    ...section("What it does", description || "The version has no description."),
    ...(corrections.length > 0 ? section("Corrections that it is for", corrections.map((line) => `• ${line}`).join("\n")) : []),
    ...section("Trials", trials > 0 ? `${trials} past runs were tried with it.` : "No past run was tried with it yet."),
    ...(activeNumber !== null || corrections.length ? section("Regression checks",
      `${osCommand} eval check ${workflow} --version ${number}`) : []),
    ...section("Check the saved source", `${bloodflow} source ${workflow} --version ${number}`),
    ...section("Before you approve", activeNumber === null ? "No version is active. Approval starts no runs." : `To compare it with version ${activeNumber}, start ${bloodflow} serve and open the page of ${workflow}.`),
  ]
}

function runLines(run: WorkflowRun, width: number, look: Inks): readonly StyledLine[] {
  const section = (title: string, body: string | null | undefined, style: number) =>
    body ? [{ text: title, style: look.bold }, ...wrapText(body, width, style), { text: "", style }] : []
  const calls = run.state === "running" || run.state === "watching"
  const last = calls ? undefined : run.steps.at(-1)
  const reason = run.detail ?? (run.state === "interrupted" ? "The process of this run is gone. The computer restarted, or something ended it." : null)
  return [
    ...section("Question", run.question?.text, look.plain),
    ...section(run.state === "failed" ? "Why it failed" : "Why it stopped", run.question ? null : reason, look.red),
    ...section(`Last step: ${last?.name}`, last && last.kind !== "ask" ? last.detail : null, look.muted),
    ...section("Message", run.message, calls ? look.plain : look.muted),
    ...section("Pull request", run.pull?.url, look.blue),
  ]
}

export function createNeedsYouTab(readReport: (reportPath: string) => Result<string, string>): DashboardTab {
  const report = createReportView(readReport)
  const hits = createHitMap<Hit>()
  let selectedKey = ""
  let index = 0
  let offset = 0
  let choice = 0
  let scroll = 0
  let showReport = false

  const keyOf = (item: NeedsYouItem) => (item.kind === "run" ? item.run.id : `${item.version.workflow}@${item.version.number}`)

  function select(items: readonly NeedsYouItem[], next: number): void {
    index = clampIndex(next, items.length)
    const item = items[index]
    const key = item ? keyOf(item) : ""
    if (key === selectedKey) return
    selectedKey = key
    choice = 0
    scroll = 0
    showReport = false
  }

  /** Finds the selected item again after a reload. When it is gone, the item at its place takes over. */
  function follow(items: readonly NeedsYouItem[]): NeedsYouItem | undefined {
    const found = items.findIndex((item) => keyOf(item) === selectedKey)
    select(items, found >= 0 ? found : index)
    return items[index]
  }

  function drawQueue(frame: Frame, rect: Rect, items: readonly NeedsYouItem[], nowMs: number, look: Inks): void {
    drawPanel(frame, rect, look, `Needs you (${items.length})`, "[ ] switch")
    const rows = rect.rows - 4
    offset = listOffset(index, offset, items.length, rows)
    items.slice(offset, offset + rows).forEach((item, row) => {
      const y = rect.y + 3 + row
      const selected = offset + row === index
      hits.add({ ...rect, y, rows: 1 }, { kind: "item", index: offset + row })
      if (selected) fill(frame, { x: rect.x + 1, y, columns: rect.columns - 2, rows: 1 }, look.selected.plain)
      const [mark, tone] = (item.kind === "run" ? MARKS[item.run.state] : null) ?? ["◆", "teal"]
      const label = item.kind === "run" ? `${subjectOf(item.run) ?? item.run.title} · ${item.run.workflow}` : `${item.version.workflow} v${item.version.number}`
      const age = formatAge(item.kind === "run" ? item.run.updatedMs : item.version.createdMs, nowMs)
      text(frame, rect.x + 2, y, mark, toneInk(look, tone, selected), rect)
      text(frame, rect.x + 4, y, truncate(label, rect.columns - age.length - 7), toneInk(look, "plain", selected), rect)
      text(frame, rect.x + rect.columns - age.length - 2, y, age, toneInk(look, "faint", selected), rect)
    })
  }

  return {
    id: "needs-you",
    label(snapshot) {
      const items = snapshot ? needsYou(snapshot) : []
      // A failure and a new version can wait. A run that stopped cannot.
      const urgent = items.some((item) => item.kind === "run" && item.run.state !== "failed")
      return { text: items.length > 0 ? `Needs You ${items.length}` : "Needs You", alert: urgent }
    },
    hint: () => "[ ] item · ↑↓ action · Enter do it · m report · o PR · x cancel · u resume · PgUp/PgDn scroll · q quit",
    onReload: report.forget,

    render(frame, body, { snapshot, look, host }) {
      hits.clear()
      const items = needsYou(snapshot)
      const item = follow(items)
      if (!item) {
        drawPanel(frame, body, look, "Needs you")
        text(frame, body.x + 2, body.y + 4, " ALL CLEAR ", look.greenFill, body)
        const about = "Questions, pull requests that you can merge, stopped runs, new failures and new versions of workflows show here."
        drawText(frame, { x: body.x + 2, y: body.y + 6, columns: body.columns - 4, rows: 2 }, wrapText(about, body.columns - 4, look.muted), 0)
        return
      }
      // A small screen has no room for the list, so the title of the item says how many there are.
      const small = body.columns < 106 && body.rows < 30
      const [queue, main] = small ? [null, body] : body.columns >= 106 ? split(body, "columns", [38, -1], 1) : split(body, "rows", [9, -1], 1)
      if (!main) return
      const choices = choicesOf(item)
      choice = clampIndex(choice, choices.length)
      const [detail, action] = split(main, "rows", [-1, choices.length + 4], 1)
      if (!detail || !action) return
      if (queue) drawQueue(frame, queue, items, snapshot.loadedAtMs, look)

      const run = item.kind === "run" ? item.run : null
      const title = run ? run.title : `${item.kind === "version" ? item.version.workflow : ""} has a new version`
      const notes = [run?.reportPath ? (showReport ? "[m] summary" : "[m] report") : "", small ? `[ ] ${index + 1} of ${items.length}` : ""]
      drawPanel(frame, detail, look, title, notes.filter(Boolean).join(" · "))
      const content = { x: detail.x + 2, y: detail.y + 3, columns: detail.columns - 4, rows: detail.rows - 4 }
      if (showReport) scroll = report.draw(frame, content, run?.reportPath ?? null, scroll, look.muted)
      else {
        const lines = item.kind === "run" ? runLines(item.run, content.columns, look) : versionLines(item.version, host.bloodflow, content.columns, look)
        scroll = drawText(frame, content, lines, scroll)
      }

      drawPanel(frame, action, look, "What to do", "↑↓ choose · Enter", true)
      const widest = Math.max(...choices.map(({ label }) => label.length))
      choices.forEach(({ label, about, changes }, row) => {
        const y = action.y + 3 + row
        const selected = row === choice
        const off = changes && host.readOnly
        hits.add({ ...action, y, rows: 1 }, { kind: "choice", index: row })
        if (selected) fill(frame, { x: action.x + 1, y, columns: action.columns - 2, rows: 1 }, look.selected.plain)
        text(frame, action.x + 2, y, `${selected ? "▸" : " "} ${label}`, toneInk(look, off ? "faint" : "blue", selected), action)
        const x = action.x + widest + 6
        text(frame, x, y, truncate(off ? "Off in read-only mode." : about, Math.max(1, action.x + action.columns - x - 2)), toneInk(look, "muted", selected), action)
      })
    },

    handleKey(key, _frame, { snapshot, host }) {
      const items = needsYou(snapshot)
      const item = follow(items)
      if (!item) return false
      const run = item.kind === "run" ? item.run : null
      const choices = choicesOf(item)
      const move = stepOfKey(key)
      if (move !== 0) choice = clampIndex(choice + move, choices.length)
      else if (key.text === "]") select(items, index + 1)
      else if (key.text === "[") select(items, index - 1)
      else if (key.name === "enter") choices[choice]?.run(host)
      else if (key.name === "pagedown") scroll += 8
      else if (key.name === "pageup") scroll = Math.max(0, scroll - 8)
      else if (matchesShortcut(key, "o")) host.openPull(run)
      else if (matchesShortcut(key, "m") && run) {
        showReport = !showReport
        scroll = 0
      } else if (matchesShortcut(key, "x") && run) host.ask({ kind: "cancel", run })
      else if (matchesShortcut(key, "u") && run) host.ask({ kind: "resume", run })
      else return false
      return true
    },

    handleMouse(mouse, { snapshot, host }) {
      if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
        scroll = Math.max(0, scroll + (mouse.action === "scroll-down" ? 3 : -3))
        return true
      }
      const hit = mouse.action === "press" && mouse.button === "left" ? hits.at(mouse.x, mouse.y) : null
      const items = needsYou(snapshot)
      if (hit?.kind === "item") select(items, hit.index)
      else if (hit?.kind === "choice") {
        const item = follow(items)
        choice = hit.index
        if (item) choicesOf(item)[choice]?.run(host)
      }
      return hit !== null
    },
  }
}
