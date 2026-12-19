// CSV for marking.csv. Excel on Windows needs a UTF-8 byte-order mark (BOM) to
// read UTF-8 correctly, and CRLF line endings. A cell with a comma, a quote or a
// line break is wrapped in double quotes; quotes inside it are doubled.

export const BOM = "﻿";

export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Builds the CSV text, with a BOM. `bannerLine` (optional) is written as the very first line. */
export function toCsv(headers: string[], rows: Record<string, unknown>[], bannerLine?: string): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(","))];
  if (bannerLine) lines.unshift(csvCell(bannerLine));
  return `${BOM}${lines.join("\r\n")}\r\n`;
}

/** Parses CSV text (BOM, quoted cells, doubled quotes, line breaks inside quotes). */
export function parseCsv(text: string): string[][] {
  const src = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Parses a CSV with a header row into objects. Lines before `headerFirstCell` (a banner) are skipped. */
export function parseCsvObjects(text: string, headerFirstCell: string): Record<string, string>[] {
  const rows = parseCsv(text);
  const headerIndex = rows.findIndex((r) => r[0] === headerFirstCell);
  if (headerIndex < 0) throw new Error(`No header row starting with "${headerFirstCell}" was found.`);
  const headers = rows[headerIndex]!;
  return rows
    .slice(headerIndex + 1)
    .filter((r) => r.some((c) => c.trim() !== ""))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
}
