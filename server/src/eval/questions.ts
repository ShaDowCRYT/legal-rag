import fs from "node:fs";
import { z } from "zod";

// eval/questions.json belongs to the owner: this code only READS and VALIDATES it.

export const questionSchema = z.object({
  id: z.string().regex(/^[A-Z]+-\d+$/, 'ids look like "EA-01"'),
  question: z.string().min(1),
  answerable: z.boolean(),
  type: z.string().min(1),
  expected_answer: z.string(),
  expected_citations: z.array(z.string().min(1)),
  notes: z.string(),
  verified: z.boolean(),
});

export const questionsFileSchema = z
  .object({ about: z.string().optional(), questions: z.array(questionSchema).min(1) })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.questions.forEach((q, i) => {
      if (seen.has(q.id)) ctx.addIssue({ code: "custom", path: ["questions", i, "id"], message: `duplicate id ${q.id}` });
      seen.add(q.id);
      if (q.answerable && q.expected_citations.length === 0) {
        ctx.addIssue({ code: "custom", path: ["questions", i, "expected_citations"], message: `${q.id} is answerable but has no expected citation` });
      }
      if (!q.answerable && q.expected_citations.length > 0) {
        ctx.addIssue({ code: "custom", path: ["questions", i, "expected_citations"], message: `${q.id} is unanswerable but has expected citations` });
      }
    });
  });

export type EvalQuestion = z.infer<typeof questionSchema>;

export class QuestionsFileError extends Error {
  override readonly name = "QuestionsFileError";
}

export function parseQuestions(json: unknown): EvalQuestion[] {
  const parsed = questionsFileSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`);
    throw new QuestionsFileError(`eval/questions.json is not valid:\n  ${problems.join("\n  ")}`);
  }
  return parsed.data.questions;
}

export function loadQuestions(file: string): EvalQuestion[] {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new QuestionsFileError(`Could not read eval/questions.json: ${(error as Error).message}`);
  }
  return parseQuestions(json);
}

export function questionCounts(questions: EvalQuestion[]) {
  return {
    total: questions.length,
    answerable: questions.filter((q) => q.answerable).length,
    unanswerable: questions.filter((q) => !q.answerable).length,
    verified: questions.filter((q) => q.verified).length,
    unverified: questions.filter((q) => !q.verified).length,
  };
}
