-- Rollback for 0027: removes the trigger and the added columns only.
-- Redeploy the previous roleplay function first (it does not use them).
begin;
drop trigger if exists trg_roleplay_examples_protect_review on public.roleplay_examples;
drop function if exists public.rp_protect_example_review();
alter table public.ai_usage_log drop column if exists action;
alter table public.ai_usage_log drop column if exists duration_ms;
alter table public.ai_usage_log drop column if exists call_count;
commit;
