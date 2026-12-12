-- Rollback for 0025_word_lookup. Run ONLY after the roleplay function has been
-- rolled back to the version without the 'word' action (it would otherwise
-- call increment_word_lookup / word_lookup_cache and fail).
-- Removes only what 0025 added. Word-lookup log rows are re-labelled
-- 'conversation' first so the original feature check can be restored.
begin;
update public.ai_usage_log set feature = 'conversation' where feature = 'word_lookup';
alter table public.ai_usage_log drop constraint if exists ai_usage_log_feature_check;
alter table public.ai_usage_log add constraint ai_usage_log_feature_check
  check (feature in ('expression_analysis', 'conversation', 'stt', 'tts', 'ocr', 'lemma_analysis', 'writing_practice', 'prompt_admin'));
drop function if exists public.increment_word_lookup(uuid, numeric);
drop table if exists public.word_lookup_cache;
alter table public.ai_daily_usage drop column if exists word_lookups_count;
alter table public.ai_rate_limits drop column if exists daily_word_lookups;
commit;
