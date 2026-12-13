import { describe, expect, it, vi } from 'vitest';
import {
  EXAMPLE_REVIEW_MAX_REGENERATIONS,
  REVIEW_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
  acceptance,
  buildReviewUserMessage,
  fallbackReason,
  normalizeVerdicts,
  reviewStatus,
  runValidatedExamples,
  spanRange,
  summarizeRejections,
  toStoredReview,
  type GeneratedExample,
  type ReviewVerdict,
} from '../../../../supabase/functions/_shared/exampleReview';
import { EXAMPLES_SCHEMA, buildExamplesPrompt } from '../../../../supabase/functions/_shared/roleplay';
import { OutputTruncatedError, chatBody, costUsd, limitParams } from '../../../../supabase/functions/_shared/openaiChat';
import {
  USAGE_PROFILE_SCHEMA,
  buildUsageProfilePrompt,
  buildVerifiedUsageProfile,
  normalizeUsageProfile,
  profileBrief,
  usageCacheKey,
} from '../../../../supabase/functions/_shared/usageProfile';
import { checkAgainstSchema } from '@/lib/jsonSchemaCheck';

const okChecks = { grammar: 'ok', usage: 'ok', naturalness: 5, collocation: 'ok', normative: 'standard', ko_match: 'ok' } as const;
const verdict = (over: Partial<ReviewVerdict> = {}, checks: Partial<ReviewVerdict['checks']> = {}): ReviewVerdict => ({
  index: 1,
  reviewed: true,
  sense_id: 'S1',
  ko_independent: '독립 번역',
  checks: { ...okChecks, ...checks },
  pattern_hits: [],
  uncertain: false,
  duplicate_of: 0,
  cefr_estimate: 'B1',
  reason_ko: '',
  ko_fixed: '',
  corrected_fr: '',
  corrected_ko: '',
  ...over,
});
/** expression_span = first word, so the code-level "expression present" check passes */
const gen = (text_fr: string, structure_fr = 'Indicatif présent'): GeneratedExample => ({ text_fr, text_ko: '번역', structure_fr, cefr_level: 'B1', is_quebec: false, topic: 'travail', expression_span: text_fr.split(' ')[0] });
const rawItem = (index: number, over: Record<string, unknown> = {}) => ({
  index,
  ko_independent: '번역',
  sense_id: 'S1',
  grammar: 'ok',
  usage: 'ok',
  pattern_hits: [],
  naturalness: 5,
  collocation: 'ok',
  normative: 'standard',
  uncertain: false,
  duplicate_of: 0,
  cefr_estimate: 'B1',
  ko_match: 'ok',
  ko_fixed: '',
  reason_ko: '',
  corrected_fr: '',
  corrected_ko: '',
  ...over,
});

