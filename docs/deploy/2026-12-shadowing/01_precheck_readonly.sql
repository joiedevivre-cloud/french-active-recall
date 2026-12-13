select
  (select count(*) from information_schema.tables where table_schema='public' and table_name like 'shadowing_%') as shadowing_tables,
  (select count(*) from information_schema.columns where table_schema='public' and table_name='ai_rate_limits' and column_name like 'daily_shadowing%') as cap_cols,
  (select count(*) from public.ai_rate_limits) as ai_rate_limits,
  (select count(*) from public.ai_daily_usage) as ai_daily_usage,
  (select count(*) from public.ai_usage_log) as ai_usage_log,
  (select count(*) from public.expressions) as expressions,
  (select count(*) from public.review_states) as review_states,
  (select count(*) from public.key_expressions) as key_expressions,
  (select count(*) from public.roleplay_examples) as roleplay_examples,
  (select count(*) from public.dialogues) as dialogues,
  (select pg_get_constraintdef(oid) from pg_constraint where conname like 'ai_usage_log_feature%' limit 1) as feature_check;
