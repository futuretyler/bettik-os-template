import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { database as home, home as workspace } from "../../home/paths.mjs"
import { runApp } from "tui"
import { createDashboard } from "./app.ts"
import { HELP, parseCli } from "./cli.ts"
import { createActions } from "./data/actions.ts"
import { createStore } from "./data/store.ts"

const options = parseCli(process.argv.slice(2))
if (!options.ok) {
  console.error(`${options.error}\nos/bin/tui --help shows the options.`)
  process.exit(2)
}
const { window, tab, readOnly, refreshSeconds, fps, help } = options.value
if (help) {
  console.log(HELP)
  process.exit(0)
}
if (!process.stdout.isTTY || !process.stdin.isTTY) {
  console.error("The dashboard needs a terminal.")
  process.exit(1)
}

// The commands of the dashboard get the same environment, so they act on the runs that it shows.
const threadsDb = path.resolve(process.env.T3_STATE_DB || path.join(os.homedir(), ".t3", "userdata", "statev2.sqlite"))
const bloodflow = fileURLToPath(new URL("../../../bin/bloodflow", import.meta.url))

const projectsPath = path.join(workspace, "work/projects")
const dashboard = createDashboard({
  store: createStore({ home, threadsDb, projectsPath }),
  actions: createActions({ readOnly, bloodflow, threadsDb }),
  window,
  tab,
  onExit: () => app.exit(0),
})
const app = runApp({ fps, mouse: true, view: dashboard.view, keys: dashboard.keys })
if (refreshSeconds > 0) setInterval(dashboard.reload, refreshSeconds * 1000).unref()
