import type { LineRange, ParseResult, Provision, SourceLine } from "../types.js";
import { intToRoman, makeProvision, matchPartLine, NumberedProvisionParser, parseNumeral } from "./common.js";
import type { ParseOptions } from "./evidenceAct.js";
import { countLines, findTocRanges } from "./toc.js";

// Matrimonial Causes Act file layout (data/raw/Matrimonial Cause Act.pdf):
//   ARRANGEMENT OF SECTIONS (table of contents of the Act, skipped)
//   MATRIMONIAL CAUSES ACT / long title / [1970 No. 18.] ... (skipped)
//   PART I / Jurisdiction / "1.Institution of ..." ... "115. Short title"
//   SCHEDULES / FIRST SCHEDULE ... SECOND SCHEDULE ... THIRD SCHEDULE (paragraphs 1-36)
//   MATRIMONIAL CAUSES ACT / SUBSIDIARY LEGISLATION / list (skipped)
//   MATRIMONIAL CAUSES RULES / ARRANGEMENT OF RULES (table of contents of the Rules, skipped)
//   MATRIMONIAL CAUSES RULES / [S.I. 44 of 1983.] ... (skipped)
//   ORDER I / Preliminary / "1. Short title" ... ORDER XXIII
//   SCHEDULES / FIRST SCHEDULE / FORM 1 ... FORM 63 / SECOND SCHEDULE (court fees)
//
// Section and rule numbers repeat ("15." is s.15 of the Act and rule 15 of
// several Orders), so every label names its instrument:
//   "Matrimonial Causes Act, s.15", "Matrimonial Causes Act, First Schedule",
//   "Matrimonial Causes Rules, Order V r.15", "Matrimonial Causes Rules, First Schedule, Form 12".

export const MCA_ACT = "Matrimonial Causes Act";
export const MCA_RULES = "Matrimonial Causes Rules";

const SCHEDULE_LINE = /^(FIRST|SECOND|THIRD|FOURTH|FIFTH) SCHEDULE$/;
const ORDER_LINE = /^ORDER\s*([IVXLl]+|\d+)\.?$/;
const FORM_LINE = /^FORM\s+([IVXLl]+|\d+)([A-Z]?)\*?$/;
// Page-continuation headers inside the forms, e.g. "FORM 4−conƟnued" (U+2212, broken "ti" ligature).
const FORM_CONTINUED_LINE = /^FORM\s+\S+?\s*[−–-]\s*con.{0,3}nued$/i;

const titleCase = (word: string) => word.charAt(0) + word.slice(1).toLowerCase();

type Mutable = Provision & { headingLine: SourceLine };

export function parseMatrimonialCauses(lines: SourceLine[], options: ParseOptions = {}): ParseResult {
  const skipToc = options.skipToc ?? true;
  const toc = findTocRanges(lines);
  if (toc.length !== 2) {
    throw new Error(`Expected 2 tables of contents (Act and Rules) but found ${toc.length}.`);
  }
  const [actToc, rulesToc] = toc as [LineRange, LineRange];
  const first = lines[0]!.index;
  const last = lines[lines.length - 1]!.index;
  const skipped: LineRange[] = [];
  if (skipToc) {
    if (actToc.start > first) skipped.push({ start: first, end: actToc.start - 1, reason: "front matter" });
    skipped.push(actToc, rulesToc);
  }

  const inRange = (from: number, to: number) => lines.filter((l) => l.index >= from && l.index <= to);
  const actLines = inRange(skipToc ? actToc.end + 1 : actToc.start, rulesToc.start - 1);
  const rulesLines = inRange(skipToc ? rulesToc.end + 1 : rulesToc.start, last);

  const act = parseActRegion(actLines, skipped);
  const rules = parseRulesRegion(rulesLines, skipped);

  return {
    provisions: [...act.provisions, ...rules.provisions],
    skipped,
    tocLinesSkipped: skipToc ? countLines([actToc, rulesToc], lines) : 0,
    anomalies: [...act.anomalies, ...rules.anomalies],
    orphanLines: act.orphanLines + rules.orphanLines,
  };
}

