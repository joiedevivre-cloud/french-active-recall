// Pure logic for the `roleplay` Edge Function (Simulation orale). Imported
// by the Deno function AND by Vitest (src/features/roleplay/*.test.ts).
// No Deno APIs here.
//
// Provenance is the core rule of this feature: text from the learner's
// textbook ("original") and anything an AI produced ("ai") are never mixed.
// The analyzer may only *transcribe* the source; every helper below that
// produces new French tags it as AI output, and verbatimCheck() catches an
// analyzer that "fixed" or invented a line while claiming it was original.

export const ROLEPLAY_MODEL_DEFAULT = 'gpt-4o-mini';
export const ERROR_TYPES = [
  'article',
  'préposition',
  'conjugaison',
  'temps verbal',
  'accord',
  'pronom',
  'vocabulaire',
  'structure de phrase',
  'prononciation',
  'compréhension',
  'expression naturelle',
] as const;
export type ErrorType = (typeof ERROR_TYPES)[number];

const S = (d?: string) => (d ? { type: 'string', description: d } : { type: 'string' });
const NS = { type: ['string', 'null'] };
import { EXAMPLE_MAX, collectExamples, pickVariedExamples, sameSkeleton, type CollectedExamples, type ExampleAccessors } from './exampleQuality.ts';

const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const arr = (items: unknown) => ({ type: 'array', items });

// ---------------------------------------------------------------------------
// analyze: textbook pages / pasted text -> structured dialogue (for review)
// ---------------------------------------------------------------------------

export const ANALYZE_SCHEMA = obj({
  title: S(),
  topic: S('French topic label, e.g. "Chez l\'optométriste"'),
  category: S('one of: optometrist, dentist, pediatrician, or a short snake_case key for another theme'),
  situation_ko: S(),
  cefr_level: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
  communicative_goals_ko: arr(S()),
  roles: arr(obj({ key: S('A, B, C...'), name: S(), role_label: S(), description_ko: S() })),
  was_reordered: { type: 'boolean' },
  reorder_note_ko: NS,
  turns: arr(
    obj({
      speaker_key: S(),
      source_position: { type: ['integer', 'null'], description: '1-based order as printed in the source; null if the source had no order' },
      original_text: { type: ['string', 'null'], description: 'EXACT text as printed/pasted. null when illegible.' },
      illegible: { type: 'boolean' },
      corrected_text: { type: ['string', 'null'], description: 'only if the original has a typo/OCR error; else null' },
      translation_ko: S(),
      is_question: { type: 'boolean' },
      answered_by_index: { type: ['integer', 'null'], description: '0-based index in THIS turns array of the turn that answers it' },
      importance: { type: 'integer', enum: [1, 2, 3] },
    })
  ),
  required_items: arr(
    obj({
      turn_index: { type: ['integer', 'null'] },
      purpose_ko: S(),
      from_source: { type: 'boolean', description: 'true = this question/line is in the source; false = an extra practice item you suggest' },
      question_fr: NS,
    })
  ),
  key_expressions: arr(
    obj({
      expression_fr: S('a reusable chunk, e.g. "avoir tendance à + infinitif"'),
      expression_ko: S(),
      structure: S(),
      turn_index: { type: ['integer', 'null'], description: 'turn where it appears; null if it is an extra recommendation not in the source' },
      grammar_note_ko: S(),
      collocations: arr(S()),
      contrast_note_ko: NS,
      cefr_level: S(),
      priority: { type: 'integer', enum: [1, 2, 3] },
      category: S(),
    })
  ),
  vocabulary: arr(obj({ text_fr: S(), text_ko: S(), in_source: { type: 'boolean' } })),
  grammar_structures: arr(obj({ structure: S(), note_ko: S() })),
  pronunciation_focus: arr(S()),
});

export function buildAnalyzeSystemPrompt(opts: { hasImages: boolean; hasPdf: boolean }): string {
  return [
    'You analyze a French-as-a-second-language textbook dialogue for a Korean-speaking learner in Québec (A2–B2, preparing the Francisation oral exam).',
    opts.hasImages || opts.hasPdf
      ? 'The source is attached as page image(s)/PDF. Read every dialogue line. Copy each line into original_text EXACTLY as printed (same words, accents, punctuation). If any part of a line cannot be read with confidence, set original_text to null and illegible=true -- NEVER guess, complete or invent a line.'
      : 'The source is pasted text. Copy each line into original_text EXACTLY as it appears in the pasted text (character for character, without the speaker label). Never rephrase.',
    'If you notice a typo, put the fix in corrected_text; never change original_text. If the exercise is a "remettez le dialogue dans l\'ordre" task, keep source_position = printed order and output turns in the CORRECT conversational order, set was_reordered=true and explain in reorder_note_ko.',
    'Roles: use the real speaker names/roles (e.g. Optométriste / Patient, Dentiste / Patient, Pédiatre / Parent). speaker_key = A, B, C...',
    'required_items: list EVERY question and every line a role-play must not skip, in order (from_source=true, turn_index set). You may add a few extra practice items (from_source=false, question_fr set, turn_index null) -- they will be stored as AI additions, separately.',
    'key_expressions: prefer reusable chunks (avoir du mal à + inf., se plaindre de, souffrir de, se faire + inf., en fin de journée...) over single words. turn_index MUST point to the line that really contains it; for an extra recommendation not present in the text use turn_index=null. Number: proportional to length and usefulness (roughly 6–25).',
    'Translations and explanations in Korean. Grammar terms in standard French (subjonctif, infinitif, COD, COI...). This is language learning only, never medical advice.',
  ].join('\n');
}

