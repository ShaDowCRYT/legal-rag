import { describe, expect, it } from "vitest";
import type { SourceLine } from "../types.js";
import { collapseDotLeaders } from "./dots.js";
import { removeHeadersFooters } from "./headers.js";
import { countHyphenTargets, normalizeHyphens } from "./hyphens.js";

const lines = (...texts: string[]): SourceLine[] => texts.map((text, index) => ({ text, page: 1, index }));

describe("hyphen clean-up", () => {
  it('replaces U+2010 in "non‐consummation" with a normal hyphen', () => {
    const out = normalizeHyphens(lines("Restriction on finding of non‐consummation."));
    expect(out.lines[0]!.text).toBe("Restriction on finding of non-consummation.");
    expect(out.stats.unicodeHyphens).toBe(1);
  });

  it("replaces U+2011, U+2012 and an en dash inside a word, but keeps a spaced en dash", () => {
    const out = normalizeHyphens(lines("well‑known and half‒blood and ill–will", "PART II – RELEVANCY"));
    expect(out.lines[0]!.text).toBe("well-known and half-blood and ill-will");
    expect(out.lines[1]!.text).toBe("PART II – RELEVANCY");
    expect(out.stats.unicodeHyphens).toBe(2);
    expect(out.stats.enDashesInWords).toBe(1);
  });

  it("joins a word broken across two lines", () => {
    const out = normalizeHyphens(lines("in accordance with the provi‐", "sions of this Act"));
    expect(out.lines.map((l) => l.text)).toEqual(["in accordance with the provisions", "of this Act"]);
    expect(out.stats.lineBreaksJoined).toBe(1);
  });

  it("keeps punctuation with the joined word instead of leaving it alone on the next line", () => {
    const out = normalizeHyphens(lines("by way of cross-proceedings and cross‐", "proceedings."));
    expect(out.lines.map((l) => l.text)).toEqual(["by way of cross-proceedings and cross-proceedings."]);
  });

  it("keeps the hyphen when the document writes the word with a hyphen elsewhere", () => {
    const out = normalizeHyphens(lines("under sub‐rule (1) and sub‐", "rule (2)"));
    expect(out.lines[0]!.text).toBe("under sub-rule (1) and sub-rule");
    expect(out.stats.joinedKeepingHyphen).toBe(1);
  });

  it("treats a soft hyphen at a line end as a break and removes one in the middle of a line", () => {
    const out = normalizeHyphens(lines("infor­mation is evi­", "dence"));
    expect(out.lines[0]!.text).toBe("information is evidence");
    expect(out.stats.softHyphens).toBe(2);
  });

  it("does not join before a list item or a dash", () => {
    const out = normalizeHyphens(lines("under this Act‐", "(a) any order; and section‐‐", "the rest"));
    expect(out.lines).toHaveLength(3);
    expect(out.stats.lineBreaksJoined).toBe(0);
  });

  // Before/after proof: the counter finds the targets, and finds none after clean-up.
  it("leaves no targets behind", () => {
    const input = lines("non‐consummation and provi‐", "sions", "soft­hyphen");
    const before = countHyphenTargets(input);
    expect(before.unicodeHyphens).toBe(2);
    expect(before.linesEndingInBrokenWord).toBe(1);
    expect(before.softHyphens).toBe(1);
    const after = countHyphenTargets(normalizeHyphens(input).lines);
    expect(after).toEqual({ unicodeHyphens: 0, enDashesInWords: 0, softHyphens: 0, linesEndingInBrokenWord: 0 });
  });
});

describe("repeated headers and footers", () => {
  // 10 pages, each with a running header, a page number footer and two body lines.
  // Body text differs per page in words (not only in digits, which the detector ignores).
  const words = ["apple", "brick", "cedar", "delta", "ember", "frost", "grove", "harbor", "ivory", "jasper"];
  const pages = (header: (p: number) => string | null, footer: (p: number) => string | null): SourceLine[] => {
    const out: SourceLine[] = [];
    for (let p = 1; p <= 10; p += 1) {
      const w = words[p - 1];
      const texts = [header(p), `The ${w} clause opens.`, `More about ${w}.`, "Matrimonial Causes Act", `Still ${w}.`, `The ${w} clause closes.`, footer(p)];
      for (const text of texts) if (text) out.push({ text, page: p, index: out.length });
    }
    return out;
  };

  it("removes a header and a numbered footer that repeat on many pages, and reports them", () => {
    const input = pages(() => "Matrimonial Causes Act", (p) => `Page ${p}`);
    const { lines: kept, removed } = removeHeadersFooters(input);
    expect(removed).toEqual(
      expect.arrayContaining([
        { text: "Matrimonial Causes Act", times: 10 },
        { text: "Page 1", times: 10 },
      ]),
    );
    expect(kept.filter((l) => l.text.startsWith("Page"))).toHaveLength(0);
    // The same words in the middle of a page are real text and stay.
    expect(kept.filter((l) => l.text === "Matrimonial Causes Act")).toHaveLength(10);
  });

  // Negative control: a line on only 2 of 10 pages is not a header.
  it("keeps a line that repeats on too few pages", () => {
    const input = pages((p) => (p <= 2 ? "Rare top line" : null), () => null);
    const { removed } = removeHeadersFooters(input);
    expect(removed).toEqual([]);
  });

  it("does nothing for Markdown (no pages)", () => {
    const input = [{ text: "x", page: null, index: 0 }];
    expect(removeHeadersFooters(input).removed).toEqual([]);
  });
});

describe("dotted blanks in forms", () => {
  it("collapses long runs of dots", () => {
    const out = collapseDotLeaders(lines("DATED this ........................ day of . . . . . . 20 ...."));
    expect(out.lines[0]!.text).toBe("DATED this .... day of .... 20 ....");
    expect(out.collapsed).toBe(2);
  });
});
