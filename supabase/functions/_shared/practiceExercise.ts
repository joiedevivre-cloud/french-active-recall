// Pure logic for practice-session exercises (writing-practice "generate" v2
// and the detailed "correct" criteria). Imported by the Edge Function (Deno)
// AND by Vitest (src/features/practice/practiceExercise.test.ts). No Deno APIs.

export const GENERATE_V2_PROMPT_VERSION = 'writing-practice-v2';

/**
 * v2 exercise: the model FIRST analyzes the target construction
 * (target_analysis), then writes a Korean situation that can't be answered
 * naturally without it, a French question for 실전 회화 / Niveau 3, and a
 * model answer that uses it.
 */
export const GENERATE_V2_SCHEMA = {
  type: 'object',
  properties: {
    target_analysis: {
      type: 'object',
      properties: {
        construction: { type: 'string' },
        components_ko: { type: 'string' },
        what_forces_it_ko: { type: 'string' },
      },
      required: ['construction', 'components_ko', 'what_forces_it_ko'],
      additionalProperties: false,
    },
    situation_ko: { type: 'string' },
    prompt_ko: { type: 'string' },
    question_fr: { type: 'string' },
    model_answer_fr: { type: 'string' },
    prompt_fr_pattern: { type: 'string' },
  },
  required: ['target_analysis', 'situation_ko', 'prompt_ko', 'question_fr', 'model_answer_fr', 'prompt_fr_pattern'],
  additionalProperties: false,
};

export const VALIDATE_SCHEMA = {
  type: 'object',
  properties: {
    model_answer_uses_target: { type: 'boolean' },
    meaning_matches_prompt: { type: 'boolean' },
    target_needed: { type: 'boolean' },
    natural_b1_b2: { type: 'boolean' },
    issue_ko: { type: ['string', 'null'] },
  },
  required: ['model_answer_uses_target', 'meaning_matches_prompt', 'target_needed', 'natural_b1_b2', 'issue_ko'],
  additionalProperties: false,
};

export interface ExerciseValidation {
  model_answer_uses_target: boolean;
  meaning_matches_prompt: boolean;
  target_needed: boolean;
  natural_b1_b2: boolean;
  issue_ko: string | null;
}

export function validationPassed(v: ExerciseValidation | null | undefined): boolean {
  return !!v && v.model_answer_uses_target && v.meaning_matches_prompt && v.target_needed && v.natural_b1_b2;
}

export function buildGenerateV2Prompt(input: {
  expressionFr: string;
  mode: string;
  targetPattern: string | null;
  variation: string | null;
  avoidPrompts: string[];
  retryFeedback: string | null;
}): string {
  const target = input.targetPattern
    ? `TARGET CONSTRUCTION: "${input.targetPattern}" (one construction of the saved expression -- not its other grammar).`
    : 'TARGET CONSTRUCTION: the key construction of the saved expression (identify it yourself in target_analysis).';
  return [
    `You create one French production exercise for a Korean-speaking learner (B1~B2, living in Montreal). Saved expression: "${input.expressionFr}". ${target}`,
    `STEP 1 -- target_analysis: name the construction in standard notation (e.g. "lutter contre + groupe nominal", "profiter de + GN + pour + infinitif"), list its components and what each one is (Korean, French terms), and state what meaning in a situation FORCES this construction (what_forces_it_ko).`,
    `STEP 2 -- write prompt_ko: a natural Korean sentence/situation to express in French that CANNOT be expressed naturally without the target construction. Bad (for "lutter contre le stress"): "나는 매일 스트레스를 받는다" -- answerable without "lutter contre". Good: "나는 스트레스를 이겨내려고 매일 운동한다" -> "Je fais du sport tous les jours pour lutter contre le stress." Do not just translate the saved sentence or only swap a noun: vary subject (je/tu/il/nous/on...), tense (présent, passé composé, futur proche, conditionnel...), object, situation and sentence length.`,
    `situation_ko: the life domain in 2~6 Korean words (e.g. "직장 — 점심시간"). question_fr: ONE natural French question an interlocutor would ask that invites an answer using the construction, without giving it away (e.g. "Que fais-tu pour décompresser après le travail ?"). model_answer_fr: one natural B1~B2 everyday French answer to prompt_ko that USES the target construction (France/Québec usage, frequent collocations, no literary or awkward phrasing). prompt_fr_pattern: ${input.targetPattern ? `exactly "${input.targetPattern}"` : 'the construction from target_analysis'}.`,
    input.variation ? `VARIATION for this exercise: ${input.variation}.` : '',
    input.avoidPrompts.length ? `Do NOT reuse or closely paraphrase these earlier prompts: ${JSON.stringify(input.avoidPrompts.slice(0, 10))}.` : '',
    input.mode === 'speaking' ? 'This will be answered OUT LOUD: keep the expected answer to one spoken sentence (8~18 words).' : '',
    input.retryFeedback ? `A checker rejected your previous attempt: ${input.retryFeedback}. Fix exactly that.` : '',
    'Never fabricate facts about a specific real person.',
  ]
    .filter(Boolean)
    .join('\n');
}

