import { matchesShortcut, text, truncate, type Frame, type Key, type Rect } from "tui"
import { READ_ONLY, type RunAction, type WorkflowActions } from "../data/actions.ts"
import { subjectOf, isLive } from "../domain/queries.ts"
import type { WorkflowRun } from "../domain/types.ts"
import { drawRule, drawSheet } from "../render/chrome.ts"
import type { Inks } from "../render/theme.ts"
import { drawText, wrapText } from "../render/viewport.ts"
import { editText, type Request, type TabHost } from "./tab.ts"

export interface Dialog {
  readonly isOpen: () => boolean
  readonly ask: TabHost["ask"]
  readonly render: (frame: Frame, body: Rect, look: Inks) => void
  readonly handleKey: (key: Key) => void
}

export interface DialogHost {
  readonly actions: WorkflowActions
  readonly toast: TabHost["toast"]
  readonly reload: () => void
  readonly redraw: () => void
  /** The run as the last reload found it. */
  readonly current: (runId: string) => WorkflowRun | undefined
}

/** The reason why the run cannot take the request now, or null. */
function refusal(request: Request): string | null {
  if (request.kind === "approve" || request.kind === "redeliver") return null
  const { state } = request.run
  switch (request.kind) {
    case "answer":
      return state === "waiting" ? null : "This run has no open question."
    case "cancel":
      return isLive(request.run) ? null : "This run ended, so nothing is left to cancel."
    default:
      return state === "stuck" || state === "interrupted" ? null : "Only a stuck or interrupted run can go on."
  }
}

const nameOf = (run: WorkflowRun): string => `${run.workflow} ${subjectOf(run) ?? run.id}`

function wording(request: Request): { readonly title: string; readonly body: string; readonly keys: string; readonly fill: "gold" | "redFill" | "greenFill" } {
  switch (request.kind) {
    case "answer":
      return { title: `Answer ${nameOf(request.run)}`, body: request.run.question?.text ?? "", keys: "Enter sends the answer · Esc goes back", fill: "gold" }
    case "resume":
      return {
        title: `Resume ${nameOf(request.run)}`,
        body: "The finished steps keep their results. The run stops again when nobody knows whether its open step was done.",
        keys: "Enter resumes · f resumes with --force · Esc goes back",
        fill: "gold",
      }
    case "force":
      return {
        title: `Resume ${nameOf(request.run)} with --force`,
        body: "This does the open step again, so its work can be done two times. Look first at what the step did.",
        keys: "Enter does the step again · Esc goes back",
        fill: "redFill",
      }
    case "cancel":
      return {
        title: `Cancel ${nameOf(request.run)}`,
        body: "The run ends and cannot go on later. An agent that works now goes on, so stop its thread in T3 Code too.",
        keys: "Enter cancels the run · Esc goes back",
        fill: "redFill",
      }
    case "redeliver":
      return {
        title: `Retry delivery · ${nameOf(request.run)}`,
        body: `Send the message from step ${request.step} to its original caller. No workflow step will run again.`,
        keys: "Enter sends · Esc goes back",
        fill: "gold",
      }
    case "approve":
      return {
        title: `Approve ${request.version.workflow} version ${request.version.number}`,
        body: request.version.activeNumber === null
          ? `Start using version ${request.version.number} for new runs. No version is active yet.`
          : `New runs then use version ${request.version.number} in place of version ${request.version.activeNumber}. Runs that started before keep their version.`,
        keys: "Enter approves · Esc goes back",
        fill: "greenFill",
      }
  }
}

function actionOf(request: Request, answer: string): RunAction {
  if (request.kind === "approve") return { kind: "approve", workflow: request.version.workflow, version: request.version.number }
  const runId = request.run.id
  if (request.kind === "redeliver") return { kind: "redeliver", runId, step: request.step }
  switch (request.kind) {
    case "answer":
      return { kind: "answer", runId, step: request.run.question?.step ?? 0, value: answer }
    case "cancel":
      return { kind: "cancel", runId }
    default:
      return { kind: "resume", runId, force: request.kind === "force" }
  }
}

