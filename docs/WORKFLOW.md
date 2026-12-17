<!-- Adapted from the Rota repo: C:\Users\HomePC\Documents\Dev and Design\rota\docs\WORKFLOW.md -->

# legal-rag workflow

## Everyday rules

- Read `AGENTS.md` first in every session.
- Do not ask questions unless a real decision is missing. If a choice is not covered by `AGENTS.md` or the phase instructions, pick the simplest option that follows the rules and list it under "Choices I made".
- While building, run only the targeted tests. Run `node scripts/verify.mjs` once at the end, before saying "done".
- Tests must pass with no `.env` file and no environment variables. Unit tests use a fake embedder and a fake answer provider. They never download a model or call DeepSeek.
- Proofs that need real services (Postgres with pgvector, the real embedding model, DeepSeek) are separate scripts in `scripts/`. Each prints real counts and PASS or FAIL.
- A check that cannot fail proves nothing. Add a negative control wherever it fits: show the check FAILS when the protection is removed or the input is wrong.
- Never claim a result without real output.
- Stop after each phase and wait.

## Finish every phase with (report format)

1. **Checklist**: every numbered item in the phase, each marked DONE or NOT DONE, with evidence (real command output, file path, or test name).
2. **Short summary**: 5 lines or fewer, in simple English.
3. **Choices I made**: every decision that was not specified, with the reason.
4. **Commands for you**: the PowerShell commands the user needs to run, in order.

## Commit and push (only when asked)

- Run `node scripts/verify.mjs` first; stop if it fails.
- Make grouped Conventional Commits by folder. Never use `git add .` or `git add -A`.
- Check that no `.env` file, no PDF from `data/raw/`, and no secret pattern is staged.
- Push only if asked, then show `git log --oneline -6` and `git status`.
