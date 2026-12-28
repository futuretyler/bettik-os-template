import type { Frame, Key, Rect } from "tui"
import type { OverviewAnalytics } from "../domain/analytics.ts"
import type { DashboardSnapshot, PendingVersion, TabId, WorkflowRun } from "../domain/types.ts"
import type { Inks } from "../render/theme.ts"

/** A question to the person before the dashboard changes something. */
export type Request =
  | { readonly kind: "answer" | "resume" | "force" | "cancel"; readonly run: WorkflowRun }
  | { readonly kind: "redeliver"; readonly run: WorkflowRun; readonly step: number }
  | { readonly kind: "approve"; readonly version: PendingVersion }

/** What a tab can ask of the dashboard around it. */
export interface TabHost {
  readonly readOnly: boolean
  /** The command that a person can type for bloodflow. */
  readonly bloodflow: string
  readonly openRun: (runId: string) => void
  readonly openPull: (run: WorkflowRun | null) => void
  readonly openThread: (threadId: string) => void
  /** Shows a dialog for the request. In read-only mode, or when the run is in another state, it says why not. */
  readonly ask: (request: Request) => void
  readonly toast: (message: string, kind?: "info" | "ok" | "err") => void
}

export interface TabContext {
  readonly snapshot: DashboardSnapshot
  readonly analytics: OverviewAnalytics
  readonly look: Inks
  readonly host: TabHost
}

export interface DashboardTab {
  readonly id: TabId
  readonly label: (snapshot: DashboardSnapshot | null) => { readonly text: string; readonly alert?: boolean }
  readonly hint: (columns: number) => string
  /** True while the tab takes each key, such as during a search. */
  readonly takesAllKeys?: () => boolean
  readonly render: (frame: Frame, body: Rect, context: TabContext) => void
  /** Gives back true when the tab used the key. */
  readonly handleKey: (key: Key, frame: Frame, context: TabContext) => boolean
  readonly handleMouse: (mouse: NonNullable<Key["mouse"]>, context: TabContext) => boolean
  readonly onReload?: () => void
}

/** The text after a key, or null when the key does not change a text. A paste becomes one line. */
export function editText(value: string, key: Key): string | null {
  if (key.name === "backspace") return Array.from(value).slice(0, -1).join("")
  if (key.name === "paste") return value + (key.text ?? "").replace(/\s*[\r\n]+\s*/g, " ")
  return key.name === "char" && key.text && !key.ctrl && !key.alt ? value + key.text : null
}

/** How many rows a key moves a selection, or 0. */
export function stepOfKey(key: Key): number {
  const plain = !key.ctrl && !key.alt
  if (key.name === "down" || (plain && key.text === "j")) return 1
  return key.name === "up" || (plain && key.text === "k") ? -1 : 0
}
