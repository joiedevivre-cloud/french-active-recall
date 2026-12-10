-- =============================================================================
-- Migration: 0023_roleplay
-- Purpose  : "Simulation orale / Role-play" -- textbook dialogues, key
--            expressions (chunks), application examples, thematic
--            vocabulary, state-managed role-play sessions, error notebook.
--
-- Purely additive: new tables only, plus one value added to the
-- expressions.source_type check and one defaulted column on ai_rate_limits.
-- No existing row is modified or deleted.
--
-- NOTE: the examples table is public.roleplay_examples. An earlier draft of
-- this file used the name expression_examples, which already exists since
-- 0001 (core schema) -- that draft could not have been applied (it fails
-- with "relation already exists"); caught by supabase/tests/migrations.test.ts.
--
-- Provenance rule (spec: "원문과 AI 생성 문장을 절대로 혼합하지 않는다"):
--   * dialogues.original_text is the learner's source exactly as submitted
--     (pasted text, or the AI's verbatim reading of an image/PDF). A trigger
--     makes it immutable once written.
--   * every learning row carries source_type: 'original' (교재 원문) vs
--     'ai' (AI가 추가). Original-typed rows can only be created through the
--     dialogue confirm step; AI generation endpoints always write 'ai'.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A. dialogues  (one textbook script)
-- -----------------------------------------------------------------------------
create table public.dialogues (
  id                  uuid primary key,            -- client-generated (idempotent create)
  user_id             uuid not null references auth.users(id) on delete cascade,
  title               text not null check (length(btrim(title)) > 0),
  topic               text,                        -- e.g. "Chez l'optométriste"
  category            text,                        -- thematic category key (optometrist | dentist | pediatrician | custom key)
  situation_ko        text,
  cefr_level          text check (cefr_level in ('A1','A2','B1','B2','C1','C2')),
  communicative_goals jsonb not null default '[]'::jsonb,   -- [text_ko]
  grammar_structures  jsonb not null default '[]'::jsonb,   -- [{structure, note_ko}]
  -- [{key:'A', name:'Optométriste', role_label:'Optométriste', description_ko}]
  roles               jsonb not null default '[]'::jsonb,
  input_kind          text not null default 'text' check (input_kind in ('text','image','pdf','mixed')),
  -- The learner's source exactly as submitted. Never rewritten (trigger below).
  original_text       text not null default '',
  was_reordered       boolean not null default false,       -- 대화 순서 맞추기 문제를 재구성했는지
  reorder_note_ko     text,
  -- [{word, ipa, syllables, features_ko, liaison_ko, hangul, example_fr}] -- AI-generated (source: ai)
  pronunciation       jsonb not null default '[]'::jsonb,
  -- raw analyzer output kept for audit / re-review
  analysis_raw        jsonb,
  status              text not null default 'draft' check (status in ('draft','confirmed')),
  copied_from         uuid references public.dialogues(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz
);

create trigger trg_dialogues_updated_at before update on public.dialogues
  for each row execute function public.set_updated_at();

create or replace function public.guard_dialogue_original_text() returns trigger
language plpgsql as $$
begin
  if old.original_text <> '' and new.original_text is distinct from old.original_text then
    raise exception 'dialogue_original_text_is_immutable';
  end if;
  return new;
end;
$$;

create trigger trg_dialogues_guard_original before update on public.dialogues
  for each row execute function public.guard_dialogue_original_text();

create index idx_dialogues_user_updated on public.dialogues (user_id, updated_at desc) where deleted_at is null;

-- -----------------------------------------------------------------------------
-- B. dialogue_turns
-- -----------------------------------------------------------------------------
create table public.dialogue_turns (
  id                  uuid primary key,            -- turn_id (client-generated)
  dialogue_id         uuid not null references public.dialogues(id) on delete cascade,
  user_id             uuid not null references auth.users(id) on delete cascade,
  sequence            int not null,                -- playback / dialogue order (after reordering)
  source_position     int,                         -- order as printed in the textbook (null for AI-added)
  speaker_key         text not null,               -- matches dialogues.roles[].key
  -- verbatim textbook line; null for AI-added turns. needs_verification = could not be read reliably.
  original_text       text,
  corrected_text      text,                        -- spelling/typo fix of original (null = identical)
  translation_ko      text,
  is_question         boolean not null default false,
  answer_turn_id      uuid references public.dialogue_turns(id) on delete set null,
  importance          int not null default 2 check (importance between 1 and 3),
  required            boolean not null default true,
  needs_verification  boolean not null default false,
  source_type         text not null default 'original' check (source_type in ('original','ai')),
  learned             boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (source_type = 'ai' or original_text is not null or needs_verification)
);

create trigger trg_dialogue_turns_updated_at before update on public.dialogue_turns
  for each row execute function public.set_updated_at();
create index idx_dialogue_turns_dialogue on public.dialogue_turns (dialogue_id, sequence);

-- -----------------------------------------------------------------------------
-- C. dialogue_questions  (질문/의사소통 목적 체크리스트 -- what a role-play must cover)
-- -----------------------------------------------------------------------------
create table public.dialogue_questions (
  id            uuid primary key,
  dialogue_id   uuid not null references public.dialogues(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  sequence      int not null,
  turn_id       uuid references public.dialogue_turns(id) on delete cascade,  -- the asking turn (null for AI-added practice items)
  asker_key     text,
  purpose_ko    text not null,
  question_fr   text,                     -- for ai-added items (original ones read the turn)
  required      boolean not null default true,
  source_type   text not null default 'original' check (source_type in ('original','ai')),
  created_at    timestamptz not null default now()
);
create index idx_dialogue_questions_dialogue on public.dialogue_questions (dialogue_id, sequence);

-- -----------------------------------------------------------------------------
-- D. key_expressions  (chunks) + mastery tracking
-- -----------------------------------------------------------------------------
create table public.key_expressions (
  id                    uuid primary key,
  user_id               uuid not null references auth.users(id) on delete cascade,
  dialogue_id           uuid references public.dialogues(id) on delete cascade,
  expression_fr         text not null check (length(btrim(expression_fr)) > 0),
  expression_ko         text,
  structure             text,
  source_sentence_fr    text,              -- must be a real turn line when source_type='original'
  source_turn_id        uuid references public.dialogue_turns(id) on delete set null,
  grammar_note          text,              -- Korean
  collocations          jsonb not null default '[]'::jsonb,
  contrast_note_ko      text,              -- e.g. avoir l'impression de vs que
  cefr_level            text,
  priority              int not null default 2 check (priority between 1 and 3),
  category              text,
  source_type           text not null default 'original' check (source_type in ('original','ai','user')),  -- user = typed by the learner
  mastery_level         int not null default 0 check (mastery_level between 0 and 5),
  difficult             boolean not null default false,
  listen_count          int not null default 0,
  loop_count            int not null default 0,
  speak_attempts        int not null default 0,
  correct_count         int not null default 0,
  hint_count            int not null default 0,
  grammar_error_count   int not null default 0,
  applied_success_count int not null default 0,
  applied_attempt_count int not null default 0,
  review_count         int not null default 0,
  review_step           int not null default 0,   -- index into the 1/3/7/14-day ladder
  last_studied_at       timestamptz,
  next_review_date      date,
  linked_expression_id  uuid references public.expressions(id) on delete set null, -- pushed to the main FSRS review
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create trigger trg_key_expressions_updated_at before update on public.key_expressions
  for each row execute function public.set_updated_at();
create index idx_key_expressions_dialogue on public.key_expressions (dialogue_id);
create index idx_key_expressions_user_review on public.key_expressions (user_id, next_review_date);

-- -----------------------------------------------------------------------------
-- E. roleplay_examples  (응용 문장 / 같은 의미 다른 표현 / 비교 카드) -- always AI unless textbook
-- -----------------------------------------------------------------------------
create table public.roleplay_examples (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users(id) on delete cascade,
  key_expression_id  uuid references public.key_expressions(id) on delete cascade,
  turn_id            uuid references public.dialogue_turns(id) on delete cascade,
  kind               text not null default 'application' check (kind in ('application','variant','contrast')),
  text_fr            text not null,
  text_ko            text,
  structure          text,
  usage_ko           text,          -- 사용 상황
  register_ko        text,          -- 회화 자연스러움 / 격식
  difference_ko      text,          -- 의미 차이
  level              text,
  topic              text,
  is_quebec          boolean not null default false,
  source_type        text not null default 'ai' check (source_type in ('original','ai')),
  listen_count       int not null default 0,
  created_at         timestamptz not null default now(),
  check (key_expression_id is not null or turn_id is not null)
);
create index idx_roleplay_examples_key on public.roleplay_examples (key_expression_id, created_at);
create index idx_roleplay_examples_turn on public.roleplay_examples (turn_id, created_at);

-- -----------------------------------------------------------------------------
-- F. thematic_vocabulary  (user/AI additions; the 3 built-in categories ship in app code)
-- -----------------------------------------------------------------------------
create table public.thematic_vocabulary (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  category_key  text not null,
  category_label text,
  section       text not null check (section in ('symptom','condition','treatment','question','other')),
  text_fr       text not null,
  text_ko       text,
  example_fr    text,
  example_ko    text,
  source_type   text not null default 'ai' check (source_type in ('original','ai','user')),
  dialogue_id   uuid references public.dialogues(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index idx_thematic_vocabulary_user_cat on public.thematic_vocabulary (user_id, category_key);

-- -----------------------------------------------------------------------------
-- G. study_progress  (learned / quiz results for any item: built-in vocab, turns, examples)
-- -----------------------------------------------------------------------------
create table public.study_progress (
  user_id         uuid not null references auth.users(id) on delete cascade,
  item_kind       text not null check (item_kind in ('vocab','turn','example','expression')),
  item_key        text not null,       -- uuid, or "builtin:<category>:<fr>" for app-shipped vocabulary
  learned         boolean not null default false,
  correct_count   int not null default 0,
  wrong_count     int not null default 0,
  review_step     int not null default 0,
  next_review_date date,
  last_studied_at timestamptz,
  updated_at      timestamptz not null default now(),
  primary key (user_id, item_kind, item_key)
);
create trigger trg_study_progress_updated_at before update on public.study_progress
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- H. roleplay_sessions  (engine state persisted -> resume after refresh)
-- -----------------------------------------------------------------------------
create table public.roleplay_sessions (
  id            uuid primary key,          -- client-generated
  user_id       uuid not null references auth.users(id) on delete cascade,
  dialogue_id   uuid not null references public.dialogues(id) on delete cascade,
  user_role     text not null,
  ai_role       text not null,
  mode          text not null check (mode in ('lecture','guided','hints','memorization','adaptive','exam')),
  settings      jsonb not null default '{}'::jsonb,
  state         jsonb not null default '{}'::jsonb,   -- RoleplayState (src/features/roleplay/core/engine.ts)
  status        text not null default 'active' check (status in ('active','completed','stopped','time_up')),
  elapsed_ms    int not null default 0,
  evaluation    jsonb,                               -- learning estimate, never an official score
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  ended_at      timestamptz
);
create trigger trg_roleplay_sessions_updated_at before update on public.roleplay_sessions
  for each row execute function public.set_updated_at();
create index idx_roleplay_sessions_user on public.roleplay_sessions (user_id, updated_at desc);

-- -----------------------------------------------------------------------------
-- I. roleplay_answers  (one row per submitted learner answer)
-- -----------------------------------------------------------------------------
create table public.roleplay_answers (
  id                 uuid primary key,
  user_id            uuid not null references auth.users(id) on delete cascade,
  session_id         uuid not null references public.roleplay_sessions(id) on delete cascade,
  dialogue_id        uuid not null references public.dialogues(id) on delete cascade,
  turn_id            uuid references public.dialogue_turns(id) on delete set null,
  question_id        uuid references public.dialogue_questions(id) on delete set null,
  prompt_fr          text,                -- what the AI said before this answer
  answer_text        text not null,
  transcript_raw     text,                -- speech recognition output before learner edits
  hint_level         int not null default 0,
  attempt_no         int not null default 1,
  memorization_score numeric,             -- 0..1 lexical overlap with the original line (local, deterministic)
  communicative_ok   boolean,             -- AI judgement; null = not judged
  feedback           jsonb,
  used_expression_ids uuid[] not null default '{}',
  created_at         timestamptz not null default now()
);
create index idx_roleplay_answers_session on public.roleplay_answers (session_id, created_at);
create index idx_roleplay_answers_user on public.roleplay_answers (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- J. roleplay_errors  (오답 노트) -- 1/3/7/14 ladder; can be pushed into the main FSRS review
-- -----------------------------------------------------------------------------
create table public.roleplay_errors (
  id                    uuid primary key,
  user_id               uuid not null references auth.users(id) on delete cascade,
  dialogue_id           uuid references public.dialogues(id) on delete set null,
  session_id            uuid references public.roleplay_sessions(id) on delete set null,
  key_expression_id     uuid references public.key_expressions(id) on delete set null,
  origin                text not null check (origin in ('roleplay','quiz','manual')),
  question_fr           text,
  user_answer           text not null,
  transcript_raw        text,
  corrected_fr          text,
  original_fr           text,               -- textbook line (verbatim) if any
  natural_alternatives  jsonb not null default '[]'::jsonb,
  meaning_ko            text,
  explanation_ko        text,
  expression_fr         text,
  examples              jsonb not null default '[]'::jsonb,
  error_type            text not null check (error_type in ('article','préposition','conjugaison','temps verbal','accord','pronom','vocabulaire','structure de phrase','prononciation','compréhension','expression naturelle')),
  review_step           int not null default 0,
  review_count          int not null default 0,
  next_review_date      date not null default current_date,
  review_history        jsonb not null default '[]'::jsonb,   -- [{at, correct}]
  resolved              boolean not null default false,
  linked_expression_id  uuid references public.expressions(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create trigger trg_roleplay_errors_updated_at before update on public.roleplay_errors
  for each row execute function public.set_updated_at();
create index idx_roleplay_errors_user_due on public.roleplay_errors (user_id, next_review_date) where not resolved;

-- -----------------------------------------------------------------------------
-- K. RLS: owner-only on every table
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['dialogues','dialogue_turns','dialogue_questions','key_expressions','roleplay_examples',
                           'thematic_vocabulary','study_progress','roleplay_sessions','roleplay_answers','roleplay_errors']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select using (auth.uid() = user_id)', t || '_select_own', t);
    execute format('create policy %I on public.%I for insert with check (auth.uid() = user_id)', t || '_insert_own', t);
    execute format('create policy %I on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id)', t || '_update_own', t);
    execute format('create policy %I on public.%I for delete using (auth.uid() = user_id)', t || '_delete_own', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- L. Existing tables: one new source_type, one per-user AI cap
-- -----------------------------------------------------------------------------
alter table public.expressions drop constraint expressions_source_type_check;
alter table public.expressions add constraint expressions_source_type_check check (source_type in (
  'manual', 'school', 'tv5monde', 'daily', 'news', 'video',
  'ocr', 'voice', 'import', 'import_anki', 'b2_700', 'ai_followup', 'roleplay'
));

alter table public.ai_rate_limits
  add column daily_roleplay_calls int not null default 150;
