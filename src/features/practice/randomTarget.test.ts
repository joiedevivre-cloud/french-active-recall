import { describe, expect, it } from 'vitest';
import { patternsOf, pickRandomTarget, type PracticeCandidate } from './randomTarget';

const analyzed: PracticeCandidate = {
  id: 'a',
  expression_fr: 'Bien que je sois fatigué, je viens.',
  meaning_ko: '피곤하지만 간다',
  grammar_points: [{ pattern: 'bien que + subjonctif' }, { pattern: 'venir' }, { pattern: 'bien que + subjonctif' }],
  core_pattern: { pattern: 'bien que + subjonctif' },
};
const bare: PracticeCandidate = { id: 'b', expression_fr: 'Ça marche.', meaning_ko: null, grammar_points: null, core_pattern: null };
const coreOnly: PracticeCandidate = { id: 'c', expression_fr: 'x', meaning_ko: null, grammar_points: [], core_pattern: { pattern: 'avoir beau + inf.' } };

describe('patternsOf', () => {
  it('dedupes grammar point patterns', () => {
    expect(patternsOf(analyzed)).toEqual(['bien que + subjonctif', 'venir']);
  });
  it('falls back to core pattern, then to none', () => {
    expect(patternsOf(coreOnly)).toEqual(['avoir beau + inf.']);
    expect(patternsOf(bare)).toEqual([]);
  });
});

describe('pickRandomTarget', () => {
  it('returns null with no expressions', () => {
    expect(pickRandomTarget([], null)).toBeNull();
  });
  it('includes unanalyzed expressions with pattern null', () => {
    expect(pickRandomTarget([bare], null)).toMatchObject({ expressionId: 'b', pattern: null });
  });
  it('prefers a different expression than the previous one', () => {
    for (const r of [0, 0.5, 0.99]) {
      expect(pickRandomTarget([analyzed, bare], { expressionId: 'a', pattern: 'venir' }, () => r)?.expressionId).toBe('b');
    }
  });
  it('with a single expression, avoids the exact previous construction', () => {
    for (const r of [0, 0.99]) {
      expect(pickRandomTarget([analyzed], { expressionId: 'a', pattern: 'venir' }, () => r)?.pattern).toBe('bien que + subjonctif');
    }
  });
});
