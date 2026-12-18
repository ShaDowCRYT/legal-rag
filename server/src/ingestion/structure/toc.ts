import type { LineRange, SourceLine } from "../types.js";

// Tables of contents ("ARRANGEMENT OF SECTIONS" / "ARRANGEMENT OF RULES").
// Each list repeats every heading without its text ("131. Burden of proof."),
// so it must never become a chunk. A list starts at its "ARRANGEMENT OF ..."
// line and ends just before the instrument's title line that is followed by the
// long title ("An Act to ...") or the statutory instrument number ("[S.I. 44 of 1983.]").

const TOC_START = /^ARRANGEMENT OF (SECTIONS|RULES)\b/i;
const TITLE_LINE = /^[A-Z][A-Z0-9 ,.'’-]+$/;
const BODY_START_AFTER_TITLE = /^(An Act\b|\[S\.\s?[lI1]\.)/i;

export function findTocRanges(lines: SourceLine[]): LineRange[] {
  const ranges: LineRange[] = [];
  let i = 0;
  while (i < lines.length) {
    const startMatch = TOC_START.exec(lines[i]!.text);
    if (!startMatch) {
      i += 1;
      continue;
    }
    let end = -1;
    for (let j = i + 1; j < lines.length - 1; j += 1) {
      if (TITLE_LINE.test(lines[j]!.text) && BODY_START_AFTER_TITLE.test(lines[j + 1]!.text)) {
        end = j - 1;
        break;
      }
    }
    if (end < 0) {
      throw new Error(
        `Found "${lines[i]!.text}" at line ${lines[i]!.index} but could not find where the list ends.`,
      );
    }
    ranges.push({
      start: lines[i]!.index,
      end: lines[end]!.index,
      reason: `table of contents (${startMatch[0].toLowerCase()})`,
    });
    i = end + 1;
  }
  return ranges;
}

export function countLines(ranges: LineRange[], lines: SourceLine[]): number {
  return lines.filter((line) => ranges.some((r) => line.index >= r.start && line.index <= r.end)).length;
}
