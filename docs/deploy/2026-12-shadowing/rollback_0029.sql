-- Rollback of 0029_shadowing. Deletes every shadowing material, segment and loop
-- (learning records of this feature only). Run only after the shadowing function
-- and frontend are rolled back. Nothing else is touched.
begin;
drop table if exists public.shadowing_loops;
drop table if exists public.shadowing_segments;
drop table if exists public.shadowing_materials;
drop function if exists public.shadowing_same_owner();
drop function if exists public.increment_shadowing_usage(uuid, int, int, numeric);
alter table public.ai_rate_limits drop column if exists daily_shadowing_stt_seconds;
alter table public.ai_rate_limits drop column if exists daily_shadowing_ai_calls;
alter table public.ai_daily_usage drop column if exists shadowing_stt_seconds;
alter table public.ai_daily_usage drop column if exists shadowing_ai_calls;
-- feature check: back to the 0025 list (fails if 'shadowing' rows exist: delete them first if you really roll back)
delete from public.ai_usage_log where feature = 'shadowing';
alter table public.ai_usage_log drop constraint if exists ai_usage_log_feature_check;
alter table public.ai_usage_log add constraint ai_usage_log_feature_check
  check (feature in ('expression_analysis', 'conversation', 'stt', 'tts', 'ocr', 'lemma_analysis', 'writing_practice', 'prompt_admin', 'word_lookup'));
commit;
