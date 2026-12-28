/** Readers for values that come from a database or from JSON, whose types nobody checked. */

export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function asText(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

export function parseJson(text: unknown): unknown {
  try {
    return JSON.parse(asText(text))
  } catch {
    return null
  }
}

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
