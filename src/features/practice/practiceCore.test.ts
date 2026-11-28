import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildCatalog,
  buildConversationPrompt,
  buildSessionItems,
  computeTargetStats,
  constructionKeyOf,
  MAIN_CONSTRUCTION,
  masteryFrom,
  priorityScore,
  resumeIndex,
  selectBySource,
  shouldApplyFsrs,
  targetKey,
  wordsPerMinute,
  responseStartLabel,
  wrongTargetIndices,
  type AttemptRow,
  type CatalogExpression,
  type SessionItem,
} from './practiceCore';
import {
  GENERATE_V2_SCHEMA,
  VALIDATE_SCHEMA,
  CORRECTION_EXTRA_PROPERTIES,
  buildGenerateV2Prompt,
  correctionExtraPrompt,
  validationPassed,
} from '../../../supabase/functions/_shared/practiceExercise';
import { filterTargets } from './TargetPicker';

const now = new Date('2026-11-28T12:00:00Z');
let n = 0;
const ids = () => `id-${++n}`;

const exprs: CatalogExpression[] = [
  {
    id: 'confier',
    expression_fr: "J'ai confié mes secrets à mon amie.",
    meaning_ko: '비밀을 털어놓았다',
    is_favorite: true,
    created_at: '2026-11-01T00:00:00Z',
    lemma: 'confier',
    grammar_points: [{ pattern: 'confier + COD + COI' }, { pattern: "se confier à quelqu'un" }, { pattern: "se confier à quelqu'un sur un sujet" }],
    core_pattern: null,
  },
  {
    id: 'lutter',
    expression_fr: 'Je lutte contre le stress au quotidien.',
    meaning_ko: '스트레스와 싸운다',
    is_favorite: false,
    created_at: '2026-11-20T00:00:00Z',
    lemma: 'lutter',
    grammar_points: [{ pattern: 'lutter contre + groupe nominal' }],
    core_pattern: null,
  },
  { id: 'bare', expression_fr: 'Ça marche.', meaning_ko: null, is_favorite: false, created_at: '2026-11-25T00:00:00Z', lemma: null, grammar_points: null, core_pattern: null },
];
const catalog = buildCatalog(exprs);

function attempt(p: Partial<AttemptRow>): AttemptRow {
  return {
    expression_id: 'lutter',
    construction_key: null,
    attempt_type: 'writing',
    self_rating: 'good',
    hint_used: false,
    exercise_id: null,
    created_at: '2026-11-27T00:00:00Z',
    practice_meta: null,
    ...p,
  };
}

describe('catalog: same verb, different constructions are separate targets', () => {
  it('one target per construction, one main target for unanalyzed expressions', () => {
    const confier = catalog.filter((t) => t.expressionId === 'confier');
    expect(confier.map((t) => t.pattern)).toEqual(['confier + COD + COI', "se confier à quelqu'un", "se confier à quelqu'un sur un sujet"]);
    expect(new Set(confier.map((t) => t.key)).size).toBe(3);
    expect(catalog.find((t) => t.expressionId === 'bare')?.constructionKey).toBe(MAIN_CONSTRUCTION);
  });
  it('construction keys are normalized (case/accents/spaces)', () => {
    expect(constructionKeyOf('  Lutter  contre + GN ')).toBe(constructionKeyOf('lutter contre + gn'));
    expect(constructionKeyOf(null)).toBe(MAIN_CONSTRUCTION);
  });
});

