/** Token values for code that needs them in JS (e.g. theme-color meta, charts). Mirrors tokens.css. */
export const color = {
  /** Sage: the brand colour, and the browser/app chrome colour. */
  primary: "#4f6548",
  primaryDark: "#34452f",
  primarySoft: "#e4ebdd",
  /** Tomato: filled buttons and actions. */
  action: "#d23c26",
  actionDark: "#b32f1b",
  ink: "#1f261d",
  muted: "#3b4637",
  bg: "#b1c1a1",
  surface: "#fffdf8",
  amberBg: "#fef1e2",
  amberInk: "#7a3b05",
  redBg: "#fbe9ec",
  redInk: "#8a1538",
  greyBg: "#ecece4",
  greyInk: "#40493c",
} as const;

export type Tone = "good" | "warn" | "bad" | "neutral";

export const tone: Record<Tone, { bg: string; ink: string }> = {
  good: { bg: color.primarySoft, ink: "#2c3f28" },
  warn: { bg: color.amberBg, ink: color.amberInk },
  bad: { bg: color.redBg, ink: color.redInk },
  neutral: { bg: color.greyBg, ink: color.greyInk },
};
