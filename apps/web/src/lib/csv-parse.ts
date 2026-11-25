/**
 * Minimal RFC 4180 CSV parser for the catalogue import (seeding sprint): quoted fields,
 * doubled quotes, commas and newlines inside quotes, CRLF or LF. Pure, unit-tested.
 */
export function parseCsv(text: string, maxRows = 1000): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length >= maxRows) return rows;
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== "") && rows.length < maxRows) rows.push(row);
  return rows;
}

/** Rows as objects keyed by the (lower-cased, trimmed) header row. */
export function csvRecords(text: string, maxRows = 1000): { header: string[]; records: Record<string, string>[] } {
  const [head, ...rest] = parseCsv(text, maxRows + 1);
  const header = (head ?? []).map((h) => h.trim().toLowerCase());
  return {
    header,
    records: rest.slice(0, maxRows).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()]))),
  };
}