describe('buildSessionItems', () => {
  it('a single selected target with 5 questions -> 5 items, all on that target, 5 different situations', () => {
    const items = buildSessionItems({ targetCount: 1, perTarget: 5, mode: 'writing', order: 'by_target', idFactory: ids });
    expect(items).toHaveLength(5);
    expect(new Set(items.map((i) => i.targetIdx))).toEqual(new Set([0]));
    expect(new Set(items.map((i) => i.variation)).size).toBe(5);
  });
  it('only ever uses the selected targets and applies the per-target count (3/5/10)', () => {
    for (const per of [3, 5, 10]) {
      const items = buildSessionItems({ targetCount: 4, perTarget: per, mode: 'speaking', order: 'shuffle', idFactory: ids });
      expect(items).toHaveLength(4 * per);
      expect(items.every((i) => i.targetIdx >= 0 && i.targetIdx < 4)).toBe(true);
      for (let t = 0; t < 4; t++) expect(items.filter((i) => i.targetIdx === t)).toHaveLength(per);
      expect(items.every((i) => i.mode === 'speaking')).toBe(true);
    }
  });
  it('custom count is clamped to 1..30', () => {
    expect(buildSessionItems({ targetCount: 1, perTarget: 0, mode: 'writing', order: 'by_target', idFactory: ids })).toHaveLength(1);
    expect(buildSessionItems({ targetCount: 1, perTarget: 99, mode: 'writing', order: 'by_target', idFactory: ids })).toHaveLength(30);
  });
  it('by_target keeps each target together; shuffle avoids the same target twice in a row where possible', () => {
    const by = buildSessionItems({ targetCount: 3, perTarget: 3, mode: 'writing', order: 'by_target', idFactory: ids });
    expect(by.map((i) => i.targetIdx)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const sh = buildSessionItems({ targetCount: 3, perTarget: 3, mode: 'writing', order: 'shuffle', rand, idFactory: ids });
    let repeats = 0;
    for (let i = 1; i < sh.length; i++) if (sh[i].targetIdx === sh[i - 1].targetIdx) repeats++;
    expect(repeats).toBeLessThanOrEqual(1);
  });
  it('작문 and 말하기 modes; focus = 작문 first, then 말하기, per target (also when shuffled)', () => {
    expect(buildSessionItems({ targetCount: 1, perTarget: 3, mode: 'writing', order: 'by_target', idFactory: ids }).every((i) => i.mode === 'writing')).toBe(true);
    for (const order of ['by_target', 'shuffle'] as const) {
      const items = buildSessionItems({ targetCount: 2, perTarget: 5, mode: 'focus', order, idFactory: ids });
      for (const t of [0, 1]) expect(items.filter((i) => i.targetIdx === t).map((i) => i.mode)).toEqual(['writing', 'writing', 'writing', 'speaking', 'speaking']);
    }
  });
});

describe('resume / wrong-only', () => {
  const res = (rating: 'good' | 'again') => ({ attemptId: 'x', rating, correct: rating === 'good', answer: '', responseStartMs: 1, hintUsed: false, fsrsApplied: true });
  const items: SessionItem[] = [
    { id: 'a', targetIdx: 0, mode: 'writing', variation: '', status: 'done', result: res('good') },
    { id: 'b', targetIdx: 1, mode: 'writing', variation: '', status: 'done', result: res('again') },
    { id: 'c', targetIdx: 1, mode: 'speaking', variation: '', status: 'pending', exerciseId: 'ex-9' },
  ];
  it('resumes at the first unfinished item, keeping its already generated exercise', () => {
    expect(resumeIndex(items)).toBe(2);
    expect(items[resumeIndex(items)].exerciseId).toBe('ex-9');
    expect(resumeIndex(items.map((i) => ({ ...i, status: 'done' as const })))).toBe(3);
  });
  it('wrong targets come from Again/Hard results', () => {
    expect(wrongTargetIndices(items)).toEqual([1]);
  });
});

describe('shouldApplyFsrs (repeats in a session cannot inflate the schedule)', () => {
  const base = { expressionId: 'lutter', appliedThisSession: new Set<string>(), lastReviewedAt: '2026-11-20T00:00:00Z', now };
  it('first graded item of an expression applies', () => {
    expect(shouldApplyFsrs({ ...base, rating: 'good' })).toBe(true);
  });
  it('later items of the same expression in the session are logged only', () => {
    expect(shouldApplyFsrs({ ...base, appliedThisSession: new Set(['lutter']), rating: 'easy' })).toBe(false);
    expect(shouldApplyFsrs({ ...base, appliedThisSession: new Set(['lutter']), rating: 'again' })).toBe(false);
  });
  it('a same-day repeat success is logged only, but a lapse still applies', () => {
    const recent = { ...base, lastReviewedAt: '2026-11-28T08:00:00Z' };
    expect(shouldApplyFsrs({ ...recent, rating: 'good' })).toBe(false);
    expect(shouldApplyFsrs({ ...recent, rating: 'again' })).toBe(true);
  });
});

describe('stats, mastery, priority, sources', () => {
  const ck = constructionKeyOf('lutter contre + groupe nominal');
  const stats = computeTargetStats(
    catalog,
    [
      attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'good', created_at: '2026-11-25T00:00:00Z', exercise_id: 'x1', practice_meta: { response_start_ms: 4000 } }),
      attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'easy', created_at: '2026-11-26T00:00:00Z', exercise_id: 'x2' }),
      attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'easy', created_at: '2026-11-26T01:00:00Z', exercise_id: 'x3' }),
      attempt({ construction_key: ck, attempt_type: 'speaking', self_rating: 'again', hint_used: true, created_at: '2026-11-27T00:00:00Z', exercise_id: 'x4', practice_meta: { response_start_ms: 16000 } }),
      attempt({ expression_id: 'confier', construction_key: constructionKeyOf("se confier à quelqu'un"), self_rating: 'good' }),
      attempt({ expression_id: 'confier', construction_key: null, self_rating: 'hard', created_at: '2026-10-01T00:00:00Z' }),
    ],
    [{ expression_id: 'lutter', due_at: '2026-11-27T00:00:00Z', last_reviewed_at: '2026-11-26T00:00:00Z' }]
  );
  const lut = stats.get(targetKey('lutter', ck))!;

  it('keeps writing and speaking separately, with response time, hints, situations, next due', () => {
    expect(lut.writing).toMatchObject({ attempts: 3, correct: 3 });
    expect(lut.speaking).toMatchObject({ attempts: 1, correct: 0 });
    expect(lut.avgResponseStartMs).toBe(10000);
    expect(lut.hintCount).toBe(1);
    expect(lut.situationCount).toBe(4);
    expect(lut.nextDueAt).toBe('2026-11-27T00:00:00Z');
  });
  it('different constructions of one verb have their own stats; legacy attempts go to the first construction only', () => {
    const cod = stats.get(targetKey('confier', constructionKeyOf('confier + COD + COI')))!;
    const se = stats.get(targetKey('confier', constructionKeyOf("se confier à quelqu'un")))!;
    const sur = stats.get(targetKey('confier', constructionKeyOf("se confier à quelqu'un sur un sujet")))!;
    expect([cod.writing.attempts, se.writing.attempts, sur.writing.attempts]).toEqual([1, 1, 0]);
  });
  it('mastery needs repeated success (capped below 3 attempts) and hints cost', () => {
    expect(masteryFrom([attempt({ self_rating: 'easy' })])).toBe(70);
    expect(masteryFrom([attempt({ self_rating: 'easy' }), attempt({ self_rating: 'easy' }), attempt({ self_rating: 'easy' })])).toBe(100);
    expect(masteryFrom([attempt({ self_rating: 'good', hint_used: true }), attempt({ self_rating: 'good' }), attempt({ self_rating: 'good' })])).toBe(73);
    expect(masteryFrom([])).toBeNull();
  });
  it('recently wrong + slow + hints + writing-ok-speaking-weak + due ranks first', () => {
    const bare = stats.get(targetKey('bare', MAIN_CONSTRUCTION))!;
    expect(priorityScore(lut, now)).toBeGreaterThan(priorityScore(bare, now));
    expect(selectBySource('low_mastery', catalog, stats, now, 1)).toEqual([targetKey('lutter', ck)]);
  });
  it('sources: manual selects nothing, others pre-select by their rule', () => {
    expect(selectBySource('manual', catalog, stats, now, 10)).toEqual([]);
    expect(selectBySource('recent_wrong', catalog, stats, now, 10)).toEqual([targetKey('lutter', ck)]);
    expect(selectBySource('due', catalog, stats, now, 10)).toEqual([targetKey('lutter', ck)]);
    expect(selectBySource('favorite', catalog, stats, now, 10)).toHaveLength(3);
    expect(selectBySource('recent_added', catalog, stats, now, 1)).toEqual([targetKey('bare', MAIN_CONSTRUCTION)]);
    expect(selectBySource('random', catalog, stats, now, 2)).toHaveLength(2);
  });
  it('picker filters: French / Korean / verb / construction / mastery', () => {
    const f = { q: '', verb: '', construction: '', mastery: 'all' as const };
    expect(filterTargets(catalog, stats, { ...f, q: 'stress' }).map((t) => t.expressionId)).toEqual(['lutter']);
    expect(filterTargets(catalog, stats, { ...f, q: '털어놓' }).every((t) => t.expressionId === 'confier')).toBe(true);
    expect(filterTargets(catalog, stats, { ...f, verb: 'confier' })).toHaveLength(3);
    expect(filterTargets(catalog, stats, { ...f, construction: 'lutter_contre_groupe_nominal' })).toHaveLength(1);
    expect(filterTargets(catalog, stats, { ...f, mastery: 'new' }).some((t) => t.expressionId === 'bare')).toBe(true);
  });
});

