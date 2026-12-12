# 2026-12-12 — reviewed AI examples, 표현장 re-analysis, voice settings

Production: Supabase french_lab `xwbcpanispdyrchddnzi` (rent-manager not touched).
Code: commit 9eb44fd (pushed to main; GitHub Actions run 49019093324 succeeded).

## What was done, in order
| # | Step | Result |
|---|------|--------|
| 0 | Backup of live functions (before) | `functions/` = roleplay v3, analyze-batch v8. roleplay identical to bf1f64e; analyze-batch differs only by a type-only alias (same runtime) |
| 1a | `01_precheck_readonly.sql` | 0026 columns 0; roleplay_examples 13, expressions 32, review_states 44, key_expressions 22, lemmas 21, ai_usage_log 119 |
| 1b | `02_dryrun.sql` (begin … rollback) | 4 columns added inside the transaction, 0 after rollback |
| 1c | `03_apply_0026.sql` (begin … commit) | 4 columns, review_status check OK; every count unchanged; 13/13 examples review_status null (검수 전) |
| 2 | `functions deploy roleplay`, `analyze-batch` (--use-api) | roleplay v4, analyze-batch v9 ACTIVE; OPTIONS 200, POST without auth 401 |
| 3 | push main | Pages deploy success; live bundle contains reviewExamples / replaceExample / voice-settings / 응용 예문만 재생성 |

Note: roleplay_examples also has an `roleplay_examples_update_own` policy
(from 0024), so a learner can technically edit the review columns of their
OWN rows through the API; nobody else's. The 0026 comment saying "select/delete
only" is inaccurate on that point; no security impact.

## Rollback (in this order)
1. Frontend: `git revert 9eb44fd` and push (or redeploy bf1f64e).
2. Functions: copy `functions/` back into `supabase/functions/` and
   `npx supabase functions deploy roleplay|analyze-batch --project-ref xwbcpanispdyrchddnzi --use-api --yes`.
3. DB (only after step 2): `rollback_0026.sql` -- drops the 4 columns; example rows and listening counts stay.

## Not verified in production
- Signed-in screens (Google login) and a real generation / review / re-analysis call.
- Real model quality for the 8 reference expressions: `npm run eval:quality` needs OPENAI_API_KEY in `.env.eval.local`.
- Response time of the worst case (up to 8 AI calls; regeneration stops after 100 s).
- Device voice lists (iOS / Android) in 설정 → 프랑스어 발음.
