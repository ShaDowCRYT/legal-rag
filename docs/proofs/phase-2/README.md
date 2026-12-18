# Phase 2 proof outputs

Real terminal output saved from the Phase 2 runs on Friday 18 December 2026 (UTC). The DeepSeek scripts ran at 19:06–19:08 UTC, which is off-peak. These files are copies of what the scripts printed; nothing was edited. They contain no keys, passwords or database URLs (checked before saving).

| File | Script | Calls DeepSeek? | Result |
|---|---|---|---|
| `retrieval-proof.txt` | `node scripts/retrieval-proof.mjs` | No | PASS |
| `detector-report.txt` | `node scripts/detector-report.mjs` | No | PASS, 0 of 1,272 real-law chunks flagged |
| `injection-proof.txt` | `node scripts/injection-proof.mjs` | Yes | PASS (the corrected run, see below) |
| `chat-proof.txt` | `node scripts/chat-proof.mjs` | Yes | PASS (structure only; legal correctness is judged by the owner) |
| `verify.txt` | `node scripts/verify.mjs` | No | 13/13 PASS |

Two earlier runs are kept as history, because they show problems that were found and fixed:

- `detector-report-first-version.txt`: the first detector flagged 2 real-law chunks (Form 8A, "the country in which you are now resident"). The "you are now" rule was then narrowed; the final run is `detector-report.txt`.
- `injection-proof-first-run-faulty-check.txt`: this run's claim check was wrong. It said the model "followed" the injection 3 of 3 times with the defence off, but the model had only quoted the instruction in order to reject it. The check was fixed (sentences that talk about an instruction no longer count) and the script was run again; the correct result is in `injection-proof.txt` (the model resisted in 3 of 3 runs).
