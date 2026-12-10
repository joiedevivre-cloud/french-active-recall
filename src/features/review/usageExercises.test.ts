import { describe, expect, it } from 'vitest';
import { availableExercises, blankPreposition, isCorrect, pickExercise, type UsageForReview } from '@/features/review/usageExercises';

const base = (over: Partial<UsageForReview>): UsageForReview => ({
  id: 'u',
  lemma: 'recevoir',
  label: 'x',
  meaning_ko: null,
  pattern: null,
  examples: [],
  ...over,
});

const cadeau = base({ id: 'u1', label: '받다', sense_meaning_ko: '(물건을) 받다', pattern: 'recevoir qqch', complement_types: ['GN'], subject_role: { role_ko: '받는 사람' }, examples: [{ fr: "J'ai reçu un cadeau.", ko: '선물을 받았다.' }] });
const patient = base({ id: 'u2', label: '진료하다', sense_meaning_ko: '(환자를) 진료하다', pattern: 'recevoir qqn', complement_types: ['GN'], subject_role: { role_ko: '진료하는 의사' }, examples: [{ fr: 'Le médecin reçoit sans rendez-vous.', ko: '예약 없이 진료한다.' }] });

describe('usage review exercises', () => {
  it('blanks the pattern preposition in the example', () => {
    expect(blankPreposition('se former à qqch', 'former', 'Elle se forme à la programmation.')).toEqual({ blanked: 'Elle se forme ____ la programmation.', answer: 'à' });
    expect(blankPreposition('permettre à qqn de + inf.', 'permettre', 'Ce visa lui permet de travailler.')).toEqual({ blanked: 'Ce visa lui permet ____ travailler.', answer: 'de' });
    expect(blankPreposition('former qqch', 'former', 'Ils ont formé une équipe.')).toBeNull();
  });

  it('each construction gets its own card; sense choice uses the other senses as distractors', () => {
    const list = availableExercises(patient, [cadeau]);
    const choice = list.find((e) => e.type === 'usage_sense_choice')!;
    expect(choice.front).toBe('Le médecin reçoit sans rendez-vous.');
    expect(choice.options).toEqual(expect.arrayContaining(['(환자를) 진료하다', '(물건을) 받다']));
    expect(isCorrect(choice, choice.correct!)).toBe(true);
    expect(list.find((e) => e.type === 'usage_role')!.options).toContain('진료하는 의사');
    expect(list.find((e) => e.type === 'usage_listening')!.front).toBe('');
  });

  it('complement exercise accepts every real complement type (en avoir assez de + GN / inf.)', () => {
    const u = base({ lemma: 'avoir', pattern: 'en avoir assez de qqch', complement_types: ['GN', 'infinitif'], examples: [{ fr: "J'en ai assez de ce bruit.", ko: '' }] });
    const ex = availableExercises(u, []).find((e) => e.type === 'usage_complement')!;
    expect(ex.multi).toBe(true);
    expect(isCorrect(ex, [0, 1])).toBe(true);
    expect(isCorrect(ex, [0])).toBe(false);
  });

  it('rotates exercise types with reps and always has a fallback', () => {
    const lonely = base({ pattern: null, label: '받다' });
    expect(pickExercise(lonely, [], 0).type).toBe('usage_fr_ko');
    expect(pickExercise(lonely, [], 1).type).toBe('usage_ko_fr');
    const types = new Set([0, 1, 2, 3, 4, 5, 6].map((r) => pickExercise(patient, [cadeau], r).type));
    expect(types.size).toBeGreaterThan(3);
  });
});
