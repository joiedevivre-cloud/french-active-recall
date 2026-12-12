import { describe, expect, it, vi } from 'vitest';
import {
  EXAMPLE_REVIEW_MAX_REGENERATIONS,
  REVIEW_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
  acceptance,
  buildReviewUserMessage,
  normalizeVerdicts,
  reviewStatus,
  runValidatedExamples,
  spanRange,
  summarizeRejections,
  type GeneratedExample,
  type ReviewVerdict,
} from '../../../../supabase/functions/_shared/exampleReview';
import { EXAMPLES_SCHEMA, buildExamplesPrompt } from '../../../../supabase/functions/_shared/roleplay';
import { checkAgainstSchema } from '@/lib/jsonSchemaCheck';

const good = { grammar: 98, meaning: 97, naturalness: 95, collocation: 95, realism: 94, translation: 96, usage: 97, cefr: 90 };
const verdict = (over: Partial<ReviewVerdict> = {}, scores: Partial<typeof good> = {}): ReviewVerdict => ({
  index: 1,
  reviewed: true,
  scores: { ...good, ...scores },
  grammar_error: false,
  meaning_error: false,
  uncertain: false,
  duplicate_of: 0,
  cefr_estimate: 'B1',
  reason_ko: '',
  corrected_fr: '',
  corrected_ko: '',
  ...over,
});
const gen = (text_fr: string, structure_fr: string): GeneratedExample => ({ text_fr, text_ko: '번역', structure_fr, cefr_level: 'B1', is_quebec: false, topic: 'travail', expression_span: '' });
const rawItems = (list: { idx: number; ok: boolean; reason?: string; naturalness?: number; meaning_error?: boolean }[]) => ({
  items: list.map((x) => ({
    index: x.idx,
    scores: { ...good, naturalness: x.naturalness ?? (x.ok ? 95 : 60) },
    grammar_error: false,
    meaning_error: x.meaning_error ?? false,
    uncertain: false,
    duplicate_of: 0,
    cefr_estimate: 'B1',
    reason_ko: x.reason ?? '',
    corrected_fr: '',
    corrected_ko: '',
  })),
});

describe('review status (decided from the scores, not by the model)', () => {
  it('any grammar or meaning error is an error; naturalness/usage < 90 is a fix', () => {
    expect(reviewStatus(verdict())).toBe('pass');
    expect(reviewStatus(verdict({ grammar_error: true }))).toBe('grammar_error');
    expect(reviewStatus(verdict({ meaning_error: true }))).toBe('meaning_error');
    expect(reviewStatus(verdict({}, { usage: 60 }))).toBe('meaning_error');
    expect(reviewStatus(verdict({}, { naturalness: 60 }))).toBe('unnatural');
    expect(reviewStatus(verdict({}, { naturalness: 89 }))).toBe('revise');
    expect(reviewStatus(verdict({}, { usage: 85 }))).toBe('revise');
    expect(reviewStatus(verdict({ uncertain: true }))).toBe('uncertain');
    expect(reviewStatus(verdict({ duplicate_of: 2 }))).toBe('revise');
    expect(reviewStatus(verdict({ reviewed: false }))).toBe('uncertain');
  });

  it('only a pass is accepted -- except a French-perfect sentence whose Korean alone is fixed', () => {
    expect(acceptance(verdict()).accepted).toBe(true);
    expect(acceptance(verdict({}, { naturalness: 89 })).accepted).toBe(false);
    const ko = acceptance(verdict({ corrected_ko: '고친 번역' }, { translation: 70 }));
    expect(ko).toEqual({ accepted: true, status: 'pass', fixedKo: '고친 번역' });
    expect(acceptance(verdict({ corrected_ko: '고친 번역' }, { translation: 70, naturalness: 80 })).accepted).toBe(false);
  });

  it('a sentence the reviewer skipped is never accepted', () => {
    const v = normalizeVerdicts({ items: [{ index: 2 }] }, 2);
    expect(v[0].reviewed).toBe(false);
    expect(acceptance(v[0]).accepted).toBe(false);
  });
});