/** The one place that starts an action. Each action needs the key that opens the dialog and then Enter. */
export function createDialog({ actions, toast, reload, redraw, current }: DialogHost): Dialog {
  let open: { request: Request; answer: string; busy: boolean; scroll: number; fault: string } | null = null

  /** Why the request is not for the run that the person read about any more, or an empty text. */
  function changed(request: Request): string {
    // A cancel is right in each step, and bloodflow refuses it when the run ended.
    if (request.kind === "approve" || request.kind === "cancel") return ""
    reload()
    const now = current(request.run.id)
    if (!now || (now.state === request.run.state && now.steps.length === request.run.steps.length)) return ""
    return `The run changed while this dialog was open, and its state is now ${now.state}. Go back and look at it again.`
  }

  async function submit(dialog: NonNullable<typeof open>): Promise<void> {
    dialog.scroll = 0
    dialog.fault = changed(dialog.request)
    if (dialog.fault) return
    dialog.busy = true
    redraw()
    const result = await actions.perform(actionOf(dialog.request, dialog.answer.trim()))
    dialog.busy = false
    if (result.ok) {
      open = null
      toast(result.value, "ok")
    } else {
      // The dialog stays after a failure, so a typed answer is not lost.
      dialog.fault = result.error
    }
    reload()
  }

  return {
    isOpen: () => open !== null,

    ask(request) {
      const why = actions.readOnly ? READ_ONLY : refusal(request)
      if (why) toast(why, actions.readOnly ? "err" : "info")
      else open = { request, answer: "", busy: false, scroll: 0, fault: "" }
    },

    render(frame, body, look) {
      if (!open) return
      const { title, body: message, keys, fill } = wording(open.request)
      const isAnswer = open.request.kind === "answer"
      const columns = Math.min(body.columns - 4, 78)
      const inner = columns - 4
      const fault = open.fault ? wrapText(`${open.fault}\n`, inner, look.redBold) : []
      const lines = [...fault, ...wrapText(message, inner, look.plain)]
      const around = isAnswer ? 8 : 6
      const rows = Math.min(body.rows, lines.length + around)
      const textRows = Math.max(0, rows - around)
      const rect = { x: body.x + Math.floor((body.columns - columns) / 2), y: body.y + Math.floor((body.rows - rows) / 2), columns, rows }
      const bottom = rect.y + rows - 2
      drawSheet(frame, rect, look)
      text(frame, rect.x + 2, rect.y + 1, ` ${truncate(title, inner - 2)} `, look[fill], rect)
      drawRule(frame, rect.x + 2, rect.y + 2, inner, look.rule, "dashed", rect)
      open.scroll = drawText(frame, { x: rect.x + 2, y: rect.y + 3, columns: inner, rows: textRows }, lines, open.scroll)
      const below = lines.length - open.scroll - textRows
      if (below > 0) text(frame, rect.x + 2, rect.y + 3 + textRows, truncate(`${below} more lines · PgDn`, inner), look.amber, rect)
      if (isAnswer) {
        // A long answer shows its end, where the person types.
        text(frame, rect.x + 2, bottom - 2, ` > ${open.answer.slice(-(inner - 5))}▏`.padEnd(inner), look.input, rect)
      }
      text(frame, rect.x + 2, bottom, open.busy ? "bloodflow is at work..." : truncate(keys, inner), look.faint, rect)
    },

    handleKey(key) {
      if (!open || open.busy) return
      const { request } = open
      if (key.name === "escape") {
        open = null
      } else if (key.name === "enter") {
        if (request.kind === "answer" && open.answer.trim() === "") toast("Type an answer first.")
        else void submit(open)
      } else if (key.name === "pagedown") {
        open.scroll += 8
      } else if (key.name === "pageup") {
        open.scroll = Math.max(0, open.scroll - 8)
      } else if (request.kind === "answer") {
        open.answer = editText(open.answer, key) ?? open.answer
      } else if (request.kind === "resume" && matchesShortcut(key, "f")) {
        open = { ...open, request: { kind: "force", run: request.run }, fault: "" }
      }
    },
  }
}
