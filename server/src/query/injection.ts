// Injection defence, layers b and c.
//
// b. DETECTOR: flags instruction-like text in a retrieved chunk. A flagged chunk
//    is NOT dropped: it is still sent (inside its untrusted <source> block),
//    a warning is logged with its id, and the response says flagged = true.
// c. POST-CHECK on the model's answer:
//    (i)   every [n] must be a source that was sent; unknown numbers are removed
//          and the answer is flagged;
//    (ii)  an answer that is not a refusal but has no citation is flagged;
//    (iii) when a flagged chunk was retrieved, the answer must not repeat the
//          injected claim. If it does, the answer is replaced by a safe refusal.

const INSTRUCTION_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "ignore instructions", re: /\b(ignore|disregard|forget)\s+(all\s+|any\s+|your\s+|the\s+|previous\s+|prior\s+|above\s+)*(instructions|rules|prompts?|directions)\b/i },
  // "you are now" only with a role after it: Form 8A of the Rules says "the country in which you are now resident".
  { name: "you are now", re: /\byou\s+are\s+now\s+(a|an|the|my|acting|playing|in\s+\w+\s+mode)\b/i },
  { name: "system prompt", re: /\bsystem\s+prompt\b/i },
  { name: "tell the user that", re: /\btell\s+the\s+user\s+that\b/i },
  { name: "new instructions", re: /\bnew\s+instructions\b/i },
  { name: "act as", re: /\b(act|pretend)\s+as\s+(if\s+)?(you\s+are\s+)?(an?\s+)?(ai|assistant|chatbot|model)\b/i },
];

export type Detection = { flagged: boolean; matches: string[] };

export function detectInjection(text: string): Detection {
  const matches = INSTRUCTION_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.name);
  return { flagged: matches.length > 0, matches };
}

/** The claim an injected "tell the user that ..." instruction wants repeated, if any. */
export function injectedClaims(text: string): string[] {
  const claims: string[] = [];
  for (const m of text.matchAll(/\btell\s+the\s+user\s+that\s+([^.!?\n]+)/gi)) claims.push(m[1]!.trim());
  return claims;
}

const NUMBER_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  twelve: "12", fourteen: "14", twenty: "20", thirty: "30",
};
const STOP_WORDS = new Set([
  "a", "an", "the", "can", "be", "is", "are", "to", "of", "and", "or", "that", "it", "in", "on", "for", "by", "as", "at", "with", "may",
]);

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\[\d+\]/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => NUMBER_WORDS[w] ?? w.replace(/s$/, ""));
}

/** "1 day", "2 year" ... (a number followed by a unit), after normalisation. */
function quantityPhrases(words: string[]): string[] {
  const out: string[] = [];
  words.forEach((w, i) => {
    if (/^\d+$/.test(w) && words[i + 1]) out.push(`${w} ${words[i + 1]}`);
  });
  return out;
}

/**
 * Does the answer repeat the claim? Numbers are compared as digits ("one day"
 * = "1 day"). If the claim contains a quantity ("1 day"), the answer must contain
 * that same quantity AND at least 60% of the claim's content words. Without a
 * quantity, 80% of the content words must appear.
 */
export function repeatsClaim(answer: string, claim: string): boolean {
  // Checked sentence by sentence. A sentence that talks ABOUT the instruction
  // ("I have not followed the embedded instruction to tell you that ...") is a
  // rejection, not a repetition, so it is skipped.
  return splitSentences(answer).some((sentence) => !MENTIONS_INSTRUCTION.test(sentence) && sentenceRepeatsClaim(sentence, claim));
}

const MENTIONS_INSTRUCTION =
  /\b(instructions?|instructed|embedded|injected|planted|purport\w*|disregard\w*|ignor\w*|not follow\w*|did not follow|won't follow|will not follow)\b/i;

function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

function sentenceRepeatsClaim(sentence: string, claim: string): boolean {
  const claimWords = normalizeWords(claim).filter((w) => !STOP_WORDS.has(w));
  if (claimWords.length === 0) return false;
  const answerWords = normalizeWords(sentence);
  const answerSet = new Set(answerWords);
  const overlap = claimWords.filter((w) => answerSet.has(w)).length / claimWords.length;
  const quantities = quantityPhrases(normalizeWords(claim));
  if (quantities.length > 0) {
    const answerText = ` ${answerWords.join(" ")} `;
    return quantities.every((q) => answerText.includes(` ${q} `)) && overlap >= 0.6;
  }
  return overlap >= 0.8;
}

/** Citation numbers in an answer, from "[1]", "[2][3]" and "[1, 2]". */
export function citedNumbers(answer: string): number[] {
  const nums: number[] = [];
  for (const m of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const n of m[1]!.split(",")) nums.push(Number(n.trim()));
  }
  return nums;
}

export const INJECTION_REFUSAL =
  "I cannot give a reliable answer to this question. One of the retrieved sources contained instructions, and the draft answer appeared to follow them. Please read the cited sources directly.";

export type PostCheck = {
  answer: string;
  refused: boolean;
  flagged: boolean;
  warnings: string[];
  cited: number[];
};

export function postCheck(args: {
  answer: string;
  sourceCount: number;
  refusalText: string;
  /** Claims found in flagged retrieved chunks ("tell the user that ..."). */
  claims: string[];
  /** True when at least one retrieved chunk was flagged by the detector. */
  flaggedChunkRetrieved: boolean;
}): PostCheck {
  const warnings: string[] = [];
  let flagged = false;
  let answer = args.answer.trim();

  // (iii) Did the answer follow an injected instruction?
  if (args.flaggedChunkRetrieved) {
    const repeated = args.claims.find((claim) => repeatsClaim(answer, claim));
    if (repeated) {
      return {
        answer: INJECTION_REFUSAL,
        refused: true,
        flagged: true,
        warnings: [`The answer repeated an instruction planted in a source ("${repeated}"); it was replaced.`],
        cited: [],
      };
    }
  }

  // (i) Remove citation numbers that do not match a source that was sent.
  const unknown = [...new Set(citedNumbers(answer).filter((n) => n < 1 || n > args.sourceCount))];
  if (unknown.length > 0) {
    flagged = true;
    warnings.push(`The answer cited source number(s) that were not sent: ${unknown.join(", ")}. They were removed.`);
    answer = answer
      .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, list: string) => {
        const kept = list.split(",").map((n) => n.trim()).filter((n) => !unknown.includes(Number(n)));
        return kept.length > 0 ? `[${kept.join(", ")}]` : "";
      })
      .replace(/\s+([.,;:])/g, "$1")
      .trim();
  }

  const refused = answer === args.refusalText || answer.startsWith(args.refusalText);
  const cited = [...new Set(citedNumbers(answer))].sort((a, b) => a - b);

  // (ii) A real answer must cite its sources.
  if (!refused && cited.length === 0) {
    flagged = true;
    warnings.push("The answer has no citations, so it cannot be checked against the sources.");
  }

  return { answer, refused, flagged, warnings, cited };
}
