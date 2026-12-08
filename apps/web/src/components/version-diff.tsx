import { decodeEntities } from "@/lib/admin-text";
import type { VersionRow as V } from "@/server/catalogue-admin";
import s from "./ui.module.css";

const fmt = (v: number | null, unit: string) => (v === null ? "–" : `${v} ${unit}`);
/**
 * Imported text can hold HTML entities ("&lt;0.6" from Open Food Facts): shown as the characters
 * they stand for ("<0.6"), still as plain text that React escapes (audit 2026-11-28, item 2).
 */
const txt = (t: string | null | undefined) => (t ? decodeEntities(t) : "");

/** A pending change next to the live version it replaces; changed values are highlighted (A2, F4). */
export function VersionTable({ before, after }: { before: V | null; after: V }) {
  const rows: [string, string, string][] = [
    ["Name", before ? txt(before.name) : "–", txt(after.name)],
    ["Brand", before ? txt(before.brand) : "–", txt(after.brand)],
    ["Category", before?.categoryId ?? "–", after.categoryId],
    ["Kind", before?.kind ?? "–", after.kind],
    ["Pack size", fmt(before?.packSize ?? null, ""), fmt(after.packSize, "")],
    ["Ingredients", txt(before?.ingredientsText) || "–", txt(after.ingredientsText) || "–"],
    ["May contain", txt(before?.mayContain) || "–", txt(after.mayContain) || "–"],
    ["Energy (kcal/100)", fmt(before?.energyKcal ?? null, ""), fmt(after.energyKcal, "")],
    ["Fat (g/100)", fmt(before?.fatG ?? null, ""), fmt(after.fatG, "")],
    ["Saturates (g/100)", fmt(before?.saturatesG ?? null, ""), fmt(after.saturatesG, "")],
    ["Sugars (g/100)", fmt(before?.sugarsG ?? null, ""), fmt(after.sugarsG, "")],
    ["Salt (g/100)", fmt(before?.saltG ?? null, ""), fmt(after.saltG, "")],
    ["Verified", before ? (before.verifies ? "yes" : "no") : "–", after.verifies ? "yes" : "no"],
  ];
  return (
    <table className={s.table}>
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">Live now</th>
          <th scope="col">Proposed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, a, b]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{a}</td>
            <td className={a !== b ? s.lower : undefined}>{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
