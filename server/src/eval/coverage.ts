// EXPECTED SECTION COVERAGE
//
// "Hit" alone is unfair to the structure-aware strategy: a fixed-size chunk
// labelled "s.83 to s.84" counts as a hit for s.84 even if it holds only the
// first lines of s.84. Coverage measures how much of the expected provision's
// text actually reached the model:
//
//   coverage = (words of the provision that appear in the retrieved top-k text)
//              / (all words of the provision)
//
// The provision's text comes from its structure-aware chunk(s) (heading lines
// removed). A word "appears" when it is part of a run of SHINGLE consecutive
// words that is found, word for word, in the retrieved chunks' text. Matching
// runs of words (not single words) stops common words like "the" or "court"
// from counting by accident. Result: a number from 0 to 1.

export const SHINGLE = 5;

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** The body of a structure-aware chunk: without the "<label>: <heading>" line and the "[Part ...]" line. */
export function structureChunkBody(text: string): string {
  const lines = text.split("\n");
  let start = 1; // the label/heading line
  if (lines[1] && /^\[.*\]$/.test(lines[1].trim())) start = 2; // the context line
  return lines.slice(start).join("\n");
}

export function coverage(provisionText: string, retrievedTexts: string[]): number {
  const target = words(provisionText);
  if (target.length === 0) return 0;
  const n = Math.min(SHINGLE, target.length);
  const available = new Set<string>();
  for (const text of retrievedTexts) {
    const w = words(text);
    for (let i = 0; i + n <= w.length; i += 1) available.add(w.slice(i, i + n).join(" "));
  }
  const covered = new Array<boolean>(target.length).fill(false);
  for (let i = 0; i + n <= target.length; i += 1) {
    if (available.has(target.slice(i, i + n).join(" "))) {
      for (let j = i; j < i + n; j += 1) covered[j] = true;
    }
  }
  return covered.filter(Boolean).length / target.length;
}