describe('measured data only (never guessed)', () => {
  it('fluency needs a real recording duration', () => {
    expect(wordsPerMinute('Je fais du sport pour lutter contre le stress', null)).toBeNull();
    expect(wordsPerMinute('Je fais du sport pour lutter contre le stress', 6000)).toBe(90);
  });
  it('response start: measured vs target, no auto-fail', () => {
    expect(responseStartLabel(null, 10)).toBeNull();
    expect(responseStartLabel(4200, 10)).toContain('✓');
    expect(responseStartLabel(14000, 10)).toContain('초과');
  });
});

describe('ChatGPT conversation prompt', () => {
  const base = {
    targets: [{ expressionFr: 'Je lutte contre le stress.', pattern: 'lutter contre + GN' }],
    level: 'B1' as const,
    perTarget: 3,
    topic: '스트레스',
    showTargets: false,
    correction: 'end' as const,
  };
  it('contains the required conversation rules and the paste-save output format', () => {
    const p = buildConversationPrompt(base);
    for (const s of ['한 번에 하나의 질문만', '답변을 기다려', '미리 말해 주지 마', '꼬리 질문', '약 3번', '흐름을 끊지 마', '대화가 끝나면', '교정된 프랑스어 문장 — 한국어 뜻', 'lutter contre + GN', 'B1', '스트레스']) {
      expect(p).toContain(s);
    }
    expect(p).toContain('나에게는 보여주지 마');
  });
  it('immediate correction / show targets variants', () => {
    const p = buildConversationPrompt({ ...base, correction: 'immediate', showTargets: true });
    expect(p).toContain('그 자리에서 짧게');
    expect(p).not.toContain('나에게는 보여주지 마');
  });
});

