-- =============================================================================
-- Migration: 0021_practice_sessions
-- Purpose  : Expression-selection practice sessions (작문 / 말하기 / 실전 회화
--            prompt), per-construction stats, history and resume.
--
-- Design: no parallel SRS or stats tables. Every graded item is still ONE
-- review_attempts row written by confirm_review_grade (now with session /
-- construction / practice metadata); per-construction stats and the history
-- screen are computed from those rows. The only new table is
-- practice_sessions (what was selected, settings, progress -> resume).
--
-- Purely additive: one new table, nullable/defaulted columns, and
-- confirm_review_grade recreated with 4 extra DEFAULTED params (existing
-- callers, which pass only the old named args, behave exactly as before).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A. practice_sessions
-- -----------------------------------------------------------------------------
create table public.practice_sessions (
  id                 uuid primary key,              -- client-generated (idempotent create)
  user_id            uuid not null references auth.users(id) on delete cascade,
  title              text,
  -- {source, mode, perTarget, order, niveau, timerSec}
  config             jsonb not null default '{}'::jsonb,
  -- [{expressionId, pattern, constructionKey, expressionFr, meaningKo}] -- the ONLY targets this session may use
  targets            jsonb not null default '[]'::jsonb,
  -- [{id, targetIdx, mode, variation, status, exerciseId, pending, attemptId, rating, ...}]
  items              jsonb not null default '[]'::jsonb,
  cursor             int not null default 0,
  status             text not null default 'active' check (status in ('active', 'completed', 'abandoned')),
  -- ChatGPT conversation results pasted back via 붙여넣기 저장 (append-only)
  conversation_logs  jsonb not null default '[]'::jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  completed_at       timestamptz
);

create trigger trg_practice_sessions_updated_at
  before update on public.practice_sessions
  for each row execute function public.set_updated_at();

create index idx_practice_sessions_user_updated
  on public.practice_sessions (user_id, updated_at desc);

alter table public.practice_sessions enable row level security;
create policy "practice_sessions_select_own" on public.practice_sessions for select using (auth.uid() = user_id);
create policy "practice_sessions_insert_own" on public.practice_sessions for insert with check (auth.uid() = user_id);
create policy "practice_sessions_update_own" on public.practice_sessions for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- B. review_attempts: session / construction / practice metadata
-- -----------------------------------------------------------------------------
alter table public.review_attempts
  add column session_id       uuid references public.practice_sessions(id) on delete set null,
  add column construction_key text,
  add column practice_meta    jsonb,
  add column fsrs_applied     boolean not null default true;

comment on column public.review_attempts.construction_key is 'Which construction of the expression was practiced (normalized grammar pattern, or __main__). expression_id + construction_key is the "문법 구조 ID" used for per-construction stats.';
comment on column public.review_attempts.practice_meta is '{niveau, hint_used_level, response_start_ms, timer_sec, speech:{transcript_raw, edited, duration_ms}, model_answer_fr, question_fr, prompt_ko, next_due_at, situation_ko}';
comment on column public.review_attempts.fsrs_applied is 'false = logged for stats/history only; review_states was NOT updated (a repeat in the same session, or a same-day repeat success), so repeated correct answers cannot inflate the FSRS schedule.';

create index idx_review_attempts_user_construction
  on public.review_attempts (user_id, expression_id, construction_key, created_at desc);
create index idx_review_attempts_session
  on public.review_attempts (session_id)
  where session_id is not null;

-- -----------------------------------------------------------------------------
-- C. writing_exercises: model answer, French question, post-generation check
-- -----------------------------------------------------------------------------
alter table public.writing_exercises
  add column model_answer_fr text,
  add column question_fr     text,
  add column situation_ko    text,
  add column validation      jsonb;

-- -----------------------------------------------------------------------------
-- D. confirm_review_grade: + p_apply_fsrs / session / construction / meta
-- -----------------------------------------------------------------------------
drop function if exists public.confirm_review_grade(uuid, uuid, text, text, text, jsonb, uuid, text, int, boolean, text, jsonb, text[], uuid, uuid);

create function public.confirm_review_grade(
  p_client_id uuid,
  p_review_state_id uuid,
  p_rating text,
  p_attempt_type text,
  p_mode text,
  p_new_review_state jsonb,
  p_exercise_id uuid default null,
  p_response_text text default null,
  p_response_time_ms int default null,
  p_hint_used boolean default false,
  p_ai_suggested_rating text default null,
  p_ai_feedback jsonb default null,
  p_grammar_tags text[] default '{}',
  p_expression_id uuid default null,
  p_lemma_usage_id uuid default null,
  p_apply_fsrs boolean default true,
  p_session_id uuid default null,
  p_construction_key text default null,
  p_practice_meta jsonb default null
) returns table (attempt_id uuid, already_applied boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_attempt_id uuid;
begin
  if (p_expression_id is null) = (p_lemma_usage_id is null) then
    raise exception 'exactly_one_of_expression_id_or_lemma_usage_id_required';
  end if;

  select id into v_attempt_id
  from public.review_attempts
  where user_id = v_user_id and client_id = p_client_id;

  if v_attempt_id is not null then
    return query select v_attempt_id, true;
    return;
  end if;

  if p_apply_fsrs then
    update public.review_states set
      due_at               = (p_new_review_state ->> 'due_at')::timestamptz,
      stability            = (p_new_review_state ->> 'stability')::numeric,
      difficulty           = (p_new_review_state ->> 'difficulty')::numeric,
      elapsed_days         = (p_new_review_state ->> 'elapsed_days')::numeric,
      scheduled_days       = (p_new_review_state ->> 'scheduled_days')::numeric,
      reps                 = (p_new_review_state ->> 'reps')::int,
      lapses               = (p_new_review_state ->> 'lapses')::int,
      state                = p_new_review_state ->> 'state',
      last_reviewed_at     = (p_new_review_state ->> 'last_reviewed_at')::timestamptz,
      last_retrievability  = coalesce((p_new_review_state ->> 'last_retrievability')::numeric, last_retrievability),
      consecutive_correct  = case when p_rating = 'again' then 0 else consecutive_correct + 1 end
    where id = p_review_state_id and user_id = v_user_id;
  else
    perform 1 from public.review_states where id = p_review_state_id and user_id = v_user_id;
  end if;

  if not found then
    raise exception 'review_state_not_found_or_not_owned';
  end if;

  insert into public.review_attempts (
    user_id, expression_id, lemma_usage_id, attempt_type, mode, exercise_id, response_text,
    response_time_ms, hint_used, self_rating, ai_suggested_rating, ai_feedback,
    grammar_tags, client_id, session_id, construction_key, practice_meta, fsrs_applied
  ) values (
    v_user_id, p_expression_id, p_lemma_usage_id, p_attempt_type, p_mode, p_exercise_id, p_response_text,
    p_response_time_ms, p_hint_used, p_rating, p_ai_suggested_rating, p_ai_feedback,
    p_grammar_tags, p_client_id, p_session_id, p_construction_key, p_practice_meta, p_apply_fsrs
  ) returning id into v_attempt_id;

  return query select v_attempt_id, false;
end;
$$;

revoke execute on function public.confirm_review_grade(uuid, uuid, text, text, text, jsonb, uuid, text, int, boolean, text, jsonb, text[], uuid, uuid, boolean, uuid, text, jsonb) from public, anon;
grant execute on function public.confirm_review_grade(uuid, uuid, text, text, text, jsonb, uuid, text, int, boolean, text, jsonb, text[], uuid, uuid, boolean, uuid, text, jsonb) to authenticated;
