import { MODEL_MAX_TOKENS, SPECIAL_TOKENS } from "../config/limits.js";
import type { TokenCounter } from "./model.js";
import type { ChunkDraft, Provision, SourceLine } from "./types.js";

// Two chunking strategies. Both are stored, so retrieval can compare them.
//
// A. FIXED-SIZE WITH OVERLAP ("fixed")
//    Why it exists: it is the simple baseline most RAG systems start with. It
//    ignores the document's structure and cuts the text every CHUNK_SIZE_TOKENS
//    tokens, repeating the last CHUNK_OVERLAP_TOKENS tokens of the previous chunk
//    at the start of the next one so that text at a boundary is not lost. Its
//    weakness: a cut can fall in the middle of a section and separate a rule
//    from its exception ("Provided that ...").
//
// B. STRUCTURE-AWARE ("structure")
//    Why it exists: legal text is organised in sections and rules, and a
//    citation points at one of them. One chunk = one section (or rule, schedule,
//    form) with all its subsections and provisos, and the heading and citation
//    label attached at the top. Only a provision longer than the model's limit is
//    split, at subsection boundaries ((1), (2), ...), with a small overlap; every
//    part repeats the heading and label.
//
// THE 512-TOKEN LIMIT: snowflake-arctic-embed-s reads at most 512 tokens
// (including [CLS] and [SEP]) and silently drops the rest. Every chunk of both
// strategies is checked with the model's own tokenizer and may not exceed it.

export const STRUCTURE_SPLIT_OVERLAP_TOKENS = 40;

/** A word of the document with where it came from. */
type Word = { text: string; tokens: number; provision: number; page: number | null; line: number; newline: boolean };

export class ChunkTooLongError extends Error {
  override readonly name = "ChunkTooLongError";
}

function assertFits(text: string, counter: TokenCounter, label: string, max: number): number {
  const tokens = counter.count(text);
  if (tokens > max) {
    throw new ChunkTooLongError(`${label}: chunk has ${tokens} tokens, more than the limit of ${max}.`);
  }
  return tokens;
}

/** Splits one very long "word" (e.g. a run of dots in a form) into pieces of at most maxTokens. */
function splitLongWord(word: string, counter: TokenCounter, maxTokens: number): string[] {
  if (counter.countWord(word) <= maxTokens) return [word];
  const pieces: string[] = [];
  let piece = "";
  for (const ch of word) {
    if (piece !== "" && counter.countWord(piece + ch) > maxTokens) {
      pieces.push(piece);
      piece = "";
    }
    piece += ch;
  }
  if (piece !== "") pieces.push(piece);
  return pieces;
}

function wordsOfLines(
  lines: SourceLine[],
  provision: number,
  counter: TokenCounter,
  maxWordTokens: number,
): Word[] {
  const words: Word[] = [];
  for (const line of lines) {
    let first = true;
    for (const raw of line.text.split(/\s+/).filter(Boolean)) {
      for (const text of splitLongWord(raw, counter, maxWordTokens)) {
        words.push({ text, tokens: counter.countWord(text), provision, page: line.page, line: line.index, newline: first });
        first = false;
      }
    }
  }
  return words;
}

function joinWords(words: Word[]): string {
  return words
    .map((w, i) => (i === 0 ? w.text : `${w.newline ? "\n" : " "}${w.text}`))
    .join("");
}

/** Line indexes as runs of consecutive numbers, e.g. [3,4,5,9] -> [[3,5],[9,9]]. */
export function lineRuns(indexes: number[]): [number, number][] {
  const sorted = [...new Set(indexes)].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const i of sorted) {
    const last = runs[runs.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else runs.push([i, i]);
  }
  return runs;
}

const sumTokens = (words: Word[]) => words.reduce((s, w) => s + w.tokens, 0);
const uniquePages = (words: Word[]) =>
  [...new Set(words.map((w) => w.page).filter((p): p is number => p !== null))];

/** The heading line as it appears in the source, e.g. "84. Admissibility of ...". */
function headingLineOf(p: Provision): SourceLine | null {
  return p.headingLine ?? null;
}

// ---------------------------------------------------------------- strategy A

