import { describe, expect, it } from 'vitest';
import { classifyError, errorsToRecord, isHomophoneSwap, weaknessProfile } from './errorAnalysis';

describe('classifyError: the spec examples', () => {
  it.each([
    ["Mon père a de la astigmatisme.", "Mon père a de l'astigmatisme.", 'partitive_article', false],
    ['Je souffre de amblyopie.', "Je souffre d'amblyopie.", 'partitive_article', false],
    ["J'ai mal aux yeux depuis de deux semaines.", "J'ai mal aux yeux depuis deux semaines.", 'duration', false],
    ["J'ai mal les yeux.", "J'ai mal aux yeux.", 'preposition_construction', false],
    ['Les yeux est sec.', 'Les yeux sont secs.', 'agreement', false],
    ["J'ai tendance de plisser les yeux.", "J'ai tendance à plisser les yeux.", 'preposition_construction', false],
    ["J'ai tendance à plier les yeux.", "J'ai tendance à plisser les yeux.", 'lexical', false],
    ['Je me suis fait opéré.', 'Je me suis fait opérer.', 'verb_structure', true],
    ['Je ne porte plus des lentilles.', 'Je ne porte plus de lentilles.', 'negation_de', false],
  ])('%s -> %s : %s (asr suspect: %s)', (wrong, right, tag, asr) => {
    const c = classifyError({ wrong, right });
    expect(c.tag).toBe(tag);
    expect(c.asrSuspect).toBe(asr);
    expect(c.noteKo.length).toBeGreaterThan(5);
  });

  it('falls back to the AI type when no rule applies', () => {
    expect(classifyError({ wrong: 'Il venait hier.', right: 'Il est venu hier.', aiType: 'temps verbal' }).tag).toBe('verb_structure');
  });
});

describe('speech-recognition suspicion', () => {
  it('homophones are suspects, real grammar differences are not', () => {
    expect(isHomophoneSwap('Je me suis fait opéré.', 'Je me suis fait opérer.')).toBe(true);
    expect(isHomophoneSwap('Mes yeux sont sec.', 'Mes yeux sont secs.')).toBe(true);
    expect(isHomophoneSwap('Les yeux est sec.', 'Les yeux sont secs.')).toBe(false);
    expect(isHomophoneSwap("J'ai mal les yeux.", "J'ai mal aux yeux.")).toBe(false);
    expect(isHomophoneSwap('Je ne porte plus des lentilles.', 'Je ne porte plus de lentilles.')).toBe(false);
  });
});

describe('errorsToRecord: a correct sentence that differs from the textbook is not an error', () => {
  it.each(["Mon père a de l'astigmatisme.", 'Mon père est astigmate.', "Mon père souffre d'astigmatisme."])('%s', () => {
    expect(errorsToRecord({ is_correct_french: true, errors: [{ type: 'vocabulaire', wrong: 'est astigmate', right: "a de l'astigmatisme", note_ko: '교재 표현' }] })).toEqual([]);
  });
  it('keeps real errors, drops style-only notes', () => {
    const kept = errorsToRecord({
      is_correct_french: false,
      errors: [
        { type: 'article', wrong: 'de la astigmatisme', right: "de l'astigmatisme", note_ko: '' },
        { type: 'expression naturelle', wrong: 'je vois pas bien', right: 'je vois flou', note_ko: '' },
      ],
    });
    expect(kept.map((e) => e.type)).toEqual(['article']);
  });
});

describe('weaknessProfile', () => {
  it('ranks recurring open areas first and keeps speech-recognition suspects apart', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const p = weaknessProfile(
      [
        { grammar_tag: 'partitive_article', error_type: 'article', occurrence_count: 3, resolved: false, created_at: '2026-12-08T00:00:00Z' },
        { grammar_tag: 'duration', error_type: 'préposition', occurrence_count: 1, resolved: true, created_at: '2026-10-01T00:00:00Z' },
        { grammar_tag: 'verb_structure', error_type: 'conjugaison', asr_suspect: true, resolved: false, created_at: '2026-12-08T00:00:00Z' },
      ],
      now
    );
    expect(p[0].tag).toBe('partitive_article');
    expect(p[0].count).toBe(3);
    const verb = p.find((w) => w.tag === 'verb_structure')!;
    expect(verb.count).toBe(0);
    expect(verb.asrOnly).toBe(1);
  });
});