export interface AnalyzedTurnLike {
  original_text: string | null;
  illegible?: boolean;
}

function squash(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[’`´]/g, "'")
    .replace(/[«»“”]/g, '"')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * For PASTED text only: a turn claimed as original must really occur in the
 * source. Returns, per turn, whether it must be flagged "확인 필요". Image /
 * PDF sources can't be checked mechanically (the source is pixels) -- there
 * the analyzer's own illegible flag is all we have, and the UI asks the
 * learner to confirm every line before saving.
 */
export function verbatimCheck(sourceText: string, turns: AnalyzedTurnLike[]): boolean[] {
  const src = squash(sourceText);
  return turns.map((t) => {
    if (t.illegible || t.original_text === null) return true;
    const line = squash(t.original_text);
    if (!line) return true;
    return !src.includes(line);
  });
}

// ---------------------------------------------------------------------------
// examples: application sentences for one key expression (always AI)
// ---------------------------------------------------------------------------
/** CEFR levels an example may be rated at (each sentence on its own). */
export const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

export const EXAMPLES_PROMPT_VERSION = 'examples-v3';

/** Filled FIRST: the analysis every example must be consistent with. */
export const EXPRESSION_PROFILE_SCHEMA = obj({
  base_form: S('infinitive / canonical form, e.g. "s\'accompagner de"'),
  part_of_speech: S('French term: locution verbale, verbe pronominal, conjonction de subordination...'),
  verb_type: { type: 'string', enum: ['transitif direct', 'transitif indirect', 'intransitif', 'pronominal', 'non verbal'] },
  construction: S('canonical construction in French terms, e.g. "s\'accompagner de + groupe nominal (GN)"'),
  meanings_ko: arr(S('each real meaning in Korean, most frequent first')),
  typical_subjects: arr(S('what kind of subject it really takes, e.g. "une décision, un changement (chose)"')),
  typical_complements: arr(S()),
  preposition_rule: S('required préposition and its use, or "aucune"'),
  register_ko: S('구어/문어, 격식 차이 (Korean)'),
  natural_contexts_ko: arr(S()),
  unnatural_contexts_ko: arr(S('situations / meanings where it must NOT be used')),
  confusables: arr(obj({ expression_fr: S(), meaning_ko: S(), construction: S() })),
});

export const EXAMPLES_SCHEMA = obj({
  profile: EXPRESSION_PROFILE_SCHEMA,
  topic_fit: obj({
    fits: { type: 'boolean', description: 'false when the chosen situations do not suit this expression' },
    reason_ko: S('why not, and which context was used instead; empty when fits'),
  }),
  examples: arr(
    obj({
      text_fr: S(),
      text_ko: S('faithful, natural Korean translation of THIS sentence'),
      structure_fr: S('the grammatical frame of this sentence in French grammar terms only'),
      cefr_level: { type: 'string', enum: [...CEFR_LEVELS] },
      is_quebec: { type: 'boolean' },
      topic: S(),
      expression_span: S('the exact characters of text_fr that realize the key expression (as conjugated), copied verbatim'),
      self_check: obj({
        grammar_ok: { type: 'boolean' },
        expression_used_correctly: { type: 'boolean' },
        natural_ok: { type: 'boolean' },
        translation_ok: { type: 'boolean' },
        structure_unique: { type: 'boolean' },
      }),
    })
  ),
  contrast: {
    anyOf: [
      { type: 'null' },
      obj({
        title_ko: S(),
        items: arr(
          obj({
            expression_fr: S(),
            meaning_ko: S(),
            structure_fr: S('construction in French terms'),
            usage_ko: S('자연스러운 사용 상황'),
            example_fr: S('a sentence a native speaker would really say'),
            example_ko: S(),
            difference_ko: S('difference from the other expressions of the card'),
            common_error_ko: S('typical learner mistake, with the wrong form'),
            register_ko: S('공식적 표현 / 일상 표현 차이'),
            variety: { type: 'string', enum: ['standard', 'quebec', 'both'] },
          })
        ),
      }),
    ],
  },
});

export const EXAMPLES_SYSTEM_PROMPT =
  'You are at once a native French linguist (Québec French and standard French), an FLE teacher, a CEFR assessor and a grammar and meaning proofreader. You write example sentences a Korean-speaking learner can memorize and say as is in real life in Québec. Grammar terms in French only. Output JSON only.';

export const CEFR_DESCRIPTORS: Record<string, string> = {
  A1: 'basic words, short simple sentences',
  A2: 'everyday basic sentences',
  B1: 'practical sentences explaining a reason, a situation, an experience or an opinion',
  B2: 'conditions, hypotheses, logical connectors, detailed opinions',
  C1: 'complex reasoning and subtle nuances',
  C2: 'precise, wide-ranging, refined language',
};

export function buildExamplesPrompt(input: {
  expressionFr: string;
  structure: string | null;
  sourceSentence: string | null;
  meaningKo?: string | null;
  level: string;
  topics: string[];
  count: number;
  avoid: string[];
  withContrast: boolean;
  /** regeneration: examples already accepted -- their frames must not be reused */
  keptFrames?: string[];
  /** regeneration: sentences the reviewer rejected, with the reason -- do not repeat those mistakes */
  rejected?: { text_fr: string; reason_ko: string }[];
}): string {
  return [
    `Generate ${input.count} NEW French example sentences that use the key expression. Target level: ${input.level} (${CEFR_DESCRIPTORS[input.level] ?? ''}).`,
    `Key expression: "${input.expressionFr}"${input.structure ? ` (pattern: ${input.structure})` : ''}${input.meaningKo ? ` — meaning: ${input.meaningKo}` : ''}.`,
    input.sourceSentence ? `It came from this textbook sentence (do NOT repeat it or paraphrase it closely): "${input.sourceSentence}".` : '',
    input.topics.length ? `Preferred situations: ${input.topics.join(', ')}.` : 'Situations: real ones from hôpital, école, travail, banque, logement, magasin, vie quotidienne, voyage, famille, santé, services publics.',
    '',
    'STEP 1 — profile (fill it BEFORE writing any sentence): base form, part of speech, transitif / intransitif / pronominal, construction, every real meaning, the subjects and complements it really combines with, the préposition rule, register (spoken vs written), where it is natural, where it is NOT, and the look-alike expressions it must not be confused with.',
    '',
    'STEP 2 — sentences. Priorities, in this order: (1) exact meaning, (2) native naturalness, (3) grammar, (4) usable in a real situation, (5) the target level, (6) the chosen situation.',
    '1. Meaning first: use the key expression ONLY in a meaning listed in the profile, with its construction and its typical subjects/complements. Never use a look-alike expression\'s meaning. Example: "s\'accompagner de" = something comes with something ("Cette promotion s\'accompagne de nouvelles responsabilités."); "Nous nous accompagnons de nos collations au travail" for "we bring our snacks" is WRONG -- that is "Nous apportons nos collations au travail" (accompagner qqn, être accompagné de qqn, aller avec qqn, apporter, emporter are different expressions).',
    '2. Naturalness: something a native speaker really says in that situation, with correct collocations and register. No calque from Korean or English, no textbook-stiff or invented-sounding sentence, no rare word. A sentence that is grammatically possible but that natives hardly say is NOT acceptable.',
    '3. Situation: never bend the meaning to fit the chosen situation. If the expression does not naturally occur in the chosen situations, set topic_fit.fits=false, say why in topic_fit.reason_ko (Korean) and use natural contexts instead.',
    '4. Varied grammar: each example puts the key expression in a DIFFERENT grammatical frame, chosen among what is natural for THIS expression and level: affirmative / négative / interrogative; présent, passé composé, imparfait, futur, conditionnel, subjonctif after a trigger, impératif; subordonnée (quand, parce que, si, pour que), relative; pronoms COD / COI / en / y; real conversational turns. Never force a form that is unnatural for the expression. Changing only the subject, a noun, a place or an adjective is NOT a new frame.',
    '5. Level: fit the target level through structure and common vocabulary; never add hard words just to raise the level. cefr_level is your estimate for EACH sentence (target ±1).',
    '6. structure_fr names the frame in French grammar terms only (e.g. "passé composé + négation ne… jamais", "si + imparfait, conditionnel présent"); all different.',
    '7. text_ko: faithful (tense, negation, modality, who does what, nuance) and natural Korean, translation only.',
    '8. Grammar terms anywhere in the output are French only; never Korean grammar terms, never both.',
    '9. is_quebec=true only for a genuinely Québécois usage (and add "(퀘벡 구어)" in text_ko). expression_span = the exact substring of text_fr realizing the key expression.',
    input.avoid.length ? `10. Do not duplicate or closely paraphrase any existing example: ${input.avoid.slice(0, 40).map((a) => `"${a}"`).join('; ')}.` : '',
    input.keptFrames?.length ? `11. Already accepted frames -- use a frame NOT in this list: ${input.keptFrames.map((f) => `"${f}"`).join('; ')}.` : '',
    input.rejected?.length
      ? `12. An independent reviewer REJECTED these sentences; do not repeat the problems: ${input.rejected.slice(0, 12).map((r) => `"${r.text_fr}" (${r.reason_ko || 'rejected'})`).join('; ')}.`
      : '',
    '',
    'SELF-CHECK BEFORE OUTPUT: for each sentence verify (a) grammar incl. agreement, élision, pronoun position and mood after its trigger, (b) the key expression keeps its real meaning and construction, (c) a native speaker would really say it, (d) text_ko is faithful, (e) its frame differs from every other sentence. Rewrite any sentence that fails; mark a flag false only if you could not fix it. An independent reviewer will check every sentence afterwards.',
    input.withContrast
      ? 'contrast: a comparison card of 3–5 expressions a learner REALLY confuses with this one (look-alike form or close meaning), the key expression included. For each: expression_fr, meaning_ko, structure_fr, usage_ko, a natural example (example_fr / example_ko), difference_ko, common_error_ko (the typical wrong form), register_ko (formel vs courant), variety (standard / quebec / both). null if there is no real confusion.'
      : 'contrast: null.',
  ]
    .filter((l) => l !== null && l !== undefined)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export interface CheckedExample {
  text_fr: string;
  text_ko: string;
  structure_fr: string;
  cefr_level: string;
  is_quebec: boolean;
  topic: string;
  expression_span: string;
}

// deno-lint-ignore no-explicit-any
type RawExample = any;
const RAW_EXAMPLE: ExampleAccessors<RawExample> = {
  text: (e) => (typeof e?.text_fr === 'string' ? e.text_fr : ''),
  frame: (e) => (typeof e?.structure_fr === 'string' ? e.structure_fr : ''),
  check: (e) => e?.self_check,
};

export function toCheckedExample(e: RawExample, level: string): CheckedExample {
  return {
    text_fr: String(e.text_fr).trim(),
    text_ko: typeof e.text_ko === 'string' ? e.text_ko.trim() : '',
    structure_fr: typeof e.structure_fr === 'string' ? e.structure_fr.trim().slice(0, 160) : '',
    cefr_level: (CEFR_LEVELS as readonly string[]).includes(e.cefr_level) ? e.cefr_level : level,
    is_quebec: e.is_quebec === true,
    topic: typeof e.topic === 'string' ? e.topic.trim().slice(0, 60) : '',
    expression_span: typeof e.expression_span === 'string' ? e.expression_span.trim().slice(0, 120) : '',
  };
}

/**
 * Keeps only examples that passed the model's own check, are new, and whose
 * grammatical frame isn't already used by another kept example (a sentence
 * that only swaps the subject or a noun has the same frame).
 */
export function filterExamples(raw: unknown, opts: { avoid: string[]; level: string }): CheckedExample[] {
  const list = Array.isArray(raw) ? raw : [];
  return pickVariedExamples(list, RAW_EXAMPLE, { avoidTexts: opts.avoid }).map((e) => toCheckedExample(e, opts.level));
}

/** Same filter + bounded top-up calls (see _shared/exampleQuality.ts). */
export async function collectRoleplayExamples(
  first: unknown,
  more: (need: number, kept: CheckedExample[]) => Promise<unknown>,
  opts: { avoid: string[]; level: string; count: number }
): Promise<CollectedExamples<CheckedExample>> {
  const toList = (x: unknown) => (Array.isArray(x) ? x : []).filter((e) => typeof e?.text_fr === 'string');
  const out = await collectExamples<RawExample>(toList(first), RAW_EXAMPLE, async (need, kept) => toList(await more(need, kept.map((k) => toCheckedExample(k, opts.level)))), {
    avoidTexts: opts.avoid,
    target: Math.min(opts.count, EXAMPLE_MAX),
  });
  return { ...out, examples: out.examples.map((e) => toCheckedExample(e, opts.level)) };
}

export { sameSkeleton };

// ---------------------------------------------------------------------------
// variants: several natural ways to say the same line (always AI)
// ---------------------------------------------------------------------------
export const VARIANTS_SCHEMA = obj({
  variants: arr(
    obj({ text_fr: S(), text_ko: S(), structure: S(), usage_ko: S(), register_ko: S(), level: S(), difference_ko: S(), is_quebec: { type: 'boolean' } })
  ),
});

export function buildVariantsPrompt(input: { questionFr: string | null; lineFr: string; count: number; avoid: string[] }): string {
  return [
    'A Korean-speaking learner (A2–B2, Québec) memorized a textbook line and tends to repeat only what they know. Offer other natural ways to express the SAME communicative intent.',
    input.questionFr ? `Context (the other person asked): "${input.questionFr}"` : '',
    `Textbook line: "${input.lineFr}"`,
    `Give ${input.count} alternatives. For each: Korean meaning, the grammar structure, when to use it (usage_ko), naturalness/register in conversation (register_ko, e.g. "구어체, 매우 자연스러움" / "격식"), CEFR level, and how its nuance differs from the textbook line (difference_ko).`,
    'The "structure" field and any grammar term in usage_ko / register_ko / difference_ko are French grammar terminology only (subjonctif, conditionnel, COD, proposition relative...), never Korean grammar terms and never both.',
    'Rules: every alternative must be correct French. Do NOT claim one form is "more common" or "used more" unless that is well established; describe nuance instead. Several forms can be equally correct (e.g. "Mon père a de l\'astigmatisme" / "Mon père est astigmate" / "Mon père souffre d\'astigmatisme").',
    input.avoid.length ? `Avoid repeating: ${input.avoid.slice(0, 30).map((a) => `"${a}"`).join('; ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------------
// feedback: one role-play answer
// ---------------------------------------------------------------------------
export const CORRECTION_MODES = ['all', 'important', 'natural', 'new_expression', 'on_request', 'end', 'none'] as const;
export type CorrectionMode = (typeof CORRECTION_MODES)[number];

export const FEEDBACK_SCHEMA = obj({
  communicative_ok: { type: 'boolean', description: 'the answer appropriately answers / performs this turn, even if worded differently' },
  is_correct_french: { type: 'boolean' },
  corrected_fr: { type: ['string', 'null'], description: 'null when the answer is already correct' },
  closer_to_original_fr: NS,
  natural_alternatives: arr(obj({ text_fr: S(), text_ko: S() })),
  errors: arr(obj({ type: { type: 'string', enum: [...ERROR_TYPES] }, wrong: S(), right: S(), note_ko: S() })),
  explanation_ko: S(),
  used_key_expressions: arr(S()),
  new_expression: { anyOf: [{ type: 'null' }, obj({ text_fr: S(), text_ko: S() })] },
});

export function buildFeedbackSystemPrompt(mode: CorrectionMode): string {
  const modeLine: Record<CorrectionMode, string> = {
    all: 'Report EVERY grammar error.',
    important: 'Report only important errors (ones that change meaning or are basic A2–B1 grammar); ignore minor slips.',
    natural: 'Report errors AND give 2–3 natural conversational alternatives.',
    new_expression: 'Report errors and ALWAYS teach exactly one new useful expression in new_expression.',
    on_request: 'The learner explicitly asked for a correction: report errors.',
    end: 'Report every error (this is the end-of-session review).',
    none: 'Report errors (stored for later; not shown now).',
  };
  return [
    'You are a Québec French teacher checking ONE answer in a textbook-based role-play. Learner: Korean speaker, A2–B2.',
    'Judge communicative_ok by meaning: an answer with different wording than the textbook can be fully correct. NEVER mark a correct, natural sentence as wrong just because it differs from the textbook line. If it is already correct and natural, corrected_fr=null and errors=[].',
    'Examples that are ALL correct answers (never errors): "Mon père a de l\'astigmatisme." / "Mon père est astigmate." / "Mon père souffre d\'astigmatisme." When the meaning fits and the French is correct, is_correct_french=true and errors=[] even if the textbook says it differently; put the textbook wording in closer_to_original_fr instead.',
    'The answer may be a speech-recognition transcript: ignore missing punctuation/capitals and hesitation words (euh, hum, mm). Do not judge pronunciation from text. When an "error" could be a mishearing of words that sound the same (opéré/opérer, sec/secs, et/est), still report it but add "(음성 인식 오류일 수 있음)" to note_ko.',
    'If the learner repairs the sentence themselves ("…, pardon, …"), judge the repaired version.',
    modeLine[mode],
    'closer_to_original_fr: the textbook line, lightly adapted to what the learner meant (or null if not useful). natural_alternatives: 0–3 items (2–3 when asked for natural expressions). explanation_ko: short Korean explanation of the most important point, e.g. "depuis 다음에는 de를 쓰지 않습니다". used_key_expressions: which of the given key expressions the learner actually used (exact strings from the list). Language-learning only; never give medical advice.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// check: free sentence production (expression applied in a new situation)
// ---------------------------------------------------------------------------
export const CHECK_SCHEMA = obj({
  uses_target: { type: 'boolean' },
  meaning_fits_task: { type: 'boolean' },
  is_correct_french: { type: 'boolean' },
  corrected_fr: NS,
  explanation_ko: S(),
  errors: arr(obj({ type: { type: 'string', enum: [...ERROR_TYPES] }, wrong: S(), right: S(), note_ko: S() })),
});

export const CHECK_SYSTEM_PROMPT =
  'You check a Korean-speaking French learner\'s sentence for a practice task. uses_target: the sentence correctly uses the target expression (any conjugation/person). meaning_fits_task: it does what the task asks. Different correct wordings are fine -- never "correct" an already-correct sentence (corrected_fr=null). Explain in Korean, briefly. Ignore missing punctuation (speech transcripts).';

// ---------------------------------------------------------------------------
// adapt: Mode 5 (Dialogue adaptatif)
// ---------------------------------------------------------------------------
export const ADAPT_SCHEMA = obj({
  scenario_ko: S(),
  turns: arr(obj({ turn_id: S(), text_fr: S(), text_ko: S() })),
  extra_questions: arr(obj({ text_fr: S(), text_ko: S(), purpose_ko: S() })),
});

export function buildAdaptPrompt(input: { aiRoleLabel: string; userRoleLabel: string; extraCount: number }): string {
  return [
    `Adapt a textbook role-play for practice. You speak as "${input.aiRoleLabel}"; the learner is "${input.userRoleLabel}".`,
    'For EACH given AI line (turn_id), write a variant that keeps the same communicative purpose, the same question type and the same key expressions, but changes concrete details (where it hurts, duration, symptoms, family history, past surgery, dates...). Keep it natural and at the same level. Return every turn_id given, in order.',
    `Also write ${input.extraCount} extra follow-up questions the ${input.aiRoleLabel} could naturally ask afterwards, reusing the key expressions.`,
    'scenario_ko: one Korean sentence describing the changed situation, so the learner can answer consistently. Language-learning only.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// evaluate: end-of-session assessment (a learning estimate, never official)
// ---------------------------------------------------------------------------
const CRIT = obj({ score: { type: ['number', 'null'] }, max: { type: 'number' }, comment_ko: S() });
export const EVALUATE_SCHEMA = obj({
  evidence_sufficient: { type: 'boolean', description: 'false if too few/too short answers to estimate a level' },
  criteria: obj({
    grammar: CRIT,
    vocabulary: CRIT,
    comprehension: CRIT,
    fluency: CRIT,
    interaction: CRIT,
    pronunciation: CRIT,
  }),
  cefr_estimate: NS,
  quebec_scale_estimate: { type: ['integer', 'null'], description: 'Échelle québécoise 1–12, null if evidence insufficient' },
  rationale_ko: S(),
  well_used_expressions: arr(S()),
  recurring_errors: arr(obj({ type: { type: 'string', enum: [...ERROR_TYPES] }, example: S(), fix: S() })),
  more_natural: arr(obj({ learner: S(), better: S() })),
  corrections: arr(obj({ learner: S(), corrected: S(), explanation_ko: S() })),
  next_review_ko: arr(S()),
});

export const EVALUATE_SYSTEM_PROMPT = [
  'You assess a Korean-speaking learner\'s French role-play (Québec Francisation oral exam preparation). Input: the textbook dialogue, the learner\'s answers (often speech-recognition transcripts), and which required items were completed.',
  'Rubric: grammar 20, vocabulary/expressions 20, comprehension & appropriateness 20, fluency 15, interaction 15, pronunciation 10.',
  'PRONUNCIATION: you only have text. Unless the input says acoustic_analysis=true, set pronunciation.score=null and say in comment_ko that pronunciation was not evaluated. Fluency can only be judged from the text (hesitation words, self-corrections) -- say so.',
  'If the evidence is thin (few or very short answers), set evidence_sufficient=false and cefr_estimate=null, quebec_scale_estimate=null. Never present an estimate as an official result.',
  'Reciting memorized textbook lines well is NOT evidence of B2. Base the level mainly on answers with context "adapted" or "extra" (new questions / changed situations) and on answers that differ from the textbook line; say in rationale_ko how many such answers there were.',
  'corrections: list each answer that had errors with a corrected version (for end-of-session correction). Answers in Korean except French examples.',
].join('\n');

export interface EvaluationLike {
  evidence_sufficient: boolean;
  criteria: Record<string, { score: number | null; max: number; comment_ko: string }>;
  cefr_estimate: string | null;
  quebec_scale_estimate: number | null;
  [k: string]: unknown;
}

/**
 * Server-side guard, applied after the model answers: no pronunciation score
 * without real acoustic analysis (this app has none), no level estimate
 * without sufficient evidence, scores clamped to their max. The total is
 * computed here, over the criteria that were actually scored.
 */
/** Minimum answers to new questions / changed situations before a B2+ (Échelle 7+) estimate is kept. */
export const MIN_NOVEL_ANSWERS_FOR_B2 = 2;

export function sanitizeEvaluation<T extends EvaluationLike>(
  ev: T,
  opts: { acousticAnalysis: boolean; novelAnswers?: number }
): T & { total: { score: number; max: number }; disclaimer_ko: string } {
  const criteria: EvaluationLike['criteria'] = {};
  let score = 0;
  let max = 0;
  for (const [k, c] of Object.entries(ev.criteria)) {
    let s = typeof c.score === 'number' && Number.isFinite(c.score) ? Math.max(0, Math.min(c.max, c.score)) : null;
    let comment = c.comment_ko;
    if (k === 'pronunciation' && !opts.acousticAnalysis) {
      s = null;
      comment = '발음은 평가하지 않았습니다 (실제 음성 분석 데이터가 없음 — 음성 인식 텍스트만으로는 발음 점수를 낼 수 없어요).';
    }
    if (k === 'fluency' && !opts.acousticAnalysis && !comment.startsWith('[텍스트 기준]')) {
      comment = `[텍스트 기준] 머뭇거림·자기 수정 등 글로 보이는 것만 반영했고, 말 속도·억양 같은 음향적 유창성은 평가하지 않았습니다. ${comment}`;
    }
    criteria[k] = { score: s, max: c.max, comment_ko: comment };
    if (s !== null) {
      score += s;
      max += c.max;
    }
  }
  const sufficient = ev.evidence_sufficient;
  let cefr = sufficient ? ev.cefr_estimate : null;
  let quebec = sufficient && typeof ev.quebec_scale_estimate === 'number' ? Math.max(1, Math.min(12, Math.round(ev.quebec_scale_estimate))) : null;
  let rationale = typeof ev.rationale_ko === 'string' ? ev.rationale_ko : '';
  // memorized lines alone never support B2+: drop such an estimate without enough new-situation answers
  if (typeof opts.novelAnswers === 'number' && opts.novelAnswers < MIN_NOVEL_ANSWERS_FOR_B2 && ((cefr && /^(B2|C1|C2)/.test(cefr)) || (quebec !== null && quebec >= 7))) {
    cefr = null;
    quebec = null;
    rationale = `${rationale} (새 질문·변형 상황 답변이 ${opts.novelAnswers}개뿐이라 B2 이상 추정은 하지 않았어요 — 외운 원문을 잘 말하는 것만으로는 B2 근거가 되지 않아요.)`.trim();
  }
  return {
    ...ev,
    criteria,
    rationale_ko: rationale,
    cefr_estimate: cefr,
    quebec_scale_estimate: quebec,
    total: { score: Math.round(score * 10) / 10, max },
    disclaimer_ko: '학습용 추정치이며 공식 시험 성적이 아닙니다. CEFR·퀘벡 12단계 추정은 공식 평가가 아닙니다.',
  };
}

// ---------------------------------------------------------------------------
// pronunciation: focus words (AI-generated reference, labeled as such)
// ---------------------------------------------------------------------------
export const PRONUNCIATION_SCHEMA = obj({
  words: arr(obj({ word: S(), ipa: S(), syllables: S('e.g. "as·tig·ma·tisme"'), features_ko: S(), liaison_ko: NS, hangul: S(), example_fr: NS })),
});
export const PRONUNCIATION_SYSTEM_PROMPT =
  'For each French word or expression, give standard IPA, syllable split, the key pronunciation features a Korean speaker gets wrong (features_ko), liaison/enchaînement notes when relevant (liaison_ko, else null), an approximate Hangul reading (hangul), and example_fr = the given sentence from the dialogue that contains it (copy exactly) or null. Korean explanations.';

// ---------------------------------------------------------------------------
// word (a word / phrase the learner tapped in a sentence; nothing stored)
// ---------------------------------------------------------------------------
/** Grammar terms are shown in French only (no Korean grammar terms). */
export const WORD_POS = ['verbe', 'nom', 'adjectif', 'adverbe', 'pronom', 'préposition', 'conjonction', 'article', 'déterminant', 'interjection', 'numéral', 'locution'] as const;
export const WORD_PROMPT_VERSION = 'word-v2';
export const WORD_SCHEMA = obj({
  lemma: S('dictionary form: verb infinitive, noun singular, adjective masculine singular; for a phrase its dictionary form'),
  part_of_speech: { type: 'string', enum: [...WORD_POS] },
  gender: { type: ['string', 'null'], enum: ['m', 'f', null] },
  meaning_ko: S('short general Korean meaning(s) of the lemma'),
  context_meaning_ko: S('what it means in THIS sentence, in Korean'),
  form_note_ko: { type: ['string', 'null'], description: 'note on the selected form, null when it is the base form; grammar terms in French only' },
});
export const WORD_SYSTEM_PROMPT = [
  'A Korean-speaking French learner tapped a word or a short phrase inside a French sentence. Analyse it AS USED IN THAT SENTENCE (the same word can mean something else in another sentence).',
  'Return: its dictionary form (lemma); part of speech from the French enum; gender for nouns (m/f, else null); a short general Korean meaning; the Korean meaning in this context; a short note on the form when it is inflected or elided, else null.',
  'Grammar terminology must be French only, e.g. "présent de l\'indicatif, 1re personne du singulier", "participe passé", "élision de le". Never write Korean grammar terms (no 동사, 직설법, 현재형, 남성 명사...) and never give both. The note may otherwise be in Korean.',
  'Do not give IPA, syllables or a Hangul reading. JSON only.',
].join('\n');

export interface WordInfo {
  lemma: string;
  part_of_speech: string;
  gender: 'm' | 'f' | null;
  meaning_ko: string;
  context_meaning_ko: string;
  form_note_ko: string | null;
}

/** Trims and bounds what the model returned. */
export function sanitizeWordInfo(raw: unknown, selected: string): WordInfo {
  // deno-lint-ignore no-explicit-any
  const r = (raw ?? {}) as any;
  const t = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const pos = t(r.part_of_speech, 20);
  return {
    lemma: t(r.lemma, 80) || selected,
    part_of_speech: (WORD_POS as readonly string[]).includes(pos) ? pos : 'locution',
    gender: r.gender === 'm' || r.gender === 'f' ? r.gender : null,
    meaning_ko: t(r.meaning_ko, 200),
    context_meaning_ko: t(r.context_meaning_ko, 300),
    form_note_ko: t(r.form_note_ko, 200) || null,
  };
}

/**
 * Server cache key: same word in the same sentence -> same key; a different
 * sentence -> a different key (separate analysis). Case, accents-encoding
 * (NFC), curly apostrophes and spacing don't matter.
 */
export function wordCacheKey(word: string, sentence: string): string {
  const norm = (x: string) => x.normalize('NFC').replace(/[’ʼ‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  return `${WORD_PROMPT_VERSION}|${norm(word)}|${norm(sentence)}`;
}

// ---------------------------------------------------------------------------
// vocab: thematic vocabulary for a new category (AI, stored separately)
// ---------------------------------------------------------------------------
export const VOCAB_SCHEMA = obj({
  category_label: S(),
  items: arr(
    obj({ section: { type: 'string', enum: ['symptom', 'condition', 'treatment', 'question', 'other'] }, text_fr: S(), text_ko: S(), example_fr: S(), example_ko: S() })
  ),
});
export function buildVocabPrompt(topic: string, existing: string[]): string {
  return [
    `Create essential French vocabulary and chunks for the situation "${topic}" for a Korean-speaking learner (A2–B2) in Québec: what they would need to describe problems/symptoms (symptom), the relevant conditions/things (condition), procedures/treatment/actions (treatment), and questions they may ask (question). 25–40 items, each with a natural example sentence and Korean translations.`,
    'Use section "other" when symptom/condition/treatment do not fit the topic. Language learning only, no diagnosis.',
    existing.length ? `Already known (do not repeat): ${existing.slice(0, 60).join('; ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------------
// explain: a Korean question asked mid role-play (rule 17: pause, explain, resume)
// ---------------------------------------------------------------------------
export const EXPLAIN_SCHEMA = obj({ answer_ko: S(), examples: arr(obj({ text_fr: S(), text_ko: S() })) });
export const EXPLAIN_SYSTEM_PROMPT =
  'A Korean-speaking French learner paused a role-play to ask a question in Korean (how to say something, grammar, a word). Answer briefly in Korean, give 1–3 short natural French examples. If the textbook line is relevant, quote it exactly and say it is the textbook line; never present your own sentence as the textbook line. Language learning only.';

export function normalizeErrorType(t: string | null | undefined): ErrorType {
  const v = (t ?? '').trim().toLowerCase();
  const hit = ERROR_TYPES.find((e) => e === v);
  return hit ?? 'expression naturelle';
}

/** Per-request input size guard (base64 images / PDF). */
export const MAX_ATTACHMENT_BYTES = 8_000_000;
export const MAX_ATTACHMENTS = 8;
export const MAX_SOURCE_CHARS = 20_000;