export function chunkFixed(
  provisions: Provision[],
  counter: TokenCounter,
  options: { sizeTokens: number; overlapTokens: number; maxTokens?: number },
): ChunkDraft[] {
  const max = options.maxTokens ?? MODEL_MAX_TOKENS;
  if (options.sizeTokens + options.overlapTokens + SPECIAL_TOKENS > max) {
    throw new Error("CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS does not fit the model limit.");
  }
  // The document's text in order: each provision's heading line, then its body.
  const words: Word[] = [];
  provisions.forEach((p, i) => {
    const heading = headingLineOf(p);
    words.push(...wordsOfLines(heading ? [heading, ...p.lines] : p.lines, i, counter, 64));
  });

  const chunks: ChunkDraft[] = [];
  let start = 0;
  let previous: Word[] = [];
  while (start < words.length) {
    // New content: as many words as fit in sizeTokens.
    let end = start;
    let tokens = 0;
    while (end < words.length && tokens + words[end]!.tokens <= options.sizeTokens) {
      tokens += words[end]!.tokens;
      end += 1;
    }
    if (end === start) end = start + 1; // cannot happen: words are at most 64 tokens
    // Overlap: the last words of the previous chunk, up to overlapTokens.
    const overlap: Word[] = [];
    let overlapTokens = 0;
    for (let i = previous.length - 1; i >= 0; i -= 1) {
      if (overlapTokens + previous[i]!.tokens > options.overlapTokens) break;
      overlap.unshift(previous[i]!);
      overlapTokens += previous[i]!.tokens;
    }
    const body = words.slice(start, end);
    const all = [...overlap, ...body];
    const text = joinWords(all);
    const first = provisions[body[0]!.provision]!;
    const last = provisions[body[body.length - 1]!.provision]!;
    const covered = [...new Set(all.map((w) => w.provision))].map((i) => provisions[i]!);
    const label =
      first === last
        ? first.label
        : first.instrument === last.instrument
          ? `${first.instrument}, ${first.ref} to ${last.ref}`
          : `${first.label} to ${last.label}`;
    chunks.push({
      strategy: "fixed",
      ordinal: chunks.length,
      page: body[0]!.page,
      section: first.ref,
      citationLabel: label,
      text,
      tokenCount: assertFits(text, counter, label, max),
      metadata: {
        instrument: first.instrument,
        group: first.group,
        refs: covered.map((p) => p.ref),
        pages: uniquePages(all),
        lineRange: [all[0]!.line, all[all.length - 1]!.line],
        lineRuns: lineRuns(all.map((w) => w.line)),
        overlapTokens,
      },
    });
    previous = body;
    start = end;
  }
  return chunks;
}

// ---------------------------------------------------------------- strategy B

/** The heading block attached to every structure-aware chunk of a provision. */
export function headerFor(p: Provision): string {
  // Markdown labels already end with the heading, so it is not repeated.
  const lines = [p.heading && !p.label.endsWith(p.heading) ? `${p.label}: ${p.heading}` : p.label];
  const c = p.context;
  const where = [
    c.part && c.partTitle ? `${c.part} (${c.partTitle})` : c.part,
    c.order && c.orderTitle ? `${c.order} (${c.orderTitle})` : c.order,
    c.crossHeading,
  ].filter(Boolean);
  if (where.length > 0) lines.push(`[${where.join("; ")}]`);
  return lines.join("\n");
}

/** Lines that start a subsection "(1)", a schedule paragraph "12.", or a numbered fee item. */
const BLOCK_START = /^(\(\d+[A-Za-z]?\)|\d+\.\s)/;

function splitIntoBlocks(words: Word[], lines: SourceLine[]): Word[][] {
  const startsBlock = new Set(lines.filter((l) => BLOCK_START.test(l.text)).map((l) => l.index));
  const blocks: Word[][] = [];
  for (const w of words) {
    if (blocks.length === 0 || (w.newline && startsBlock.has(w.line))) blocks.push([]);
    blocks[blocks.length - 1]!.push(w);
  }
  return blocks;
}

/** Splits a too-long block into sentences ("." ";" ":" at a word end), then into word runs. */
function splitBlock(block: Word[], budget: number): Word[][] {
  const sentences: Word[][] = [];
  let current: Word[] = [];
  for (const w of block) {
    current.push(w);
    if (/[.;:]$/.test(w.text)) {
      sentences.push(current);
      current = [];
    }
  }
  if (current.length > 0) sentences.push(current);
  const out: Word[][] = [];
  for (const s of sentences) {
    if (sumTokens(s) <= budget) {
      out.push(s);
      continue;
    }
    let run: Word[] = [];
    for (const w of s) {
      if (run.length > 0 && sumTokens(run) + w.tokens > budget) {
        out.push(run);
        run = [];
      }
      run.push(w);
    }
    if (run.length > 0) out.push(run);
  }
  return out;
}

