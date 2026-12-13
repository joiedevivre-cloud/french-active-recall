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
