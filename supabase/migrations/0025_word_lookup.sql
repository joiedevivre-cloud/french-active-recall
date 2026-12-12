-- =============================================================================
-- Migration: 0025_word_lookup
-- Purpose  : The "tap a word in a sentence" meaning lookup (roleplay
--            function, action 'word') gets its OWN daily cap, so looking up
--            words never uses up the role-play's daily AI calls
--            (ai_rate_limits.daily_roleplay_calls / conversation_turns_count).
--            Plus a per-user server cache keyed by word + sentence: the same
--            word in the same sentence is answered once; the same word in a
--            different sentence is analysed separately (its meaning can differ).
--
-- Additive only: two new columns with defaults, one new table, one new
-- function, and the ai_usage_log feature check widened with 'word_lookup'
-- (every existing value stays allowed). No existing row is changed.
--
-- Rollback: docs/deploy/2026-12-word-select/rollback_0025.sql
-- =============================================================================

alter table public.ai_rate_limits add column if not exists daily_word_lookups int not null default 300;
comment on column public.ai_rate_limits.daily_word_lookups is 'Daily cap for word meaning lookups (roleplay action word). Separate from daily_roleplay_calls. Cache hits are free and not counted.';

alter table public.ai_daily_usage add column if not exists word_lookups_count int not null default 0;
comment on column public.ai_daily_usage.word_lookups_count is 'Word meaning lookups that reached the AI today (cache hits excluded). Not part of conversation_turns_count.';

alter table public.ai_usage_log drop constraint if exists ai_usage_log_feature_check;
alter table public.ai_usage_log add constraint ai_usage_log_feature_check
  check (feature in ('expression_analysis', 'conversation', 'stt', 'tts', 'ocr', 'lemma_analysis', 'writing_practice', 'prompt_admin', 'word_lookup'));

create table if not exists public.word_lookup_cache (
  user_id     uuid not null references auth.users(id) on delete cascade,
  cache_key   text not null,              -- prompt version | normalized word | normalized sentence
  word        text not null,
  sentence    text not null,
  result      jsonb not null,             -- WordInfo (supabase/functions/_shared/roleplay.ts)
  model       text,
  created_at  timestamptz not null default now(),
  primary key (user_id, cache_key)
);
comment on table public.word_lookup_cache is 'AI meaning of a word IN ONE SENTENCE (roleplay action word). Written only by the Edge Function (service role); the learner can read their own rows.';

alter table public.word_lookup_cache enable row level security;
drop policy if exists "word_lookup_cache_select_own" on public.word_lookup_cache;
create policy "word_lookup_cache_select_own" on public.word_lookup_cache for select using (auth.uid() = user_id);

-- Books one word lookup: its own counter + the shared daily/monthly COST
-- (the budget is money, so it stays shared), never conversation_turns_count.
create or replace function public.increment_word_lookup(p_user_id uuid, p_cost_usd numeric) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := current_date;
  v_month date := date_trunc('month', current_date)::date;
begin
  insert into public.ai_daily_usage (user_id, usage_date, word_lookups_count, estimated_cost_usd)
  values (p_user_id, v_today, 1, p_cost_usd)
  on conflict (user_id, usage_date) do update set
    word_lookups_count = ai_daily_usage.word_lookups_count + 1,
    estimated_cost_usd = ai_daily_usage.estimated_cost_usd + excluded.estimated_cost_usd,
    updated_at         = now();

  insert into public.ai_monthly_usage (usage_month, user_id, estimated_cost_usd)
  values (v_month, p_user_id, p_cost_usd)
  on conflict (usage_month, user_id) do update set
    estimated_cost_usd = ai_monthly_usage.estimated_cost_usd + excluded.estimated_cost_usd,
    updated_at         = now();
end;
$$;

revoke execute on function public.increment_word_lookup(uuid, numeric) from public, anon, authenticated;
grant execute on function public.increment_word_lookup(uuid, numeric) to service_role;
