import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  FOLLOWUP_RESULT_SCHEMA,
  FOLLOWUP_SYSTEM_PROMPT,
  MAX_HISTORY_TURNS,
  answerToHistoryText,
  buildFollowupUserPayload,
  sanitizeFollowupAnswer,
  type FollowupAnswer,
  type FollowupContext,
} from '../../../../supabase/functions/_shared/reviewFollowup';
import { alignSegments } from './segments';

// ---- supabase mock for saveFollowupItems -----------------------------------
const calls: { table: string; method: string; args: unknown[] }[] = [];
let existingRows: { id: string; expression_fr_normalized: string; study_meta: unknown }[] = [];
let insertCounter = 0;

function makeChain(table: string) {
  let pendingSelectAfterWrite = false;
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ table, method, args });
      if (method === 'upsert' || method === 'update') pendingSelectAfterWrite = true;
      return chain;
    };
  const chain: Record<string, unknown> = {
    select: record('select'),
    upsert: record('upsert'),
    update: record('update'),
    eq: record('eq'),
    is: record('is'),
    in: record('in'),
    single: vi.fn(() => Promise.resolve({ data: { id: `new-${++insertCounter}` }, error: null })),
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(
        table === 'expressions' && !pendingSelectAfterWrite ? { data: existingRows, error: null } : { data: null, error: null }
      ).then(resolve),
  };
  return chain;
}

vi.mock('@/lib/supabase', () => ({
  supabase: { from: (table: string) => makeChain(table), functions: { invoke: vi.fn(() => Promise.resolve({ data: {}, error: null })) } },
}));
vi.mock('@/features/ai-batch/autoAnalyze', () => ({ triggerAutoAnalysis: vi.fn(() => Promise.resolve()) }));

import { buildSaveCandidates, planSave, saveFollowupItems } from './saveFollowupItems';
import { triggerAutoAnalysis } from '@/features/ai-batch/autoAnalyze';

// ---- fixtures -----------------------------------------------------------------
const seg = (text: string, role: string, label_fr = '') => ({ text, role, label_fr, note_ko: '' });

const rawAnswer = {
  answer_ko: '네, 이 문장에는 COD가 없어요.',
  sentence_analysis: {
    sentence_fr: 'Je me suis confiée à mon amie.',
    translation_ko: '나는 친구에게 속마음을 털어놓았다.',
    segments: [seg('Je', 'sujet'), seg('me', 'pronom_reflechi'), seg('suis confiée', 'verbe'), seg('à mon amie', 'coi'), seg('.', 'autre')],
  },
  verb_structure_ko: 'se confier à qqn / confier qqch à qqn',
  constructions: [
    {
      construction: 'se confier à qqn',
      sentence: { sentence_fr: 'Je me suis confiée à mon amie.', translation_ko: '친구에게 털어놓았다.', segments: [seg('à mon amie', 'coi')] },
      explanation_ko: 'COD 없음',
      usage_ko: '속마음',
      register: 'courant',
    },
    {
      construction: 'confier qqch à qqn',
      sentence: { sentence_fr: "J'ai confié mes secrets à mon amie.", translation_ko: '비밀을 털어놓았다.', segments: [seg('mes secrets', 'cod'), seg('à mon amie', 'coi')] },
      explanation_ko: 'COD 있음',
      usage_ko: '무엇을',
      register: 'BOGUS',
    },
    { construction: 'broken', sentence: { sentence_fr: '', translation_ko: '', segments: [] }, explanation_ko: '', usage_ko: '', register: 'courant' },
  ],
  comparison_ko: '',
  similar_expressions: [{ expression: 'ouvrir son cœur à qqn', meaning_ko: '마음을 열다', difference_ko: '' }, { expression: '', meaning_ko: '', difference_ko: '' }],
  rules_and_exceptions: [
    {
      title_ko: '모든 대명동사에 COD가 없는 것은 아니다',
      explanation_ko: '',
      examples: [{ sentence_fr: 'Je me suis lavé les mains.', translation_ko: '손을 씻었다.', segments: [seg('me', 'weird_role'), seg('les mains', 'cod')] }],
    },
  ],
  core_expression: 'se confier à qqn',
  grammar_tags: ['verbe_pronominal', 'cod_coi', 'verbe_pronominal', ' '],
};

describe('FOLLOWUP_RESULT_SCHEMA (OpenAI strict mode)', () => {
  function checkStrict(schema: Record<string, unknown>, path: string) {
    if (schema.anyOf) for (const s of schema.anyOf as Record<string, unknown>[]) checkStrict(s, path);
    if (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))) {
      const props = Object.keys((schema.properties ?? {}) as object);
      expect(schema.additionalProperties, path).toBe(false);
      expect([...(schema.required as string[])].sort(), path).toEqual([...props].sort());
      for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) checkStrict(v, `${path}.${k}`);
    }
    if (schema.items) checkStrict(schema.items as Record<string, unknown>, `${path}[]`);
  }
  it('every object lists all its properties as required and forbids extras', () => {
    checkStrict(FOLLOWUP_RESULT_SCHEMA as Record<string, unknown>, 'root');
  });
});

