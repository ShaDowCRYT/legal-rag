import { EVIDENCE_ACT } from "../ingestion/structure/evidenceAct.js";
import { MCA_ACT, MCA_RULES } from "../ingestion/structure/matrimonialCauses.js";
import { intToRoman, parseNumeral } from "../ingestion/structure/common.js";

// Provision references in a question ("section 17", "s.17", "s 17", "rule 15",
// "Order V r.15", "rule 15 of Order V", and the instrument names). Hybrid search
// uses them to find chunks by their STORED metadata (instrument + refs), never by
// guessing from the text.

export type ProvisionRefs = {
  /** Section refs as stored in chunk metadata, e.g. "s.17". */
  sections: string[];
  /** Instruments named in the question (empty = match the number in every instrument). */
  instruments: string[];
  /** Rule refs with their Order, as stored, e.g. "Order V r.15". */
  rules: string[];
  /** Rule numbers given without an Order (match that rule in every Order). */
  ruleNumbers: number[];
};

const uniq = <T>(xs: T[]) => [...new Set(xs)];
const roman = (raw: string) => {
  const n = parseNumeral(raw.replace(/l/g, "I").toUpperCase());
  return n === null ? null : intToRoman(n);
};

export function parseReferences(question: string): ProvisionRefs {
  const text = question.replace(/\s+/g, " ");
  const instruments: string[] = [];
  if (/\bevidence\s+act\b/i.test(text)) instruments.push(EVIDENCE_ACT);
  if (/\bmatrimonial\s+causes\s+act\b/i.test(text)) instruments.push(MCA_ACT);
  if (/\bmatrimonial\s+causes\s+rules\b/i.test(text)) instruments.push(MCA_RULES);

  // Rules with an Order: "Order V r.15", "Order V, rule 15", "rule 15 of Order V".
  const rules: string[] = [];
  const used: [number, number][] = [];
  for (const m of text.matchAll(/\border\s+([ivxlc]+|\d+)\s*,?\s*(?:rule|r\.?)\s*(\d+)\b/gi)) {
    const o = roman(m[1]!);
    if (o) {
      rules.push(`Order ${o} r.${Number(m[2])}`);
      used.push([m.index!, m.index! + m[0].length]);
    }
  }
  for (const m of text.matchAll(/\b(?:rule|r\.)\s*(\d+)\s+(?:of|in|under)\s+order\s+([ivxlc]+|\d+)\b/gi)) {
    const o = roman(m[2]!);
    if (o) {
      rules.push(`Order ${o} r.${Number(m[1])}`);
      used.push([m.index!, m.index! + m[0].length]);
    }
  }
  const inUsed = (i: number) => used.some(([a, b]) => i >= a && i < b);

  // Rules without an Order: "rule 15", "r.15".
  const ruleNumbers: number[] = [];
  for (const m of text.matchAll(/\b(?:rule|r\.)\s*(\d+)\b/gi)) {
    if (!inUsed(m.index!)) ruleNumbers.push(Number(m[1]));
  }

  // Sections: "section 17", "sec. 17", "s.17", "s 17", "ss.17". An "s" right after an
  // apostrophe is a possessive ("the husband's 2 children"), not a section.
  const sections: string[] = [];
  for (const m of text.matchAll(/(?<!['’])\b(?:sections?|sec\.?|ss?\.|s)\s*(\d+)\b/gi)) {
    if (!inUsed(m.index!)) sections.push(`s.${Number(m[1])}`);
  }

  return { sections: uniq(sections), instruments: uniq(instruments), rules: uniq(rules), ruleNumbers: uniq(ruleNumbers) };
}

export function hasReferences(r: ProvisionRefs): boolean {
  return r.sections.length > 0 || r.rules.length > 0 || r.ruleNumbers.length > 0;
}

/** Regex (for Postgres ~) matching "Order <any> r.<n>" for rule numbers given without an Order. */
export function ruleNumberPattern(numbers: number[]): string | null {
  return numbers.length === 0 ? null : `^Order [IVXLC]+ r\\.(${numbers.join("|")})$`;
}
