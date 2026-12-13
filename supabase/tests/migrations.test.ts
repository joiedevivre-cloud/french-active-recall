// Runs EVERY migration (0001 -> latest) on a real Postgres (PGlite, in
// process -- no Docker / no remote database) with a minimal stand-in for
// Supabase's auth schema and roles, then checks:
//   * the role-play migrations keep pre-existing rows intact;
//   * RLS isolates users (select / insert / update / delete) on every
//     role-play table, including references to another user's rows;
//   * provenance guards (immutable original text) and the revision log.
//
// Limits (stated, not hidden): this is plain Postgres with a stub auth
// schema, not the hosted Supabase stack (no PostgREST, no GoTrue). It proves
// the SQL and the policies, not the network layer.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const MIGRATIONS = join(__dirname, '..', 'migrations');
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb,
  raw_app_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now()
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '')
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

let db: PGlite;
const files = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();

async function runMigration(name: string) {
  await db.exec(readFileSync(join(MIGRATIONS, name), 'utf8'));
}

/** Run `fn` as an authenticated user (RLS on), always returning to the superuser. */
async function as<T>(userId: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${userId ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${userId ?? ''}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const fails = async (sql: string, params: unknown[] = []) => {
  try {
    await db.query(sql, params);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

describe('migrations on Postgres (PGlite)', () => {
  beforeAll(async () => {
    db = new PGlite({ extensions: { pgcrypto, unaccent, pg_trgm } });
    await db.exec(SUPABASE_STUB);
    const firstRoleplay = files.indexOf('0023_roleplay.sql');
    expect(firstRoleplay).toBeGreaterThan(0);
    for (const f of files.slice(0, firstRoleplay)) await runMigration(f);

    // ---- pre-existing data, written BEFORE the role-play migrations ----
    await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@test.local'), ('${B}', 'b@test.local');`);
    await db.query(
      `insert into public.expressions (user_id, client_id, expression_fr, meaning_ko, source_type)
       values ($1, gen_random_uuid(), 'avoir tendance à', '~하는 경향이 있다', 'ai_followup'),
              ($1, gen_random_uuid(), 'se faire opérer', '수술받다', 'school'),
              ($2, gen_random_uuid(), 'B''s card', null, 'manual')`,
      [A, B]
    );
    await db.query(`insert into public.ai_rate_limits (user_id) values ($1), ($2) on conflict do nothing`, [A, B]);
    // usage already recorded before the word-lookup migration (0025)
    await db.query(`insert into public.ai_daily_usage (user_id, usage_date, conversation_turns_count, estimated_cost_usd) values ($1, current_date, 7, 0.01)`, [A]);
    await db.query(`insert into public.ai_usage_log (user_id, feature, model, status) values ($1, 'conversation', 'gpt-4o-mini', 'completed')`, [A]);

    for (const f of files.slice(firstRoleplay)) await runMigration(f);
  }, 120_000);

  it('applies every migration file in order', () => {
    expect(files[0]).toBe('0001_core_schema.sql');
    expect(files).toContain('0024_roleplay_review_personalization.sql');
  });

  it('keeps pre-existing rows intact (no data loss) and backfills new columns with defaults', async () => {
    const rows = await q<{ expression_fr: string; source_type: string }>(`select expression_fr, source_type from public.expressions order by expression_fr`);
    expect(rows).toEqual([
      { expression_fr: "B's card", source_type: 'manual' },
      { expression_fr: 'avoir tendance à', source_type: 'ai_followup' },
      { expression_fr: 'se faire opérer', source_type: 'school' },
    ]);
    const limits = await q<{ daily_roleplay_calls: number }>(`select daily_roleplay_calls from public.ai_rate_limits where user_id in ($1, $2)`, [A, B]);
    expect(limits).toHaveLength(2);
    expect(limits.every((l) => l.daily_roleplay_calls === 150)).toBe(true);
  });

  it('expressions.source_type accepts the new value and still accepts every older one', async () => {
    for (const st of ['manual', 'school', 'ai_followup', 'b2_700', 'roleplay']) {
      expect(await fails(`insert into public.expressions (user_id, client_id, expression_fr, source_type) values ($1, gen_random_uuid(), $2, $3)`, [A, `x ${st}`, st])).toBeNull();
    }
    expect(await fails(`insert into public.expressions (user_id, client_id, expression_fr, source_type) values ($1, gen_random_uuid(), 'bad', 'nope')`, [A])).toMatch(/source_type_check/);
  });

  describe('RLS between two users', () => {
    const dA = '10000000-0000-4000-8000-00000000000a';
    const tA = '20000000-0000-4000-8000-00000000000a';
    const sA = '30000000-0000-4000-8000-00000000000a';
    const kA = '40000000-0000-4000-8000-00000000000a';

    beforeAll(async () => {
      await as(A, async () => {
        await q(`insert into public.dialogues (id, user_id, title, original_text, roles) values ($1, $2, 'Chez l''optométriste', 'A: Bonjour', '[]')`, [dA, A]);
        await q(`insert into public.dialogue_turns (id, dialogue_id, user_id, sequence, speaker_key, original_text) values ($1, $2, $3, 1, 'A', 'Bonjour')`, [tA, dA, A]);
        await q(`insert into public.key_expressions (id, user_id, dialogue_id, expression_fr) values ($1, $2, $3, 'avoir tendance à')`, [kA, A, dA]);
        await q(`insert into public.roleplay_sessions (id, user_id, dialogue_id, user_role, ai_role, mode) values ($1, $2, $3, 'B', 'A', 'guided')`, [sA, A, dA]);
      });
    });

    it('user B sees none of user A\'s role-play rows', async () => {
      const tables = ['dialogues', 'dialogue_turns', 'dialogue_questions', 'key_expressions', 'roleplay_examples', 'thematic_vocabulary', 'study_progress', 'roleplay_sessions', 'roleplay_answers', 'roleplay_errors', 'dialogue_turn_revisions'];
      for (const t of tables) {
        const rows = await as(B, () => q(`select * from public.${t}`));
        expect(rows, t).toHaveLength(0);
      }
      expect(await as(A, () => q(`select id from public.dialogues`))).toHaveLength(1);
    });

    it('anonymous callers see nothing', async () => {
      expect(await as(null, () => q(`select id from public.dialogues`))).toHaveLength(0);
    });

    it('user B cannot update or delete user A\'s rows (0 rows affected)', async () => {
      await as(B, async () => {
        await q(`update public.dialogues set title = 'hacked' where id = $1`, [dA]);
        await q(`delete from public.dialogue_turns where id = $1`, [tA]);
        await q(`update public.key_expressions set mastery_level = 5 where id = $1`, [kA]);
      });
      const [d] = await q<{ title: string }>(`select title from public.dialogues where id = $1`, [dA]);
      expect(d.title).toBe("Chez l'optométriste");
      expect(await q(`select id from public.dialogue_turns where id = $1`, [tA])).toHaveLength(1);
      const [k] = await q<{ mastery_level: number }>(`select mastery_level from public.key_expressions where id = $1`, [kA]);
      expect(k.mastery_level).toBe(0);
    });

    it('user B cannot insert rows owned by A, nor own rows that point at A\'s dialogue / session / turn', async () => {
      await as(B, async () => {
        expect(await fails(`insert into public.dialogues (id, user_id, title) values (gen_random_uuid(), $1, 'x')`, [A])).toMatch(/row-level security/);
        expect(await fails(`insert into public.dialogue_turns (id, dialogue_id, user_id, sequence, speaker_key, original_text) values (gen_random_uuid(), $1, $2, 2, 'B', 'x')`, [dA, B])).toMatch(/row-level security/);
        expect(await fails(`insert into public.roleplay_sessions (id, user_id, dialogue_id, user_role, ai_role, mode) values (gen_random_uuid(), $1, $2, 'A', 'B', 'guided')`, [B, dA])).toMatch(/row-level security/);
        expect(await fails(`insert into public.roleplay_examples (user_id, key_expression_id, text_fr) values ($1, $2, 'x')`, [B, kA])).toMatch(/row-level security/);
        expect(await fails(`insert into public.roleplay_errors (id, user_id, session_id, origin, user_answer, error_type) values (gen_random_uuid(), $1, $2, 'manual', 'x', 'article')`, [B, sA])).toMatch(/row-level security/);
        expect(await fails(`insert into public.dialogues (id, user_id, title, copied_from) values (gen_random_uuid(), $1, 'copy', $2)`, [B, dA])).toMatch(/row-level security/);
      });
    });

    it('user B can still create and read their own rows', async () => {
      const dB = '10000000-0000-4000-8000-00000000000b';
      await as(B, async () => {
        expect(await fails(`insert into public.dialogues (id, user_id, title) values ($1, $2, 'mine')`, [dB, B])).toBeNull();
        expect(await fails(`insert into public.dialogue_turns (id, dialogue_id, user_id, sequence, speaker_key, original_text) values (gen_random_uuid(), $1, $2, 1, 'A', 'Salut')`, [dB, B])).toBeNull();
        expect(await q(`select id from public.dialogue_turns`)).toHaveLength(1);
      });
    });
  });

  describe('provenance guards and revision history', () => {
    const d = '50000000-0000-4000-8000-00000000000a';
    const t = '60000000-0000-4000-8000-00000000000a';
    const blank = '60000000-0000-4000-8000-00000000000b';

    beforeAll(async () => {
      await as(A, async () => {
        await q(`insert into public.dialogues (id, user_id, title, original_text) values ($1, $2, 'OCR', 'Mon père a de la astigmatisme.')`, [d, A]);
        await q(`insert into public.dialogue_turns (id, dialogue_id, user_id, sequence, speaker_key, original_text) values ($1, $2, $3, 1, 'B', 'Mon pere a de la astigmatime.')`, [t, d, A]);
        await q(`insert into public.dialogue_turns (id, dialogue_id, user_id, sequence, speaker_key, original_text, needs_verification) values ($1, $2, $3, 2, 'A', null, true)`, [blank, d, A]);
      });
    });

    it('the dialogue source text and an extracted line cannot be rewritten', async () => {
      await as(A, async () => {
        expect(await fails(`update public.dialogues set original_text = 'x' where id = $1`, [d])).toMatch(/dialogue_original_text_is_immutable/);
        expect(await fails(`update public.dialogue_turns set original_text = 'x' where id = $1`, [t])).toMatch(/turn_original_text_is_immutable/);
      });
    });

    it('an OCR mistake is fixed in the reviewed copy, logged, and can be reverted', async () => {
      await as(A, async () => {
        await q(`update public.dialogue_turns set corrected_text = 'Mon père a de l''astigmatisme.' where id = $1`, [t]);
        await q(`update public.dialogue_turns set corrected_text = null where id = $1`, [t]); // revert to the extraction
        await q(`update public.dialogue_turns set corrected_text = 'Mon père a de l''astigmatisme.', translation_ko = '아버지는 난시가 있어요.' where id = $1`, [t]);
      });
      const [row] = await q<{ original_text: string; corrected_text: string }>(`select original_text, corrected_text from public.dialogue_turns where id = $1`, [t]);
      expect(row.original_text).toBe('Mon pere a de la astigmatime.');
      expect(row.corrected_text).toBe("Mon père a de l'astigmatisme.");
      const revs = await as(A, () => q<{ field: string; old_value: string | null; new_value: string | null }>(`select field, old_value, new_value from public.dialogue_turn_revisions where turn_id = $1 order by created_at, field`, [t]));
      expect(revs.filter((r) => r.field === 'corrected_text').map((r) => r.new_value)).toEqual(["Mon père a de l'astigmatisme.", null, "Mon père a de l'astigmatisme."]);
      expect(revs.some((r) => r.field === 'translation_ko')).toBe(true);
      expect(await as(B, () => q(`select * from public.dialogue_turn_revisions`))).toHaveLength(0);
    });

    it('an unreadable line can be filled once, then is protected', async () => {
      await as(A, async () => {
        expect(await fails(`update public.dialogue_turns set original_text = 'Asseyez-vous.', needs_verification = false where id = $1`, [blank])).toBeNull();
        expect(await fails(`update public.dialogue_turns set original_text = 'autre' where id = $1`, [blank])).toMatch(/immutable/);
      });
    });
  });

  it('new columns and kinds exist with safe defaults', async () => {
    const [e] = await q<{ occurrence_count: number; asr_suspect: boolean }>(
      `insert into public.roleplay_errors (id, user_id, origin, user_answer, error_type) values (gen_random_uuid(), $1, 'manual', 'x', 'article') returning occurrence_count, asr_suspect`,
      [A]
    );
    expect(e).toEqual({ occurrence_count: 1, asr_suspect: false });
    expect(await fails(`insert into public.study_progress (user_id, item_kind, item_key) values ($1, 'grammar', 'art-01'), ($1, 'drill', 'x')`, [A])).toBeNull();
    expect(await fails(`insert into public.study_progress (user_id, item_kind, item_key) values ($1, 'bogus', 'x')`, [A])).toMatch(/item_kind_check/);
  });

  describe('0025 word lookup: own daily cap, per-context cache, rollback', () => {
    it('keeps earlier usage and adds the new columns with defaults', async () => {
      const [u] = await q<{ conversation_turns_count: number; word_lookups_count: number }>(`select conversation_turns_count, word_lookups_count from public.ai_daily_usage where user_id = $1`, [A]);
      expect(u).toEqual({ conversation_turns_count: 7, word_lookups_count: 0 });
      const limits = await q<{ daily_word_lookups: number; daily_roleplay_calls: number }>(`select daily_word_lookups, daily_roleplay_calls from public.ai_rate_limits order by user_id`);
      expect(limits).toEqual([
        { daily_word_lookups: 300, daily_roleplay_calls: 150 },
        { daily_word_lookups: 300, daily_roleplay_calls: 150 },
      ]);
    });

    it('a word lookup counts on its own counter, never on the role-play calls', async () => {
      await q(`select public.increment_word_lookup($1, 0.0002)`, [A]);
      await q(`select public.increment_word_lookup($1, 0.0002)`, [A]);
      const [u] = await q<{ conversation_turns_count: number; word_lookups_count: number; estimated_cost_usd: string }>(
        `select conversation_turns_count, word_lookups_count, estimated_cost_usd from public.ai_daily_usage where user_id = $1`,
        [A]
      );
      expect(u.conversation_turns_count).toBe(7);
      expect(u.word_lookups_count).toBe(2);
      expect(Number(u.estimated_cost_usd)).toBeCloseTo(0.0104, 6); // the money budget stays shared
    });

    it('learners cannot call the booking function themselves', async () => {
      expect(await as(A, () => fails(`select public.increment_word_lookup($1, 0)`, [A]))).toMatch(/permission denied/);
    });

    it('ai_usage_log accepts word_lookup and every older feature', async () => {
      for (const f of ['expression_analysis', 'conversation', 'stt', 'tts', 'ocr', 'lemma_analysis', 'writing_practice', 'prompt_admin', 'word_lookup']) {
        expect(await fails(`insert into public.ai_usage_log (user_id, feature, model, status) values ($1, $2, 'm', 'completed')`, [A, f]), f).toBeNull();
      }
      expect(await fails(`insert into public.ai_usage_log (user_id, feature, model, status) values ($1, 'nope', 'm', 'completed')`, [A])).toMatch(/feature_check/);
    });

    it('the cache is per user and per sentence; learners can read only their own rows and cannot write', async () => {
      await q(`insert into public.word_lookup_cache (user_id, cache_key, word, sentence, result) values ($1, 'k|vois|je vois flou', 'vois', 'Je vois flou', '{"lemma":"voir"}'), ($1, 'k|vois|tu vois ?', 'vois', 'Tu vois ?', '{"lemma":"voir"}')`, [A]);
      expect(await as(A, () => q(`select cache_key from public.word_lookup_cache`))).toHaveLength(2);
      expect(await as(B, () => q(`select cache_key from public.word_lookup_cache`))).toHaveLength(0);
      expect(await as(A, () => fails(`insert into public.word_lookup_cache (user_id, cache_key, word, sentence, result) values ($1, 'x', 'x', 'x', '{}')`, [A]))).not.toBeNull();
    });

    it('rollback_0025.sql removes only what 0025 added, and 0025 can be applied again', async () => {
      await db.exec(readFileSync(join(__dirname, '..', '..', 'docs', 'deploy', '2026-12-word-select', 'rollback_0025.sql'), 'utf8'));
      const cols = await q(`select column_name from information_schema.columns where table_name = 'ai_daily_usage' and column_name = 'word_lookups_count'`);
      expect(cols).toHaveLength(0);
      expect(await q(`select to_regclass('public.word_lookup_cache') as t`)).toEqual([{ t: null }]);
      const [u] = await q<{ conversation_turns_count: number }>(`select conversation_turns_count from public.ai_daily_usage where user_id = $1`, [A]);
      expect(u.conversation_turns_count).toBe(7);
      expect((await q(`select feature from public.ai_usage_log where feature = 'word_lookup'`)).length).toBe(0);
      await runMigration('0025_word_lookup.sql');
      expect(await q(`select to_regclass('public.word_lookup_cache')::text as t`)).toEqual([{ t: 'word_lookup_cache' }]);
    });
  });

  describe('0026 example review: additive columns, owner-only rows, rollback', () => {
    const k26 = '40000000-0000-4000-8000-000000000026';
    const e26 = '50000000-0000-4000-8000-000000000026';
    beforeAll(async () => {
      await q(`insert into public.key_expressions (id, user_id, expression_fr) values ($1, $2, 's''accompagner de')`, [k26, A]);
      await q(`insert into public.roleplay_examples (id, user_id, key_expression_id, text_fr, text_ko, listen_count) values ($1, $2, $3, 'Cette promotion s''accompagne de nouvelles responsabilités.', '번역', 4)`, [e26, A, k26]);
    });

    it('existing examples are untouched and start as "not reviewed"', async () => {
      const [r] = await q<{ text_fr: string; listen_count: number; review_status: string | null; review: unknown; details: unknown }>(
        `select text_fr, listen_count, review_status, review, details from public.roleplay_examples where id = $1`,
        [e26]
      );
      expect(r).toMatchObject({ listen_count: 4, review_status: null, review: null, details: null });
    });

    it('review_status accepts the six statuses only', async () => {
      for (const st of ['pass', 'revise', 'meaning_error', 'grammar_error', 'unnatural', 'uncertain']) {
        expect(await fails(`update public.roleplay_examples set review_status = $2 where id = $1`, [e26, st]), st).toBeNull();
      }
      expect(await fails(`update public.roleplay_examples set review_status = 'native_verified' where id = $1`, [e26])).toMatch(/review_status_check/);
    });

    it('learners still only read their own rows', async () => {
      expect(await as(A, () => q(`select id from public.roleplay_examples where id = $1`, [e26]))).toHaveLength(1);
      expect(await as(B, () => q(`select id from public.roleplay_examples where id = $1`, [e26]))).toHaveLength(0);
    });

    it('rollback_0026.sql drops only the new columns (rows and listen counts stay), and 0026 applies again', async () => {
      await q(`update public.roleplay_examples set review_status = 'pass', review = '{"status":"pass"}' where id = $1`, [e26]);
      await db.exec(readFileSync(join(__dirname, '..', '..', 'docs', 'deploy', '2026-12-example-review', 'rollback_0026.sql'), 'utf8'));
      const cols = await q(`select column_name from information_schema.columns where table_name = 'roleplay_examples' and column_name in ('review_status','review','reviewed_at','details')`);
      expect(cols).toHaveLength(0);
      const [r] = await q<{ text_fr: string; listen_count: number }>(`select text_fr, listen_count from public.roleplay_examples where id = $1`, [e26]);
      expect(r.listen_count).toBe(4);
      await runMigration('0026_example_review.sql');
      await runMigration('0026_example_review.sql'); // idempotent
      const again = await q(`select column_name from information_schema.columns where table_name = 'roleplay_examples' and column_name in ('review_status','review','reviewed_at','details')`);
      expect(again).toHaveLength(4);
    });
  });

  describe('0027 review protection, usage metrics', () => {
    const k27 = '40000000-0000-4000-8000-000000000027';
    const e27 = '50000000-0000-4000-8000-000000000027';
    beforeAll(async () => {
      await q(`insert into public.key_expressions (id, user_id, expression_fr) values ($1, $2, 'tenir à')`, [k27, A]);
      // written by the server (superuser here = service role): review kept
      await q(
        `insert into public.roleplay_examples (id, user_id, key_expression_id, text_fr, text_ko, listen_count, review_status, review, reviewed_at) values ($1, $2, $3, 'Je tiens à te remercier.', '고맙다고 꼭 말하고 싶어.', 3, 'pass', '{"status":"pass"}', now())`,
        [e27, A, k27]
      );
    });

    it('the server can write review results', async () => {
      const [r] = await q<{ review_status: string }>(`select review_status from public.roleplay_examples where id = $1`, [e27]);
      expect(r.review_status).toBe('pass');
    });

    it('a learner cannot change review results through the API (silently kept)', async () => {
      await as(A, () => q(`update public.roleplay_examples set review_status = 'grammar_error', review = '{"status":"x"}' where id = $1`, [e27]));
      const [r] = await q<{ review_status: string; review: { status: string } }>(`select review_status, review from public.roleplay_examples where id = $1`, [e27]);
      expect(r.review_status).toBe('pass');
      expect(r.review.status).toBe('pass');
    });

    it('a learner inserting an example cannot mark it reviewed', async () => {
      const id = '50000000-0000-4000-8000-000000000028';
      await as(A, () => q(`insert into public.roleplay_examples (id, user_id, key_expression_id, text_fr, review_status, review) values ($1, $2, $3, 'Fake.', 'pass', '{}')`, [id, A, k27]));
      const [r] = await q<{ review_status: string | null; review: unknown }>(`select review_status, review from public.roleplay_examples where id = $1`, [id]);
      expect(r).toEqual({ review_status: null, review: null });
    });

    it('a learner editing the sentence sends it back to 검수 전; listening count kept', async () => {
      await as(A, () => q(`update public.roleplay_examples set text_fr = 'Je tiens vraiment à te remercier.' where id = $1`, [e27]));
      const [r] = await q<{ review_status: string | null; reviewed_at: string | null; listen_count: number }>(`select review_status, reviewed_at, listen_count from public.roleplay_examples where id = $1`, [e27]);
      expect(r).toEqual({ review_status: null, reviewed_at: null, listen_count: 3 });
    });

    it('usage metric columns exist; no per-learner profile column (the cache is shared, 0028)', async () => {
      expect(await q(`select column_name from information_schema.columns where table_name = 'key_expressions' and column_name like 'usage_profile%'`)).toHaveLength(0);
      expect(await fails(`insert into public.ai_usage_log (user_id, feature, model, status, call_count, duration_ms, action) values ($1, 'conversation', 'm', 'completed', 2, 15000, 'examples')`, [A])).toBeNull();
    });

    it('rollback_0027.sql removes only what 0027 added, and 0027 applies again', async () => {
      await db.exec(readFileSync(join(__dirname, '..', '..', 'docs', 'deploy', '2026-12-example-review-2', 'rollback_0027.sql'), 'utf8'));
      expect(await q(`select tgname from pg_trigger where tgname = 'trg_roleplay_examples_protect_review'`)).toHaveLength(0);
      expect(await q(`select column_name from information_schema.columns where table_name = 'ai_usage_log' and column_name = 'call_count'`)).toHaveLength(0);
      expect((await q(`select id from public.roleplay_examples where id = $1`, [e27])).length).toBe(1);
      await runMigration('0027_example_review_protect.sql');
      await runMigration('0027_example_review_protect.sql');
      expect(await q(`select tgname from pg_trigger where tgname = 'trg_roleplay_examples_protect_review'`)).toHaveLength(1);
    });
  });

  describe('0028 shared usage profiles', () => {
    const prof = `'{"base_form":"tenir à","senses":[]}'::jsonb`;
    it('the server writes a profile; provenance is required and honest', async () => {
      expect(await fails(`insert into public.expression_usage_profiles (cache_key, profile_version, expression_fr, profile, verification_status, model, check_model, prompt_version) values ('tenir à', 'usage-v2', 'tenir à', ${prof}, 'ai_cross_checked', 'm1', 'm2', 'p')`)).toBeNull();
      // same key + version twice: rejected (one profile per expression and version)
      expect(await fails(`insert into public.expression_usage_profiles (cache_key, profile_version, expression_fr, profile, model, prompt_version) values ('tenir à', 'usage-v2', 'tenir à', ${prof}, 'm1', 'p')`)).not.toBeNull();
      // "source_verified" without any source is refused
      expect(await fails(`insert into public.expression_usage_profiles (cache_key, profile_version, expression_fr, profile, verification_status, model, prompt_version) values ('x', 'usage-v2', 'x', ${prof}, 'source_verified', 'm1', 'p')`)).not.toBeNull();
      expect(await fails(`insert into public.expression_usage_profiles (cache_key, profile_version, expression_fr, profile, verification_status, model, prompt_version) values ('x', 'usage-v2', 'x', ${prof}, 'verified_by_magic', 'm1', 'p')`)).not.toBeNull();
    });

    it('learners can neither read nor write the shared cache', async () => {
      expect(await as(A, () => fails(`select * from public.expression_usage_profiles`))).not.toBeNull();
      expect(await as(A, () => fails(`insert into public.expression_usage_profiles (cache_key, profile_version, expression_fr, profile, model, prompt_version) values ('y', 'usage-v2', 'y', ${prof}, 'm', 'p')`))).not.toBeNull();
      expect(await as(A, () => fails(`update public.expression_usage_profiles set verification_status = 'source_verified'`))).not.toBeNull();
    });

    it('rollback_0028.sql drops only the cache; 0028 applies again (idempotent)', async () => {
      const before = await q(`select count(*)::int as n from public.roleplay_examples`);
      await db.exec(readFileSync(join(__dirname, '..', '..', 'docs', 'deploy', '2026-12-example-review-2', 'rollback_0028.sql'), 'utf8'));
      expect(await q(`select 1 from information_schema.tables where table_name = 'expression_usage_profiles'`)).toHaveLength(0);
      expect(await q(`select count(*)::int as n from public.roleplay_examples`)).toEqual(before);
      await runMigration('0028_expression_usage_profiles.sql');
      await runMigration('0028_expression_usage_profiles.sql');
      expect(await q(`select 1 from information_schema.tables where table_name = 'expression_usage_profiles'`)).toHaveLength(1);
    });
  });
  describe('0029 shadowing: owner-only materials and segments, real timings only, caps, rollback', () => {
    const m29 = '60000000-0000-4000-8000-000000000029';
    const s29 = '61000000-0000-4000-8000-000000000029';
    const c29 = '62000000-0000-4000-8000-000000000029';
    const ins = (id: string, user: string) =>
      `insert into public.shadowing_materials (id, user_id, title, media_kind, file_name, file_size, fingerprint) values ('${id}', '${user}', 'Le lait', 'video', 'lait.mp4', 1000, 'fp')`;

    it('a learner creates a material, sentences and chunks; another learner sees nothing', async () => {
      expect(await as(A, () => fails(ins(m29, A)))).toBeNull();
      expect(await as(A, () => fails(`insert into public.shadowing_segments (id, material_id, user_id, kind, position, start_sec, end_sec, timing_source, text_fr, text_fr_original) values ('${s29}', '${m29}', '${A}', 'sentence', 0, 1.2, 4.8, 'stt', 'On est donc pas mal mieux', 'On est donc pas mal mieux')`))).toBeNull();
      expect(await as(A, () => fails(`insert into public.shadowing_segments (id, material_id, user_id, parent_id, kind, position, text_fr) values ('${c29}', '${m29}', '${A}', '${s29}', 'chunk', 0, 'On est donc')`))).toBeNull();
      expect(await as(B, () => q(`select id from public.shadowing_segments where material_id = $1`, [m29]))).toHaveLength(0);
      expect(await as(B, () => q(`select id from public.shadowing_materials where id = $1`, [m29]))).toHaveLength(0);
      // B cannot attach a segment to A's material, even with B as owner of the row
      expect(await as(B, () => fails(`insert into public.shadowing_segments (id, material_id, user_id, kind, position, text_fr) values (gen_random_uuid(), '${m29}', '${B}', 'sentence', 1, 'x')`))).toMatch(/not_owned|row-level/);
      expect(await as(B, () => fails(`insert into public.shadowing_materials (id, user_id, title, media_kind, file_name, file_size, fingerprint) values (gen_random_uuid(), '${A}', 't', 'audio', 'a.mp3', 1, 'f')`))).toMatch(/row-level/);
      const upd = await as(B, () => q(`update public.shadowing_segments set listen_count = 99 where id = $1 returning id`, [s29]));
      expect(upd).toHaveLength(0);
    });

    it('timings: end after start, chunk needs a parent, sentence has none', async () => {
      expect(await fails(`update public.shadowing_segments set end_sec = 1.0 where id = $1`, [s29])).toMatch(/shadowing_segments_times/);
      expect(await fails(`insert into public.shadowing_segments (id, material_id, user_id, kind, position, text_fr) values (gen_random_uuid(), '${m29}', '${A}', 'chunk', 5, 'x')`)).toMatch(/chunk_parent/);
      expect(await fails(`update public.shadowing_segments set timing_source = 'estimated' where id = $1`, [s29])).toMatch(/timing_source_check/);
    });

    it('caps have defaults; usage is booked by the server function only', async () => {
      // the 0025 test above re-applies 0025 (narrower feature list) after 0029: restore the latest state
      await runMigration('0029_shadowing.sql');
      const [l] = await q<{ daily_shadowing_stt_seconds: number; daily_shadowing_ai_calls: number }>(`select daily_shadowing_stt_seconds, daily_shadowing_ai_calls from public.ai_rate_limits where user_id = $1`, [A]);
      expect(l).toEqual({ daily_shadowing_stt_seconds: 3600, daily_shadowing_ai_calls: 100 });
      await q(`select public.increment_shadowing_usage($1, 120, 0, 0.012)`, [A]);
      await q(`select public.increment_shadowing_usage($1, 0, 1, 0.001)`, [A]);
      const [u] = await q<{ shadowing_stt_seconds: number; shadowing_ai_calls: number }>(`select shadowing_stt_seconds, shadowing_ai_calls from public.ai_daily_usage where user_id = $1 and usage_date = current_date`, [A]);
      expect(u).toEqual({ shadowing_stt_seconds: 120, shadowing_ai_calls: 1 });
      expect(await as(A, () => fails(`select public.increment_shadowing_usage('${A}', 0, -50, 0)`))).not.toBeNull();
      expect(await fails(`insert into public.ai_usage_log (user_id, feature, model, status) values ($1, 'shadowing', 'whisper-1', 'completed')`, [A])).toBeNull();
    });

    it('deleting a material removes its segments; rollback_0029 removes only shadowing; 0029 applies again', async () => {
      const before = await q(`select count(*)::int as n from public.roleplay_examples`);
      await db.exec(readFileSync(join(__dirname, '..', '..', 'docs', 'deploy', '2026-12-shadowing', 'rollback_0029.sql'), 'utf8'));
      expect(await q(`select 1 from information_schema.tables where table_name like 'shadowing_%'`)).toHaveLength(0);
      expect(await q(`select column_name from information_schema.columns where table_name = 'ai_daily_usage' and column_name like 'shadowing_%'`)).toHaveLength(0);
      expect(await q(`select count(*)::int as n from public.roleplay_examples`)).toEqual(before);
      await runMigration('0029_shadowing.sql');
      await runMigration('0029_shadowing.sql');
      expect(await as(A, () => fails(ins(m29, A)))).toBeNull();
      await q(`insert into public.shadowing_segments (id, material_id, user_id, kind, position, text_fr) values ($1, $2, $3, 'sentence', 0, 'x')`, [s29, m29, A]);
      await as(A, () => q(`delete from public.shadowing_materials where id = $1`, [m29]));
      expect(await q(`select id from public.shadowing_segments where id = $1`, [s29])).toHaveLength(0);
    });
  });
});
