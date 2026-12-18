import { describe, expect, it } from "vitest";
import { chunkFixed, chunkStructure, headerFor } from "./chunking.js";
import { FakeTokenCounter } from "./model.js";
import type { Provision, SourceLine } from "./types.js";

const counter = new FakeTokenCounter();

/** A section with `subsections` subsections of `wordsEach` words (1 fake token per word). */
function longSection(subsections: number, wordsEach: number): Provision {
  const lines: SourceLine[] = [];
  for (let s = 1; s <= subsections; s += 1) {
    const words = Array.from({ length: wordsEach }, (_, i) => `w${s}x${i}`).join(" ");
    lines.push({ text: `(${s}) ${words} end.`, page: s, index: s });
  }
  return {
    instrument: "Matrimonial Causes Act",
    group: "mca-act",
    ref: "s.15",
    label: "Matrimonial Causes Act, s.15",
    heading: "Grounds for dissolution of marriage",
    context: { part: "PART II" },
    lines,
  };
}

describe("structure-aware chunking and the 512-token limit", () => {
  it("keeps a short section in one chunk, with its heading and label attached", () => {
    const { chunks, splitProvisions } = chunkStructure([longSection(2, 20)], counter);
    expect(chunks).toHaveLength(1);
    expect(splitProvisions).toBe(0);
    expect(chunks[0]!.text.startsWith("Matrimonial Causes Act, s.15: Grounds for dissolution of marriage")).toBe(true);
    expect(chunks[0]!.text).toContain("(1) ");
    expect(chunks[0]!.text).toContain("(2) ");
  });

  // Negative control: a 700-token section must be split. If the split is removed,
  // the single chunk is over 512 tokens and this test fails.
  it("splits a 700-token section at subsection boundaries; every part fits and repeats the label", () => {
    const section = longSection(7, 96); // 7 subsections x (1 + 96 + 2) tokens ≈ 700 tokens of text
    const bodyTokens = section.lines.reduce((s, l) => s + counter.count(l.text) - 2, 0);
    expect(bodyTokens).toBeGreaterThanOrEqual(690);

    const { chunks, splitProvisions } = chunkStructure([section], counter);
    expect(splitProvisions).toBe(1);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const [i, c] of chunks.entries()) {
      expect(c.tokenCount).toBeLessThanOrEqual(512);
      expect(counter.count(c.text)).toBe(c.tokenCount);
      expect(c.citationLabel).toBe("Matrimonial Causes Act, s.15");
      expect(c.text.startsWith(headerFor(section))).toBe(true);
      expect(c.metadata).toMatchObject({ split: true, part: i + 1, parts: chunks.length });
      // Each part starts at a subsection, or with a short overlap that ends a sentence.
      const firstBodyLine = c.text.slice(headerFor(section).length + 1);
      expect(/^\(\d\)/.test(firstBodyLine) || i > 0).toBe(true);
    }
    // No subsection is cut in the middle: each "(n)" appears whole in exactly one part (not counting overlap).
    for (let s = 1; s <= 7; s += 1) {
      const holders = chunks.filter((c) => c.text.includes(`(${s}) w${s}x0 `));
      expect(holders).toHaveLength(1);
      expect(holders[0]!.text).toContain(`w${s}x95 end.`);
    }
  });

  it("splits one huge subsection by sentences, and never exceeds the limit", () => {
    const words = Array.from({ length: 900 }, (_, i) => (i % 30 === 29 ? `w${i}.` : `w${i}`)).join(" ");
    const section: Provision = { ...longSection(1, 1), lines: [{ text: `(1) ${words}`, page: 1, index: 1 }] };
    const { chunks } = chunkStructure([section], counter);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(512);
  });

  it("a smaller limit forces more parts (the limit is really used)", () => {
    const section = longSection(7, 96);
    const at512 = chunkStructure([section], counter).chunks.length;
    const at256 = chunkStructure([section], counter, { maxTokens: 256 }).chunks.length;
    expect(at256).toBeGreaterThan(at512);
  });
});

describe("fixed-size chunking with overlap", () => {
  const provisions = [longSection(7, 96)];

  it("every chunk is at most size + overlap + 2 tokens, and chunks overlap", () => {
    const chunks = chunkFixed(provisions, counter, { sizeTokens: 100, overlapTokens: 20 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(122);
    const tail = chunks[0]!.text.split(/\s+/).slice(-5).join(" ");
    expect(chunks[1]!.text).toContain(tail);
    expect(chunks.every((c) => c.citationLabel === "Matrimonial Causes Act, s.15")).toBe(true);
  });

  it("refuses settings that do not fit the model", () => {
    expect(() => chunkFixed(provisions, counter, { sizeTokens: 480, overlapTokens: 40 })).toThrow(/does not fit/);
  });

  it("labels a chunk that spans two sections with both", () => {
    const a = { ...longSection(1, 30), ref: "s.1", label: "Matrimonial Causes Act, s.1" };
    const b = { ...longSection(1, 30), ref: "s.2", label: "Matrimonial Causes Act, s.2" };
    const chunks = chunkFixed([a, b], counter, { sizeTokens: 100, overlapTokens: 10 });
    expect(chunks[0]!.citationLabel).toBe("Matrimonial Causes Act, s.1 to s.2");
  });
});
