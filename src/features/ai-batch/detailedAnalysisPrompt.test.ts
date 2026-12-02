import { describe, expect, it } from 'vitest';
import {
  buildSystemPrompt,
  DETAILED_PROMPT_VERSION,
  DETAILED_SYSTEM_PROMPT_EXTRA,
  LIGHT_SYSTEM_PROMPT_HEADER,
  TERMINOLOGY_RULES,
} from '../../../supabase/functions/_shared/prompts/detailedAnalysis';
import {
  ALTERNATIVE_SCHEMA,
  DETAILED_RESULT_ITEM_SCHEMA,
  GRAMMAR_POINT_SCHEMA,
  LIGHT_RESULT_ITEM_SCHEMA,
  STRUCTURE_COMPONENT_SCHEMA,
  VOCABULARY_ITEM_SCHEMA,
  PRONOUN_TRANSFORMATION_SCHEMA,
  EXAMPLE_SENTENCE_SCHEMA,
  KEY_WORD_USES_SCHEMA,
  KEY_WORD_USE_SCHEMA,
} from '../../../supabase/functions/_shared/detailedAnalysisSchema';
import { DETAILED_ANALYSIS_VERSION } from '@/features/ai-batch/applyAnalysisResult';

// "프롬프트, JSON Schema, 저장 로직, UI가 모두 일치해야 합니다" -- every field
// the schema forces the model to output must be explained by the prompt
// (otherwise strict mode makes the model fill it with guesses).

function mentions(prompt: string, field: string) {
  return prompt.includes(field);
}

describe('detailed-v3 prompt <-> schema consistency', () => {
  const detailed = buildSystemPrompt(1, true);

  it('describes every top-level detailed field', () => {
    for (const key of DETAILED_RESULT_ITEM_SCHEMA.required) {
      expect(mentions(detailed, key), key).toBe(true);
    }
  });

  it('describes every grammar point / alternative / vocabulary / structure field', () => {
    for (const key of [
      ...GRAMMAR_POINT_SCHEMA.required,
      ...ALTERNATIVE_SCHEMA.required,
      ...VOCABULARY_ITEM_SCHEMA.required,
      ...STRUCTURE_COMPONENT_SCHEMA.required,
    ]) {
      expect(mentions(detailed, key), key).toBe(true);
    }
  });

  it('light prompt describes every light field and does not ask for detailed-only fields', () => {
    const light = buildSystemPrompt(5, false);
    for (const key of LIGHT_RESULT_ITEM_SCHEMA.required) expect(mentions(light, key), key).toBe(true);
    expect(light).not.toContain('grammar_points');
  });

  it('saved analysis_version matches the prompt version', () => {
    expect(DETAILED_ANALYSIS_VERSION).toBe(DETAILED_PROMPT_VERSION);
  });
});

describe('French grammar terminology rule', () => {
  it('applies to both light and detailed prompts', () => {
    expect(LIGHT_SYSTEM_PROMPT_HEADER).toContain(TERMINOLOGY_RULES);
    expect(buildSystemPrompt(1, true)).toContain(TERMINOLOGY_RULES);
  });

  it('lists the standard terms from the spec', () => {
    for (const term of [
      'groupe nominal (GN)',
      'indicatif',
      'subjonctif',
      'proposition indépendante',
      'proposition principale',
      'proposition subordonnée',
      'infinitif',
      'verbe pronominal',
      'préposition',
      'accord en genre et en nombre',
    ]) {
      expect(TERMINOLOGY_RULES).toContain(term);
    }
  });
});

describe('false-error and contradiction rules are in the prompt', () => {
  it('forbids sentence_error on a correct sentence (the fatigue/apprendre false warnings)', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toMatch(/corrected_fr is null[^.]*MUST be null/);
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('la fatigue');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('apprendre');
  });

  it('requires grammar_points[0] to be the core construction and covers the spec examples', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain("grammar_points[0] MUST be the core_pattern's construction");
    for (const p of ['continuer à', 'se rendre compte que', 'se mettre à', 'malgré', 'bien que', 'même si', 'pourtant', 'en dépit de']) {
      expect(DETAILED_SYSTEM_PROMPT_EXTRA, p).toContain(p);
    }
  });
});

describe('detailed-v4 additions (multi-construction, accuracy, examples, pronouns, key word)', () => {
  it('describes every new nested v4 field', () => {
    for (const key of [
      ...PRONOUN_TRANSFORMATION_SCHEMA.required,
      ...EXAMPLE_SENTENCE_SCHEMA.required,
      ...KEY_WORD_USES_SCHEMA.required,
      ...KEY_WORD_USE_SCHEMA.required,
    ]) {
      expect(mentions(DETAILED_SYSTEM_PROMPT_EXTRA, key), key).toBe(true);
    }
  });

  it('asks for one card per learnable construction, with the spec example', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('1 to 4');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('répondre à + groupe nominal (GN)');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('One construction per card');
  });

  it('forbids narrowing a construction\'s range of use (prendre la peine de)', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toMatch(/Never restrict it to a narrower context than real usage/);
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('Merci d\'avoir pris la peine de');
  });

  it('asks for 5-6 varied examples and forbids forcing a structure', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('5 to 6');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).not.toContain('EXACTLY 2');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('never force a tense or structure');
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('Changing only the subject or the noun is NOT a new variation');
  });

  it('only offers a pronoun transformation when natural', () => {
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain("Elle prend la peine d'y répondre.");
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toMatch(/pronoun_transformation: ONLY when/);
    expect(DETAILED_SYSTEM_PROMPT_EXTRA).toContain('Never force it.');
  });

  it('keeps every v3 instruction (additive change)', () => {
    for (const s of [
      'core_pattern: FIND THIS FIRST',
      'structure_components: 2 to 7',
      'sentence_structure: ONLY if',
      'incorrect_example: {fr, reason_ko}',
      'alternatives: 0 to 4',
      'learning_tips: 0 to 2',
      'sentence_error: ONLY a real error',
      'common_mistakes: 0 to 3',
      'similar_expressions: 0 to 3',
    ]) {
      expect(DETAILED_SYSTEM_PROMPT_EXTRA, s).toContain(s);
    }
  });

  it('"AI 분석" and "AI 다시 분석" share one prompt: detailed prompt is deterministic for one sentence', () => {
    expect(buildSystemPrompt(1, true)).toBe(buildSystemPrompt(1, true));
    expect(DETAILED_PROMPT_VERSION).toBe('detailed-v4');
  });
});
