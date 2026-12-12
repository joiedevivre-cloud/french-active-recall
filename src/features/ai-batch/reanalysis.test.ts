import { describe, expect, it, vi } from 'vitest';
import {
  EXAMPLE_MAX_TOP_UP_ROUNDS,
  EXAMPLE_MIN,
  collectExamples,
  pickVariedExamples,
} from '../../../supabase/functions/_shared/exampleQuality';
import {
  PART_FIELDS,
  buildPartSystemPrompt,
  collectDetailedExamples,
  filterDetailedExamples,
  mergePartialAnalysis,
  partSchema,
} from '../../../supabase/functions/_shared/prompts/partialAnalysis';
import { collectRoleplayExamples } from '../../../supabase/functions/_shared/roleplay';
import { checkAgainstSchema } from '@/lib/jsonSchemaCheck';
import { frenchVoiceStatus } from '@/lib/speech';

const ok = { grammar_ok: true, expression_used_correctly: true, natural_ok: true, translation_ok: true, structure_unique: true };
const ex = (fr: string, structure_fr: string, check = ok) => ({ fr, ko: '번역', structure_fr, cefr_level: 'B1', self_check: check });
const SENTENCE = 'Elle prend la peine de répondre à la question.';

describe('example top-up (응용 예문 자동 보충)', () => {
  it('keeps passed examples and asks only for the missing number, with the used frames', async () => {
    const first = [
      ex('Il prend la peine de vérifier ses courriels.', 'Indicatif présent'),
      ex("Elle n'a même pas pris la peine de répondre.", 'Passé composé + négation'),
      ex('Prends la peine de relire ton texte.', 'Impératif', { ...ok, natural_ok: false }), // dropped
      ex('Tu prends la peine de vérifier tes courriels.', 'Indicatif présent (tu)'), // same frame as #1
    ];
    const more = vi.fn(async (need: number) => {
      expect(need).toBe(3);
      return [
        ex('Merci d’avoir pris la peine de venir.', 'Infinitif passé'),
        ex("J'aurais dû prendre la peine de lire le contrat.", 'Conditionnel passé'),
        ex("Si tu prenais la peine d'écouter, tu comprendrais.", 'Si + imparfait, conditionnel présent'),
      ];
    });
    const out = await collectDetailedExamples(first, SENTENCE, async (need, kept) => {
      expect(kept.map((k) => k.fr)).toEqual(['Il prend la peine de vérifier ses courriels.', "Elle n'a même pas pris la peine de répondre."]);
      return more(need);
    });
    expect(more).toHaveBeenCalledTimes(1);
    expect(out.examples).toHaveLength(5);
    expect(out.examples[0]).toEqual({ fr: 'Il prend la peine de vérifier ses courriels.', ko: '번역', structure_fr: 'Indicatif présent', cefr_level: 'B1' });
    expect(out.examples.every((e) => !('self_check' in e))).toBe(true);
    expect(out).toMatchObject({ topUpRounds: 1, dropped: 2, insufficient: false });
  });

  it('stops after the maximum number of extra calls (no unbounded AI calls)', async () => {
    const more = vi.fn(async () => [ex('Bonjour.', 'x', { ...ok, grammar_ok: false })]);
    const out = await collectExamples([ex('A b c d e.', 'S1')], { text: (e) => e.fr, frame: (e) => e.structure_fr, check: (e) => e.self_check }, more);
    expect(more).toHaveBeenCalledTimes(EXAMPLE_MAX_TOP_UP_ROUNDS);
    expect(out.examples).toHaveLength(1);
    expect(out.insufficient).toBe(1 < EXAMPLE_MIN);
  });

  it('a failing top-up call keeps what already passed', async () => {
    const first = [ex('Un deux trois quatre.', 'A'), ex('Cinq six sept huit neuf.', 'B'), ex('Dix onze douze treize.', 'C')];
    const out = await collectDetailedExamples(first, SENTENCE, async () => {
      throw new Error('openai_http_500');
    });
    expect(out.examples.map((e) => e.fr)).toEqual(first.map((e) => e.fr));
    expect(out.insufficient).toBe(false);
  });

  it('does not call again when 5 good examples came back', async () => {
    const first = ['A', 'B', 'C', 'D', 'E'].map((s, i) => ex(`Phrase numéro ${i} très différente ${s} ici.`.replace('numéro', ['un', 'deux', 'trois', 'quatre', 'cinq'][i]), s));
    const more = vi.fn();
    const out = await collectDetailedExamples(first, SENTENCE, more);
    expect(more).not.toHaveBeenCalled();
    expect(out.examples).toHaveLength(5);
  });

  it('the input sentence itself is never an example; the same structure label counts as a repeat', () => {
    const kept = filterDetailedExamples([ex(SENTENCE, 'Indicatif présent'), ex('Il prend la peine de lire.', 'indicatif présent'), ex('Il prendra la peine de lire tout.', 'Indicatif présent')], SENTENCE);
    expect(kept.map((k) => k.fr)).toEqual(['Il prend la peine de lire.']);
  });

  it('role-play examples use the same loop (text_fr / structure_fr)', async () => {
    const r = (text_fr: string, structure_fr: string) => ({ text_fr, text_ko: 'k', structure_fr, cefr_level: 'B1', is_quebec: false, topic: 't', self_check: ok });
    const out = await collectRoleplayExamples(
      [r('Je me lance dans un projet.', 'Indicatif présent')],
      async (need, kept) => {
        expect(kept[0].text_fr).toBe('Je me lance dans un projet.');
        return Array.from({ length: need }, (_, i) => r(`Phrase ${['un', 'deux', 'trois', 'quatre'][i]} avec un cadre différent numéro ${i}.`, `Cadre ${i}`));
      },
      { avoid: [], level: 'B1', count: 5 }
    );
    expect(out.examples).toHaveLength(5);
    expect(out.topUpRounds).toBe(1);
  });

  it('pickVariedExamples rejects a subject-only swap of a kept sentence', () => {
    const acc = { text: (e: { fr: string }) => e.fr, frame: () => '' };
    expect(pickVariedExamples([{ fr: 'Tu as du mal à dormir la nuit.' }], acc, { kept: [{ fr: "J'ai du mal à dormir la nuit." }] })).toEqual([]);
  });
});

