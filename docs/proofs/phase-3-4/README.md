# Phase 3 + 4 proof outputs

Real terminal output from Friday 18 December 2026, 20:20–20:25 UTC (off-peak). Copied exactly as the scripts printed it; checked for keys, passwords and database URLs before saving.

| File | Proof | Result |
|---|---|---|
| `11a-dry-run.txt` (+ `11a-dry-run-files.txt`) | `run-eval.mjs --dry-run`: all 5 configurations x 30 questions, fake answer model, cost 0 | PASS; files in `eval/results/dry-run-1/` |
| `11b-real-run.txt` | `run-eval.mjs --configs main --only EA-03,MCA-04,UN-01`: first without `--yes` (estimate, not started), then with `--yes` (12 real calls) | PASS, $0.00264233; files in `eval/results/proof-run-1/` |
| `11c-cost-report.txt` | `cost-report.mjs --run-id proof-run-1` | PASS |
| `11d-resume.txt` | the same run again with the same `--run-id` | 0 new model calls (query_logs rows for the run: 12 before, 12 after) |
| `11e-verify.txt` | `verify.mjs` | 13/13 PASS |
| `database-tests.txt` | `npm run test:db` (real Postgres, separate legalrag_test database) | 24 passed |
| `mutation-checks.txt` | each protection removed on purpose (matching, resume, DRAFT, unmarked rows, CSV quoting, log-failure handling, peak prices) | every mutation makes its tests fail; 208 pass after restoring |
| `eval-summary-refuses-unmarked.txt` | `eval-summary.mjs --run-id proof-run-1` before any marking | refuses (0 of 12 rows marked); EVALUATION.md unchanged |

All questions were unverified at the time, so every evaluation output is marked DRAFT - UNVERIFIED QUESTIONS.