describe('review-v2 status (decided in code from categorical checks)', () => {
  it('grammar / usage / naturalness / uncertain / normative / duplicate', () => {
    expect(reviewStatus(verdict())).toBe('pass');
    expect(reviewStatus(verdict({}, { grammar: 'error' }))).toBe('grammar_error');
    expect(reviewStatus(verdict({}, { usage: 'wrong_sense' }))).toBe('meaning_error');
    expect(reviewStatus(verdict({}, { usage: 'wrong_construction' }))).toBe('meaning_error');
    expect(reviewStatus(verdict({}, { naturalness: 3 }))).toBe('unnatural');
    expect(reviewStatus(verdict({}, { naturalness: 4 }))).toBe('pass');
    expect(reviewStatus(verdict({}, { collocation: 'odd' }))).toBe('unnatural');
    expect(reviewStatus(verdict({ uncertain: true }))).toBe('uncertain');
    expect(reviewStatus(verdict({}, { normative: 'nonstandard' }))).toBe('revise');
    expect(reviewStatus(verdict({ duplicate_of: 2 }))).toBe('revise');
    expect(reviewStatus(verdict({ reviewed: false }))).toBe('uncertain');
  });

  it('error-pattern hits follow the kind given by the usage profile (no per-expression code)', () => {
    const kinds = { P1: 'grammar', P2: 'meaning', P3: 'normative', P4: 'collocation' } as const;
    expect(reviewStatus(verdict({ pattern_hits: ['P1'] }), kinds)).toBe('grammar_error');
    expect(reviewStatus(verdict({ pattern_hits: ['P2'] }), kinds)).toBe('meaning_error');
    expect(reviewStatus(verdict({ pattern_hits: ['P3'] }), kinds)).toBe('revise'); // disputed usage: not a grammar error, not shown
    expect(reviewStatus(verdict({ pattern_hits: ['P4'] }), kinds)).toBe('unnatural');
    expect(reviewStatus(verdict({ pattern_hits: ['P9'] }), kinds)).toBe('grammar_error'); // unknown id: safe side
  });

  it('a correct French sentence with a wrong Korean is kept with the fixed Korean, never discarded', () => {
    expect(acceptance(verdict())).toEqual({ accepted: true, status: 'pass', fixedKo: null });
    expect(acceptance(verdict({ ko_fixed: '고친 번역' }, { ko_match: 'wrong' }))).toEqual({ accepted: true, status: 'pass', fixedKo: '고친 번역' });
    // no explicit fix: the reviewer's own translation of the French is used
    expect(acceptance(verdict({ ko_independent: '독립 번역' }, { ko_match: 'minor' })).fixedKo).toBe('독립 번역');
    // the French itself is wrong: rejected whatever the Korean
    expect(acceptance(verdict({ ko_fixed: '고친 번역' }, { ko_match: 'wrong', grammar: 'error' })).accepted).toBe(false);
  });

  it('a rejection always has a reason, even when the model left it blank', () => {
    expect(fallbackReason(verdict({}, { naturalness: 3 }), 'unnatural')).toContain('자연스러움 3/5');
    expect(fallbackReason(verdict({ pattern_hits: ['P2'] }), 'meaning_error')).toContain('P2');
    expect(fallbackReason(verdict({ reason_ko: '직접 쓴 이유' }), 'revise')).toBe('직접 쓴 이유');
    expect(toStoredReview(verdict(), 'm').reason_ko).toBe('');
  });

  it('a sentence the reviewer skipped is never accepted', () => {
    const v = normalizeVerdicts({ items: [rawItem(2)] }, 2);
    expect(v[0].reviewed).toBe(false);
    expect(acceptance(v[0]).accepted).toBe(false);
    expect(acceptance(v[1]).accepted).toBe(true);
  });
});

