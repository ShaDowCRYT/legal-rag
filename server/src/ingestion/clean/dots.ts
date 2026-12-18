import type { SourceLine } from "../types.js";

// The forms in the Matrimonial Causes Rules use long dotted lines as blanks to
// fill in (".........................."). Each dot is a separate token, so a
// single blank can use 80+ of the model's 512 tokens and carries no meaning.
// Runs of 4 or more dots (spaces allowed between them) become "....".

const DOT_RUN = /\.(?:\s*\.){4,}/g;

export function collapseDotLeaders(lines: SourceLine[]): { lines: SourceLine[]; collapsed: number } {
  let collapsed = 0;
  const out = lines.map((line) => {
    const text = line.text.replace(DOT_RUN, () => {
      collapsed += 1;
      return "....";
    });
    return text === line.text ? line : { ...line, text };
  });
  return { lines: out, collapsed };
}
