-- Read-only: 0026 not applied yet, and row counts to compare after.
select
  (select count(*) from information_schema.columns where table_schema='public' and table_name='roleplay_examples' and column_name in ('review_status','review','reviewed_at','details')) as cols_0026,
  (select count(*) from public.roleplay_examples) as roleplay_examples,
  (select coalesce(sum(listen_count),0) from public.roleplay_examples) as example_listens,
  (select count(*) from public.expressions) as expressions,
  (select count(*) from public.review_states) as review_states,
  (select count(*) from public.key_expressions) as key_expressions,
  (select count(*) from public.lemmas) as lemmas,
  (select count(*) from public.ai_usage_log) as ai_usage_log;