describe('system prompt rules', () => {
  it('covers COI-not-subject, person-not-name, French terms, no fake frequency claims, pronominal caveat', () => {
    expect(FOLLOWUP_SYSTEM_PROMPT).toMatch(/COI, never the subject/);
    expect(FOLLOWUP_SYSTEM_PROMPT).toMatch(/never claim a proper name is required/);
    expect(FOLLOWUP_SYSTEM_PROMPT).toMatch(/grammar terms in French/);
    expect(FOLLOWUP_SYSTEM_PROMPT).toMatch(/never claim a usage frequency was verified/);
    expect(FOLLOWUP_SYSTEM_PROMPT).toMatch(/Je me suis lavé les mains/);
  });
});

describe('buildFollowupUserPayload', () => {
  const ctx: FollowupContext = {
    expression_fr: 'se confier à quelqu’un',
    expression_meaning_ko: '털어놓다',
    core_pattern: 'se confier à qqn',
    original_context: null,
    target_grammar: 'se confier à qqn',
    prompt_ko: '친구에게 속마음을 털어놓았다',
    user_answer_fr: 'Je me suis confiée à ma vie personnelle.',
    model_answer_fr: 'Je me suis confiée à ma meilleure amie.',
    correction_summary: { meaning_ok: false },
  };
  it('sends the whole card context + question so the learner never retypes it', () => {
    const p = JSON.parse(buildFollowupUserPayload(ctx, [], '  목적어를 어떻게 넣어?  '));
    expect(p.card.user_answer_fr).toBe(ctx.user_answer_fr);
    expect(p.card.model_answer_fr).toBe(ctx.model_answer_fr);
    expect(p.card.prompt_ko).toBe(ctx.prompt_ko);
    expect(p.question).toBe('목적어를 어떻게 넣어?');
  });
  it('replays earlier turns of this card, trimmed to the most recent ones', () => {
    const history = Array.from({ length: MAX_HISTORY_TURNS * 2 + 6 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `t${i}` }));
    const p = JSON.parse(buildFollowupUserPayload(ctx, history, 'q'));
    expect(p.previous_turns_on_this_card).toHaveLength(MAX_HISTORY_TURNS * 2);
    expect(p.previous_turns_on_this_card.at(-1).content).toBe(`t${history.length - 1}`);
  });
});

describe('sanitizeFollowupAnswer', () => {
  const a = sanitizeFollowupAnswer(rawAnswer);
  it('drops constructions without a sentence, keeps the rest', () => {
    expect(a.constructions.map((c) => c.construction)).toEqual(['se confier à qqn', 'confier qqch à qqn']);
  });
  it('maps unknown register/role to safe defaults', () => {
    expect(a.constructions[1].register).toBe('courant');
    expect(a.rules_and_exceptions[0].examples[0].segments[0].role).toBe('autre');
  });
  it('dedupes/cleans tags and drops empty similar expressions; empty strings become null', () => {
    expect(a.grammar_tags).toEqual(['verbe_pronominal', 'cod_coi']);
    expect(a.similar_expressions).toHaveLength(1);
    expect(a.comparison_ko).toBeNull();
  });
  it('survives garbage input', () => {
    const g = sanitizeFollowupAnswer(null);
    expect(g.constructions).toEqual([]);
    expect(g.sentence_analysis).toBeNull();
  });
  it('history text includes constructions for later follow-up questions', () => {
    expect(answerToHistoryText(a)).toContain("confier qqch à qqn: J'ai confié mes secrets à mon amie.");
  });
});

describe('alignSegments (color coding)', () => {
  it('reproduces the sentence exactly, coloring each component', () => {
    const s = rawAnswer.sentence_analysis;
    const pieces = alignSegments(s.sentence_fr, sanitizeFollowupAnswer(rawAnswer).sentence_analysis!.segments)!;
    expect(pieces.map((p) => p.text).join('')).toBe(s.sentence_fr);
    expect(pieces.find((p) => p.text === 'à mon amie')?.segment?.role).toBe('coi');
    expect(pieces.find((p) => p.text === 'suis confiée')?.segment?.role).toBe('verbe');
  });
  it('falls back (null) when segments do not match the sentence', () => {
    expect(alignSegments('Je pars.', [{ text: 'tu viens', role: 'verbe', label_fr: '', note_ko: '' }, { text: 'demain', role: 'autre', label_fr: '', note_ko: '' }])).toBeNull();
  });
});

