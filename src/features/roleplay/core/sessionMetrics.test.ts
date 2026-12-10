import { describe, expect, it } from 'vitest';
import { createState } from './engine';
import { optometryEngineDialogue } from './fixtures/optometry';
import { sessionMetrics, type MetricAnswer } from './sessionMetrics';
import { sanitizeEvaluation } from '../../../../supabase/functions/_shared/roleplay';

const d = optometryEngineDialogue();
const st = createState(d, { userRole: 'B', aiRole: 'A', mode: 'guided', now: 0 });
const ans = (p: Partial<MetricAnswer>): MetricAnswer => ({ hint_level: 0, memorization_score: 1, communicative_ok: true, feedback: { is_correct_french: true, errors: [] }, used_expression_ids: [], ...p });

describe('sessionMetrics: every rate on its own evidence', () => {
  it('no answers -> null rates (not 0), progress still reported', () => {
    const m = sessionMetrics(st, [], 5);
    expect(m.comprehension).toBeNull();
    expect(m.grammarAccuracy).toBeNull();
    expect(m.memorization).toBeNull();
    expect(m.novelSuccess).toBeNull();
    expect(m.questionCompletion).toBe(0);
    expect(m.lines.total).toBe(27);
  });

  it('memorization and new-situation success are separate; hints, self-corrections and error areas counted', () => {
    const m = sessionMetrics(
      st,
      [
        ans({ memorization_score: 1 }),
        ans({ memorization_score: 0.9, hint_level: 2, self_corrected: true }),
        ans({ context_kind: 'extra', memorization_score: null, communicative_ok: false, feedback: { is_correct_french: false, errors: [{ type: 'article', wrong: 'de la astigmatisme', right: "de l'astigmatisme", note_ko: '' }] } }),
        ans({ context_kind: 'adapted', memorization_score: 0.2, used_expression_ids: ['k1'] }),
      ],
      4
    );
    expect(m.memorization).toBeCloseTo(0.95);
    expect(m.novelSuccess).toBe(0.5);
    expect(m.novelCount).toBe(2);
    expect(m.noHintRate).toBe(0.75);
    expect(m.selfCorrections).toBe(1);
    expect(m.keyExpressionUse).toBe(0.25);
    expect(m.grammarAccuracy).toBe(0.75);
    expect(m.frequentErrors[0]).toMatchObject({ tag: 'partitive_article', count: 1 });
  });
});

describe('sanitizeEvaluation: memorized lines are not B2 evidence', () => {
  const base = {
    evidence_sufficient: true,
    criteria: {
      grammar: { score: 18, max: 20, comment_ko: '' },
      fluency: { score: 12, max: 15, comment_ko: '좋아요' },
      pronunciation: { score: 9, max: 10, comment_ko: '좋아요' },
    },
    cefr_estimate: 'B2',
    quebec_scale_estimate: 7,
    rationale_ko: '정확함',
  };
  it('drops a B2 estimate with fewer than 2 new-situation answers', () => {
    const ev = sanitizeEvaluation(base, { acousticAnalysis: false, novelAnswers: 0 });
    expect(ev.cefr_estimate).toBeNull();
    expect(ev.quebec_scale_estimate).toBeNull();
    expect(ev.rationale_ko).toContain('외운 원문');
  });
  it('keeps it with enough new-situation evidence; pronunciation is never scored, fluency is labelled text-only', () => {
    const ev = sanitizeEvaluation(base, { acousticAnalysis: false, novelAnswers: 3 });
    expect(ev.cefr_estimate).toBe('B2');
    expect(ev.criteria.pronunciation.score).toBeNull();
    expect(ev.criteria.fluency.comment_ko.startsWith('[텍스트 기준]')).toBe(true);
    expect(ev.total).toEqual({ score: 30, max: 35 });
    expect(ev.disclaimer_ko).toContain('공식 평가가 아닙니다');
  });
  it('a B1 estimate is not affected by the rule', () => {
    expect(sanitizeEvaluation({ ...base, cefr_estimate: 'B1', quebec_scale_estimate: 5 }, { acousticAnalysis: false, novelAnswers: 0 }).cefr_estimate).toBe('B1');
  });
});
