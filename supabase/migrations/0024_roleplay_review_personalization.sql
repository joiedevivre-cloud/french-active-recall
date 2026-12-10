-- =============================================================================
-- Migration: 0024_roleplay_review_personalization
-- Depends on: 0023_roleplay
-- Purpose  :
--   A. Script review copy + revision history. dialogue_turns.original_text
--      (what was extracted / pasted) becomes immutable at the line level; the
--      learner's fix of an OCR/AI extraction mistake goes into corrected_text
--      (the reviewed copy, already preferred by the app) and every change is
--      logged in dialogue_turn_revisions -- so a wrong extraction can always
--      be fixed and reverted without touching the original.
--   B. Personal error analysis: grammar focus tag, speech-recognition
--      suspicion, de-duplicated occurrences on roleplay_errors.
--   C. 6-stage expression mastery evidence on key_expressions.
--   D. Answer context (original / adapted / extra question) and
--      self-correction on roleplay_answers, for the evaluation metrics.
--   E. study_progress kinds for grammar drills and the speaking drill.
--   F. RLS hardening: inserts/updates must also reference the caller's OWN
--      parent rows (0023 only checked user_id, so a row could point at
--      another user's dialogue id).
--
-- Purely additive: new columns have defaults, one new table, policies are
-- replaced by stricter ones. No row is modified or deleted.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A. review copy + history
-- -----------------------------------------------------------------------------
alter table public.dialogue_turns
  add column reviewed_at  timestamptz,
  add column review_note  text;

comment on column public.dialogue_turns.original_text is
  'Extracted/pasted line, immutable once set (an unreadable line may be filled once). Fixes go to corrected_text.';
comment on column public.dialogue_turns.corrected_text is
  'Reviewed copy (검토본): the learner''s fix of the extraction. Shown/played instead of original_text when set. History in dialogue_turn_revisions.';

create or replace function public.guard_turn_original_text() returns trigger
language plpgsql as $$
begin
  if old.original_text is not null and new.original_text is distinct from old.original_text then
    raise exception 'turn_original_text_is_immutable';
  end if;
  return new;
end;
$$;

create trigger trg_dialogue_turns_guard_original before update on public.dialogue_turns
  for each row execute function public.guard_turn_original_text();

create table public.dialogue_turn_revisions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  dialogue_id  uuid not null references public.dialogues(id) on delete cascade,
  turn_id      uuid not null references public.dialogue_turns(id) on delete cascade,
  field        text not null check (field in ('original_text','corrected_text','translation_ko','speaker_key','is_question','required')),
  old_value    text,
  new_value    text,
  created_at   timestamptz not null default now()
);
create index idx_dialogue_turn_revisions_turn on public.dialogue_turn_revisions (turn_id, created_at desc);

create or replace function public.log_turn_revision() returns trigger
language plpgsql as $$
begin
  if new.original_text is distinct from old.original_text then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'original_text', old.original_text, new.original_text);
  end if;
  if new.corrected_text is distinct from old.corrected_text then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'corrected_text', old.corrected_text, new.corrected_text);
  end if;
  if new.translation_ko is distinct from old.translation_ko then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'translation_ko', old.translation_ko, new.translation_ko);
  end if;
  if new.speaker_key is distinct from old.speaker_key then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'speaker_key', old.speaker_key, new.speaker_key);
  end if;
  if new.is_question is distinct from old.is_question then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'is_question', old.is_question::text, new.is_question::text);
  end if;
  if new.required is distinct from old.required then
    insert into public.dialogue_turn_revisions (user_id, dialogue_id, turn_id, field, old_value, new_value)
    values (new.user_id, new.dialogue_id, new.id, 'required', old.required::text, new.required::text);
  end if;
  return new;
end;
$$;

create trigger trg_dialogue_turns_log_revision after update on public.dialogue_turns
  for each row execute function public.log_turn_revision();

-- -----------------------------------------------------------------------------
-- B. personal error analysis
-- -----------------------------------------------------------------------------
alter table public.roleplay_errors
  add column grammar_tag      text,                          -- src/features/roleplay/core/errorAnalysis.ts GRAMMAR_TAGS
  add column asr_suspect      boolean not null default false, -- may be a speech-recognition mishearing, not a grammar error
  add column occurrence_count int not null default 1 check (occurrence_count >= 1),
  add column last_seen_at     timestamptz not null default now();