export const VALIDATE_SYSTEM_PROMPT = `You check a generated French production exercise. Answer strictly:
- model_answer_uses_target: does model_answer_fr actually use the target construction (correct form, correct preposition/complement)?
- meaning_matches_prompt: does model_answer_fr express the meaning of prompt_ko (no missing/added key meaning)?
- target_needed: would a natural French rendering of prompt_ko require (or very strongly call for) the target construction? false if prompt_ko can be answered naturally without it (e.g. "나는 매일 스트레스를 받는다" does NOT need "lutter contre").
- natural_b1_b2: is model_answer_fr natural everyday B1~B2 French (not awkward, not overly literary)?
- issue_ko: if any is false, one short Korean sentence saying what to fix; otherwise null.`;

// ---- correction: detailed criteria -------------------------------------------

export const CRITERION_LEVELS = ['bien', 'partiel', 'a_revoir'] as const;

const CRITERION_SCHEMA = {
  type: 'object',
  properties: { level: { type: 'string', enum: [...CRITERION_LEVELS] }, note_ko: { type: 'string' } },
  required: ['level', 'note_ko'],
  additionalProperties: false,
};

/** Extra fields merged into the correction schema (writing + speaking). Fluidité / temps de réponse are NOT here -- they are measured client-side, never guessed by the model. */
export const CORRECTION_EXTRA_PROPERTIES = {
  criteria: {
    type: 'object',
    properties: {
      respect_consigne: CRITERION_SCHEMA,
      structure_grammaticale: CRITERION_SCHEMA,
      grammaire: CRITERION_SCHEMA,
      vocabulaire: CRITERION_SCHEMA,
      naturel: CRITERION_SCHEMA,
    },
    required: ['respect_consigne', 'structure_grammaticale', 'grammaire', 'vocabulaire', 'naturel'],
    additionalProperties: false,
  },
  stt_suspected_errors: {
    type: 'array',
    items: {
      type: 'object',
      properties: { heard: { type: 'string' }, likely_intended: { type: 'string' }, note_ko: { type: 'string' } },
      required: ['heard', 'likely_intended', 'note_ko'],
      additionalProperties: false,
    },
  },
  analysis_segments: {
    type: 'array',
    items: {
      type: 'object',
      properties: { text: { type: 'string' }, role: { type: 'string' }, label_fr: { type: 'string' }, note_ko: { type: 'string' } },
      required: ['text', 'role', 'label_fr', 'note_ko'],
      additionalProperties: false,
    },
  },
};

export function correctionExtraPrompt(input: { isSpeech: boolean; modelAnswerFr: string | null }): string {
  return [
    'criteria (each level bien/partiel/a_revoir + short Korean note): respect_consigne = did the answer do what prompt_ko asked; structure_grammaticale = was the TARGET construction used correctly (if the learner used another natural, correct expression instead, say so here -- grammaire can still be bien); grammaire = grammatical accuracy; vocabulaire = word choice; naturel = would a native speaker say it.',
    'analysis_segments: segment the corrected sentence (corrected_fr, or the learner answer if no correction needed) into consecutive pieces reproducing it exactly, role one of sujet/verbe/cod/coi/complement_prepositionnel/complement_circonstanciel/attribut/pronom_reflechi/autre, label_fr from: Sujet, Verbe, COD, COI, Groupe nominal, Groupe prépositionnel, Infinitif, Indicatif, Subjonctif, Complément de but, Complément de temps, Verbe pronominal (combine when useful, e.g. "Groupe prépositionnel — Complément de but").',
    input.modelAnswerFr ? `A reference model answer exists: "${input.modelAnswerFr}" -- it is ONE possible answer, never grade by matching it.` : '',
    input.isSpeech
      ? 'The answer comes from SPEECH RECOGNITION (transcript_raw, possibly edited by the learner). Separate recognition errors from real grammar errors: homophones / mis-segmented words that the learner very likely said correctly (e.g. "et" vs "est", "a" vs "à", "ces/ses/c\'est", missing liaison letters, wrong accents) go to stt_suspected_errors and are NOT counted as grammar errors. Only errors a speaker would actually produce go to grammar_errors etc. Never judge pronunciation.'
      : 'Written answer: stt_suspected_errors must be an empty array.',
  ]
    .filter(Boolean)
    .join(' ');
}