describe('partial re-analysis (표현장 재분석)', () => {
  const existing = {
    core_pattern: { pattern: 'prendre la peine de + infinitif' },
    grammar_points: [{ pattern: 'old' }],
    vocabulary: [{ word: 'question' }],
    example_sentences: [{ fr: 'Ancien exemple.', ko: '옛' }],
    key_word_uses: { word: 'peine', uses: [{ expression: 'à peine' }] },
    similar_expressions: [],
    future_field: 'kept',
  };

  it('examples: replaces only example_sentences', () => {
    const merged = mergePartialAnalysis(existing, 'examples', { example_sentences: [ex('Nouveau exemple ici.', 'Impératif')] })!;
    expect(merged.example_sentences).toEqual([{ fr: 'Nouveau exemple ici.', ko: '번역', structure_fr: 'Impératif', cefr_level: 'B1' }]);
    for (const k of ['core_pattern', 'grammar_points', 'vocabulary', 'key_word_uses', 'future_field']) expect(merged[k]).toEqual((existing as Record<string, unknown>)[k]);
  });

  it('grammar: replaces the grammar fields, keeps vocabulary / examples / key words', () => {
    const merged = mergePartialAnalysis(existing, 'grammar', { grammar_note: 'n', core_pattern: { pattern: 'new' }, grammar_points: [{ pattern: 'new' }], sentence_structure: null, structure_components: [], common_mistakes: [], similar_expressions: [] })!;
    expect(merged.grammar_points).toEqual([{ pattern: 'new' }]);
    expect(merged.core_pattern).toEqual({ pattern: 'new' });
    expect(merged.vocabulary).toEqual(existing.vocabulary);
    expect(merged.example_sentences).toEqual(existing.example_sentences);
    expect(merged).not.toHaveProperty('grammar_note'); // that one is a column, not part of detailed_analysis
  });

  it('an empty / unusable result is not merged (old content stays)', () => {
    expect(mergePartialAnalysis(existing, 'examples', { example_sentences: [] })).toBeNull();
    expect(mergePartialAnalysis(existing, 'grammar', { grammar_points: [] })).toBeNull();
  });

  it('key_word_uses: an empty list means none', () => {
    expect(mergePartialAnalysis(existing, 'key_word_uses', { key_word_uses: { word: 'peine', uses: [] } })!.key_word_uses).toBeNull();
  });

  it('sub-schemas are strict subsets and validate a real-shaped answer', () => {
    for (const part of ['examples', 'grammar', 'key_word_uses'] as const) {
      const s = partSchema(part) as { required: string[]; additionalProperties: boolean };
      expect(s.additionalProperties).toBe(false);
      for (const f of PART_FIELDS[part]) expect(s.required).toContain(f);
    }
    const checked = checkAgainstSchema({ example_sentences: [ex('Il prend la peine.', 'Indicatif présent')] }, partSchema('examples'), 'r');
    expect(checked.errors).toEqual([]);
  });

  it('the part prompt is the full detailed prompt + a focus, the core pattern and the kept frames', () => {
    const p = buildPartSystemPrompt('examples', { corePattern: 'avoir beau + infinitif', keepExamples: [{ fr: "J'ai beau essayer.", structure_fr: 'Indicatif présent' }], need: 3 });
    expect(p).toContain('TERMINOLOGY');
    expect(p).toContain('example_sentences: 5 to 6');
    expect(p).toContain('FOCUS: return ONLY "example_sentences"');
    expect(p).toContain('"avoir beau + infinitif"');
    expect(p).toContain("\"J'ai beau essayer.\" (Indicatif présent)");
    expect(p).toContain('Return 3 to 4 new sentences.');
    expect(buildPartSystemPrompt('grammar')).toContain('FOCUS: return ONLY grammar_note');
  });
});

describe('frenchVoiceStatus (설정 → 프랑스어 발음)', () => {
  const en = { name: 'Microsoft Zira', lang: 'en-US', localService: true };
  const frCA = { name: 'Microsoft Sylvie', lang: 'fr-CA', localService: true };
  const frFR = { name: 'Google français', lang: 'fr-FR', localService: false };

  it('names the voice and language code that will be used', () => {
    const s = frenchVoiceStatus([en, frFR, frCA], 'fr-CA');
    expect(s).toMatchObject({ state: 'ok', voice: { name: 'Microsoft Sylvie', lang: 'fr-CA' }, hasCA: true, hasFR: true });
    expect(s.frenchVoices).toHaveLength(2);
  });
  it('other accent / none / unknown', () => {
    expect(frenchVoiceStatus([en, frFR], 'fr-CA')).toMatchObject({ state: 'other_accent', voice: { lang: 'fr-FR', local: false }, hasCA: false });
    expect(frenchVoiceStatus([en], 'fr-CA')).toMatchObject({ state: 'none', voice: null, frenchVoices: [] });
    expect(frenchVoiceStatus([], 'fr-FR').state).toBe('unknown');
  });
});