describe('buildSaveCandidates / planSave', () => {
  const answer = sanitizeFollowupAnswer(rawAnswer) as FollowupAnswer;
  const candidates = buildSaveCandidates(answer);
  it('offers each distinct sentence once, construction examples first', () => {
    expect(candidates.map((c) => c.expressionFr)).toEqual([
      'Je me suis confiée à mon amie.',
      "J'ai confié mes secrets à mon amie.",
      'Je me suis lavé les mains.',
    ]);
    expect(candidates[1].construction).toBe('confier qqch à qqn');
  });
  it('never re-creates an existing sentence: links it if it has no usage info yet, else reports duplicate', () => {
    const existing = new Map([
      [candidates[0].key, { id: 'e1', hasStudyMeta: true }],
      [candidates[1].key, { id: 'e2', hasStudyMeta: false }],
    ]);
    expect(planSave(candidates, existing).map((a) => a.kind)).toEqual(['already_saved', 'link_existing', 'insert']);
  });
});

describe('saveFollowupItems', () => {
  const answer = sanitizeFollowupAnswer(rawAnswer) as FollowupAnswer;
  const candidates = buildSaveCandidates(answer);
  beforeEach(() => {
    calls.length = 0;
    insertCounter = 0;
    existingRows = [];
    vi.mocked(triggerAutoAnalysis).mockClear();
  });

  it('inserts new sentences with origin card + study meta, and queues them for FSRS review', async () => {
    const res = await saveFollowupItems({ userId: 'u', originExpressionId: 'card-1', threadId: 't-1', question: '목적어?', answer, selected: [candidates[1]] });
    expect(res).toEqual([{ key: candidates[1].key, status: 'saved', expressionId: 'new-1' }]);
    const upsert = calls.find((c) => c.table === 'expressions' && c.method === 'upsert')!.args[0] as Record<string, any>;
    expect(upsert.source_type).toBe('ai_followup');
    expect(upsert.origin_expression_id).toBe('card-1');
    expect(upsert.meaning_ko).toBe('비밀을 털어놓았다.');
    expect(upsert.study_meta).toMatchObject({
      construction: 'confier qqch à qqn',
      core_expression: 'se confier à qqn',
      grammar_tags: ['verbe_pronominal', 'cod_coi'],
      usage_ko: '무엇을',
      thread_id: 't-1',
      origin_expression_id: 'card-1',
    });
    expect(upsert.study_meta.similar_expressions[0].expression).toBe('ouvrir son cœur à qqn');
    expect(calls.some((c) => c.table === 'review_states' && c.method === 'upsert')).toBe(true);
    expect(vi.mocked(triggerAutoAnalysis)).toHaveBeenCalledWith([{ expressionId: 'new-1', expressionFr: "J'ai confié mes secrets à mon amie.", needsMeaning: false }]);
  });

  it('does not create a duplicate when the sentence is already in the library', async () => {
    existingRows = [{ id: 'old', expression_fr_normalized: candidates[0].key, study_meta: { source: 'review_followup' } }];
    const res = await saveFollowupItems({ userId: 'u', originExpressionId: 'card-1', threadId: 't', question: null, answer, selected: [candidates[0]] });
    expect(res[0]).toMatchObject({ status: 'duplicate', expressionId: 'old' });
    expect(calls.some((c) => c.table === 'expressions' && c.method === 'upsert')).toBe(false);
  });

  it('links an existing plain expression as a new usage instead of duplicating it', async () => {
    existingRows = [{ id: 'old', expression_fr_normalized: candidates[2].key, study_meta: null }];
    const res = await saveFollowupItems({ userId: 'u', originExpressionId: 'card-1', threadId: 't', question: null, answer, selected: [candidates[2]] });
    expect(res[0]).toMatchObject({ status: 'linked', expressionId: 'old' });
    const update = calls.find((c) => c.table === 'expressions' && c.method === 'update')!.args[0] as Record<string, any>;
    expect(update.origin_expression_id).toBe('card-1');
    expect(update.study_meta.construction).toBe('모든 대명동사에 COD가 없는 것은 아니다');
    expect(calls.some((c) => c.table === 'expressions' && c.method === 'upsert')).toBe(false);
  });
});

// ---- review protection: asking a question can never grade/complete a card ----
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('follow-up never touches grading', () => {
  it('no follow-up client module imports the FSRS / grade path', () => {
    const dir = join(process.cwd(), 'src/features/review/followup');
    for (const f of readdirSync(dir).filter((n) => /\.tsx?$/.test(n) && !n.includes('.test.'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/confirmReviewGrade|scheduleReview|confirm_review_grade|review_attempts|onComplete/);
    }
  });
  it('the Edge Function followup handler never writes review state or grammar stats', () => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions/writing-practice/index.ts'), 'utf8');
    const start = src.indexOf('async function handleFollowup');
    const body = src.slice(start, src.indexOf('/** Kill switch', start));
    expect(start).toBeGreaterThan(0);
    expect(body).not.toMatch(/review_states|review_attempts|confirm_review_grade|record_grammar_attempt/);
  });
});
