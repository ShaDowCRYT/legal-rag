import crypto from "node:crypto";
import fs from "node:fs";
import { fromRepoRoot } from "../config/paths.js";
import { chunkFixed, chunkStructure } from "./chunking.js";
import { collapseDotLeaders } from "./clean/dots.js";
import { removeHeadersFooters, type RemovedLine } from "./clean/headers.js";
import { countHyphenTargets, normalizeHyphens, type HyphenStats } from "./clean/hyphens.js";
import { loadMarkdown, loadPdf } from "./loaders.js";
import type { ReadyEntry } from "./manifest.js";
import type { TokenCounter } from "./model.js";
import { parseStructure } from "./structure/index.js";
import type { ChunkDraft, LineRange, LoadedDocument, Strategy } from "./types.js";

// Turns one manifest entry into chunks for both strategies. No database here,
// so this whole step is unit-testable with a fake tokenizer.

export type StrategyStats = {
  chunks: number;
  maxTokens: number;
  avgTokens: number;
  splitSections: number;
  byGroup: Record<string, number>;
};

export type DocumentStats = {
  pageCount: number | null;
  linesLoaded: number;
  hyphens: { before: ReturnType<typeof countHyphenTargets>; changed: HyphenStats; after: ReturnType<typeof countHyphenTargets> };
  headersFootersRemoved: RemovedLine[];
  dotLeadersCollapsed: number;
  tocLinesSkipped: number;
  tocRanges: LineRange[];
  skippedRanges: LineRange[];
  provisions: number;
  anomalies: string[];
  strategies: Record<Strategy, StrategyStats>;
};

export type PreparedDocument = {
  entry: ReadyEntry;
  fileHash: string;
  chunks: ChunkDraft[];
  stats: DocumentStats;
};

export function sha256(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export async function loadDocument(entry: ReadyEntry): Promise<LoadedDocument> {
  const file = fromRepoRoot(entry.file);
  return entry.structure === "markdown" ? loadMarkdown(file) : loadPdf(file);
}

function strategyStats(chunks: ChunkDraft[], splitSections: number): StrategyStats {
  const byGroup: Record<string, number> = {};
  for (const c of chunks) byGroup[c.metadata.group] = (byGroup[c.metadata.group] ?? 0) + 1;
  const total = chunks.reduce((s, c) => s + c.tokenCount, 0);
  return {
    chunks: chunks.length,
    maxTokens: chunks.reduce((m, c) => Math.max(m, c.tokenCount), 0),
    avgTokens: chunks.length > 0 ? Math.round((total / chunks.length) * 10) / 10 : 0,
    splitSections,
    byGroup,
  };
}

export function prepareLoaded(
  entry: ReadyEntry,
  loaded: LoadedDocument,
  fileHash: string,
  counter: TokenCounter,
  options: { chunkSizeTokens: number; chunkOverlapTokens: number; skipToc?: boolean },
): PreparedDocument {
  // 1. Repeated page headers/footers first (they can sit between the two halves of a broken word).
  const headers = removeHeadersFooters(loaded.lines);
  // 2. Hyphens.
  const before = countHyphenTargets(headers.lines);
  const hyphens = normalizeHyphens(headers.lines);
  const after = countHyphenTargets(hyphens.lines);
  // 3. Dotted blanks in forms.
  const dots = collapseDotLeaders(hyphens.lines);
  // 4. Structure: provisions, tables of contents and other skipped ranges.
  const parsed = parseStructure(entry.structure, dots.lines, entry.title, { skipToc: options.skipToc ?? true });
  // 5. Chunks.
  const fixed = chunkFixed(parsed.provisions, counter, {
    sizeTokens: options.chunkSizeTokens,
    overlapTokens: options.chunkOverlapTokens,
  });
  const structure = chunkStructure(parsed.provisions, counter);

  const tocRanges = parsed.skipped.filter((r) => r.reason.startsWith("table of contents"));
  return {
    entry,
    fileHash,
    chunks: [...fixed, ...structure.chunks],
    stats: {
      pageCount: loaded.pageCount,
      linesLoaded: loaded.lines.length,
      hyphens: { before, changed: hyphens.stats, after },
      headersFootersRemoved: headers.removed,
      dotLeadersCollapsed: dots.collapsed,
      tocLinesSkipped: parsed.tocLinesSkipped,
      tocRanges,
      skippedRanges: parsed.skipped,
      provisions: parsed.provisions.length,
      anomalies: parsed.anomalies,
      strategies: {
        fixed: strategyStats(fixed, 0),
        structure: strategyStats(structure.chunks, structure.splitProvisions),
      },
    },
  };
}

export async function prepareDocument(
  entry: ReadyEntry,
  counter: TokenCounter,
  options: { chunkSizeTokens: number; chunkOverlapTokens: number },
): Promise<PreparedDocument> {
  const fileHash = sha256(fs.readFileSync(fromRepoRoot(entry.file)));
  const loaded = await loadDocument(entry);
  return prepareLoaded(entry, loaded, fileHash, counter, options);
}
