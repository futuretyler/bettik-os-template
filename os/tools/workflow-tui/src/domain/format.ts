/** Formats large token counts cleanly (e.g., `1.42B`, `48.2M`, `310K`). */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) {
    return `${(tokens / 1_000_000_000).toFixed(2)}B`
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`
  }
  return String(Math.round(tokens))
}

/** Formats elapsed time relative to `nowMs` (e.g., `14s ago`, `8m ago`, `3h ago`, `2d ago`). */
export function formatAge(timestampMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) {
    return `${diffSec}s ago`
  }
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) {
    return `${mins}m ago`
  }
  const hours = Math.floor(mins / 60)
  if (hours < 48) {
    return `${hours}h ago`
  }
  return `${Math.floor(hours / 24)}d ago`
}

/** Formats a duration in seconds as `12s`, `4.2m`, or `1h 18m`. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) {
    return "open"
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`
  }
  const mins = seconds / 60
  if (mins < 60) {
    return `${mins.toFixed(1)}m`
  }
  const wholeMins = Math.round(mins)
  return `${Math.floor(wholeMins / 60)}h ${wholeMins % 60}m`
}
