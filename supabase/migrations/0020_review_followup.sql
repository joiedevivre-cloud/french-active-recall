-- =============================================================================
-- Migration: 0020_review_followup
-- Purpose  : "AI에게 질문하기" on the writing-review card, plus saving
--            selected sentences/constructions from those answers into
--            the expression library.
--
-- Purely additive: two new tables, two nullable columns on expressions,
-- one defaulted column on ai_rate_limits, and a widened source_type CHECK
-- (strict superset of the 0006 values). Asking a question never touches
-- review_states/review_attempts -- grading stays the RatingButtons ->
-- confirm_review_grade path only.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A. One thread per review card attempt (exercise + the learner's answer).
-- Written only by the writing-practice Edge Function (service role); the
-- client can read its own threads to restore them after navigating away
-- and to list them on the expression detail screen.
-- -----------------------------------------------------------------------------
create table public.review_followup_threads (
  id             uuid primary key, -- client-generated, so the first question can create it idempotently
  user_id        uuid not null references auth.users(id) on delete cascade,
  expression_id  uuid not null references public.expressions(id) on delete cascade,
  exercise_id    uuid references public.writing_exercises(id) on delete set null,
  mode           text,
  -- {prompt_ko, target_grammar, user_answer_fr, correction} as shown on the card
  context        jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create trigger trg_review_followup_threads_updated_at
  before update on public.review_followup_threads
  for each row execute function public.set_updated_at();

create index idx_review_followup_threads_user_expr
  on public.review_followup_threads (user_id, expression_id, created_at desc);
create index idx_review_followup_threads_exercise
  on public.review_followup_threads (user_id, exercise_id)
  where exercise_id is not null;

alter table public.review_followup_threads enable row level security;
create policy "review_followup_threads_select_own" on public.review_followup_threads
  for select using (auth.uid() = user_id);

create table public.review_followup_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.review_followup_threads(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,           -- the question, or the answer's answer_ko
  payload     jsonb,                   -- assistant only: the full structured answer
  model       text,
  created_at  timestamptz not null default now()
);

create index idx_review_followup_messages_thread
  on public.review_followup_messages (thread_id, created_at);
-- daily question cap is counted from this table (role='user' rows today)
create index idx_review_followup_messages_user_created
  on public.review_followup_messages (user_id, created_at desc);

alter table public.review_followup_messages enable row level security;
create policy "review_followup_messages_select_own" on public.review_followup_messages
  for select using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- B. Saved-from-answer expressions: link back to the card they came from,
-- and keep the construction/grammar/usage details the learner selected.
-- -----------------------------------------------------------------------------
alter table public.expressions
  add column origin_expression_id uuid references public.expressions(id) on delete set null,
  add column study_meta jsonb;

comment on column public.expressions.origin_expression_id is 'The review card (expression) this row was saved from, e.g. via "AI에게 질문하기". Null for normal saves.';
comment on column public.expressions.study_meta is '{source, construction, core_expression, grammar_tags[], similar_expressions[], usage_ko, register, segments[], thread_id} saved from an AI follow-up answer. Null for normal saves.';

create index idx_expressions_origin
  on public.expressions (origin_expression_id)
  where origin_expression_id is not null;

alter table public.expressions drop constraint expressions_source_type_check;
alter table public.expressions add constraint expressions_source_type_check check (source_type in (
  'manual', 'school', 'tv5monde', 'daily', 'news', 'video',
  'ocr', 'voice', 'import', 'import_anki', 'b2_700', 'ai_followup'
));

-- -----------------------------------------------------------------------------
-- C. Per-user daily cap for follow-up questions (cost still goes through
-- increment_ai_usage / the daily+monthly budget like every AI call).
-- -----------------------------------------------------------------------------
alter table public.ai_rate_limits
  add column daily_followup_questions int not null default 60;