export function chunkStructure(
  provisions: Provision[],
  counter: TokenCounter,
  options: { maxTokens?: number; splitOverlapTokens?: number } = {},
): { chunks: ChunkDraft[]; splitProvisions: number } {
  const max = options.maxTokens ?? MODEL_MAX_TOKENS;
  const overlapLimit = options.splitOverlapTokens ?? STRUCTURE_SPLIT_OVERLAP_TOKENS;
  const chunks: ChunkDraft[] = [];
  let splitProvisions = 0;

  provisions.forEach((p, index) => {
    const header = headerFor(p);
    const headerTokens = header.split(/\s+/).filter(Boolean).reduce((s, w) => s + counter.countWord(w), 0);
    const words = wordsOfLines(p.lines, index, counter, 64);
    const bodyTokens = sumTokens(words);
    const firstLine = headingLineOf(p)?.index ?? p.lines[0]?.index ?? 0;
    const lastLine = p.lines[p.lines.length - 1]?.index ?? firstLine;
    const base = {
      strategy: "structure" as const,
      section: p.ref,
      citationLabel: p.label,
    };
    const meta = (part: Word[], extra: Partial<ChunkDraft["metadata"]>): ChunkDraft["metadata"] => ({
      instrument: p.instrument,
      group: p.group,
      refs: [p.ref],
      pages: uniquePages(part).length > 0 ? uniquePages(part) : [headingLineOf(p)?.page].filter((x): x is number => typeof x === "number"),
      lineRange: [part[0]?.line ?? firstLine, part[part.length - 1]?.line ?? lastLine],
      lineRuns: lineRuns([...(headingLineOf(p) ? [headingLineOf(p)!.index] : []), ...part.map((w) => w.line)]),
      heading: p.heading,
      context: p.context,
      ...extra,
    });

    if (SPECIAL_TOKENS + headerTokens + bodyTokens <= max) {
      const text = words.length > 0 ? `${header}\n${joinWords(words)}` : header;
      chunks.push({
        ...base,
        ordinal: chunks.length,
        page: words[0]?.page ?? headingLineOf(p)?.page ?? null,
        text,
        tokenCount: assertFits(text, counter, p.label, max),
        metadata: { ...meta(words, {}), lineRange: [firstLine, lastLine] },
      });
      return;
    }

    // Too long: split at subsection boundaries, keeping whole blocks together.
    splitProvisions += 1;
    const budget = max - SPECIAL_TOKENS - headerTokens - overlapLimit;
    if (budget < 50) throw new Error(`${p.label}: heading is too long to leave room for text.`);
    const pieces = splitIntoBlocks(words, p.lines).flatMap((b) => (sumTokens(b) <= budget ? [b] : splitBlock(b, budget)));
    const parts: Word[][] = [];
    let current: Word[] = [];
    for (const piece of pieces) {
      if (current.length > 0 && sumTokens(current) + sumTokens(piece) > budget) {
        parts.push(current);
        current = [];
      }
      current.push(...piece);
    }
    if (current.length > 0) parts.push(current);

    parts.forEach((part, i) => {
      // Small overlap: the end of the previous part (its last sentence, cut to overlapLimit tokens).
      const overlap: Word[] = [];
      if (i > 0) {
        const prev = parts[i - 1]!;
        let t = 0;
        for (let k = prev.length - 1; k >= 0; k -= 1) {
          if (t + prev[k]!.tokens > overlapLimit) break;
          if (overlap.length > 0 && /[.;:]$/.test(prev[k]!.text)) break; // stop at the previous sentence end
          overlap.unshift(prev[k]!);
          t += prev[k]!.tokens;
        }
      }
      const bodyText = joinWords([...overlap, ...part]);
      const text = `${header}\n${bodyText}`;
      chunks.push({
        ...base,
        ordinal: chunks.length,
        page: part[0]!.page,
        text,
        tokenCount: assertFits(text, counter, `${p.label} (part ${i + 1})`, max),
        metadata: meta([...overlap, ...part], { part: i + 1, parts: parts.length, split: true }),
      });
    });
  });

  return { chunks, splitProvisions };
}
