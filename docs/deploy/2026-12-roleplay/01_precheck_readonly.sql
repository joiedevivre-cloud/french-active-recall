-- =============================================================================
-- Pre-deployment check for migrations 0022 / 0023 / 0024 -- READ ONLY.
-- Changes nothing. Run with:
--   npx supabase db query --remote=xwbcpanispdyrchddnzi --read-only --file docs/deploy/2026-12-roleplay/01_precheck_readonly.sql
-- (or paste into the SQL Editor). One result set: area | item | value | expected.
-- =============================================================================
with
tbl(name, owner_migration) as (values
  -- existing tables the new migrations depend on / must preserve
  ('lemmas','0013+'), ('lemma_usages','0013+'), ('review_attempts','0001'), ('expressions','0001'),
  ('ai_rate_limits','0002'), ('expression_examples','0001 (must be preserved)'), ('expression_analysis','0013+'),
  -- 0022
  ('lemma_senses','0022'), ('lemma_analysis_runs','0022'), ('lemma_validation_log','0022'),
  -- 0023
  ('dialogues','0023'), ('dialogue_turns','0023'), ('dialogue_questions','0023'), ('key_expressions','0023'),
  ('roleplay_examples','0023'), ('thematic_vocabulary','0023'), ('study_progress','0023'),
  ('roleplay_sessions','0023'), ('roleplay_answers','0023'), ('roleplay_errors','0023'),
  -- 0024
  ('dialogue_turn_revisions','0024')
),
col(tbl, name, owner_migration) as (values
  ('lemmas','core_meaning_ko','0022'), ('lemma_usages','sense_id','0022'), ('lemma_usages','evidence','0022'),
  ('ai_rate_limits','daily_roleplay_calls','0023'),
  ('dialogue_turns','reviewed_at','0024'), ('roleplay_errors','grammar_tag','0024'),
  ('key_expressions','stage_progress','0024'), ('roleplay_answers','context_kind','0024')
),
fn(name, owner_migration) as (values
  ('set_updated_at','existing (required)'), ('guard_dialogue_original_text','0023'),
  ('guard_turn_original_text','0024'), ('log_turn_revision','0024'), ('rp_owns_dialogue','0024')
)
select 'table' as area, t.name as item,
       case when to_regclass('public.' || t.name) is null then 'absent' else 'present' end as value,
       t.owner_migration as expected
from tbl t
union all
select 'column', c.tbl || '.' || c.name,
       case when exists (select 1 from information_schema.columns i where i.table_schema = 'public' and i.table_name = c.tbl and i.column_name = c.name)
            then 'present' else 'absent' end,
       c.owner_migration
from col c
union all
select 'function', f.name,
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = f.name)
            then 'present' else 'absent' end,
       f.owner_migration
from fn f
union all
-- constraints the migrations replace: current definition
select 'constraint', conname, pg_get_constraintdef(oid), 'replaced by 0022/0023/0024'
from pg_constraint
where conname in ('review_attempts_attempt_type_check', 'expressions_source_type_check', 'study_progress_item_kind_check')
union all
-- rows that would violate the NEW check constraints (must be 0, otherwise the migration fails -- it never deletes)
select 'violations', 'review_attempts rows outside the 0022 attempt_type list', count(*)::text, '0'
from public.review_attempts
where attempt_type not in ('meaning_recall','fill_blank','situational','voice','b2_quiz','ecoute','shadowing','writing','speaking',
  'usage_fr_ko','usage_ko_fr','usage_preposition','usage_complement','usage_role','usage_sense_choice','usage_listening','usage_reformulation')
union all
select 'violations', 'expressions rows outside the 0023 source_type list', count(*)::text, '0'
from public.expressions
where source_type not in ('manual','school','tv5monde','daily','news','video','ocr','voice','import','import_anki','b2_700','ai_followup','roleplay')
union all
-- RLS switched on for every user table that exists
select 'rls', c.relname, case when c.relrowsecurity then 'enabled' else 'DISABLED' end, 'enabled'
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
union all
select 'policies', tablename, count(*)::text, '>= 1 per table'
from pg_policies where schemaname = 'public' group by tablename
union all
-- migration history (README: empty on this project, so `supabase db push` must never be used)
-- (only checks existence: referencing a missing table would abort the whole query)
select 'history', 'supabase_migrations.schema_migrations',
       case when to_regclass('supabase_migrations.schema_migrations') is null then 'absent' else 'present' end, 'informational'
union all
-- row counts to compare before/after (nothing may shrink)
select 'rows', 'expressions', count(*)::text, 'unchanged after deploy' from public.expressions
union all select 'rows', 'expression_examples', count(*)::text, 'unchanged after deploy' from public.expression_examples
union all select 'rows', 'review_attempts', count(*)::text, 'unchanged after deploy' from public.review_attempts
union all select 'rows', 'review_states', count(*)::text, 'unchanged after deploy' from public.review_states
union all select 'rows', 'lemmas', count(*)::text, 'unchanged after deploy' from public.lemmas
union all select 'rows', 'lemma_usages', count(*)::text, 'unchanged after deploy' from public.lemma_usages
union all select 'rows', 'ai_rate_limits', count(*)::text, 'unchanged after deploy' from public.ai_rate_limits
union all select 'rows', 'auth.users', count(*)::text, 'informational' from auth.users
order by 1, 2;
