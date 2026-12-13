begin;
-- =============================================================================
-- Migration: 0027_example_review_protect
-- Purpose  :
--  1. Review results (review_status / review / reviewed_at on
--     roleplay_examples) can only be written by the server (roleplay Edge
--     Function, service_role). A learner's own write through the API to those
--     columns is ignored; a learner who edits the sentence itself (text_fr /
--     text_ko) sends it back to "not reviewed" (review cleared).
--  2. ai_usage_log.call_count / duration_ms / action: how many AI calls, how
--     long, for which action -- per request, for cost and speed tracking.
--
-- (The usage-profile cache is a shared table: 0028, not a per-learner column.)
-- Additive: one trigger + nullable columns. No existing row is changed.
-- Rollback: docs/deploy/2026-12-example-review-2/rollback_0027.sql
-- =============================================================================

create or replace function public.rp_protect_example_review()
returns trigger
language plpgsql
as $$
begin
  -- server roles (service_role, postgres) write freely
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.review_status := null;
    new.review := null;
    new.reviewed_at := null;
  elsif new.text_fr is distinct from old.text_fr or new.text_ko is distinct from old.text_ko then
    new.review_status := null; -- edited by the learner: 검수 전
    new.review := null;
    new.reviewed_at := null;
  else
    new.review_status := old.review_status;
    new.review := old.review;
    new.reviewed_at := old.reviewed_at;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_roleplay_examples_protect_review on public.roleplay_examples;
create trigger trg_roleplay_examples_protect_review
  before insert or update on public.roleplay_examples
  for each row execute function public.rp_protect_example_review();

alter table public.ai_usage_log add column if not exists call_count int;
alter table public.ai_usage_log add column if not exists duration_ms int;
alter table public.ai_usage_log add column if not exists action text;

-- =============================================================================
-- Migration: 0028_expression_usage_profiles
-- Purpose  : shared reference usage data per French expression (senses,
--   construction, subject/complement conditions, error patterns, confusables,
--   translation notes) that example generation AND example review follow.
--   One row per expression and profile version, shared by every learner:
--   it is built from the expression text alone -- no topic, level, sentence
--   or personal data is ever stored here.
--   Provenance is explicit: model, cross-check model, prompt version and a
--   verification_status that never claims more than was done
--   (ai_generated / ai_cross_checked / source_verified; the last one is set
--   by hand only, with sources).
--   Written by the roleplay Edge Function (service_role) only: RLS on, no
--   policy for anon / authenticated.
-- Additive: one new table. No existing row or table is changed.
-- Rollback: docs/deploy/2026-12-example-review-2/rollback_0028.sql
-- =============================================================================

create table if not exists public.expression_usage_profiles (
  cache_key text not null,
  profile_version text not null,
  expression_fr text not null,
  profile jsonb not null,
  verification_status text not null default 'ai_generated'
    check (verification_status in ('ai_generated', 'ai_cross_checked', 'source_verified')),
  sources jsonb not null default '[]'::jsonb,
  model text not null,
  check_model text,
  prompt_version text not null,
  check_issues jsonb not null default '[]'::jsonb,
  check_confidence text check (check_confidence is null or check_confidence in ('high', 'medium', 'low')),
  invalidated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (cache_key, profile_version),
  constraint expression_usage_profiles_source_needs_sources
    check (verification_status <> 'source_verified' or jsonb_array_length(sources) > 0)
);

comment on table public.expression_usage_profiles is
  'Shared usage profile per expression (no learner data). verification_status ai_cross_checked = corrected by a second AI model, NOT a dictionary or native check. Set invalidated_at to force a rebuild.';

alter table public.expression_usage_profiles enable row level security;
-- no policy: only service_role (Edge Functions) reads and writes
revoke all on public.expression_usage_profiles from anon, authenticated;

select
  (select count(*) from information_schema.tables where table_schema='public' and table_name='expression_usage_profiles') as t0028,
  (select count(*) from information_schema.columns where table_schema='public' and table_name='ai_usage_log' and column_name in ('call_count','duration_ms','action')) as c0027,
  (select count(*) from pg_trigger where tgfoid='public.rp_protect_example_review'::regproc) as protect_trigger,
  (select count(*) from public.roleplay_examples) as roleplay_examples,
  (select count(*) from public.expressions) as expressions,
  (select count(*) from public.review_states) as review_states,
  (select count(*) from public.key_expressions) as key_expressions,
  (select count(*) from public.ai_usage_log) as ai_usage_log;
rollback;
