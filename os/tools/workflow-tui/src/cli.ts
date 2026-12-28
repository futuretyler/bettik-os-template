import { parseArgs } from "node:util"
import { errorText } from "./data/record.ts"
import { err, ok, TAB_IDS, TIME_WINDOWS, type Result, type TabId, type TimeWindow } from "./domain/types.ts"

export const HELP = `Shows Bloodflow runs, project work and lessons across projects.

Usage: os/bin/tui [options]

  --window <24h|7d|all>              The time that the Overview covers. Default: 7d
  --tab <name>                       ${TAB_IDS.join(", ")}
                                     Default: overview
  --read-only                        Turn off each action
  --refresh <seconds>                How often to read the runs again. 0 turns it off. Default: 5
  --fps <1-120>                      The most frames in a second. Default: 30
  -h, --help                         Show this text

PERSONAL_BLOODFLOW_HOME names another folder for the runs. T3_STATE_DB names another database of T3 Code.`

export interface CliOptions {
  readonly window: TimeWindow
  readonly tab: TabId
  readonly readOnly: boolean
  readonly refreshSeconds: number
  readonly fps: number
  readonly help: boolean
}

export function parseCli(args: readonly string[]): Result<CliOptions, string> {
  let values
  try {
    ;({ values } = parseArgs({
      args: [...args],
      options: {
        window: { type: "string", default: "7d" },
        tab: { type: "string", default: "overview" },
        "read-only": { type: "boolean", default: false },
        refresh: { type: "string", default: "5" },
        fps: { type: "string", default: "30" },
        help: { type: "boolean", short: "h", default: false },
      },
    }))
  } catch (cause) {
    return err(errorText(cause))
  }
  const window = TIME_WINDOWS.find((name) => name === values.window)
  const tab = TAB_IDS.find((name) => name === values.tab)
  const refreshSeconds = Number(values.refresh || "x")
  const fps = Number(values.fps)
  if (!window) return err(`--window takes ${TIME_WINDOWS.join(", ")}, not ${values.window}.`)
  if (!tab) return err(`--tab takes ${TAB_IDS.join(", ")}, not ${values.tab}.`)
  if (!(refreshSeconds >= 0 && refreshSeconds <= 86_400)) return err(`--refresh takes a number of seconds, not ${values.refresh}.`)
  if (!(Number.isInteger(fps) && fps >= 1 && fps <= 120)) return err(`--fps takes a number from 1 to 120, not ${values.fps}.`)
  return ok({ window, tab, readOnly: values["read-only"], refreshSeconds, fps, help: values.help })
}