function parseActRegion(lines: SourceLine[], skipped: LineRange[]) {
  const sections = new NumberedProvisionParser({
    instrument: MCA_ACT,
    group: "mca-act",
    refFor: (n) => `s.${n}`,
    context: {},
  });
  const schedules: Mutable[] = [];
  let mode: "preamble" | "sections" | "schedules" = "preamble";
  let awaitingPartTitle = false;
  let awaitingScheduleTitle = false;
  let preambleStart: number | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    // "MATRIMONIAL CAUSES ACT" + "SUBSIDIARY LEGISLATION" ends the Act and its Schedules.
    if (/^SUBSIDIARY LEGISLATION$/.test(lines[i + 1]?.text ?? "") || /^SUBSIDIARY LEGISLATION$/.test(line.text)) {
      skipped.push({ start: line.index, end: lines[lines.length - 1]!.index, reason: "list of subsidiary legislation" });
      break;
    }

    const part = matchPartLine(line.text);
    if (mode !== "schedules" && part) {
      if (mode === "preamble" && preambleStart !== null) {
        skipped.push({ start: preambleStart, end: line.index - 1, reason: "title, long title and dates" });
      }
      mode = "sections";
      sections.setContext("part", `PART ${intToRoman(part.num)}`);
      sections.setContext("partTitle", part.title || undefined);
      awaitingPartTitle = part.title === "";
      continue;
    }
    if (mode === "preamble") {
      preambleStart ??= line.index;
      continue;
    }
    if (mode === "sections" && /^SCHEDULES$/.test(line.text)) {
      mode = "schedules";
      continue;
    }
    if (mode === "sections") {
      if (awaitingPartTitle && !/^\d/.test(line.text)) {
        sections.setContext("partTitle", line.text);
        awaitingPartTitle = false;
        continue;
      }
      awaitingPartTitle = false;
      sections.feed(line);
      continue;
    }

    // Schedules of the Act.
    const schedule = SCHEDULE_LINE.exec(line.text);
    if (schedule) {
      const p = makeProvision({
        instrument: MCA_ACT,
        group: "mca-schedules",
        ref: `${titleCase(schedule[1]!)} Schedule`,
        heading: "",
        context: {},
        headingLine: line,
      });
      schedules.push(p);
      awaitingScheduleTitle = true;
      continue;
    }
    const current = schedules[schedules.length - 1];
    if (!current) continue;
    if (awaitingScheduleTitle && /^\[.*[\])]$/.test(line.text)) {
      current.context.authority = line.text; // e.g. "[Section 3.]"
      continue;
    }
    if (awaitingScheduleTitle) {
      current.heading = line.text;
      awaitingScheduleTitle = false;
      continue;
    }
    current.lines.push(line);
  }

  return {
    provisions: [...sections.provisions, ...schedules],
    anomalies: sections.anomalies,
    orphanLines: sections.orphanLines.length,
  };
}

