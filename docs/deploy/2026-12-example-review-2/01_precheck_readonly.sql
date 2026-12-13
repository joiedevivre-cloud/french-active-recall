select
  (select count(*) from information_schema.tables where table_schema='public' and table_name='expression_usage_profiles') as t0028,
  (select count(*) from information_schema.columns where table_schema='public' and table_name='ai_usage_log' and column_name in ('call_count','duration_ms','action')) as c0027,
  (select count(*) from pg_trigger where tgname like '%review%' and not tgisinternal) as review_triggers,
  (select count(*) from public.roleplay_examples) as roleplay_examples,
  (select count(*) from public.roleplay_examples where review_status is not null) as reviewed_examples,
  (select count(*) from public.expressions) as expressions,
  (select count(*) from public.review_states) as review_states,
  (select count(*) from public.key_expressions) as key_expressions,
  (select count(*) from public.lemmas) as lemmas,
  (select count(*) from public.ai_usage_log) as ai_usage_log;
