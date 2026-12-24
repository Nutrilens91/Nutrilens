import { amountText, dayLabel, TRACKED_NAME, type NutrientReport } from "@nutrilens/rules";
import l from "./log.module.css";

/**
 * One nutrient's week as a bar a day against the person's daily target (food tracking, owner
 * feedback 2026-12-24: the warnings were all sentences). The part of a bar above the dashed
 * target line is red and carries its amount, so "over" is told by position and a number, not
 * by colour alone. A day with nothing logged has no bar, only a tick on the baseline.
 *
 * An SVG sized by attributes: inline styles are blocked by the page's CSP. No script: each
 * day's figure is its <title> (hover or long-press), and the whole chart reads as one sentence
 * to a screen reader.
 */

const W = 320;
const TOP = 18;
const BOTTOM = 20;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A bar with only its top corners rounded: the bottom sits flat on the baseline. */
function barPath(x: number, top: number, w: number, bottom: number, round: boolean): string {
  const r = round ? Math.min(4, w / 2, bottom - top) : 0;
  return `M${x},${bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${bottom} Z`;
}

export function WeekChart({ report, dayKeys, compact = false }: { report: NutrientReport; dayKeys: readonly string[]; compact?: boolean }) {
  const n = report.target.nutrient;
  const target = report.target.amount;
  const name = TRACKED_NAME[n];
  const byDay = new Map(report.daily.map((d) => [d.day, d.amount]));
  const peak = report.peak?.amount ?? 0;
  const H = compact ? 92 : 132;
  const base = H - BOTTOM;
  const plot = base - TOP;
  // The target line always sits inside the plot, with room above it for a day that goes over.
  const max = Math.max(target * 1.3, peak);
  const y = (v: number) => base - (v / max) * plot;
  const col = W / dayKeys.length;
  const barW = Math.min(24, col * 0.55);
  const yTarget = y(target);
  const today = dayKeys[dayKeys.length - 1];
  const short = (v: number) => (n === "energy_kcal" ? Math.round(v).toLocaleString("en-NG") : amountText(n, v));

  const said = dayKeys.map((day) => {
    const v = byDay.get(day);
    if (v === undefined) return `${dayLabel(day)}: nothing logged`;
    return `${dayLabel(day)}: ${amountText(n, v)}${v > target ? ", above your target" : ""}`;
  });

  return (
    <svg
      className={compact ? l.weekChartCompact : l.weekChart}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${name.charAt(0).toUpperCase()}${name.slice(1)} by day against your daily target of ${amountText(n, target)}. ${said.join(". ")}.`}
    >
      <line className={l.weekBase} x1={0} x2={W} y1={base} y2={base} />
      {dayKeys.map((day, i) => {
        const v = byDay.get(day);
        const x = i * col + (col - barW) / 2;
        const over = v !== undefined && v > target;
        // Only the days that went over carry a number; on a small chart, only the highest of them.
        const labelled = over && (!compact || day === report.peak?.day);
        return (
          <g key={day}>
            <title>{said[i]}</title>
            {/* The whole column answers to hover, not just the bar. */}
            <rect x={i * col} y={0} width={col} height={H} fill="transparent" />
            {v === undefined ? (
              <rect className={l.weekNone} x={i * col + col / 2 - 5} y={base - 1} width={10} height={2} rx={1} />
            ) : over ? (
              <>
                <path className={l.weekWithin} d={barPath(x, yTarget + 1, barW, base, false)} />
                <path className={l.weekOver} d={barPath(x, Math.min(y(v), yTarget - 4), barW, yTarget - 1, true)} />
              </>
            ) : (
              <path className={l.weekWithin} d={barPath(x, Math.min(y(v), base - 2), barW, base, true)} />
            )}
            {labelled && v !== undefined && (
              <text className={l.weekValue} x={i * col + col / 2} y={Math.min(y(v), yTarget - 4) - 5} textAnchor="middle">
                {short(v)}
              </text>
            )}
            <text className={day === today ? l.weekDayToday : l.weekDay} x={i * col + col / 2} y={H - 5} textAnchor="middle">
              {day === today ? "Today" : WEEKDAY[new Date(`${day}T12:00:00Z`).getUTCDay()]}
            </text>
          </g>
        );
      })}
      <line className={l.weekTarget} x1={0} x2={W} y1={yTarget} y2={yTarget} />
    </svg>
  );
}

/** What the marks mean, under a full-size chart. */
export function WeekLegend({ report }: { report: NutrientReport }) {
  return (
    <p className={l.weekLegend}>
      <span>
        <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden="true">
          <line className={l.weekTarget} x1={0} x2={18} y1={4} y2={4} />
        </svg>
        Your daily target: {amountText(report.target.nutrient, report.target.amount)}
      </span>
      {report.overDays.length > 0 && (
        <span>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect className={l.weekOver} width={10} height={10} rx={2} />
          </svg>
          Above it
        </span>
      )}
    </p>
  );
}
