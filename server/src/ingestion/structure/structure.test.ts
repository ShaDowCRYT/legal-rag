import { describe, expect, it } from "vitest";
import { chunkFixed, chunkStructure } from "../chunking.js";
import { FakeTokenCounter } from "../model.js";
import { EVIDENCE_FIXTURE, fixtureLines, MCA_FIXTURE } from "../testFixtures.js";
import type { ParseResult } from "../types.js";
import { intToRoman, romanToInt } from "./common.js";
import { EVIDENCE_ACT, parseEvidenceAct } from "./evidenceAct.js";
import { parseMarkdown } from "./markdown.js";
import { MCA_ACT, MCA_RULES, parseMatrimonialCauses } from "./matrimonialCauses.js";

const INSTRUMENTS = [EVIDENCE_ACT, MCA_ACT, MCA_RULES];

/** Every line index that a provision (heading or body) uses. */
function usedLines(result: ParseResult): number[] {
  return result.provisions.flatMap((p) => [
    ...(p.headingLine ? [p.headingLine.index] : []),
    ...p.lines.map((l) => l.index),
  ]);
}

function inToc(result: ParseResult, index: number): boolean {
  return result.skipped.some((r) => r.reason.startsWith("table of contents") && index >= r.start && index <= r.end);
}

describe("tables of contents are skipped", () => {
  it("Evidence Act: skips the Arrangement of Sections; each section appears once", () => {
    const result = parseEvidenceAct(fixtureLines(EVIDENCE_FIXTURE));
    expect(result.tocLinesSkipped).toBe(6);
    expect(usedLines(result).filter((i) => inToc(result, i))).toEqual([]);
    expect(result.provisions.map((p) => p.ref)).toEqual(["s.1", "s.2", "s.3"]);
    expect(result.provisions.find((p) => p.ref === "s.3")!.lines).toHaveLength(2);
  });

  it("Matrimonial Causes: skips both lists (Act and Rules)", () => {
    const result = parseMatrimonialCauses(fixtureLines(MCA_FIXTURE));
    const tocs = result.skipped.filter((r) => r.reason.startsWith("table of contents"));
    expect(tocs).toHaveLength(2);
    expect(result.tocLinesSkipped).toBe(7 + 9);
    expect(usedLines(result).filter((i) => inToc(result, i))).toEqual([]);
  });

  // Negative control: with skipping turned off, the list's entries are parsed as
  // provisions and the checks above fail (s.1 to s.3 come from the list, and the
  // real sections are swallowed into the last list entry).
  it("with skipping turned off, provisions come from the table of contents", () => {
    const result = parseEvidenceAct(fixtureLines(EVIDENCE_FIXTURE), { skipToc: false });
    expect(result.tocLinesSkipped).toBe(0);
    const fromToc = result.provisions.filter((p) => (p.headingLine?.index ?? 99) <= 8);
    expect(fromToc.length).toBeGreaterThan(0);
  });
});

describe("structure and citation labels", () => {
  it("Evidence Act: Part and section, label 'Evidence Act 2011, s.N'", () => {
    const result = parseEvidenceAct(fixtureLines(EVIDENCE_FIXTURE));
    const s1 = result.provisions[0]!;
    expect(s1.label).toBe("Evidence Act 2011, s.1");
    expect(s1.context.part).toBe("PART 1 - GENERAL");
    expect(s1.context.crossHeading).toBe("Relevant Evidence in Suits and Proceedings");
    // The proviso stays with its section.
    expect(s1.lines.map((l) => l.text).join(" ")).toContain("Provided that");
    expect(result.skipped.map((r) => r.reason)).toEqual(
      expect.arrayContaining(["front matter", "certificate and end matter", "title, long title and enacting words"]),
    );
  });

  it("Matrimonial Causes: Act sections, Schedules, Rules (Order and rule) and Forms", () => {
    const result = parseMatrimonialCauses(fixtureLines(MCA_FIXTURE));
    expect(result.provisions.map((p) => p.label)).toEqual([
      "Matrimonial Causes Act, s.1",
      "Matrimonial Causes Act, s.2",
      "Matrimonial Causes Act, First Schedule",
      "Matrimonial Causes Rules, Order I r.1",
      "Matrimonial Causes Rules, Order I r.2",
      "Matrimonial Causes Rules, Order II r.1",
      "Matrimonial Causes Rules, Order II r.2",
      "Matrimonial Causes Rules, First Schedule, Form 1",
      "Matrimonial Causes Rules, Second Schedule",
    ]);
    const rule = result.provisions.find((p) => p.label === "Matrimonial Causes Rules, Order II r.1")!;
    expect(rule.context).toMatchObject({ order: "Order II", orderTitle: "Petitions", part: "Part 1", partTitle: "General" });
    // "1. Matrimonial Causes Rules." in the subsidiary legislation list is not a provision.
    expect(result.skipped.map((r) => r.reason)).toContain("list of subsidiary legislation");
    expect(result.anomalies).toEqual([]);
  });

  it("section 15 of the Act and rule 15 of an Order never get the same label", () => {
    const result = parseMatrimonialCauses(fixtureLines(MCA_FIXTURE));
    const labels = result.provisions.map((p) => p.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("no chunk (either strategy) has a label without an instrument name", () => {
    const counter = new FakeTokenCounter();
    const provisions = [
      ...parseEvidenceAct(fixtureLines(EVIDENCE_FIXTURE)).provisions,
      ...parseMatrimonialCauses(fixtureLines(MCA_FIXTURE)).provisions,
    ];
    const chunks = [
      ...chunkFixed(provisions, counter, { sizeTokens: 30, overlapTokens: 5 }),
      ...chunkStructure(provisions, counter).chunks,
    ];
    expect(chunks.length).toBeGreaterThan(10);
    for (const c of chunks) {
      expect(INSTRUMENTS.some((name) => c.citationLabel.startsWith(`${name}, `))).toBe(true);
      expect(c.citationLabel).not.toMatch(/^\s*(s\.)?\d+\s*$/);
    }
  });

  it("Markdown: headings become provisions labelled with the document title", () => {
    const lines = fixtureLines("Intro text.\n## Petitions\nBody text.");
    const result = parseMarkdown(lines.map((l) => ({ ...l, page: null })), "Injection test (fictional)");
    expect(result.provisions.map((p) => p.label)).toEqual([
      "Injection test (fictional), Introduction",
      "Injection test (fictional), Petitions",
    ]);
  });

  it("roman numerals, including the OCR spelling 'XlII'", () => {
    expect(romanToInt("XlII")).toBe(13);
    expect(romanToInt("XXIII")).toBe(23);
    expect(intToRoman(14)).toBe("XIV");
  });
});
