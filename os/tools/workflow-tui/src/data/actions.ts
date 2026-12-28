import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { err, ok, type Result } from "../domain/types.ts"
import { asRecord, asText, errorText, parseJson } from "./record.ts"

/** What the dashboard can ask of bloodflow. */
export type RunAction =
  | { readonly kind: "answer"; readonly runId: string; readonly step: number; readonly value: string }
  | { readonly kind: "resume"; readonly runId: string; readonly force: boolean }
  | { readonly kind: "redeliver"; readonly step: number; readonly runId: string }
  | { readonly kind: "cancel"; readonly runId: string }
  | { readonly kind: "approve"; readonly workflow: string; readonly version: number }

/** Starts a program with a list of arguments. The tests put a recorder here. */
export type CommandRunner = (program: string, args: readonly string[]) => Promise<unknown>

export interface WorkflowActions {
  readonly readOnly: boolean
  /** The path of `os/bin/bloodflow`, for the commands that a person copies. */
  readonly bloodflow: string
  readonly perform: (action: RunAction) => Promise<Result<string, string>>
  readonly openUrl: (url: string) => Promise<Result<string, string>>
  readonly openThread: (threadId: string) => Promise<Result<string, string>>
}

export interface ActionOptions {
  readonly readOnly: boolean
  readonly bloodflow: string
  /** The database of T3 Code. The ID of this computer in T3 Code is in a file next to it. */
  readonly threadsDb: string
  readonly runner?: CommandRunner
}

export const READ_ONLY = "The dashboard is read-only. Start it without --read-only to change a run."

// A cancel waits 5 seconds for the driver to stop, and then ends it.
const execFileAsync = promisify(execFile)
const defaultRunner: CommandRunner = (program, args) => execFileAsync(program, [...args], { timeout: 30_000 })

function commandOf(action: RunAction): { readonly args: readonly string[]; readonly done: string } {
  switch (action.kind) {
    case "answer":
      // One argument, because a value that starts with a hyphen looks like an option.
      return { args: ["answer", action.runId, "--step", String(action.step), `--value=${action.value}`, "--detach"], done: "The answer is in, and bloodflow started the run again." }
    case "resume":
      return { args: ["resume", action.runId, ...(action.force ? ["--force"] : []), "--detach"], done: "bloodflow started the run again." }
    case "redeliver":
      return { args: ["redeliver", action.runId, "--step", String(action.step)], done: "The message was delivered." }
    case "cancel":
      return { args: ["cancel", action.runId], done: "The run is cancelled." }
    case "approve":
      return { args: ["approve", action.workflow, "--version", String(action.version)], done: `New runs of ${action.workflow} use version ${action.version}.` }
  }
}

export function createActions({ readOnly, bloodflow, threadsDb, runner = defaultRunner }: ActionOptions): WorkflowActions {
  async function open(target: string): Promise<Result<string, string>> {
    try {
      await runner(process.platform === "darwin" ? "open" : "xdg-open", [target])
      return ok(`Opened ${target}`)
    } catch (cause) {
      return err(`Couldn't open ${target}. ${errorText(cause)}`)
    }
  }

  return {
    readOnly,
    bloodflow,
    async perform(action) {
      if (readOnly) return err(READ_ONLY)
      const { args, done } = commandOf(action)
      try {
        await runner(bloodflow, args)
        return ok(done)
      } catch (cause) {
        // bloodflow writes its reason as JSON on stderr.
        const { message } = asRecord(parseJson(asRecord(cause).stderr))
        return err(asText(message) || `bloodflow ${action.kind} failed. ${errorText(cause)}`)
      }
    },
    openUrl: async (url) => (url.startsWith("https://") ? open(url) : err(`The dashboard opens only https links, not ${url}.`)),
    async openThread(threadId) {
      const file = path.join(path.dirname(threadsDb), "environment-id")
      try {
        const environment = fs.readFileSync(file, "utf8").trim()
        return await open(`t3code://threads/${encodeURIComponent(environment)}/${encodeURIComponent(threadId)}`)
      } catch (cause) {
        return err(`Couldn't read ${file}. ${errorText(cause)}`)
      }
    },
  }
}