create index idx_roleplay_errors_user_tag on public.roleplay_errors (user_id, grammar_tag);

-- -----------------------------------------------------------------------------
-- C. 6-stage expression mastery evidence
--    {"listen":{"ok":n,"fail":n,"at":iso}, "meaning":…, "repeat":…, "ko_fr":…, "apply":…, "spontaneous":…}
-- -----------------------------------------------------------------------------
alter table public.key_expressions
  add column stage_progress jsonb not null default '{}'::jsonb;

-- -----------------------------------------------------------------------------
-- D. answer context
-- -----------------------------------------------------------------------------
alter table public.roleplay_answers
  add column context_kind   text not null default 'original' check (context_kind in ('original','adapted','extra')),
  add column self_corrected boolean not null default false;

-- -----------------------------------------------------------------------------
-- E. study_progress kinds
-- -----------------------------------------------------------------------------
alter table public.study_progress drop constraint study_progress_item_kind_check;
alter table public.study_progress add constraint study_progress_item_kind_check
  check (item_kind in ('vocab','turn','example','expression','grammar','drill'));

-- -----------------------------------------------------------------------------
-- F. RLS: parent ownership on insert/update (select/delete stay owner-only)
-- -----------------------------------------------------------------------------
create or replace function public.rp_owns_dialogue(p_id uuid) returns boolean
language sql stable as $$
  select p_id is null or exists (select 1 from public.dialogues d where d.id = p_id and d.user_id = auth.uid())
$$;
create or replace function public.rp_owns_turn(p_id uuid) returns boolean
language sql stable as $$
  select p_id is null or exists (select 1 from public.dialogue_turns t where t.id = p_id and t.user_id = auth.uid())
$$;
create or replace function public.rp_owns_session(p_id uuid) returns boolean
language sql stable as $$
  select p_id is null or exists (select 1 from public.roleplay_sessions s where s.id = p_id and s.user_id = auth.uid())
$$;
create or replace function public.rp_owns_key_expression(p_id uuid) returns boolean
language sql stable as $$
  select p_id is null or exists (select 1 from public.key_expressions k where k.id = p_id and k.user_id = auth.uid())
$$;
create or replace function public.rp_owns_expression(p_id uuid) returns boolean
language sql stable as $$
  select p_id is null or exists (select 1 from public.expressions e where e.id = p_id and e.user_id = auth.uid())
$$;

do $$
declare
  t text;
  chk text;
  checks jsonb := jsonb_build_object(
    'dialogues',               'public.rp_owns_dialogue(copied_from)',
    'dialogue_turns',          'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_turn(answer_turn_id)',
    'dialogue_questions',      'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_turn(turn_id)',
    'key_expressions',         'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_turn(source_turn_id) and public.rp_owns_expression(linked_expression_id)',
    'roleplay_examples',     'public.rp_owns_key_expression(key_expression_id) and public.rp_owns_turn(turn_id)',
    'thematic_vocabulary',     'public.rp_owns_dialogue(dialogue_id)',
    'roleplay_sessions',       'public.rp_owns_dialogue(dialogue_id)',
    'roleplay_answers',        'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_session(session_id) and public.rp_owns_turn(turn_id)',
    'roleplay_errors',         'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_session(session_id) and public.rp_owns_key_expression(key_expression_id) and public.rp_owns_expression(linked_expression_id)',
    'dialogue_turn_revisions', 'public.rp_owns_dialogue(dialogue_id) and public.rp_owns_turn(turn_id)'
  );
begin
  -- the new table gets the same owner-only select/delete as the others
  alter table public.dialogue_turn_revisions enable row level security;
  create policy dialogue_turn_revisions_select_own on public.dialogue_turn_revisions for select using (auth.uid() = user_id);
  create policy dialogue_turn_revisions_delete_own on public.dialogue_turn_revisions for delete using (auth.uid() = user_id);

  for t, chk in select key, value #>> '{}' from jsonb_each(checks)
  loop
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('create policy %I on public.%I for insert with check (auth.uid() = user_id and %s)', t || '_insert_own', t, chk);
    execute format('create policy %I on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id and %s)', t || '_update_own', t, chk);
  end loop;
end $$;
