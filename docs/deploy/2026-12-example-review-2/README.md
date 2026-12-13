# 2026-12-12 — example review round 2 (usage profiles, review-v2, E2 models)

Production: Supabase french_lab `xwbcpanispdyrchddnzi` (rent-manager not touched).
Deployed at the user's request ("운영배포 일단해") BEFORE the full regression run:
only the small model comparison was completed (see below).

## What was done, in order
| # | Step | Result |
|---|------|--------|
| 0 | Backup of live roleplay (before) | `functions_before/` = roleplay v4, identical to HEAD 9d96c17 |
| 1a | `01_precheck_readonly.sql` | 0027 columns 0, 0028 table 0; roleplay_examples 13 (reviewed 0), expressions 32, review_states 44, key_expressions 22, lemmas 21, ai_usage_log 119 |
| 1b | `02_dryrun.sql` (0027 + 0028, begin … rollback) | table 1, columns 3, trigger 1 inside; all counts unchanged; 0/0 after rollback |
| 1c | `03_apply_0027_0028.sql` (begin … commit) | table 1, columns 3, trigger 1; all counts unchanged |
| 1d | `04_verify_readonly.sql` | expression_usage_profiles: RLS on; anon/authenticated have no select/insert |
| 2 | `functions deploy roleplay` (--use-api) | roleplay v5 ACTIVE; OPTIONS 200, POST without auth 401 |
| 3 | push main | frontend (review checks line, disclaimer, profile meta) |

analyze-batch was NOT redeployed: its only shared change (`pickVariedExamples` `frames` option) defaults to the old behaviour.

## Models (code defaults; Supabase secrets override)
- Examples generation `ROLEPLAY_EXAMPLES_MODEL` = gpt-6-luna, review `ROLEPLAY_REVIEW_MODEL` = gpt-6-luna
- Usage profile `USAGE_PROFILE_MODEL` = gpt-4.1, cross-check `USAGE_PROFILE_CHECK_MODEL` = gpt-6.1-terra (once per expression, shared)

Chosen from the small comparison (6 expressions x 2 levels, 12 requests per combination,
judge gpt-6.2-sol = AI estimate, not native/dictionary verification;
data-private/eval/roleplay2-compare-2026-12-12T21-52-51-448Z.md):

| combo | problem rate | serious | first pass | calls | avg / P95 | $/request |
|---|---|---|---|---|---|---|
| A old v3, 4o-mini/4o-mini | 48% | 5.8% | 69% | 4.18 | 29.4s / 71.8s | 0.0024 |
| D v3, terra/terra | 1.7% | 0% | 99% | 2.00 | 27.5s / 36.1s | 0.0134 |
| E2 v4, luna/luna (deployed) | 10% | 0% | 97% | 2.33 | 13.5s / 20.5s | 0.0016 |
| E3 v4, luna/terra | 6.7% | 0% | 96% | 2.67 | 19.9s / 36.7s | 0.0083 |

## Rollback (in this order)
1. Frontend: revert the deploy commit and push.
2. Function: copy `functions_before/` back into `supabase/functions/` and
   `npx supabase functions deploy roleplay --project-ref xwbcpanispdyrchddnzi --use-api --yes`.
3. DB (only after step 2): `rollback_0028.sql` (drops the shared profile cache only), `rollback_0027.sql`
   (drops the trigger and the 3 ai_usage_log columns). No learner data is touched.

## Not verified
- Full regression (18 expressions x A2/B1/B2), held-out expressions and the reviewer benchmark:
  the run on 2026-12-12 failed because the OpenAI account had no credits left (HTTP 429), then was stopped for low memory.
- If production uses the same OpenAI account, every AI feature fails until credits are added.
- A signed-in real generation call in production.
- Profile audit found real errors in AI-built profiles (depuis: invented "depuis que si" exception, place range
  wrongly listed as to avoid; tenir à: "il ne tient qu'à vous" sense missing). Profiles are labelled
  "AI 교차 검증", not source-verified.
