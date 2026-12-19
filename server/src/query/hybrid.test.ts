import { describe, expect, it } from "vitest";
import { QUERY_PREFIX } from "../config/limits.js";
import { FakeEmbedder } from "../ingestion/model.js";
import { answerQuestion, chatBodySchema } from "./chat.js";
import { fuse, rrfScore } from "./fusion.js";
import { FakeAnswerProvider } from "./provider.js";
import { hasReferences, parseReferences, ruleNumberPattern } from "./references.js";
import { chunk, FakeRetriever } from "./testHelpers.js";

describe("provision references in a question", () => {
  it.each([
    ["What does section 17 of the Evidence Act say?", { sections: ["s.17"], instruments: ["Evidence Act 2011"], rules: [], ruleNumbers: [] }],
    ["Explain s.84", { sections: ["s.84"], instruments: [], rules: [], ruleNumbers: [] }],
    ["Explain s 84 and sec. 85", { sections: ["s.84", "s.85"], instruments: [], rules: [], ruleNumbers: [] }],
    ["What does rule 15 of Order V require?", { sections: [], instruments: [], rules: ["Order V r.15"], ruleNumbers: [] }],
    ["Order V r.15 of the Matrimonial Causes Rules", { sections: [], instruments: ["Matrimonial Causes Rules"], rules: ["Order V r.15"], ruleNumbers: [] }],
    ["Order V, rule 15", { sections: [], instruments: [], rules: ["Order V r.15"], ruleNumbers: [] }],
    ["order xiv rule 6", { sections: [], instruments: [], rules: ["Order XIV r.6"], ruleNumbers: [] }],
    ["What does rule 2 say?", { sections: [], instruments: [], rules: [], ruleNumbers: [2] }],
    ["Section 30 of the Matrimonial Causes Act", { sections: ["s.30"], instruments: ["Matrimonial Causes Act"], rules: [], ruleNumbers: [] }],
  ])("%s", (question, expected) => {
    expect(parseReferences(question)).toEqual(expected);
  });

  // Negative controls: no reference where there is none.
  it.each([
    "Can I file for divorce six months after my wedding?",
    "The husband's 2 children live with their mother.",
    "What are the rules about evidence of 3 witnesses?",
  ])("finds no provision reference in %j", (question) => {
    expect(hasReferences(parseReferences(question))).toBe(false);
  });

  it("rule numbers without an Order become a pattern for every Order", () => {
    expect(ruleNumberPattern([15, 3])).toBe("^Order [IVXLC]+ r\\.(15|3)$");
    expect(new RegExp(ruleNumberPattern([15])!).test("Order V r.15")).toBe(true);
    expect(new RegExp(ruleNumberPattern([15])!).test("Order V r.150")).toBe(false);
    expect(ruleNumberPattern([])).toBeNull();
  });
});

describe("Reciprocal Rank Fusion (RRF, constant 60)", () => {
  // The worked example in ARCHITECTURE.md.
  const c = (id: number, vecRank: number | null, kwRank: number | null, refMatch = false, similarity = 0.7) => ({ id, vecRank, kwRank, refMatch, similarity });

  it("adds 1 / (60 + rank) over the lists a chunk appears in", () => {
    expect(rrfScore({ vecRank: 1, kwRank: null })).toBeCloseTo(1 / 61, 12); // 0.016393
    expect(rrfScore({ vecRank: 3, kwRank: 2 })).toBeCloseTo(1 / 63 + 1 / 62, 12); // 0.031002
    expect(rrfScore({ vecRank: null, kwRank: null })).toBe(0);
  });

  it("a chunk good in BOTH lists beats a chunk that tops only one", () => {
    const out = fuse([c(1, 1, null), c(2, 3, 2), c(3, null, 1)], 3);
    expect(out.map((x) => x.id)).toEqual([2, 1, 3]);
  });

  it("a chunk matching a provision named in the question comes first", () => {
    const out = fuse([c(1, 1, 3), c(2, null, 1, true), c(3, 2, 2)], 3);
    expect(out.map((x) => x.id)).toEqual([2, 1, 3]);
  });

  it("equal RRF: found by both lists first, then higher similarity", () => {
    const out = fuse([c(1, 1, null, false, 0.9), c(2, null, 1, false, 0.5), c(3, 1, null, false, 0.6)], 3);
    expect(out.map((x) => x.id)).toEqual([1, 3, 2]);
  });

  it("returns at most k", () => {
    expect(fuse([c(1, 1, 1), c(2, 2, 2), c(3, 3, 3)], 2)).toHaveLength(2);
  });
});

