import { describe, expect, it } from 'vitest';
import { buildManualDetailedPrompt, extractJson, parseManualDetailedResult } from '@/features/ai-batch/manualDetailedAnalysis';
import { buildSystemPrompt } from '../../../supabase/functions/_shared/prompts/detailedAnalysis';
import { DETAILED_RESULT_ITEM_SCHEMA } from '../../../supabase/functions/_shared/detailedAnalysisSchema';
import { guardDetailedResult } from '@/features/ai-batch/detailedAnalysisGuard';

const SENTENCE = 'Elle prend la peine de répondre à la question.';

/** Hand-written v4-shaped item (fixture, not a real model output). */
function item(overrides: Record<string, unknown> = {}) {
  return {
    expression_fr: SENTENCE,
    corrected_fr: null,
    meaning_ko: '그녀는 수고스럽게도 질문에 답한다.',
    grammar_note: '',
    example_fr: 'Elle prend toujours la peine de m’écouter.',
    example_translation_ko: '',
    cefr_level: 'B1',
    tags: [],
    key_phrase: 'prendre la peine de',
    core_pattern: { pattern: 'prendre la peine de + infinitif', meaning_ko: '수고스럽게도 ~하다', matched_form: 'prend la peine de répondre', explanation_ko: '' },
    sentence_structure: null,
    structure_components: [],
    grammar_points: [
      {
        pattern: 'répondre à + groupe nominal (GN)', meaning: '', example: '', meaning_ko: '~에 답하다',
        required_complement: 'nom', mood_requirement: 'none', preposition_rule: 'à + GN', form_in_sentence: 'répondre à la question',
        incorrect_example: null, alternatives: [], learning_tips: [],
        category_fr: 'verbe + préposition (COI)', definition_fr: 'Donner une réponse à quelque chose.', nuance_ko: '', cefr_level: 'A2',
        pronoun_transformation: { transformed_sentence: "Elle prend la peine d'y répondre.", replaced_text: 'à la question', pronoun: 'y', pronoun_type_fr: 'pronom adverbial', rule_ko: '' },
      },
    ],
    vocabulary: [],
    common_mistakes: [],
    similar_expressions: [],
    example_sentences: [{ fr: 'Il n’a même pas pris la peine de répondre.', ko: '', structure_fr: 'Passé composé + négation', cefr_level: 'B1' }],
    key_word_uses: null,
    ...overrides,
  };
}

describe('manual detailed analysis = same prompt and schema as the API path', () => {
  it('the copied prompt contains the exact API system prompt, the schema and the sentence', () => {
    const p = buildManualDetailedPrompt(SENTENCE);
    expect(p.startsWith(buildSystemPrompt(1, true))).toBe(true);
    expect(p).toContain(JSON.stringify(DETAILED_RESULT_ITEM_SCHEMA));
    expect(p).toContain(JSON.stringify([SENTENCE]));
  });

  it('accepts the API envelope inside a ```json fence, and a bare item', () => {
    const fenced = 'Voici :\n```json\n' + JSON.stringify({ results: [item()] }) + '\n```';
    expect(parseManualDetailedResult(fenced, SENTENCE).errors).toEqual([]);
    expect(parseManualDetailedResult(JSON.stringify(item()), SENTENCE).result?.key_phrase).toBe('prendre la peine de');
  });

  it('rejects missing fields, wrong types and enum violations with readable paths', () => {
    const bad = item({ cefr_level: 'B3', tags: 'x' }) as Record<string, unknown>;
    delete bad.key_word_uses;
    const { result, errors } = parseManualDetailedResult(JSON.stringify(bad), SENTENCE);
    expect(result).toBeNull();
    expect(errors.some((e) => e.startsWith('result.key_word_uses'))).toBe(true);
    expect(errors.some((e) => e.startsWith('result.cefr_level'))).toBe(true);
    expect(errors.some((e) => e.startsWith('result.tags'))).toBe(true);
  });

  it('rejects truncated JSON and more than one result', () => {
    expect(parseManualDetailedResult('```json\n{"results":[{"expression_fr":"Elle', SENTENCE).errors[0]).toMatch(/JSON/);
    expect(parseManualDetailedResult(JSON.stringify({ results: [item(), item()] }), SENTENCE).errors[0]).toMatch(/정확히 1개/);
  });

  it('strips unknown keys (warning) and forces expression_fr back to the saved sentence', () => {
    const { result, warnings } = parseManualDetailedResult(JSON.stringify(item({ extra: 1, expression_fr: 'Elle prend la peine de répondre à la question !' })), SENTENCE);
    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty('extra');
    expect(result?.expression_fr).toBe(SENTENCE);
    expect(warnings.length).toBe(2);
  });

  it('a validated manual result goes through the same guard as the API result', () => {
    const { result } = parseManualDetailedResult(
      JSON.stringify(item({ example_sentences: [{ fr: SENTENCE, ko: '', structure_fr: 'Indicatif présent', cefr_level: 'B1' }] })),
      SENTENCE
    );
    expect(guardDetailedResult(result!).example_sentences).toEqual([]);
  });

  it('extractJson finds the outermost object', () => {
    expect(extractJson('blah {"a":{"b":1}} blah')).toBe('{"a":{"b":1}}');
    expect(extractJson('no json here')).toBeNull();
  });
});
