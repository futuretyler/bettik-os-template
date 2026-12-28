import fs from "node:fs"
import type { DatabaseSync } from "node:sqlite"
import { readBoard } from "../../../home/dashboard.mjs"
import type { HomeBoard, HomeItem } from "../domain/types.ts"
import { asNumber, asRecord, asText } from "./record.ts"

const rows = (input: unknown) => Array.isArray(input) ? input.map(asRecord) : []
const sentence = (input: unknown) => asText(input).replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()

/** Read the same task states as the home commands, without opening another connection or running migrations. */
export function homeBoard(db: DatabaseSync | null, projectsPath: string | undefined): HomeBoard {
  const names = projectsPath && fs.existsSync(projectsPath)
    ? fs.readdirSync(projectsPath, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith(".")).map(entry => entry.name).sort()
    : []
  const data = asRecord(db ? readBoard(db, names) : { projects: names.map(name => ({ name })) })
  const items: HomeItem[] = []
  for (const row of rows(data.missed)) {
    const step = asNumber(row.step)
    const runId = asText(row.run)
    if (!Number.isSafeInteger(step) || step < 1 || !runId) continue
    const retry = row.status === "missed"
    const about = retry ? "Press m to retry delivery to the original caller." : row.status === "sending"
      ? "Delivery in progress." : "Check the original thread. Use redeliver with --confirm-sent or --confirm-unsent."
    items.push({
      kind: "message", title: `Missed message · ${sentence(row.workflow)}`, urgent: true,
      detail: `${sentence(row.title)}\nStep ${step} · ${asNumber(row.attempts)} retries\n${about}`, runId, step, retry,
    })
  }
  for (const row of rows(data.decisions)) {
    items.push({ kind: "decision", title: `Decision ${asNumber(row.id)} · ${sentence(row.target)} · ${sentence(row.question)}`,
      urgent: true, detail: `${sentence(row.question)}\nRecord the answer with os decide ${asNumber(row.id)} "answer"` })
  }
  for (const row of rows(data.inbox)) {
    items.push({ kind: "idea", title: `Idea ${asNumber(row.id)} · ${sentence(row.text)}`,
      urgent: false, detail: `${sentence(row.text)}\nRoute with os task add TARGET --from ${asNumber(row.id)} --done "test"` })
  }
  for (const row of rows(data.projects)) {
    const name = sentence(row.name)
    const owner = sentence(row.owner) || "unclaimed"
    const paused = sentence(row.paused)
    items.push({ kind: "project", title: `${name} · ${paused ? "Paused · " + paused : owner}`, urgent: false,
      detail: [name, `Owner · ${owner}`, `Scope · ${sentence(row.scope) || "all"}`, paused, sentence(row.handoff)].filter(Boolean).join("\n") })
  }
  for (const row of rows(data.tasks)) {
    if (row.state === "done") continue
    const state = sentence(row.blocked) || (row.state === "working" && sentence(row.runStatus)) || sentence(row.state)
    const label = `#${asNumber(row.id)} ${sentence(row.title)}`
    items.push({ kind: "task", title: `${sentence(row.target)} · ${label} · ${state}`, urgent: row.state === "failed" || Boolean(row.blocked),
      detail: [label, sentence(row.workflow), state, sentence(row.criteria), `Next · ${sentence(row.next)}`].join("\n"),
      runId: asText(row.run) || null })
  }
  const capacity = asNumber(data.maximum)
  return { items, note: [capacity > 0 && `${asNumber(data.active)}/${capacity} agents`, sentence(data.pause)].filter(Boolean).join(" · ") }
}