describe("chat in hybrid mode", () => {
  const deps = (retriever: FakeRetriever, over: object = {}) => {
    const embedder = new FakeEmbedder();
    return { embedderInstance: embedder, deps: { embedder: async () => embedder, retriever, provider: new FakeAnswerProvider("A [1]."), similarityThreshold: 0.5, ...over } };
  };

  it("the vector leg gets the question WITH the prefix; the keyword leg gets it WITHOUT", async () => {
    const retriever = new FakeRetriever([chunk({ chunkId: 17 })]);
    const d = deps(retriever);
    await answerQuestion(d.deps, chatBodySchema.parse({ question: "What does section 17 say?", retrieval: "hybrid" }));
    expect(d.embedderInstance.inputs).toEqual([`${QUERY_PREFIX}What does section 17 say?`]);
    expect(retriever.calls[0]).toMatchObject({ mode: "hybrid", queryText: "What does section 17 say?" });
    expect(retriever.calls[0]!.queryText).not.toContain(QUERY_PREFIX);
  });

  it("uses RETRIEVAL_MODE when the body does not say, and the body when it does", async () => {
    const retriever = new FakeRetriever([chunk({ chunkId: 1 })]);
    await answerQuestion(deps(retriever).deps, chatBodySchema.parse({ question: "Q?" })); // no setting: hybrid
    await answerQuestion(deps(retriever, { defaultRetrieval: "vector" }).deps, chatBodySchema.parse({ question: "Q?" }));
    await answerQuestion(deps(retriever, { defaultRetrieval: "vector" }).deps, chatBodySchema.parse({ question: "Q?", retrieval: "hybrid" }));
    expect(retriever.calls.map((x) => x.mode)).toEqual(["hybrid", "vector", "hybrid"]);
  });

  it("rejects an unknown retrieval mode", () => {
    expect(chatBodySchema.safeParse({ question: "Q", retrieval: "bm25" }).success).toBe(false);
  });

  // In hybrid mode the first chunk (best RRF) may have a LOW similarity; the threshold
  // must use the highest similarity among the final chunks.
  it("threshold uses the highest similarity among the final chunks, not the first chunk's", async () => {
    const lowFirst = [chunk({ chunkId: 17, score: 0.42 }), chunk({ chunkId: 5, score: 0.71 })];
    const provider = new FakeAnswerProvider("A [1].");
    const res = await answerQuestion(
      { ...deps(new FakeRetriever(lowFirst)).deps, provider, similarityThreshold: 0.6 },
      chatBodySchema.parse({ question: "Q?", retrieval: "hybrid", k: 2 }),
    );
    expect(provider.calls).toHaveLength(1);
    expect(res.refused).toBe(false);
  });

  // Negative control: every final chunk below the threshold -> refused, no model call.
  it("refuses without a model call when every final chunk is below the threshold", async () => {
    const allLow = [chunk({ chunkId: 17, score: 0.42 }), chunk({ chunkId: 5, score: 0.55 })];
    const provider = new FakeAnswerProvider("A [1].");
    const res = await answerQuestion(
      { ...deps(new FakeRetriever(allLow)).deps, provider, similarityThreshold: 0.6 },
      chatBodySchema.parse({ question: "Q?", retrieval: "hybrid", k: 2 }),
    );
    expect(provider.calls).toHaveLength(0);
    expect(res.refused).toBe(true);
  });
});
