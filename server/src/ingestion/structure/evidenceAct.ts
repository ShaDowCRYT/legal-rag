import type { LineRange, ParseResult, SourceLine } from "../types.js";
import { matchPartLine, NumberedProvisionParser } from "./common.js";
import { countLines, findTocRanges } from "./toc.js";

// Evidence Act 2011 layout (data/raw/EVIDENCE-ACT-2011.pdf):
//   front matter (title, explanatory memorandum)
//   ARRANGEMENT OF SECTIONS ... (table of contents, skipped)
//   EVIDENCE ACT 2011 / long title / ENACTED by ... (skipped)
//   PART 1 - GENERAL / cross-heading / "1. Evidence may be given ..." / text ...
//   ... "259. Short title"
//   I CERTIFY ... (Clerk's certificate and bill schedule, skipped)
// Labels: "Evidence Act 2011, s.84"; metadata keeps the Part.

export const EVIDENCE_ACT = "Evidence Act 2011";

export type ParseOptions = { skipToc?: boolean };

export function parseEvidenceAct(lines: SourceLine[], options: ParseOptions = {}): ParseResult {
  const skipToc = options.skipToc ?? true;
  const toc = findTocRanges(lines);
  const skipped: LineRange[] = [];
  const first = lines[0]?.index ?? 0;
  const last = lines[lines.length - 1]?.index ?? 0;

  // With skipToc off (only for the negative-control test) the lists are parsed like body text.
  let bodyStart = toc.length > 0 ? toc[0]!.start : first;
  if (skipToc && toc.length > 0) {
    if (toc[0]!.start > first) skipped.push({ start: first, end: toc[0]!.start - 1, reason: "front matter" });
    skipped.push(...toc);
    bodyStart = toc[toc.length - 1]!.end + 1;
  }

  const certificate = lines.find((l) => l.index >= bodyStart && /^I CERTIFY\b/.test(l.text));
  const bodyEnd = certificate ? certificate.index - 1 : last;
  if (certificate) skipped.push({ start: certificate.index, end: last, reason: "certificate and end matter" });

  const parser = new NumberedProvisionParser({
    instrument: EVIDENCE_ACT,
    group: "evidence-act",
    refFor: (n) => `s.${n}`,
    context: {},
  });

  let started = false;
  let preambleStart: number | null = null;
  for (const line of lines) {
    if (line.index < bodyStart || line.index > bodyEnd) continue;
    const part = matchPartLine(line.text);
    if (part) {
      started = true;
      parser.setContext("part", line.text);
      continue;
    }
    if (!started) {
      preambleStart ??= line.index;
      continue;
    }
    parser.feed(line);
  }
  if (preambleStart !== null) {
    const firstPart = lines.find((l) => l.index >= bodyStart && matchPartLine(l.text));
    skipped.push({
      start: preambleStart,
      end: (firstPart?.index ?? preambleStart) - 1,
      reason: "title, long title and enacting words",
    });
  }

  return {
    provisions: parser.provisions,
    skipped,
    tocLinesSkipped: skipToc ? countLines(toc, lines) : 0,
    anomalies: parser.anomalies,
    orphanLines: parser.orphanLines.length,
  };
}