describe('Generate -> Validate -> Regenerate -> Final validate', () => {
  it('drops rejected sentences, regenerates only the missing ones and feeds back the reasons', async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([gen('Cette promotion s’accompagne de nouvelles responsabilités.'), gen('Nous nous accompagnons de nos collations au travail.')])
      .mockResolvedValueOnce([gen('Le déménagement s’est accompagné de quelques imprévus.')]);
    const review = vi
      .fn()
      .mockResolvedValueOnce({ items: [rawItem(1), rawItem(2, { usage: 'wrong_sense', reason_ko: 'apporter의 뜻으로 잘못 씀' })] })
      .mockResolvedValueOnce({ items: [rawItem(1)] });
    const out = await runValidatedExamples({ target: 2, expression: "s'accompagner de", model: 'm', generate, review });
    expect(out.examples.map((e) => e.text_fr)).toEqual(['Cette promotion s’accompagne de nouvelles responsabilités.', 'Le déménagement s’est accompagné de quelques imprévus.']);
    expect(out.examples.every((e) => e.review.status === 'pass')).toBe(true);
    expect(out.rejected).toEqual([{ text_fr: 'Nous nous accompagnons de nos collations au travail.', text_ko: '번역', round: 0, status: 'meaning_error', reason_ko: 'apporter의 뜻으로 잘못 씀' }]);
    expect(out.regenerations).toBe(1);
    expect(generate.mock.calls[0][0]).toBe(4); // target + 2
    expect(generate.mock.calls[1][0]).toBe(2); // need + 1
    expect(generate.mock.calls[1][2][0].reason_ko).toBe('apporter의 뜻으로 잘못 씀');
    expect(review.mock.calls[1][0]).toHaveLength(1); // kept ones are not re-reviewed
  });

  it('typical request = 1 generate + 1 review; extra passes keep the most natural', async () => {
    const cands = ['un', 'deux', 'trois', 'quatre'].map((w, i) => gen(`Phrase ${w} assez longue et différente numéro ${i}.`));
    const generate = vi.fn(async () => cands);
    const review = vi.fn(async () => ({ items: cands.map((_, i) => rawItem(i + 1, { naturalness: [4, 5, 5, 4][i] })) }));
    const out = await runValidatedExamples({ target: 2, expression: 'x', model: 'm', generate, review });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledTimes(1);
    expect(out.examples.map((e) => e.text_fr)).toEqual([cands[1].text_fr, cands[2].text_fr]);
  });

  it('a translation-only problem costs no regeneration', async () => {
    const generate = vi.fn(async () => [gen('Tu vas nous manquer.')]);
    const review = vi.fn(async () => ({ items: [rawItem(1, { ko_match: 'wrong', ko_fixed: '네가 보고 싶을 거야.', reason_ko: '주어가 뒤바뀜' })] }));
    const out = await runValidatedExamples({ target: 1, expression: 'manquer à', model: 'm', generate, review, overGenerate: 0 });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(out.examples[0]).toMatchObject({ text_fr: 'Tu vas nous manquer.', text_ko: '네가 보고 싶을 거야.' });
    expect(out.examples[0].review.ko_fixed).toBe(true);
  });

  it('stops after 3 regenerations and reports the shortfall', async () => {
    let n = 0;
    const generate = vi.fn(async () => [gen(`Phrase différente numéro ${['un', 'deux', 'trois', 'quatre', 'cinq'][n++]} pour le test ici.`)]);
    const review = vi.fn(async () => ({ items: [rawItem(1, { naturalness: 3, reason_ko: '부자연스러움' })] }));
    const out = await runValidatedExamples({ target: 5, expression: 'x', model: 'm', generate, review });
    expect(generate).toHaveBeenCalledTimes(1 + EXAMPLE_REVIEW_MAX_REGENERATIONS);
    expect(out.shortfall).toBe(5);
    expect(summarizeRejections(out.rejected)).toBe('부자연스러운 표현 4');
  });

  it('stops early when out of time budget', async () => {
    const generate = vi.fn(async () => [gen('Une phrase de test assez longue ici.')]);
    const review = vi.fn(async () => ({ items: [rawItem(1, { grammar: 'error' })] }));
    const out = await runValidatedExamples({ target: 3, expression: 'x', model: 'm', generate, review, canContinue: () => false });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(out.shortfall).toBe(3);
  });

  it('a failed review call shows nothing unreviewed; a failed first generation is an error', async () => {
    const out = await runValidatedExamples({
      target: 1,
      expression: 'x',
      model: 'm',
      maxRegenerations: 0,
      generate: async () => [gen('Une phrase de test assez longue ici.')],
      review: async () => {
        throw new Error('openai_http_500');
      },
    });
    expect(out.examples).toEqual([]);
    expect(out.rejected[0].status).toBe('uncertain');
    await expect(runValidatedExamples({ target: 1, expression: 'x', model: 'm', generate: async () => Promise.reject(new Error('boom')), review: async () => ({}) })).rejects.toThrow('boom');
  });

  it('output limit hit: one retry asking only what is needed (no over-generation)', async () => {
    const generate = vi
      .fn()
      .mockRejectedValueOnce(new OutputTruncatedError('length'))
      .mockResolvedValueOnce([gen('Une première phrase de test ici.'), gen('Une seconde phrase tout à fait autre.')]);
    const review = vi.fn(async () => ({ items: [rawItem(1), rawItem(2)] }));
    const out = await runValidatedExamples({ target: 2, expression: 'x', model: 'm', generate, review });
    expect(generate.mock.calls.map((c) => c[0])).toEqual([4, 2]);
    expect(out.truncationRetries).toBe(1);
    expect(out.examples).toHaveLength(2);
  });

  it('only exact repeats, word swaps and sentences without the expression are filtered -- a shared frame is fine', async () => {
    const review = vi.fn(async (c: { text_fr: string }[]) => ({ items: c.map((_, i) => rawItem(i + 1)) }));
    const out = await runValidatedExamples({
      target: 3,
      expression: 'avoir du mal à',
      model: 'm',
      avoidTexts: ["J'ai du mal à dormir la nuit."],
      maxRegenerations: 0,
      generate: async () => [
        gen("J'ai du mal à dormir la nuit.", 'présent'), // exact repeat of a stored one
        gen('Tu as du mal à dormir la nuit.', 'présent'), // subject swap only
        { ...gen('Elle a eu du mal à trouver un logement à Montréal.', 'passé composé'), expression_span: 'a eu du mal à' },
        { ...gen('Mon fils a du mal à se concentrer après le souper.', 'passé composé'), expression_span: 'a du mal à' }, // same frame label: kept
        { ...gen('Il faut que tu manges mieux le matin.', 'subjonctif'), expression_span: 'avoir du mal à' }, // expression absent
      ],
      review,
    });
    expect(review.mock.calls[0][0].map((c: { text_fr: string }) => c.text_fr)).toEqual(['Elle a eu du mal à trouver un logement à Montréal.', 'Mon fils a du mal à se concentrer après le souper.']);
    expect(out.rejected.filter((r) => r.status === 'filtered').map((r) => r.reason_ko)).toEqual(['이미 있는 문장과 같거나 단어만 바꾼 문장', '이미 있는 문장과 같거나 단어만 바꾼 문장', '핵심 표현이 문장에서 확인되지 않음']);
  });
});

