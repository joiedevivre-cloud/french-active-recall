# Deploy 2026-12-12 — Shadowing (원어민 듣기): migration 0029, function `shadowing` v1, frontend

Production project `xwbcpanispdyrchddnzi` (french_lab). Applied with `supabase db query` (no `db push`).

| # | Step | Result |
|---|---|---|
| 1 | `01_precheck_readonly.sql` (`--read-only`) | no shadowing tables; ai_usage_log 119, expressions 32, review_states 44, key_expressions 22, roleplay_examples 13, dialogues 4, ai_rate_limits 1, ai_daily_usage 9 |
| 2 | `02_dryrun.sql` (begin … rollback) | 3 tables inside the transaction; afterwards 0 (rolled back) |
| 3 | `03_apply_0029.sql` (begin … commit) | applied |
| 4 | `04_verify_readonly.sql` | 3 tables, RLS on all, 3 policies, caps 3600 s / 100 calls, feature check includes `shadowing`, `authenticated` cannot execute `increment_shadowing_usage`; all existing counts unchanged |
| 5 | `functions deploy shadowing --use-api` | v1 ACTIVE; OPTIONS 200, POST without auth 401. No other function changed |
| 6 | push to main | GitHub Pages build |

Media files are never uploaded: they play from the browser (temporary) or IndexedDB on the device.

Rollback: `rollback_0029.sql` (drops the 3 tables, the function and the cap/usage columns; restores the 0025 feature list), then `functions delete shadowing`, then revert the commit.

## Not verified at deploy time
- Live OpenAI calls (whisper-1 transcription, translate, chunk, analyze): the OpenAI account had no credits.
- Real native-speaker files in MP3 / M4A / MOV / OGG; Safari and iPhone; microphone recording; very large files.
- whisper-1 shuts down 2027-02-26: switch `SHADOWING_STT_MODEL` to a model with word timestamps before then.
- 3 pre-existing E2E failures (오답 노트 / 문법 퀴즈) caused by the mock using the UTC date while the app uses the local date; unrelated to this change.