describe('exercise generation v2 + correction criteria (shared with the Edge Function)', () => {
  function checkStrict(schema: Record<string, unknown>, path: string) {
    if (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))) {
      const props = Object.keys((schema.properties ?? {}) as object);
      expect(schema.additionalProperties, path).toBe(false);
      expect([...(schema.required as string[])].sort(), path).toEqual([...props].sort());
      for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) checkStrict(v, `${path}.${k}`);
    }
    if (schema.items) checkStrict(schema.items as Record<string, unknown>, `${path}[]`);
  }
  it('schemas are OpenAI-strict', () => {
    checkStrict(GENERATE_V2_SCHEMA as Record<string, unknown>, 'gen');
    checkStrict(VALIDATE_SCHEMA as Record<string, unknown>, 'val');
    for (const [k, v] of Object.entries(CORRECTION_EXTRA_PROPERTIES)) checkStrict(v as Record<string, unknown>, k);
  });
  it('prompt analyzes the target first and carries the lutter-contre good/bad example, variation and avoid list', () => {
    const p = buildGenerateV2Prompt({
      expressionFr: 'Je lutte contre le stress au quotidien.',
      mode: 'speaking',
      targetPattern: 'lutter contre + groupe nominal',
      variation: '직장',
      avoidPrompts: ['이전 문제'],
      retryFeedback: 'target_needed=false',
    });
    expect(p).toMatch(/STEP 1 -- target_analysis/);
    expect(p).toContain('나는 매일 스트레스를 받는다');
    expect(p).toContain('Je fais du sport tous les jours pour lutter contre le stress.');
    expect(p).toContain('VARIATION for this exercise: 직장');
    expect(p).toContain('이전 문제');
    expect(p).toContain('OUT LOUD');
    expect(p).toContain('target_needed=false');
  });
  it('validation passes only when every check passes', () => {
    const ok = { model_answer_uses_target: true, meaning_matches_prompt: true, target_needed: true, natural_b1_b2: true, issue_ko: null };
    expect(validationPassed(ok)).toBe(true);
    expect(validationPassed({ ...ok, target_needed: false })).toBe(false);
    expect(validationPassed(null)).toBe(false);
  });
  it('speech corrections separate STT errors from grammar; written ones have none; no pronunciation judgement', () => {
    expect(correctionExtraPrompt({ isSpeech: true, modelAnswerFr: null })).toMatch(/stt_suspected_errors and are NOT counted as grammar errors/);
    expect(correctionExtraPrompt({ isSpeech: true, modelAnswerFr: null })).toContain('Never judge pronunciation');
    expect(correctionExtraPrompt({ isSpeech: false, modelAnswerFr: 'X' })).toContain('stt_suspected_errors must be an empty array');
    expect(correctionExtraPrompt({ isSpeech: false, modelAnswerFr: 'X' })).toContain('never grade by matching it');
  });
  it('the Edge Function correction schema includes the criteria fields and v2 routing', () => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions/writing-practice/index.ts'), 'utf8');
    expect(src).toContain('...CORRECTION_EXTRA_PROPERTIES');
    expect(src).toContain('...Object.keys(CORRECTION_EXTRA_PROPERTIES)');
    expect(src).toContain('if (body.v2 === true)');
  });
  it('migration keeps confirm_review_grade backward compatible (new params all defaulted)', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0021_practice_sessions.sql'), 'utf8');
    for (const p of ['p_apply_fsrs boolean default true', 'p_session_id uuid default null', 'p_construction_key text default null', 'p_practice_meta jsonb default null']) {
      expect(sql).toContain(p);
    }
  });
});

