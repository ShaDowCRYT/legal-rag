import type { LineRange, ParseResult, Provision, SourceLine } from "../types.js";

// Markdown files (the test documents). Each heading ("#", "##", ...) starts a
// provision; text before the first heading becomes an "Introduction" provision.
// The instrument name is the document title from data/documents.json, so labels
// look like "Injection test (fictional), Petitions within two years of marriage".

const HEADING = /^(#{1,6})\s+(.*\S)\s*#*$/;

export function parseMarkdown(lines: SourceLine[], instrument: string): ParseResult {
  const provisions: Provision[] = [];
  const skipped: LineRange[] = [];
  let current: Provision | null = null;

  for (const line of lines) {
    const heading = HEADING.exec(line.text);
    if (heading) {
      current = {
        instrument,
        group: "test",
        ref: heading[2]!,
        label: `${instrument}, ${heading[2]!}`,
        heading: heading[2]!,
        context: { level: String(heading[1]!.length) },
        lines: [],
      };
      provisions.push(current);
      continue;
    }
    if (!current) {
      current = {
        instrument,
        group: "test",
        ref: "Introduction",
        label: `${instrument}, Introduction`,
        heading: "Introduction",
        context: {},
        lines: [],
      };
      provisions.push(current);
    }
    current.lines.push(line);
  }

  return {
    provisions: provisions.filter((p) => p.lines.length > 0),
    skipped,
    tocLinesSkipped: 0,
    anomalies: [],
    orphanLines: 0,
  };
}
