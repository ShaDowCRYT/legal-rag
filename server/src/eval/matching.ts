// The matching rule used by the evaluation.
//
// A chunk MATCHES an expected citation (for example "Evidence Act 2011, s.84")
// when one of the provisions the chunk covers, written as "<instrument>, <ref>",
// equals it. A structure-aware chunk covers one provision (its refs are
// ["s.84"]). A fixed-size chunk can cover several ("s.83 to s.84" has refs
// ["s.83", "s.84"]), so it matches s.83 AND s.84, even if it holds only the first
// lines of s.84. The coverage measure (coverage.ts) corrects for that.

export type MatchableChunk = { instrument: string; refs: string[] };

/** The expected citations this chunk matches. */
export function matchedCitations(chunk: MatchableChunk, expected: string[]): string[] {
  const provisions = new Set(chunk.refs.map((ref) => `${chunk.instrument}, ${ref}`));
  return expected.filter((e) => provisions.has(e));
}

/** Rank (1-based) of the first retrieved chunk that matches any expected citation, or null. */
export function firstHitRank(retrieved: MatchableChunk[], expected: string[]): number | null {
  const i = retrieved.findIndex((c) => matchedCitations(c, expected).length > 0);
  return i < 0 ? null : i + 1;
}

/** Every expected citation is matched by at least one retrieved chunk. */
export function allExpectedHit(retrieved: MatchableChunk[], expected: string[]): boolean {
  if (expected.length === 0) return false;
  const found = new Set(retrieved.flatMap((c) => matchedCitations(c, expected)));
  return expected.every((e) => found.has(e));
}

/** At least one CITED chunk matches an expected citation. */
export function citationMatch(cited: MatchableChunk[], expected: string[]): boolean {
  return cited.some((c) => matchedCitations(c, expected).length > 0);
}
