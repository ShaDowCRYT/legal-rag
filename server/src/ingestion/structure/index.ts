import type { Structure } from "../manifest.js";
import type { ParseResult, SourceLine } from "../types.js";
import { parseEvidenceAct, type ParseOptions } from "./evidenceAct.js";
import { parseMarkdown } from "./markdown.js";
import { parseMatrimonialCauses } from "./matrimonialCauses.js";

export function parseStructure(
  structure: Structure,
  lines: SourceLine[],
  title: string,
  options: ParseOptions = {},
): ParseResult {
  switch (structure) {
    case "evidence-act-2011":
      return parseEvidenceAct(lines, options);
    case "matrimonial-causes":
      return parseMatrimonialCauses(lines, options);
    case "markdown":
      return parseMarkdown(lines, title);
  }
}
