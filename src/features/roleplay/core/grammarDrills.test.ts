import { describe, expect, it } from 'vitest';
import { GRAMMAR_BANK, buildGrammarQuiz, errorsForTransfer, fillBlank, gradeGrammarAnswer } from './grammarDrills';

describe('grammar drill bank covers every focus the spec asks for', () => {
  const focuses = new Set(GRAMMAR_BANK.map((i) => i.focus));
  const answers = new Set(GRAMMAR_BANK.flatMap((i) => i.answers));
  it.each(['du', 'de la', "de l'", 'des', 'de', "d'"])('article %s', (a) => expect(answers.has(a)).toBe(true));
  it.each(['avoir tendance à', "avoir l'impression de", 'avoir du mal à', 'souffrir de', 'se plaindre de', "s'accompagner de"])('preposition %s', (f) => expect(focuses.has(f)).toBe(true));
  it.each(['depuis', 'pendant', 'il y a'])('duration %s', (f) => expect(focuses.has(f)).toBe(true));
  it.each(['en', 'y', 'le', 'la', 'les', 'lui', 'leur'])('pronoun %s', (f) => expect(focuses.has(f)).toBe(true));
  it.each(['se faire + infinitif', 'être + participe passé', 'avoir + participe passé', 'commencer à + infinitif', 'conseiller de + infinitif'])('verb structure %s', (f) =>
    expect(focuses.has(f)).toBe(true)
  );
  it('contains the spec example sentences', () => {
    const prompts = GRAMMAR_BANK.map((i) => i.prompt);
    for (const p of ['Mon père a ___ astigmatisme.', 'Je souffre ___ amblyopie.', "J'ai ___ maux de tête le soir.", 'Je ne prends pas ___ médicaments.', 'Je porte des lentilles ___ dix ans.', "J'ai porté des lentilles ___ dix ans.", 'Je me suis fait opérer ___ trois ans.'])
      expect(prompts.some((x) => x.startsWith(p.replace(' le soir.', '')))).toBe(true);
  });
  it('every item: unique id, one blank, model answer among the choices', () => {
    expect(new Set(GRAMMAR_BANK.map((i) => i.id)).size).toBe(GRAMMAR_BANK.length);
    for (const it of GRAMMAR_BANK) {
      expect(it.prompt.split('___')).toHaveLength(2);
      if (it.choices.length) expect(it.choices).toContain(it.answers[0]);
    }
  });
});

describe('buildGrammarQuiz', () => {
  const rnd = () => 0.42;
  it('puts the weakest area first and gives it the most questions', () => {
    const q = buildGrammarQuiz({ weakTags: ['duration', 'pronoun'], count: 10, random: rnd });
    expect(q[0].tag).toBe('duration');
    const n = (t: string) => q.filter((x) => x.tag === t).length;
    expect(n('duration')).toBeGreaterThanOrEqual(n('pronoun'));
    expect(n('duration')).toBeGreaterThan(n('agreement'));
    expect(new Set(q.map((x) => x.id)).size).toBe(q.length);
  });
  it('never re-asks the exact sentence the learner got wrong', () => {
    const q = buildGrammarQuiz({ weakTags: ['partitive_article'], onlyTag: 'partitive_article', count: 50, avoidSentences: ["Mon père a de l'astigmatisme."] });
    expect(q.some((x) => x.id === 'art-01')).toBe(false);
    expect(q.length).toBeGreaterThan(5);
  });
  it('due items come before items already known', () => {
    const q = buildGrammarQuiz({
      weakTags: ['duration'],
      onlyTag: 'duration',
      count: 3,
      today: '2026-12-09',
      progress: [
        { item_key: 'dur-01', correct_count: 5, wrong_count: 0, next_review_date: '2027-01-01' },
        { item_key: 'dur-02', correct_count: 0, wrong_count: 2, next_review_date: '2026-12-08' },
      ],
      random: rnd,
    });
    expect(q[0].id).toBe('dur-02');
    expect(q.map((x) => x.id)).not.toContain('dur-01');
  });
});

describe('grading and helpers', () => {
  it('accepts apostrophe/space variants, nothing looser', () => {
    const item = GRAMMAR_BANK.find((i) => i.id === 'art-01')!;
    expect(gradeGrammarAnswer(item, 'de l’').correct).toBe(true);
    expect(gradeGrammarAnswer(item, "de l '").correct).toBe(true);
    expect(gradeGrammarAnswer(item, 'de la').correct).toBe(false);
    expect(gradeGrammarAnswer(item, 'de l’').full).toBe("Mon père a de l'astigmatisme.");
  });
  it('fills blanks including elision and verb hints', () => {
    expect(fillBlank('Non, je n’___ porte plus.', 'en')).toBe('Non, je n’en porte plus.');
    expect(fillBlank('Je me suis fait ___ (opérer) des yeux.', 'opérer')).toBe('Je me suis fait opérer des yeux.');
  });
  it('a drill answer counts for one due, non-ASR, not-yet-FSRS error of the same area', () => {
    const base = { resolved: false, asr_suspect: false, linked_expression_id: null, next_review_date: '2026-12-01' };
    const errs = [
      { ...base, id: 1, grammar_tag: 'duration' },
      { ...base, id: 2, grammar_tag: 'duration', asr_suspect: true },
      { ...base, id: 3, grammar_tag: 'pronoun' },
      { ...base, id: 4, grammar_tag: 'duration', linked_expression_id: 'x' },
    ];
    expect(errorsForTransfer(errs, 'duration', '2026-12-09').map((e) => e.id)).toEqual([1]);
  });
});
