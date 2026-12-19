# Phase 5A proof outputs

Real terminal output from Saturday 19 December 2026 (UTC). Copied exactly as the scripts printed it, then checked for keys, passwords and database URLs before saving. None of these runs called DeepSeek.

| File | Proof | Result |
|---|---|---|
| `verify-run.txt` | `verify-run.mjs --run-id eval-final-1` | PASS: 30 questions checked; results.jsonl and marking.csv unchanged |
| `eval-report.txt` | `eval-report.mjs --run-id eval-final-1` (threshold, injection, cost blocks) | PASS |
| `evaluation.diff` | `git diff EVALUATION.md` | only agent blocks changed; owner sections identical to HEAD |
| `retrieval-proof.txt` | `retrieval-proof.mjs` with the vector vs hybrid comparison | PASS |
| `run-eval-dry-hybrid.txt` | `run-eval.mjs --dry-run --run-id dry-hybrid-5a --configs hybrid --carry-marks-from eval-final-1` | PASS, 120 fake calls, cost 0, 0 marks carried (fake answers) |
| `carry-marks-check.txt` | carry-marks on real eval-final-1 results: positive and negative control | PASS: 120/120 carried; 1 changed character -> 119 |
| `database-tests.txt` | `npm run test:db` (real Postgres, legalrag_test database) | 33 passed |
| `verify.txt` | `verify.mjs` | Result: PASS |
