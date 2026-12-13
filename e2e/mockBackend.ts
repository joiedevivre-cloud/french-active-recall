// In-memory stand-in for the Supabase project, served through Playwright's
// request interception. It understands the subset of PostgREST the app uses
// (select / eq / is / in / order / limit, insert, upsert, update, delete,
// single) plus the `roleplay` Edge Function. The data lives in the test
// process, so it survives page reloads within one test -- which is what the
// "refresh and resume" test needs.
import type { Page, Route } from '@playwright/test';

export const SUPABASE_URL = 'http://e2e-supabase.test';
export const USER_ID = '11111111-1111-4111-8111-111111111111';

type Row = Record<string, unknown>;

export interface FunctionCall {
  action: string;
  body: Record<string, unknown>;
}

export type FunctionHandler = (body: Record<string, unknown>, db: MockDb) => unknown;

let seq = 0;
function uuid(): string {
  seq += 1;
  return `e2e00000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
}

export class MockDb {
  tables = new Map<string, Row[]>();
  calls: FunctionCall[] = [];
  handlers: Record<string, FunctionHandler> = {};

  table(name: string): Row[] {
    if (!this.tables.has(name)) this.tables.set(name, []);
    return this.tables.get(name)!;
  }

  seed(name: string, rows: Row[]) {
    this.table(name).push(...rows.map((r) => withDefaults(name, r)));
  }

  async install(page: Page) {
    await page.route(`${SUPABASE_URL}/**`, (route) => this.handle(route));
  }

  private async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,PUT,OPTIONS',
      'access-control-expose-headers': 'content-range',
    };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
      route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });

    if (url.pathname.startsWith('/auth/v1/user')) return json(200, fakeUser());
    if (url.pathname.startsWith('/auth/v1/')) return json(200, {});

    if (url.pathname.startsWith('/functions/v1/')) {
      const name = url.pathname.split('/')[3];
      const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      const action = String(body.action ?? name);
      this.calls.push({ action, body });
      const h = this.handlers[action];
      if (!h) return json(400, { ok: false, error: `unknown_action:${action}` });
      return json(200, { ok: true, ...(h(body, this) as object) });
    }

    if (url.pathname.startsWith('/rest/v1/rpc/')) return json(200, null);

    if (url.pathname.startsWith('/rest/v1/')) {
      const tableName = url.pathname.slice('/rest/v1/'.length);
      const rows = this.table(tableName);
      const filters = parseFilters(url.searchParams);
      const prefer = req.headers()['prefer'] ?? '';
      const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object');
      const select = url.searchParams.get('select');
      const project = (r: Row) => projectRow(r, select);
      const respond = (out: Row[]) => {
        if (wantsObject) {
          if (out.length !== 1) return json(406, { code: 'PGRST116', message: `JSON object requested, ${out.length} rows returned`, details: null, hint: null });
          return json(200, project(out[0]));
        }
        return json(200, out.map(project), { 'content-range': `0-${Math.max(0, out.length - 1)}/${out.length}` });
      };

      if (method === 'GET' || method === 'HEAD') {
        let out = rows.filter((r) => filters.every((f) => f(r)));
        out = applyOrder(out, url.searchParams.get('order'));
        const limit = url.searchParams.get('limit');
        if (limit) out = out.slice(0, Number(limit));
        return respond(out);
      }

      if (method === 'POST') {
        const payload = req.postDataJSON();
        const items: Row[] = Array.isArray(payload) ? payload : [payload];
        const onConflict = url.searchParams.get('on_conflict')?.split(',');
        const merge = prefer.includes('merge-duplicates');
        const ignore = prefer.includes('ignore-duplicates');
        const written: Row[] = [];
        for (const item of items) {
          const existing = onConflict ? rows.find((r) => onConflict.every((c) => r[c] === item[c])) : rows.find((r) => item.id !== undefined && r.id === item.id);
          if (existing && onConflict && (merge || ignore)) {
            if (merge) Object.assign(existing, item, { updated_at: now() });
            if (merge) written.push(existing);
            continue;
          }
          if (existing) return json(409, { code: '23505', message: `duplicate key value violates unique constraint on ${tableName}`, details: null, hint: null });
          const row = withDefaults(tableName, item);
          rows.push(row);
          written.push(row);
        }
        return prefer.includes('return=representation') ? respond(written) : route.fulfill({ status: 201, headers: cors });
      }

      if (method === 'PATCH') {
        const patch = req.postDataJSON() as Row;
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        for (const r of hit) Object.assign(r, patch, 'updated_at' in r ? { updated_at: now() } : {});
        return prefer.includes('return=representation') ? respond(hit) : route.fulfill({ status: 204, headers: cors });
      }

      if (method === 'DELETE') {
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        this.tables.set(
          tableName,
          rows.filter((r) => !hit.includes(r))
        );
        return prefer.includes('return=representation') ? respond(hit) : route.fulfill({ status: 204, headers: cors });
      }
    }

    return json(404, { error: 'not_mocked', path: url.pathname });
  }
}

function now() {
  return new Date().toISOString();
}

export function fakeUser() {
  return {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'e2e@example.test',
    app_metadata: { provider: 'google' },
    user_metadata: { full_name: 'E2E' },
    created_at: '2026-01-01T00:00:00Z',
  };
}

/** localStorage entry that makes supabase-js start already signed in. */
export function fakeSessionStorage(): [string, string] {
  const host = new URL(SUPABASE_URL).hostname.split('.')[0];
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600;
  const access = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`;
  return [
    `sb-${host}-auth-token`,
    JSON.stringify({ access_token: access, refresh_token: 'e2e-refresh', token_type: 'bearer', expires_in: 86400, expires_at: exp, user: fakeUser() }),
  ];
}

// --- PostgREST query parsing ------------------------------------------------

const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

function parseValue(raw: string): string {
  return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
}

function parseFilters(params: URLSearchParams): ((r: Row) => boolean)[] {
  const out: ((r: Row) => boolean)[] = [];
  params.forEach((value, col) => {
    if (RESERVED.has(col)) return;
    let negate = false;
    let v = value;
    if (v.startsWith('not.')) {
      negate = true;
      v = v.slice(4);
    }
    const dot = v.indexOf('.');
    const op = v.slice(0, dot);
    const arg = v.slice(dot + 1);
    let test: (x: unknown) => boolean;
    switch (op) {
      case 'eq':
        test = (x) => x !== null && x !== undefined && String(x) === arg;
        break;
      case 'neq':
        test = (x) => String(x) !== arg;
        break;
      case 'is':
        test = (x) => (arg === 'null' ? x === null || x === undefined : String(x) === arg);
        break;
      case 'in': {
        const list = arg.replace(/^\(|\)$/g, '').split(',').map(parseValue);
        test = (x) => list.includes(String(x));
        break;
      }
      case 'gt':
        test = (x) => x !== null && String(x) > arg;
        break;
      case 'gte':
        test = (x) => x !== null && String(x) >= arg;
        break;
      case 'lt':
        test = (x) => x !== null && String(x) < arg;
        break;
      case 'lte':
        test = (x) => x !== null && String(x) <= arg;
        break;
      default:
        throw new Error(`mock PostgREST: unsupported filter ${col}=${value}`);
    }
    out.push((r) => (negate ? !test(r[col]) : test(r[col])));
  });
  return out;
}

function applyOrder(rows: Row[], order: string | null): Row[] {
  if (!order) return rows;
  const keys = order.split(',').map((part) => {
    const [col, ...mods] = part.split('.');
    return { col, desc: mods.includes('desc'), nullsFirst: mods.includes('nullsfirst') };
  });
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const x = a[k.col];
      const y = b[k.col];
      if (x === y) continue;
      const xn = x === null || x === undefined;
      const yn = y === null || y === undefined;
      if (xn || yn) return xn === k.nullsFirst ? -1 : 1;
      const c = (x as number | string) < (y as number | string) ? -1 : 1;
      return k.desc ? -c : c;
    }
    return 0;
  });
}

function projectRow(r: Row, select: string | null): Row {
  if (!select || select.trim() === '*') return { ...r };
  const out: Row = {};
  for (const c of select.split(',').map((s) => s.trim())) if (c) out[c] = r[c] ?? null;
  return out;
}

// --- column defaults (mirror the migrations' DEFAULTs) -----------------------

const DEFAULTS: Record<string, () => Row> = {
  dialogues: () => ({
    topic: null, category: null, situation_ko: null, cefr_level: null, communicative_goals: [], grammar_structures: [], roles: [], input_kind: 'text',
    original_text: '', was_reordered: false, reorder_note_ko: null, pronunciation: [], status: 'draft', copied_from: null, deleted_at: null,
  }),
  dialogue_turns: () => ({
    source_position: null, original_text: null, corrected_text: null, translation_ko: null, is_question: false, answer_turn_id: null, importance: 1,
    required: true, needs_verification: false, source_type: 'original', learned: false, reviewed_at: null, review_note: null,
  }),
  dialogue_questions: () => ({ turn_id: null, asker_key: null, question_fr: null, required: true, source_type: 'original' }),
  key_expressions: () => ({
    dialogue_id: null, expression_ko: null, structure: null, source_sentence_fr: null, source_turn_id: null, grammar_note: null, collocations: [],
    contrast_note_ko: null, cefr_level: null, priority: 1, category: null, source_type: 'original', mastery_level: 0, difficult: false, listen_count: 0,
    loop_count: 0, speak_attempts: 0, correct_count: 0, hint_count: 0, grammar_error_count: 0, applied_success_count: 0, applied_attempt_count: 0,
    review_count: 0, review_step: 0, last_studied_at: null, next_review_date: null, linked_expression_id: null, stage_progress: {},
  }),
  roleplay_sessions: () => ({ settings: {}, state: null, status: 'active', elapsed_ms: 0, evaluation: null, ended_at: null }),
  roleplay_answers: () => ({
    turn_id: null, question_id: null, prompt_fr: null, transcript_raw: null, hint_level: 0, attempt_no: 1, memorization_score: null, communicative_ok: null,
    feedback: null, used_expression_ids: [], context_kind: 'original', self_corrected: false,
  }),
  roleplay_errors: () => ({
    dialogue_id: null, session_id: null, key_expression_id: null, origin: 'roleplay', question_fr: null, transcript_raw: null, corrected_fr: null,
    original_fr: null, natural_alternatives: [], meaning_ko: null, explanation_ko: null, expression_fr: null, examples: [], error_type: 'grammar',
    review_step: 0, review_count: 0, next_review_date: new Date().toISOString().slice(0, 10), review_history: [], resolved: false, linked_expression_id: null,
    grammar_tag: null, asr_suspect: false, occurrence_count: 1, last_seen_at: null,
  }),
  study_progress: () => ({ learned: false, correct_count: 0, wrong_count: 0, review_step: 0, next_review_date: null, last_studied_at: null }),
  roleplay_examples: () => ({ key_expression_id: null, turn_id: null, text_ko: null, structure: null, usage_ko: null, register_ko: null, difference_ko: null, level: null, topic: null, is_quebec: false, source_type: 'ai' }),
  thematic_vocabulary: () => ({ category_label: null, section: 'other', text_ko: null, example_fr: null, example_ko: null, source_type: 'ai', dialogue_id: null }),
  shadowing_materials: () => ({ topic: null, mime_type: null, duration_sec: null, transcript_source: null, stt_model: null, stt_at: null, last_position_sec: 0, total_study_sec: 0, completed: false, favorite: false, settings: {}, deleted_at: null }),
  shadowing_segments: () => ({
    parent_id: null, start_sec: null, end_sec: null, timing_source: 'none', text_fr: '', text_fr_original: null, text_ko: null, ko_source: null, words: null, uncertain: false, uncertain_note: null,
    listen_count: 0, shadow_count: 0, favorite: false, hard: false, done: false, analysis: null, analysis_model: null, analyzed_at: null,
  }),
  shadowing_loops: () => ({ label: null }),
};

function withDefaults(table: string, r: Row): Row {
  const t = now();
  return { id: uuid(), user_id: USER_ID, created_at: t, updated_at: t, ...(DEFAULTS[table]?.() ?? {}), ...r };
}
