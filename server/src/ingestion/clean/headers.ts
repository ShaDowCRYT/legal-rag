import type { SourceLine } from "../types.js";

// Repeated page headers and footers.
// A line is a header/footer candidate when it is among the first or last
// EDGE_LINES lines of its page. Digits are replaced by "#" so "Page 12" and
// "Page 13" count as the same line. A candidate that appears on at least
// MIN_PAGES pages AND at least MIN_SHARE of all pages is removed from those
// edge positions only (never from the middle of a page, where the same words
// may be real text).

export const EDGE_LINES = 2;
export const MIN_PAGES = 3;
export const MIN_SHARE = 0.3;

export type RemovedLine = { text: string; times: number };

export function normalizeForMatch(text: string): string {
  return text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
}

export function removeHeadersFooters(lines: SourceLine[]): { lines: SourceLine[]; removed: RemovedLine[] } {
  const byPage = new Map<number, SourceLine[]>();
  for (const line of lines) {
    if (line.page === null) continue;
    const list = byPage.get(line.page) ?? [];
    list.push(line);
    byPage.set(line.page, list);
  }
  const pageCount = byPage.size;
  if (pageCount === 0) return { lines, removed: [] };

  const edgeIndexes = new Set<number>();
  const pagesPerKey = new Map<string, Set<number>>();
  for (const [page, pageLines] of byPage) {
    const edges = [...pageLines.slice(0, EDGE_LINES), ...pageLines.slice(-EDGE_LINES)];
    for (const line of edges) {
      edgeIndexes.add(line.index);
      const key = normalizeForMatch(line.text);
      const pages = pagesPerKey.get(key) ?? new Set<number>();
      pages.add(page);
      pagesPerKey.set(key, pages);
    }
  }

  const threshold = Math.max(MIN_PAGES, Math.ceil(pageCount * MIN_SHARE));
  const repeated = new Set(
    [...pagesPerKey.entries()].filter(([, pages]) => pages.size >= threshold).map(([key]) => key),
  );

  const removedCounts = new Map<string, RemovedLine>();
  const kept = lines.filter((line) => {
    if (!edgeIndexes.has(line.index)) return true;
    const key = normalizeForMatch(line.text);
    if (!repeated.has(key)) return true;
    const entry = removedCounts.get(key) ?? { text: line.text, times: 0 };
    entry.times += 1;
    removedCounts.set(key, entry);
    return false;
  });

  return { lines: kept, removed: [...removedCounts.values()] };
}
