// Reciprocal Rank Fusion (RRF): combines two ranked lists into one.
//
// Each list gives every chunk a rank (1 = best). A chunk's RRF score is the sum,
// over the lists it appears in, of 1 / (RRF_K + rank). With RRF_K = 60:
//   rank 1 -> 1/61 = 0.0164, rank 2 -> 1/62 = 0.0161, rank 10 -> 1/70 = 0.0143.
// A chunk near the top of BOTH lists beats a chunk at the top of only one.
// RRF uses only ranks, so the two lists' very different scores (cosine similarity
// and ts_rank_cd) never have to be compared with each other.
//
// NAMED PROVISIONS COME FIRST: a chunk whose stored instrument + refs match a
// provision the question names ("section 17 of the Evidence Act") is placed above
// every other chunk; such chunks are ordered among themselves by RRF, and all other
// chunks follow in RRF order. Why: with pure RRF a reference match found only by
// the keyword list scores 1/61 = 0.0164, while a chunk at rank 1 in one list and
// rank 3 in the other scores 1/61 + 1/63 = 0.0323, so the provision the user asked
// for by name could drop out of the top k (measured on the real data: EA-13 with
// fixed-size chunks).
// Ties (equal RRF): (1) a chunk found by both lists, (2) the higher vector similarity.

export const RRF_K = 60;

export type FusionCandidate = {
  id: number;
  vecRank: number | null;
  kwRank: number | null;
  refMatch: boolean;
  similarity: number;
};

export function rrfScore(c: Pick<FusionCandidate, "vecRank" | "kwRank">): number {
  return (c.vecRank ? 1 / (RRF_K + c.vecRank) : 0) + (c.kwRank ? 1 / (RRF_K + c.kwRank) : 0);
}

export function fuse<T extends FusionCandidate>(candidates: T[], k: number): (T & { rrf: number })[] {
  return candidates
    .map((c) => ({ ...c, rrf: rrfScore(c) }))
    .sort(
      (a, b) =>
        Number(b.refMatch) - Number(a.refMatch) ||
        b.rrf - a.rrf ||
        Number(b.vecRank !== null && b.kwRank !== null) - Number(a.vecRank !== null && a.kwRank !== null) ||
        b.similarity - a.similarity ||
        a.id - b.id,
    )
    .slice(0, k);
}
