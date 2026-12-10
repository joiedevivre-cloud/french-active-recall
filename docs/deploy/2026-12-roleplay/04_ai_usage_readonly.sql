-- =============================================================================
-- Real AI usage during the live tests -- READ ONLY.
--   npx supabase db query --remote=xwbcpanispdyrchddnzi --read-only --file docs/deploy/2026-12-roleplay/04_ai_usage_readonly.sql
-- Role-play calls are logged with feature 'conversation' (roleplay v2+, deployed
-- 2026-12-10 13:1x UTC); analyze-lemma sense analysis with 'lemma_analysis'.
-- Change the start time to the moment the test session began.
-- =============================================================================
with since as (select timestamptz '2026-12-10 00:00:00+00' as t)
select 'per call' as section, feature, status, model,
       count(*)                                   as calls,
       coalesce(sum(input_tokens), 0)             as input_tokens,
       coalesce(sum(output_tokens), 0)            as output_tokens,
       round(coalesce(avg(input_tokens), 0))      as avg_input,
       round(coalesce(avg(output_tokens), 0))     as avg_output,
       round(coalesce(sum(estimated_cost_usd), 0), 4) as cost_usd,
       max(rejection_reason)                      as sample_error
from public.ai_usage_log, since
where created_at >= since.t
group by feature, status, model
union all
select 'today counters', 'all', null, null,
       conversation_turns_count, null, null, null, null, round(estimated_cost_usd, 4), null
from public.ai_daily_usage
where usage_date = current_date
union all
select 'limits', 'daily budget / monthly budget / roleplay calls', null, null,
       l.daily_roleplay_calls, null, null, null, null, c.daily_budget_usd, c.monthly_budget_usd::text
from public.ai_system_config c cross join public.ai_rate_limits l
union all
-- duplicate-save check: the same answer stored twice for one session/turn/attempt
select 'duplicates', 'roleplay_answers', null, null, count(*), null, null, null, null, null, null
from (select session_id, turn_id, attempt_no from public.roleplay_answers group by 1, 2, 3 having count(*) > 1) d
union all
select 'duplicates', 'roleplay_examples (same text, same expression)', null, null, count(*), null, null, null, null, null, null
from (select key_expression_id, lower(text_fr) from public.roleplay_examples where key_expression_id is not null group by 1, 2 having count(*) > 1) d
union all
select 'locks', 'ai_active_requests still held (should be 0 when idle)', null, null, count(*), null, null, null, null, null, null
from public.ai_active_requests
order by 1, 2;