function parseRulesRegion(lines: SourceLine[], skipped: LineRange[]) {
  let currentOrder = 0;
  const rules = new NumberedProvisionParser({
    instrument: MCA_RULES,
    group: "mca-rules",
    refFor: (n) => `Order ${intToRoman(currentOrder)} r.${n}`,
    context: {},
  });
  const forms: Mutable[] = [];
  let mode: "preamble" | "rules" | "schedules" = "preamble";
  let awaiting: "orderTitle" | "partTitle" | null = null;
  let lastTitle: { key: "orderTitle" | "partTitle"; text: string } | null = null;
  let awaitingFormTitle = false;
  let schedule = "";
  let preambleStart: number | null = null;

  const lastFormLine = [...lines].reverse().find((l) => FORM_LINE.test(l.text))?.index ?? -1;
  const anomalies: string[] = [];

  // The PDF text has no "FORM 27" heading line: Form 27 begins straight after
  // Form 26 with its authority line, its title and "(Title)". A form start is
  // recovered from that pattern ("[Order ...]" / title / "(Title)") when it
  // appears inside a form that already has its own authority line.
  const implicitFormStarts = new Set<number>();
  lines.forEach((line, i) => {
    if (
      /^\[Order [^\]]*[\])]$/.test(line.text) &&
      lines[i + 2]?.text === "(Title)" &&
      !/^\[/.test(lines[i + 1]?.text ?? "")
    ) {
      // Find the nearest FORM line above; it must be several lines up and already have an authority line.
      for (let j = i - 1; j >= Math.max(0, i - 80); j -= 1) {
        if (FORM_LINE.test(lines[j]!.text)) {
          if (i - j > 6 && /^\[Order/.test(lines[j + 1]?.text ?? "")) implicitFormStarts.add(line.index);
          break;
        }
      }
    }
  });

  for (const line of lines) {
    if (mode === "schedules" && implicitFormStarts.has(line.index)) {
      const previous = forms[forms.length - 1];
      const prevNum = /Form (\d+)$/.exec(previous?.ref ?? "");
      if (prevNum) {
        const n = Number(prevNum[1]) + 1;
        anomalies.push(
          `"FORM ${n}" heading is missing from the PDF text; Form ${n} recovered from its "${line.text}" line (line ${line.index})`,
        );
        const p = makeProvision({
          instrument: MCA_RULES,
          group: "mca-rules-schedules",
          ref: `First Schedule, Form ${n}`,
          heading: "",
          context: { schedule, authority: line.text, recovered: "heading missing in PDF text" },
          headingLine: line,
        });
        forms.push(p);
        awaitingFormTitle = true;
        continue;
      }
    }
    const order = ORDER_LINE.exec(line.text);
    if (mode !== "schedules" && order) {
      const n = parseNumeral(order[1]!);
      if (n === null) {
        rules.feed(line);
        continue;
      }
      if (mode === "preamble" && preambleStart !== null) {
        skipped.push({ start: preambleStart, end: line.index - 1, reason: "title, instrument number and dates" });
      }
      mode = "rules";
      if (n === currentOrder) continue; // the file repeats "ORDER XI" in the middle of Order XI
      currentOrder = n;
      rules.restartNumbering(1);
      rules.setContext("order", `Order ${intToRoman(n)}`);
      rules.setContext("orderTitle", undefined);
      rules.setContext("part", undefined);
      rules.setContext("partTitle", undefined);
      awaiting = "orderTitle";
      continue;
    }
    if (mode === "preamble") {
      preambleStart ??= line.index;
      continue;
    }
    if (mode === "rules") {
      if (/^SCHEDULES$/.test(line.text)) {
        mode = "schedules";
        continue;
      }
      const part = matchPartLine(line.text);
      if (part) {
        rules.setContext("part", `Part ${part.num}`);
        rules.setContext("partTitle", part.title || undefined);
        awaiting = part.title === "" ? "partTitle" : null;
        continue;
      }
      if (awaiting && !/^\d/.test(line.text)) {
        rules.setContext(awaiting, line.text);
        lastTitle = { key: awaiting, text: line.text };
        awaiting = null;
        continue;
      }
      // A title that wraps onto a second line ("... dissolution of" + "marriage or judicial separation").
      if (lastTitle && /^\p{Ll}/u.test(line.text)) {
        lastTitle.text = `${lastTitle.text} ${line.text}`;
        rules.setContext(lastTitle.key, lastTitle.text);
        continue;
      }
      lastTitle = null;
      awaiting = null;
      rules.feed(line);
      continue;
    }

    // Schedules of the Rules: forms (First Schedule) and court fees (Second Schedule).
    // Some forms contain their own annexes headed "FIRST SCHEDULE" / "SECOND SCHEDULE";
    // a schedule line only counts as a real schedule heading when no form follows it.
    const sched = SCHEDULE_LINE.exec(line.text);
    const formFollows = schedule === "First Schedule" && line.index < lastFormLine;
    if (sched && !formFollows) {
      schedule = `${titleCase(sched[1]!)} Schedule`;
      if (schedule !== "First Schedule") {
        forms.push(
          makeProvision({
            instrument: MCA_RULES,
            group: "mca-rules-schedules",
            ref: schedule,
            heading: "",
            context: { schedule },
            headingLine: line,
          }),
        );
        awaitingFormTitle = true;
      }
      continue;
    }
    if (FORM_CONTINUED_LINE.test(line.text)) {
      skipped.push({ start: line.index, end: line.index, reason: "form continuation header" });
      continue;
    }
    const form = FORM_LINE.exec(line.text);
    if (form && schedule === "First Schedule") {
      const n = parseNumeral(form[1]!);
      forms.push(
        makeProvision({
          instrument: MCA_RULES,
          group: "mca-rules-schedules",
          ref: `First Schedule, Form ${n}${form[2] ?? ""}`,
          heading: "",
          context: { schedule },
          headingLine: line,
        }),
      );
      awaitingFormTitle = true;
      continue;
    }
    const current = forms[forms.length - 1];
    if (!current) continue; // "[Order I.]" before Form 1
    if (awaitingFormTitle && /^\[.*[\])]$/.test(line.text)) {
      current.context.authority = line.text; // "[Order I.]" (the file sometimes closes with ")")
      continue;
    }
    if (awaitingFormTitle) {
      current.heading = line.text;
      awaitingFormTitle = false;
      continue;
    }
    current.lines.push(line);
  }

  return {
    provisions: [...rules.provisions, ...forms],
    anomalies: [...rules.anomalies, ...anomalies],
    orphanLines: rules.orphanLines.length,
  };
}