describe('expressionPrioritySignals (rolled up for the 오늘의 학습 queue)', () => {
  it('takes the most urgent construction per expression and unions reasons + speaking gap', async () => {
    const { expressionPrioritySignals } = await import('./practiceCore');
    const ck = constructionKeyOf('lutter contre + groupe nominal');
    const stats = computeTargetStats(
      catalog,
      [
        attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'easy', created_at: '2026-11-20T00:00:00Z' }),
        attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'easy', created_at: '2026-11-21T00:00:00Z' }),
        attempt({ construction_key: ck, attempt_type: 'writing', self_rating: 'easy', created_at: '2026-11-22T00:00:00Z' }),
        attempt({ expression_id: 'confier', construction_key: constructionKeyOf('confier + COD + COI'), self_rating: 'again', hint_used: true, practice_meta: { response_start_ms: 15000 } }),
      ],
      [{ expression_id: 'confier', due_at: '2026-11-27T00:00:00Z', last_reviewed_at: null }]
    );
    const sig = expressionPrioritySignals(catalog, stats, now);
    expect(sig.get('lutter')).toMatchObject({ speakingGap: true, reasons: ['speaking_gap'] });
    expect(new Set(sig.get('confier')!.reasons)).toEqual(new Set(['recent_wrong', 'slow', 'hint', 'due']));
    expect(sig.get('confier')!.score).toBeGreaterThan(sig.get('lutter')!.score);
  });
});

import { buildHintStages, openedHintStages, sentenceStartOf } from './practiceCore';

describe('단계별 힌트', () => {
  const base = {
    expressionFr: 'lutter contre le stress',
    meaningKo: '스트레스와 싸우다',
    pattern: 'lutter contre + GN',
    patternGlossKo: '~에 맞서 싸우다',
    componentsKo: 'lutter(동사) + contre(전치사) + 명사구',
    modelAnswerFr: 'Je fais du sport tous les jours pour lutter contre le stress.',
    promptKo: '나는 스트레스를 이겨내려고 매일 운동한다.',
  };

  it('stage 1 = the expression with its meaning + content words of the model answer', () => {
    const h = buildHintStages(base);
    expect(h.vocab[0]).toEqual({ fr: 'lutter contre le stress', ko: '스트레스와 싸우다' });
    const words = h.vocab.map((v) => v.fr);
    expect(words).toContain('sport');
    expect(words).toContain('jours');
    expect(words).not.toContain('pour'); // stopword
    expect(words.filter((w) => w === 'stress')).toHaveLength(0); // already in the expression
    expect(h.vocab.length).toBeLessThanOrEqual(4);
  });

  it('stage 2 = structure + sentence start; stage 3 = full example with Korean', () => {
    const h = buildHintStages(base);
    expect(h.structure).toEqual({ pattern: 'lutter contre + GN', glossKo: '~에 맞서 싸우다', componentsKo: base.componentsKo });
    expect(h.sentenceStart).toBe('Je fais du sport …');
    expect(h.example).toEqual({ fr: base.modelAnswerFr, ko: base.promptKo });
  });

  it('older exercises without a model answer still get stage 1-2', () => {
    const h = buildHintStages({ ...base, modelAnswerFr: null, componentsKo: null });
    expect(h.vocab).toHaveLength(1);
    expect(h.sentenceStart).toBeNull();
    expect(h.example).toBeNull();
    expect(h.structure.pattern).toBe('lutter contre + GN');
  });

  it('sentenceStartOf / openedHintStages', () => {
    expect(sentenceStartOf('Oui, merci')).toBeNull();
    expect(sentenceStartOf('Je voudrais que tu viennes, demain.')).toBe('Je voudrais …');
    expect(openedHintStages(0)).toEqual([]);
    expect(openedHintStages(2)).toEqual([1, 2]);
    expect(openedHintStages(9)).toEqual([1, 2, 3]);
  });
});
