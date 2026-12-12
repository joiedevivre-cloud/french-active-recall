begin;
-- =============================================================================
-- Migration: 0026_example_review
-- Purpose  : Simulation orale "Expressions variées" -- every AI example is
--            checked by a SEPARATE review call (Generate -> Validate ->
--            Regenerate -> Final validate -> Save). The review result is kept
--            on the example so the learner sees why a sentence passed, needs
--            a fix, or is wrong, and stored examples can be re-reviewed.
--
-- Additive only: four nullable columns + one check on roleplay_examples.
-- Every existing row keeps its values (review_status null = 검수 전).
-- No policy change: the learner still only selects/deletes their own rows;
-- review results are written by the roleplay Edge Function (service role).
--
-- Rollback: docs/deploy/2026-12-example-review/rollback_0026.sql
-- =============================================================================

alter table public.roleplay_examples add column if not exists review_status text;
alter table public.roleplay_examples drop constraint if exists roleplay_examples_review_status_check;
alter table public.roleplay_examples add constraint roleplay_examples_review_status_check
  check (review_status is null or review_status in ('pass', 'revise', 'meaning_error', 'grammar_error', 'unnatural', 'uncertain'));
comment on column public.roleplay_examples.review_status is
  'AI review (not a native-speaker or dictionary check): pass 검수 통과 | revise 수정 권장 | meaning_error 의미 오류 | grammar_error 문법 오류 | unnatural 부자연스러운 표현 | uncertain 검증 불확실. null = not reviewed yet.';

alter table public.roleplay_examples add column if not exists review jsonb;
comment on column public.roleplay_examples.review is
  'Last review: scores (0-100 per criterion), reason_ko, corrected_fr/ko, model, prompt version; previous {text_fr,text_ko} when the sentence was replaced.';

alter table public.roleplay_examples add column if not exists reviewed_at timestamptz;

alter table public.roleplay_examples add column if not exists details jsonb;
comment on column public.roleplay_examples.details is
  'Extra fields: expression_span (where the key expression is in text_fr); for comparison cards expression_fr, meaning_ko, common_error_ko, variety (standard | quebec | both).';
select count(*) as cols_after from information_schema.columns where table_schema='public' and table_name='roleplay_examples' and column_name in ('review_status','review','reviewed_at','details');
rollback;
