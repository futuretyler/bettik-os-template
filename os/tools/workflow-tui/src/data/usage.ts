import fs from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { asNumber, asRecord, asText } from "./record.ts"
import { addTokens, EMPTY_TOKENS, type TokenUsage } from "../domain/types.ts"

/** One turn of an agent in T3 Code. */
export interface Turn {
  readonly startedMs: number
  readonly model: string
  readonly tokens: TokenUsage
}

/**
 * Reads the turns of each session that is a thread of T3 Code. The turns of its subagents count for the thread. It
 * finds none when the database is absent or has another form, because the form belongs to T3 Code and can change.
 */
export function readTurns(dbPath: string, sessions: readonly string[]): ReadonlyMap<string, readonly Turn[]> {
  if (!fs.existsSync(dbPath)) return new Map()
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 })
    const found = db
      .prepare(
        `SELECT thread_id, json_extract(payload_json, '$.modelSelection.model') AS model
        FROM orchestration_v2_projection_threads WHERE thread_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(sessions))
      .map(asRecord)
    const turns = new Map<string, Turn[]>(found.map((row) => [asText(row.thread_id), []]))
    const modelOf = new Map(found.map((row) => [asText(row.thread_id), asText(row.model)]))
    const rows = db
      .prepare(
        `WITH members (root, thread) AS (
          SELECT value, value FROM json_each(?1)
          UNION
          SELECT thread_id, child_thread_id FROM orchestration_v2_projection_subagents
          WHERE thread_id IN (SELECT value FROM json_each(?1)) AND child_thread_id IS NOT NULL
        )
        SELECT root, started_at,
          coalesce(json_extract(payload_json, '$.model'), json_extract(payload_json, '$.turnTokenUsage.models[0]')) AS model,
          json_extract(payload_json, '$.turnTokenUsage.inputTokens') AS input,
          json_extract(payload_json, '$.turnTokenUsage.cachedInputTokens') AS cached,
          json_extract(payload_json, '$.turnTokenUsage.outputTokens') AS output,
          json_extract(payload_json, '$.turnTokenUsage.otherUsage.inputTokens') AS other_input,
          json_extract(payload_json, '$.turnTokenUsage.otherUsage.outputTokens') AS other_output,
          json_extract(payload_json, '$.turnTokenUsage.usageStatus') AS status
        FROM members JOIN orchestration_v2_projection_provider_turns ON thread_id = thread
        WHERE started_at IS NOT NULL`,
      )
      .all(JSON.stringify([...turns.keys()]))
    for (const row of rows.map(asRecord)) {
      const root = asText(row.root)
      const input = asNumber(row.input)
      const cached = asNumber(row.cached)
      turns.get(root)?.push({
        startedMs: Date.parse(asText(row.started_at)),
        model: asText(row.model) || modelOf.get(root) || "unknown",
        tokens: {
          // `inputTokens` holds only the main agent of the turn. T3 Code gives the rest of the count, with no cache split, as `otherUsage`.
          input: input + asNumber(row.other_input),
          cached,
          uncached: Math.max(0, input - cached),
          output: asNumber(row.output) + asNumber(row.other_output),
          turns: 1,
          incompleteTurns: row.status === "complete" ? 0 : 1,
        },
      })
    }
    return turns
  } catch {
    return new Map()
  } finally {
    db?.close()
  }
}

/** Sums the turns that started in a step, for each model. A session can go on in a later step, so the time decides. */
export function usageOfStep(turns: readonly Turn[], startedMs: number, endedMs: number | null): ReadonlyMap<string, TokenUsage> {
  const byModel = new Map<string, TokenUsage>()
  for (const turn of turns) {
    if (turn.startedMs < startedMs || (endedMs !== null && turn.startedMs > endedMs)) continue
    byModel.set(turn.model, addTokens(byModel.get(turn.model) ?? EMPTY_TOKENS, turn.tokens))
  }
  return byModel
}
