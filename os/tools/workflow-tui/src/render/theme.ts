import type { Frame, Theme } from "tui"
import type { RunState } from "../domain/types.ts"

/** A black sheet with grey ink. Colour is only for a signal. */
export const PALETTE = {
  SHEET: 0x000000,
  GROUND: 0x111111,
  RAISED: 0x222222,
  LINE: 0x404040,
  SHADOW: 0x444444,
  BORDER: 0x555555,
  FAINT: 0x666666,
  RULE: 0x777777,
  MUTED: 0x888888,
  TEXT: 0xeeeeee,
  WHITE: 0xffffff,
  BLUE: 0x0092ff,
  TEAL: 0x00c986,
  AMBER: 0xffb700,
  RED: 0xff4136,
  GREEN_FILL: 0x00794c,
} as const

/** The colour chips of the header. `null` is a gap. */
export const CALIBRATION_BAR: readonly (number | null)[] = [
  0xed1c24, 0x00a651, 0x2e3192, 0x00aeef, 0xfff200, 0xec008c, 0x333333, null, 0xe6e7e8, 0xd1d3d4, 0xbcbec0, 0xa7a9ac,
  0x939598, 0x808285, 0x6d6e71, 0x58595b, 0x414042, 0x231f20, 0x658d3c, 0x007a61, 0x184898, 0x613393, 0xa42067, 0xc22032,
  0xbc4c27, 0xf7b718,
]

export const MARKDOWN_THEME: Theme = {
  primary: { fg: "#00c986", bg: "#000000", bold: true },
  success: { fg: "#00c986", bg: "#000000", bold: true },
  destructive: { fg: "#ff4136", bg: "#000000", bold: true },
  muted: { fg: "#666666", bg: "#000000" },
  highlight: { fg: "#000000", bg: "#eeeeee" },
  selected: { fg: "#ffffff", bg: "#000000", bold: true },
  code: { fg: "#ffc543", bg: "#000000" },
  link: { fg: "#0092ff", bg: "#000000", underline: true },
  heading: { fg: "#ffffff", bg: "#000000", bold: true },
  border: { fg: "#555555", bg: "#000000" },
  match: { fg: "#000000", bg: "#ffb700" },
}

export type Tone = "plain" | "muted" | "faint" | "blue" | "teal" | "amber" | "red"

export function ink(frame: Frame, fg: number, bg: number = PALETTE.SHEET, options: { bold?: boolean; underline?: boolean; link?: string } = {}): number {
  const hex = (color: number): `#${string}` => `#${color.toString(16).padStart(6, "0")}`
  return frame.styles.style({ fg: hex(fg), bg: hex(bg), ...options })
}

/** The styles of the dashboard. A frame keeps its styles, so they are made one time. */
export function makeInks(frame: Frame) {
  const bold = { bold: true }
  return {
    plain: ink(frame, PALETTE.TEXT),
    bold: ink(frame, PALETTE.WHITE, PALETTE.SHEET, bold),
    muted: ink(frame, PALETTE.MUTED),
    faint: ink(frame, PALETTE.FAINT),
    blue: ink(frame, PALETTE.BLUE),
    teal: ink(frame, PALETTE.TEAL),
    amber: ink(frame, PALETTE.AMBER),
    red: ink(frame, PALETTE.RED),
    redBold: ink(frame, PALETTE.RED, PALETTE.SHEET, bold),

    // A selected row is black on light grey, and its colours are darker to stay readable.
    selected: {
      plain: ink(frame, 0x000000, PALETTE.TEXT, bold),
      muted: ink(frame, 0x555555, PALETTE.TEXT),
      faint: ink(frame, 0x666666, PALETTE.TEXT),
      blue: ink(frame, 0x002dce, PALETTE.TEXT, bold),
      teal: ink(frame, 0x007a61, PALETTE.TEXT, bold),
      amber: ink(frame, 0x8a5200, PALETTE.TEXT, bold),
      red: ink(frame, 0xc22032, PALETTE.TEXT, bold),
    } satisfies Record<Tone, number>,

    inverted: ink(frame, 0x000000, PALETTE.TEXT, bold),
    gold: ink(frame, 0x000000, PALETTE.AMBER, bold),
    greenFill: ink(frame, PALETTE.WHITE, PALETTE.GREEN_FILL, bold),
    tealFill: ink(frame, 0x000000, PALETTE.TEAL, bold),
    redFill: ink(frame, PALETTE.WHITE, PALETTE.RED, bold),
    tag: ink(frame, PALETTE.TEXT, PALETTE.RAISED),
    input: ink(frame, PALETTE.TEXT, PALETTE.GROUND),

    border: ink(frame, PALETTE.BORDER),
    shadow: ink(frame, PALETTE.SHADOW),
    line: ink(frame, PALETTE.LINE),
    rule: ink(frame, PALETTE.RULE),
  }
}

export type Inks = ReturnType<typeof makeInks>

export function toneInk(look: Inks, tone: Tone, selected: boolean): number {
  return selected ? look.selected[tone] : look[tone]
}

/** The four letters and the colour of each state. */
export const BADGES: Readonly<Record<RunState, { readonly label: string; readonly fill: "greenFill" | "tealFill" | "gold" | "redFill" | "faint" }>> = {
  running: { label: "LIVE", fill: "greenFill" },
  watching: { label: "WTCH", fill: "tealFill" },
  waiting: { label: "WAIT", fill: "gold" },
  interrupted: { label: "INTR", fill: "gold" },
  stuck: { label: "STUK", fill: "redFill" },
  failed: { label: "FAIL", fill: "redFill" },
  cancelled: { label: "CANC", fill: "faint" },
  completed: { label: "DONE", fill: "faint" },
}
