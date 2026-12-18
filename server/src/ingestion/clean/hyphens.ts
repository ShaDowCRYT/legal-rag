import type { SourceLine } from "../types.js";

// Hyphen clean-up.
// 1. Unicode hyphens U+2010, U+2011, U+2012 become a normal "-". (The Matrimonial
//    Causes Act file writes "non‐consummation" with U+2010.)
// 2. U+2013 (en dash) becomes "-" only when it sits between two letters, i.e. it
//    is used as a hyphen inside a word. Spaced en dashes ("PART II – RELEVANCY")
//    are real dashes and stay.
// 3. Soft hyphens U+00AD: at the end of a line they mark a line break inside a
//    word (joined in step 4); in the middle of a line they are invisible and are removed.
// 4. A word broken across two lines with a hyphen ("provi-" + "sions") is joined.
//    The hyphen is kept only when the document itself writes the joined word with
//    a hyphen elsewhere ("sub-rule"), or the first part is a prefix that always
//    takes a hyphen ("non-", "self-", "ex-", "quasi-", "cross-").

export type HyphenStats = {
  unicodeHyphens: number; // U+2010, U+2011, U+2012
  enDashesInWords: number; // U+2013 between letters
  softHyphens: number; // U+00AD
  lineBreaksJoined: number;
  joinedKeepingHyphen: number;
};

const ALWAYS_HYPHENATED_PREFIXES = new Set(["non", "self", "ex", "quasi", "cross"]);

export function normalizeHyphens(lines: SourceLine[]): { lines: SourceLine[]; stats: HyphenStats } {
  const stats: HyphenStats = {
    unicodeHyphens: 0,
    enDashesInWords: 0,
    softHyphens: 0,
    lineBreaksJoined: 0,
    joinedKeepingHyphen: 0,
  };

  // Steps 1 to 3, line by line.
  const replaced = lines.map((line) => {
    let text = line.text.replace(/[‐‑‒]/g, () => {
      stats.unicodeHyphens += 1;
      return "-";
    });
    text = text.replace(/(\p{L})–(?=\p{L})/gu, (_match, letter: string) => {
      stats.enDashesInWords += 1;
      return `${letter}-`;
    });
    text = text.replace(/­(?=\s*$)/, () => {
      stats.softHyphens += 1;
      return "-";
    });
    text = text.replace(/­/g, () => {
      stats.softHyphens += 1;
      return "";
    });
    return { ...line, text };
  });

  // Words the document writes in the middle of a line, to decide step 4.
  const vocabulary = new Set<string>();
  for (const line of replaced) {
    for (const word of line.text.toLowerCase().match(/[\p{L}]+(?:-[\p{L}]+)*/gu) ?? []) {
      vocabulary.add(word);
    }
  }

  // Step 4: join words broken across lines.
  const out: SourceLine[] = [];
  for (let i = 0; i < replaced.length; i += 1) {
    const current = replaced[i]!;
    const next = replaced[i + 1];
    const broken = current.text.match(/(\p{L}+)-$/u);
    // The end of the word, plus any punctuation stuck to it ("sions." or "proceedings,").
    const continuation = next?.text.match(/^(\p{Ll}[\p{L}]*)([.,;:)\]]*)(.*)$/u);
    if (broken && next && continuation && !/--$/.test(current.text)) {
      const head = broken[1]!;
      const tail = continuation[1]!;
      const punctuation = continuation[2]!;
      const rest = continuation[3]!.trim();
      const hyphenated = `${head}-${tail}`.toLowerCase();
      const solid = `${head}${tail}`.toLowerCase();
      const keepHyphen =
        vocabulary.has(hyphenated) ||
        (!vocabulary.has(solid) && ALWAYS_HYPHENATED_PREFIXES.has(head.toLowerCase()));
      const joined = current.text.slice(0, -1) + (keepHyphen ? "-" : "") + tail + punctuation;
      stats.lineBreaksJoined += 1;
      if (keepHyphen) stats.joinedKeepingHyphen += 1;
      out.push({ ...current, text: joined });
      if (rest !== "") {
        replaced[i + 1] = { ...next, text: rest };
      } else {
        i += 1; // the next line was only the end of the broken word
      }
      continue;
    }
    out.push(current);
  }

  return { lines: out, stats };
}

/** Counts characters that this step is meant to remove, for before/after proof. */
export function countHyphenTargets(lines: SourceLine[]): {
  unicodeHyphens: number;
  enDashesInWords: number;
  softHyphens: number;
  linesEndingInBrokenWord: number;
} {
  let unicodeHyphens = 0;
  let enDashesInWords = 0;
  let softHyphens = 0;
  let linesEndingInBrokenWord = 0;
  lines.forEach((line, i) => {
    unicodeHyphens += (line.text.match(/[‐‑‒]/g) ?? []).length;
    enDashesInWords += (line.text.match(/\p{L}–(?=\p{L})/gu) ?? []).length;
    softHyphens += (line.text.match(/­/g) ?? []).length;
    const next = lines[i + 1];
    if (
      /\p{L}[-‐‑‒­]$/u.test(line.text) &&
      !/[-‐]{2}$/.test(line.text) &&
      next &&
      /^\p{Ll}/u.test(next.text)
    ) {
      linesEndingInBrokenWord += 1;
    }
  });
  return { unicodeHyphens, enDashesInWords, softHyphens, linesEndingInBrokenWord };
}