describe('Generate -> Validate -> Regenerate -> Final validate', () => {
  it('drops rejected sentences, regenerates only the missing ones and feeds back the reasons', async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([gen('Cette promotion s’accompagne de nouvelles responsabilités.', 'Indicatif présent'), gen('Nous nous accompagnons de nos collations au travail.', 'Verbe pronominal + COI')])
      .mockResolvedValueOnce([gen('Le déménagement s’est accompagné de quelques imprévus.', 'Passé composé')]);
    const review = vi
      .fn()
      .mockResolvedValueOnce(rawItems([{ idx: 1, ok: true }, { idx: 2, ok: false, meaning_error: true, reason: 'apporter의 뜻으로 잘못 씀' }]))
      .mockResolvedValueOnce(rawItems([{ idx: 1, ok: true }]));
    const out = await runValidatedExamples({ target: 2, expression: "s'accompagner de", model: 'm', generate, review });
    expect(out.examples.map((e) => e.text_fr)).toEqual(['Cette promotion s’accompagne de nouvelles responsabilités.', 'Le déménagement s’est accompagné de quelques imprévus.']);
    expect(out.examples.every((e) => e.review.status === 'pass')).toBe(true);
    expect(out.rejected).toEqual([{ text_fr: 'Nous nous accompagnons de nos collations au travail.', status: 'meaning_error', reason_ko: 'apporter의 뜻으로 잘못 씀' }]);
    expect(out.regenerations).toBe(1);
    expect(out.shortfall).toBe(0);
    // 2nd generation: asked for need+1, with the kept sentence and the rejection reason
    expect(generate.mock.calls[1][0]).toBe(2);
    expect(generate.mock.calls[1][1].map((k: GeneratedExample) => k.text_fr)).toEqual(['Cette promotion s’accompagne de nouvelles responsabilités.']);
    expect(generate.mock.calls[1][2][0].reason_ko).toBe('apporter의 뜻으로 잘못 씀');
    // only the new candidate is reviewed in round 2 (kept ones are not re-reviewed)
    expect(review.mock.calls[1][0]).toHaveLength(1);
  });

  it('stops after 3 regenerations and reports the shortfall', async () => {
    let n = 0;
    const generate = vi.fn(async () => [gen(`Phrase différente numéro ${['un', 'deux', 'trois', 'quatre', 'cinq'][n++]} pour le test ici.`, `Cadre ${n}`)]);
    const review = vi.fn(async () => rawItems([{ idx: 1, ok: false, naturalness: 80, reason: '부자연스러움' }]));
    const out = await runValidatedExamples({ target: 5, expression: 'x', model: 'm', generate, review });
    expect(generate).toHaveBeenCalledTimes(1 + EXAMPLE_REVIEW_MAX_REGENERATIONS);
    expect(out.examples).toEqual([]);
    expect(out.shortfall).toBe(5);
    expect(out.regenerations).toBe(3);
    expect(summarizeRejections(out.rejected)).toBe('수정 권장 4');
  });

  it('stops early when out of time budget', async () => {
    const generate = vi.fn(async () => [gen('Une phrase de test assez longue ici.', 'A')]);
    const review = vi.fn(async () => rawItems([{ idx: 1, ok: false }]));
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
      generate: async () => [gen('Une phrase de test assez longue ici.', 'A')],
      review: async () => {
        throw new Error('openai_http_500');
      },
    });
    expect(out.examples).toEqual([]);
    expect(out.rejected[0].status).toBe('uncertain');
    await expect(runValidatedExamples({ target: 1, expression: 'x', model: 'm', generate: async () => Promise.reject(new Error('boom')), review: async () => ({}) })).rejects.toThrow('boom');
  });

  it('duplicates / same-frame candidates are filtered before the review', async () => {
    const review = vi.fn(async (_candidates: { text_fr: string }[], _kept: unknown) => rawItems([{ idx: 1, ok: true }]));
    const out = await runValidatedExamples({
      target: 1,
      expression: 'avoir du mal à',
      model: 'm',
      avoidTexts: ["J'ai du mal à dormir la nuit."],
      maxRegenerations: 0,
      generate: async () => [gen("J'ai du mal à dormir la nuit.", 'A'), gen("Tu as du mal à dormir la nuit.", 'B'), gen("Elle a eu du mal à trouver un logement à Montréal.", 'C')],
      review,
    });
    expect(review.mock.calls[0][0].map((c: { text_fr: string }) => c.text_fr)).toEqual(['Elle a eu du mal à trouver un logement à Montréal.']);
    expect(out.examples).toHaveLength(1);
  });
});

describe('prompts and schemas', () => {
  it('generation: profile first, meaning before naturalness, look-alike meanings, topic fit, rejection feedback', () => {
    const p = buildExamplesPrompt({ expressionFr: "s'accompagner de", structure: null, sourceSentence: null, meaningKo: '수반되다', level: 'B2', topics: ['travail'], count: 5, avoid: [], withContrast: true, rejected: [{ text_fr: 'X.', reason_ko: '의미 오류' }] });
    expect(p).toContain('STEP 1 — profile');
    expect(p).toContain('(1) exact meaning, (2) native naturalness, (3) grammar');
    expect(p).toContain('Nous apportons nos collations au travail');
    expect(p).toContain('topic_fit.fits=false');
    expect(p).toContain('conditions, hypotheses');
    expect(p).toContain('"X." (의미 오류)');
    expect(p).toContain('common_error_ko');
    const props = (EXAMPLES_SCHEMA as { properties: Record<string, unknown>; required: string[] }).required;
    expect(props[0]).toBe('profile');
  });

  it('review: independent, scored 0-100, never claims a native or dictionary check', () => {
    expect(REVIEW_SYSTEM_PROMPT).toContain('You did NOT write these sentences');
    expect(REVIEW_SYSTEM_PROMPT).toContain('Never claim that a dictionary or a native speaker confirmed');
    const msg = JSON.parse(buildReviewUserMessage({ candidates: [{ text_fr: 'A.', text_ko: 'ㄱ', expression: 'x' }], existing: ['B.'] }));
    expect(msg.sentences[0]).toMatchObject({ index: 1, fr: 'A.' });
    expect(msg.existing[0]).toEqual({ index: 2, fr: 'B.' });
    expect('self_check' in msg.sentences[0]).toBe(false);
    const ok = checkAgainstSchema(rawItems([{ idx: 1, ok: true }]), REVIEW_SCHEMA, 'r');
    expect(ok.errors).toEqual([]);
  });

  it('spanRange finds the key expression for highlighting', () => {
    expect(spanRange("Cette promotion s'accompagne de responsabilités.", 's’accompagne de')).toEqual([16, 31]);
    expect(spanRange('abc', 'zzz')).toBeNull();
    expect(spanRange('abc', '')).toBeNull();
  });
});
