-- =============================================================================
-- Migration: 0022_vocabulary_senses
-- Purpose  : 단어장 분석 고도화 (README "단어장 v3: 의미(Sense) · 문법 구조
--            (Construction) 계층"). The logical model is
--              Word (lemmas) -> Sense (lemma_senses, NEW)
--                            -> Construction (lemma_usages, existing table)
--                            -> Example (lemma_usages.ai_example_sentences +
--                               real saved sentences via expression_analysis)
--            lemma_usages is KEPT as the construction table so every existing
--            id, review_states.lemma_usage_id, expression_analysis.usage_id
--            and review history keeps working unchanged.
--
-- PURELY ADDITIVE and SAFE TO RE-RUN (IF NOT EXISTS / guarded constraints):
--   - no column/table/row is dropped, renamed or rewritten
--   - every new column is nullable or has a default
--   - existing usages get sense_id = null ("의미 미분류") until the dry-run
--     capable script scripts/migrate-senses.ts groups them (it never runs here)
-- Rollback: the new objects can be dropped without touching any older data
-- (see the commented block at the end of this file).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Word level: core meaning shared by the senses
-- -----------------------------------------------------------------------------
alter table public.lemmas add column if not exists core_meaning_ko text;
alter table public.lemmas add column if not exists core_meaning_fr text;
comment on column public.lemmas.core_meaning_ko is 'Common idea behind most senses (e.g. recevoir: 외부에서 오는 사람이나 사물을 받아들이다). Never forced onto idioms -- those stay independent senses.';

-- -----------------------------------------------------------------------------
-- 2. Sense: one independent meaning of a lemma
-- -----------------------------------------------------------------------------
create table if not exists public.lemma_senses (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  lemma_id             uuid not null references public.lemmas(id) on delete cascade,
  meaning_ko           text not null,
  meaning_fr           text,
  nuance_ko            text,
  cefr_level           text check (cefr_level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  register             text check (register in ('familier', 'courant', 'soutenu', 'technique')),
  frequency            text check (frequency in ('high', 'medium', 'low', 'rare')),
  -- 'idiom' = locution / expression idiomatique that the core meaning does not explain
  sense_kind           text not null default 'regular' check (sense_kind in ('regular', 'idiom', 'specialized')),
  is_quebec            boolean not null default false,
  related_expressions  jsonb not null default '[]'::jsonb, -- [{expression, relation_type, note_ko}]
  reformulations       jsonb not null default '[]'::jsonb, -- [{original_expression, reformulated_expression, ...}]
  sort_order           int not null default 0,
  source               text not null default 'dictionary' check (source in ('dictionary', 'learned', 'migrated')),
  -- validation state of the AI content this row was saved from
  validation_status    text check (validation_status in ('VALID', 'CORRECTED', 'ADDED', 'RECLASSIFIED', 'RESTORED', 'UNCERTAIN', 'INVALID')),
  needs_review         boolean not null default false,
  user_edited_fields   text[] not null default '{}',
  -- idempotency key for scripts/migrate-senses.ts (one sense per legacy usage at most)
  migrated_from_usage_id uuid unique references public.lemma_usages(id) on delete set null,
  migration_batch      text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

drop trigger if exists trg_lemma_senses_updated_at on public.lemma_senses;
create trigger trg_lemma_senses_updated_at
  before update on public.lemma_senses
  for each row execute function public.set_updated_at();

create index if not exists idx_lemma_senses_lemma_sort on public.lemma_senses (lemma_id, sort_order);

-- -----------------------------------------------------------------------------
-- 3. Construction = existing lemma_usages row, now linked to a sense
-- -----------------------------------------------------------------------------
alter table public.lemma_usages add column if not exists sense_id uuid references public.lemma_senses(id) on delete set null;
alter table public.lemma_usages add column if not exists grammatical_category text;      -- verbe transitif direct / indirect / intransitif / pronominal / voix passive / locution verbale / ...
alter table public.lemma_usages add column if not exists preposition text;               -- '' when none; 'à', 'de', 'en', ...
alter table public.lemma_usages add column if not exists complement_types text[] not null default '{}'; -- GN / infinitif / proposition / adjectif / adverbe / none (several allowed: en avoir assez de + GN / inf.)
alter table public.lemma_usages add column if not exists optional_complements jsonb not null default '[]'::jsonb; -- [string]
alter table public.lemma_usages add column if not exists voice text;                     -- active / passive / pronominal / causative
alter table public.lemma_usages add column if not exists subject_role jsonb;             -- {role_fr, role_ko}
alter table public.lemma_usages add column if not exists object_role jsonb;              -- {role_fr, role_ko} or null
alter table public.lemma_usages add column if not exists perspective_ko text;
alter table public.lemma_usages add column if not exists usage_conditions_ko text;
alter table public.lemma_usages add column if not exists register text;
alter table public.lemma_usages add column if not exists cefr_level text;
alter table public.lemma_usages add column if not exists validation_status text;
alter table public.lemma_usages add column if not exists needs_review boolean not null default false;
-- [{source_name, source_url, evidence_type, verified_at, verified_construction, verification_note}]
-- evidence_type 'ai_analysis' = AI's own judgement, NOT an external lookup.
alter table public.lemma_usages add column if not exists evidence jsonb not null default '[]'::jsonb;

create index if not exists idx_lemma_usages_sense on public.lemma_usages (sense_id);

comment on column public.lemma_usages.sense_id is 'Sense this construction expresses (0022). null = legacy usage not grouped yet (shown as 의미 미분류).';
comment on column public.lemma_usages.complement_types is 'Every complement type the construction really takes, not just one (en avoir assez de + GN / infinitif).';

-- -----------------------------------------------------------------------------
-- 4. Analysis runs: cache + prompt versions + measured cost/latency
-- -----------------------------------------------------------------------------
create table if not exists public.lemma_analysis_runs (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid not null references auth.users(id) on delete cascade,
  lemma_id                 uuid not null references public.lemmas(id) on delete cascade,
  lemma                    text not null,
  research_prompt_version  text not null,
  verify_prompt_version    text not null,
  research_model           text,
  verify_model             text,
  -- hash of the existing senses/constructions the verification compared against
  existing_fingerprint     text not null,
  research_result          jsonb,            -- raw (sanitized) research output: reusable cache
  preview                  jsonb,            -- final preview shown to the user
  status                   text not null default 'previewed' check (status in ('previewed', 'applied', 'failed')),
  input_tokens             int not null default 0,
  output_tokens            int not null default 0,
  estimated_cost_usd       numeric(10, 5) not null default 0,
  research_ms              int,
  verify_ms                int,
  ai_calls                 int not null default 0,
  error                    text,
  created_at               timestamptz not null default now(),
  applied_at               timestamptz
);

create index if not exists idx_lemma_analysis_runs_lookup
  on public.lemma_analysis_runs (user_id, lemma_id, research_prompt_version, created_at desc);

-- -----------------------------------------------------------------------------
-- 5. Validation / change history (before -> after -> reason)
-- -----------------------------------------------------------------------------
create table if not exists public.lemma_validation_log (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  lemma_id        uuid not null references public.lemmas(id) on delete cascade,
  run_id          uuid references public.lemma_analysis_runs(id) on delete set null,
  sense_id        uuid references public.lemma_senses(id) on delete set null,
  usage_id        uuid references public.lemma_usages(id) on delete set null,
  -- 'analysis' = AI validation step, 'apply' = saved by the user (incl. UPDATE_EXISTING), 'migration'
  stage           text not null check (stage in ('analysis', 'apply', 'migration')),
  status          text not null,      -- VALID/CORRECTED/... or the merge decision (ADD_SENSE/UPDATE_EXISTING/...)
  item_ref        text,
  before_value    jsonb,
  after_value     jsonb,
  reason_ko       text,
  created_at      timestamptz not null default now()
);

create index if not exists idx_lemma_validation_log_lemma on public.lemma_validation_log (lemma_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 6. review_attempts.attempt_type: usage-level exercise types (0015 list + new)
-- -----------------------------------------------------------------------------
alter table public.review_attempts drop constraint if exists review_attempts_attempt_type_check;
alter table public.review_attempts add constraint review_attempts_attempt_type_check
  check (attempt_type in (
    'meaning_recall', 'fill_blank', 'situational', 'voice', 'b2_quiz', 'ecoute', 'shadowing', 'writing', 'speaking',
    'usage_fr_ko', 'usage_ko_fr', 'usage_preposition', 'usage_complement', 'usage_role', 'usage_sense_choice',
    'usage_listening', 'usage_reformulation'
  ));

-- -----------------------------------------------------------------------------
-- RLS (all scoped by user_id, like 0014)
-- -----------------------------------------------------------------------------
alter table public.lemma_senses enable row level security;
drop policy if exists "lemma_senses_select_own" on public.lemma_senses;
drop policy if exists "lemma_senses_insert_own" on public.lemma_senses;
drop policy if exists "lemma_senses_update_own" on public.lemma_senses;
drop policy if exists "lemma_senses_delete_own" on public.lemma_senses;
create policy "lemma_senses_select_own" on public.lemma_senses for select using (auth.uid() = user_id);
create policy "lemma_senses_insert_own" on public.lemma_senses for insert with check (auth.uid() = user_id);
create policy "lemma_senses_update_own" on public.lemma_senses for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "lemma_senses_delete_own" on public.lemma_senses for delete using (auth.uid() = user_id);

-- runs / log are written only by the Edge Function (service role); users may read their own
alter table public.lemma_analysis_runs enable row level security;
drop policy if exists "lemma_analysis_runs_select_own" on public.lemma_analysis_runs;
create policy "lemma_analysis_runs_select_own" on public.lemma_analysis_runs for select using (auth.uid() = user_id);

alter table public.lemma_validation_log enable row level security;
drop policy if exists "lemma_validation_log_select_own" on public.lemma_validation_log;
create policy "lemma_validation_log_select_own" on public.lemma_validation_log for select using (auth.uid() = user_id);

-- =============================================================================
-- ROLLBACK (manual; only if this migration must be undone -- older data is untouched):
--   alter table public.review_attempts drop constraint if exists review_attempts_attempt_type_check;
--   -- (re-add the 0015 list only after deleting/archiving rows with the new usage_* attempt types)
--   alter table public.lemma_usages drop column if exists sense_id, drop column if exists grammatical_category,
--     drop column if exists preposition, drop column if exists complement_types, drop column if exists optional_complements,
--     drop column if exists voice, drop column if exists subject_role, drop column if exists object_role,
--     drop column if exists perspective_ko, drop column if exists usage_conditions_ko, drop column if exists register,
--     drop column if exists cefr_level, drop column if exists validation_status, drop column if exists needs_review,
--     drop column if exists evidence;
--   drop table if exists public.lemma_validation_log, public.lemma_analysis_runs, public.lemma_senses;
--   alter table public.lemmas drop column if exists core_meaning_ko, drop column if exists core_meaning_fr;
-- NOTE: usages created by the new analysis (source 'dictionary') stay valid rows without these columns.
-- =============================================================================