describe('usage profile: expression-only, cross-checked, honest provenance', () => {
  const rawProfile = {
    base_form: 'manquer à',
    part_of_speech: 'locution verbale',
    senses: [
      { sense_id: 'S1', definition_ko: '(대상이) 그리워지다', construction: 'qqch/qqn manque à qqn', required_preposition: 'à', subject_constraint: 'ce qui est absent', complement_constraint: 'la personne qui ressent le manque', collocations: [], natural_contexts: ['famille', 'travail'], avoid_contexts: [], register: 'courant', variety: 'both', model_sentence_fr: 'Tu me manques.' },
      { sense_id: 'S1', definition_ko: '(의무를) 저버리다', construction: 'manquer à son devoir', required_preposition: 'à', subject_constraint: 'personne', complement_constraint: 'devoir, parole', collocations: [], natural_contexts: [], avoid_contexts: [], register: 'soutenu', variety: 'both', model_sentence_fr: 'Il a manqué à sa parole.' },
    ],
    error_patterns: [{ pattern_id: 'P1', sense_id: 'S7', kind: 'meaning', wrong_example_fr: 'Je manque ma famille.', correct_example_fr: 'Ma famille me manque.', explanation_ko: '주어가 뒤바뀜', exceptions_ko: '' }],
    confusables: [{ expression_fr: 'manquer de', difference_ko: '부족하다', example_fr: 'On manque de temps.' }],
    translation_notes_ko: ['누가 그리워하는지 뒤바꾸지 말 것'],
  };

  it('the build prompt contains the expression only (no topic, level or learner data can leak in)', () => {
    const p = buildUsageProfilePrompt('manquer à');
    expect(p).toContain('"manquer à"');
    expect(p).toContain('not for one situation, topic or level');
    expect(buildUsageProfilePrompt.length).toBe(1);
    expect(usageCacheKey('  Manquer   à. ')).toBe('manquer à');
    expect(usageCacheKey('S’accompagner de')).toBe("s'accompagner de");
  });

  it('normalization: unique sense ids, patterns tied to a known sense or "*", unusable output = null', () => {
    const p = normalizeUsageProfile(rawProfile)!;
    expect(p.senses.map((s) => s.sense_id)).toEqual(['S1', 'S2']);
    expect(p.error_patterns[0].sense_id).toBe('*');
    expect(normalizeUsageProfile({ senses: [] })).toBeNull();
    expect(checkAgainstSchema(rawProfile, USAGE_PROFILE_SCHEMA, 'p').errors).toEqual([]);
  });

  it('cross-check by a second model -> ai_cross_checked; check failure -> ai_generated; never source_verified', async () => {
    const ok = await buildVerifiedUsageProfile({ expressionFr: 'manquer à', model: 'a', checkModel: 'b', build: async () => rawProfile, check: async () => ({ issues: [{ path: 'senses[0]', problem_ko: 'x' }], confidence: 'medium', profile: rawProfile }) });
    expect(ok!.provenance).toMatchObject({ verification_status: 'ai_cross_checked', model: 'a', check_model: 'b', check_confidence: 'medium', sources: [] });
    const failed = await buildVerifiedUsageProfile({ expressionFr: 'manquer à', model: 'a', checkModel: 'b', build: async () => rawProfile, check: async () => Promise.reject(new Error('x')) });
    expect(failed!.provenance.verification_status).toBe('ai_generated');
    expect(await buildVerifiedUsageProfile({ expressionFr: 'x', model: 'a', checkModel: 'b', build: async () => ({}), check: async () => ({}) })).toBeNull();
  });

  it('the brief given to generation and review carries senses, patterns with exceptions and translation notes', () => {
    const b = profileBrief(normalizeUsageProfile(rawProfile)!, { forReview: true });
    expect(b).toContain('[S1]');
    expect(b).toContain('sujet: ce qui est absent');
    expect(b).toContain('(P1, meaning');
    expect(b).toContain('TRANSLATION NOTES');
  });
});

