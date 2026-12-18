import type { InstrumentGroup, Provision, SourceLine } from "../types.js";

// Shared helpers for the statute parsers.

/** "84. Admissibility of ..." or "1.Institution of ..." -> number and title. */
export function matchNumberedHeading(text: string): { num: number; title: string } | null {
  const m = /^(\d{1,3})\s*\.\s*([A-Z“"'(].*)$/.exec(text);
  if (!m) return null;
  return { num: Number(m[1]), title: m[2]!.trim() };
}

/** Same, but the title may start with a lowercase letter ("81. in criminal cases ..."). */
export function matchLooseNumberedHeading(text: string): { num: number; title: string } | null {
  const m = /^(\d{1,3})\s*\.\s*(\p{L}.*)$/u.exec(text);
  if (!m) return null;
  return { num: Number(m[1]), title: m[2]!.trim() };
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };

/** Roman numeral to number. OCR sometimes writes "l" for "I" ("XlII"), so l counts as I. */
export function romanToInt(raw: string): number | null {
  const s = raw.replace(/l/g, "I").toUpperCase();
  if (!/^[IVXLC]+$/.test(s)) return null;
  let total = 0;
  for (let i = 0; i < s.length; i += 1) {
    const value = ROMAN[s[i]!]!;
    const next = ROMAN[s[i + 1] ?? ""] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
}

export function intToRoman(n: number): string {
  const table: [number, string][] = [
    [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  let rest = n;
  for (const [value, symbol] of table) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

/** "1", "XIV", "XlII" or "I" -> number. */
export function parseNumeral(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  return romanToInt(raw);
}

/** "PART II – RELEVANCY", "PART 1 - GENERAL", "PART lV" -> number and optional title. */
export function matchPartLine(text: string): { num: number; title: string } | null {
  const m = /^PART\s*([IVXLl]+|\d+)\b\s*(?:[-–—:.]\s*(.*))?$/.exec(text);
  if (!m) return null;
  const num = parseNumeral(m[1]!);
  if (num === null) return null;
  return { num, title: (m[2] ?? "").trim() };
}

/**
 * A short line just before a section heading that names a group of sections,
 * e.g. "Admissibility of Statements in Documents Produced by Computers".
 * Body lines almost always end in punctuation, so a cross-heading does not.
 */
export function looksLikeCrossHeading(text: string): boolean {
  return (
    text.length <= 90 &&
    /^[A-Z]/.test(text) &&
    !/[.,;:\-–—]$/.test(text) &&
    !/^\(/.test(text) &&
    !/^\[/.test(text) &&
    matchNumberedHeading(text) === null &&
    matchPartLine(text) === null
  );
}

export function makeProvision(args: {
  instrument: string;
  group: InstrumentGroup;
  ref: string;
  heading: string;
  context: Record<string, string>;
  headingLine: SourceLine;
}): Provision & { headingLine: SourceLine } {
  return {
    instrument: args.instrument,
    group: args.group,
    ref: args.ref,
    label: `${args.instrument}, ${args.ref}`,
    heading: args.heading,
    context: { ...args.context },
    lines: [],
    headingLine: args.headingLine,
  };
}

/**
 * Generic numbered-provision parser (sections of an Act, rules of an Order).
 * A numbered line starts a new provision only when its number is the next one
 * expected (up to 3 ahead, to survive gaps such as a repealed section). Any
 * other numbered line is treated as body text. This stops lists or references
 * like "30. Any sum received..." from being taken as headings.
 */
export class NumberedProvisionParser {
  readonly provisions: (Provision & { headingLine: SourceLine })[] = [];
  readonly orphanLines: SourceLine[] = [];
  readonly anomalies: string[] = [];
  private expected: number;
  private current: (Provision & { headingLine: SourceLine }) | null = null;
  private pendingCrossHeading: string[] = [];
  private afterStructuralLine = false;

  constructor(
    private readonly options: {
      instrument: string;
      group: InstrumentGroup;
      refFor: (num: number) => string;
      context: Record<string, string>;
      firstNumber?: number;
    },
  ) {
    this.expected = options.firstNumber ?? 1;
  }

  /** Context shared by the next provisions (Part, Order, ...). */
  setContext(key: string, value: string | undefined): void {
    if (value === undefined || value === "") delete this.options.context[key];
    else this.options.context[key] = value;
    this.afterStructuralLine = true;
    this.pendingCrossHeading = [];
  }

  /** Restart numbering (each Order of the Rules starts at rule 1). */
  restartNumbering(first = 1): void {
    this.current = null;
    this.expected = first;
  }

  feed(line: SourceLine): void {
    // A lowercase title is accepted only for exactly the next expected number.
    const loose = matchLooseNumberedHeading(line.text);
    const heading =
      matchNumberedHeading(line.text) ?? (loose && loose.num === this.expected ? loose : null);
    if (heading && heading.num >= this.expected && heading.num <= this.expected + 3) {
      if (heading.num !== this.expected) {
        this.anomalies.push(
          `${this.options.refFor(this.expected)} not found; jumped to ${this.options.refFor(heading.num)} (line ${line.index})`,
        );
      }
      this.startProvision(heading.num, heading.title, line);
      return;
    }
    // Heading that wraps onto a second line ("... guilt of crime" + "etc. asserted.").
    if (
      this.current &&
      this.current.lines.length === 0 &&
      !/[.]$/.test(this.current.heading) &&
      /^\p{Ll}/u.test(line.text)
    ) {
      this.current.heading = `${this.current.heading} ${line.text}`;
      return;
    }
    if (this.afterStructuralLine || !this.current) {
      // Lines after a PART/ORDER line and before the next heading are cross-headings.
      if (looksLikeCrossHeading(line.text)) {
        this.pendingCrossHeading.push(line.text);
        return;
      }
      if (!this.current) {
        this.orphanLines.push(line);
        this.anomalies.push(`line before the first ${this.options.instrument} provision was not used: "${line.text.slice(0, 80)}" (line ${line.index})`);
        return;
      }
    }
    this.current.lines.push(line);
  }

  private startProvision(num: number, title: string, line: SourceLine): void {
    // Cross-heading lines at the end of the previous provision belong to the next one.
    const cross = [...this.pendingCrossHeading];
    if (this.current && !this.afterStructuralLine) {
      while (this.current.lines.length > 0 && cross.length < 2) {
        const last = this.current.lines[this.current.lines.length - 1]!;
        if (!looksLikeCrossHeading(last.text)) break;
        cross.unshift(last.text);
        this.current.lines.pop();
      }
    }
    const context = { ...this.options.context };
    if (cross.length > 0) context.crossHeading = cross.join(" / ");
    this.current = makeProvision({
      instrument: this.options.instrument,
      group: this.options.group,
      ref: this.options.refFor(num),
      heading: title,
      context,
      headingLine: line,
    });
    this.provisions.push(this.current);
    this.expected = num + 1;
    this.pendingCrossHeading = [];
    this.afterStructuralLine = false;
  }
}
