import fs from "node:fs";
import type { LoadedDocument, SourceLine } from "./types.js";

// Loaders turn a file into lines of text. PDF lines keep their page number.

/**
 * Loads a text PDF with pdfjs-dist. Text pieces on the same baseline (within
 * 2 points) are joined left to right into one line; lines go top to bottom.
 */
export async function loadPdf(filePath: string): Promise<LoadedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(fs.readFileSync(filePath));
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  const doc = await task.promise;
  const lines: SourceLine[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const rows: { y: number; items: { x: number; text: string }[] }[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str === "") continue;
        const x = item.transform[4] as number;
        const y = item.transform[5] as number;
        let row = rows.find((r) => Math.abs(r.y - y) <= 2);
        if (!row) {
          row = { y, items: [] };
          rows.push(row);
        }
        row.items.push({ x, text: item.str });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const row of rows) {
        const text = row.items
          .sort((a, b) => a.x - b.x)
          .map((i) => i.text)
          .join("")
          .replace(/\s+/g, " ")
          .trim();
        if (text !== "") lines.push({ text, page: pageNumber, index: lines.length });
      }
      page.cleanup();
    }
    return { pageCount: doc.numPages, lines };
  } finally {
    await task.destroy();
  }
}

/** Loads a Markdown (or plain text) file. Markdown has no pages, so page is null. */
export function loadMarkdown(filePath: string): LoadedDocument {
  const text = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""); // drop a byte-order mark
  return { pageCount: null, lines: linesFromText(text) };
}

export function linesFromText(text: string, page: number | null = null): SourceLine[] {
  const lines: SourceLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed !== "") lines.push({ text: trimmed, page, index: lines.length });
  }
  return lines;
}
