-- Read-only: what 0025 would add must be absent; the feature check must be the 0018 list.
select 'ai_rate_limits.daily_word_lookups' as object, count(*) as present from information_schema.columns where table_schema='public' and table_name='ai_rate_limits' and column_name='daily_word_lookups'
union all select 'ai_daily_usage.word_lookups_count', count(*) from information_schema.columns where table_schema='public' and table_name='ai_daily_usage' and column_name='word_lookups_count'
union all select 'table word_lookup_cache', count(*) from information_schema.tables where table_schema='public' and table_name='word_lookup_cache'
union all select 'function increment_word_lookup', count(*) from pg_proc where proname='increment_word_lookup'
union all select 'ai_usage_log rows', count(*) from public.ai_usage_log
union all select 'ai_daily_usage rows', count(*) from public.ai_daily_usage
union all select 'ai_rate_limits rows', count(*) from public.ai_rate_limits
union all select 'lemmas rows', count(*) from public.lemmas
union all select 'expressions rows', count(*) from public.expressions
union all select 'review_states rows', count(*) from public.review_states;
select pg_get_constraintdef(oid) as feature_check from pg_constraint where conname='ai_usage_log_feature_check';
