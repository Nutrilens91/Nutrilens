/** Token values for code that needs them in JS (e.g. theme-color meta, charts). Mirrors tokens.css. */
export const color = {
  primary: "#1e6b47",
  primaryDark: "#14492f",
  primarySoft: "#e3f0e8",
  ink: "#17201b",
  muted: "#56615a",
  bg: "#f6f7f3",
  surface: "#ffffff",
  amberBg: "#fef1e2",
  amberInk: "#7a3b05",
  redBg: "#fdecea",
  redInk: "#9b1c14",
  greyBg: "#eceeea",
  greyInk: "#3f4a43",
} as const;

export type Tone = "good" | "warn" | "bad" | "neutral";

export const tone: Record<Tone, { bg: string; ink: string }> = {
  good: { bg: color.primarySoft, ink: "#14532d" },
  warn: { bg: color.amberBg, ink: color.amberInk },
  bad: { bg: color.redBg, ink: color.redInk },
  neutral: { bg: color.greyBg, ink: color.greyInk },
};