describe('prompts, schemas, model parameters', () => {
  it('generation v4: profile as reference, meaning first, topic never forced, no forced transformations', () => {
    const p = buildExamplesPrompt({ expressionFr: "s'accompagner de", structure: null, sourceSentence: null, meaningKo: '수반되다', level: 'B2', topics: ['travail'], count: 5, avoid: [], withContrast: true, profileText: '[S1] ...', rejected: [{ text_fr: 'X.', reason_ko: '의미 오류' }] });
    expect(p).toContain('USAGE PROFILE (reference data; follow it exactly)');
    expect(p).toContain('(1) the exact meaning and construction');
    expect(p).toContain('Never bend the meaning, invent an odd situation');
    expect(p).toContain('never transform a sentence just to vary its grammar');
    expect(p).toContain("never change the expression's meaning or use for the level");
    expect(p).toContain('Never change the French to fit a translation');
    expect(p).toContain('"X." (의미 오류)');
    const req = (EXAMPLES_SCHEMA as { required: string[] }).required;
    expect(req).not.toContain('profile');
    const item = (EXAMPLES_SCHEMA as unknown as { properties: { examples: { items: { required: string[] } } } }).properties.examples.items.required;
    expect(item.indexOf('text_fr')).toBeLessThan(item.indexOf('text_ko')); // French written first
    expect(item).toContain('sense_id');
  });

  it('review v2: independent translation FIRST, error-pattern checklist, never claims a native or dictionary check', () => {
    expect(REVIEW_SYSTEM_PROMPT).toContain('You did NOT write these sentences');
    expect(REVIEW_SYSTEM_PROMPT).toContain('check the sentence against EVERY error pattern');
    expect(REVIEW_SYSTEM_PROMPT).toContain('Never claim that a dictionary or a native speaker confirmed');
    const req = (REVIEW_SCHEMA.properties.items.items as { required: string[] }).required;
    expect(req.indexOf('ko_independent')).toBeLessThan(req.indexOf('ko_match'));
    const msg = JSON.parse(buildReviewUserMessage({ profileText: 'P', candidates: [{ text_fr: 'A.', text_ko: 'ㄱ', expression: 'x' }], existing: ['B.'] }));
    expect(msg.usage_profile).toBe('P');
    expect(msg.existing[0]).toEqual({ index: 2, fr: 'B.' });
    expect(checkAgainstSchema({ items: [rawItem(1)] }, REVIEW_SCHEMA, 'r').errors).toEqual([]);
  });

  it('reasoning models get max_completion_tokens + effort; older ones max_tokens; unknown models are never under-priced', () => {
    expect(limitParams('gpt-4o-mini', 1000)).toEqual({ max_tokens: 1000 });
    expect(limitParams('gpt-6-luna', 1000)).toEqual({ max_completion_tokens: 3000, reasoning_effort: 'low' });
    expect(chatBody({ model: 'gpt-4.1', system: 's', user: 'u', schema: {}, name: 'n', maxTokens: 10 })).toMatchObject({ max_tokens: 10 });
    expect(costUsd('gpt-4o-mini', 1e6, 1e6)).toBeCloseTo(0.75);
    expect(costUsd('unknown-model', 1e6, 0)).toBeGreaterThanOrEqual(8);
  });

  it('spanRange finds the key expression for highlighting', () => {
    expect(spanRange("Cette promotion s'accompagne de responsabilités.", 's’accompagne de')).toEqual([16, 31]);
    expect(spanRange('abc', 'zzz')).toBeNull();
    expect(spanRange('abc', '')).toBeNull();
  });
});
