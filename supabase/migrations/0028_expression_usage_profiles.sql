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
