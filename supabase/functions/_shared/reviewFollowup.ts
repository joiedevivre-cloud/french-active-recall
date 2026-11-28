// Pure logic for the "AI에게 질문하기" follow-up on a writing-review card:
// answer schema, prompt construction, and sanitizing the model output.
// Imported by supabase/functions/writing-practice (Deno) AND by Vitest
// (src/features/review/followup/reviewFollowup.test.ts) -- same "one copy,
// tested where it runs" pattern as _shared/writingPractice.ts. No Deno APIs.

/** Syntactic role of one sentence segment; drives the color coding in the UI. */
export const SEGMENT_ROLES = [
  'sujet',
  'verbe',
  'cod',
  'coi',
  'complement_prepositionnel',
  'complement_circonstanciel',
  'attribut',
  'pronom_reflechi',
  'autre',
] as const;
export type SegmentRole = (typeof SEGMENT_ROLES)[number];

export const REGISTERS = ['courant', 'familier', 'soutenu', 'québécois'] as const;

export interface Segment {
  text: string;
  role: SegmentRole;
  label_fr: string;
  note_ko: string;
}
export interface AnalyzedSentence {
  sentence_fr: string;
  translation_ko: string;
  segments: Segment[];
}
export interface FollowupConstruction {
  construction: string;
  sentence: AnalyzedSentence;
  explanation_ko: string;
  usage_ko: string;
  register: string;
}
export interface FollowupRule {
  title_ko: string;
  explanation_ko: string;
  examples: AnalyzedSentence[];
}
export interface FollowupAnswer {
  answer_ko: string;
  sentence_analysis: AnalyzedSentence | null;
  verb_structure_ko: string | null;
  constructions: FollowupConstruction[];
  comparison_ko: string | null;
  similar_expressions: { expression: string; meaning_ko: string; difference_ko: string }[];
  rules_and_exceptions: FollowupRule[];
  core_expression: string;
  grammar_tags: string[];
}

export interface FollowupContext {
  expression_fr: string;
  expression_meaning_ko: string | null;
  core_pattern: string | null;
  original_context: string | null;
  target_grammar: string | null;
  prompt_ko: string | null;
  user_answer_fr: string | null;
  model_answer_fr: string | null;
  correction_summary: unknown;
}

export interface FollowupTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** How many previous turns (question+answer each count as one) are replayed to the model. */
export const MAX_HISTORY_TURNS = 12;
export const FOLLOWUP_MAX_OUTPUT_TOKENS = 3500;

const SEGMENT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    role: { type: 'string', enum: [...SEGMENT_ROLES] },
    label_fr: { type: 'string' },
    note_ko: { type: 'string' },
  },
  required: ['text', 'role', 'label_fr', 'note_ko'],
  additionalProperties: false,
};

const ANALYZED_SENTENCE_SCHEMA = {
  type: 'object',
  properties: {
    sentence_fr: { type: 'string' },
    translation_ko: { type: 'string' },
    segments: { type: 'array', items: SEGMENT_SCHEMA },
  },
  required: ['sentence_fr', 'translation_ko', 'segments'],
  additionalProperties: false,
};

export const FOLLOWUP_RESULT_SCHEMA = {
  type: 'object',
  properties: {
    answer_ko: { type: 'string' },
    sentence_analysis: { anyOf: [ANALYZED_SENTENCE_SCHEMA, { type: 'null' }] },
    verb_structure_ko: { type: ['string', 'null'] },
    constructions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          construction: { type: 'string' },
          sentence: ANALYZED_SENTENCE_SCHEMA,
          explanation_ko: { type: 'string' },
          usage_ko: { type: 'string' },
          register: { type: 'string', enum: [...REGISTERS] },
        },
        required: ['construction', 'sentence', 'explanation_ko', 'usage_ko', 'register'],
        additionalProperties: false,
      },
    },
    comparison_ko: { type: ['string', 'null'] },
    similar_expressions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { expression: { type: 'string' }, meaning_ko: { type: 'string' }, difference_ko: { type: 'string' } },
        required: ['expression', 'meaning_ko', 'difference_ko'],
        additionalProperties: false,
      },
    },
    rules_and_exceptions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title_ko: { type: 'string' },
          explanation_ko: { type: 'string' },
          examples: { type: 'array', items: ANALYZED_SENTENCE_SCHEMA },
        },
        required: ['title_ko', 'explanation_ko', 'examples'],
        additionalProperties: false,
      },
    },
    core_expression: { type: 'string' },
    grammar_tags: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'answer_ko', 'sentence_analysis', 'verb_structure_ko', 'constructions', 'comparison_ko',
    'similar_expressions', 'rules_and_exceptions', 'core_expression', 'grammar_tags',
  ],
  additionalProperties: false,
};

export const FOLLOWUP_SYSTEM_PROMPT = `You are a personal French grammar teacher for a Korean-speaking learner (B1~B2, living in Montreal). The learner just did a writing exercise and was graded; now they ask a follow-up question about it. The full card context (saved expression, Korean prompt, their answer, the model answer, the grading result) and the earlier questions/answers on THIS card are given -- never ask them to repeat it.

ANSWER THE QUESTION THEY ASKED, like a teacher -- not just a correction or a translation:
- answer_ko: a clear, direct answer to the question first (Korean).
- sentence_analysis: when the question is about a specific sentence (theirs, the model answer, or one they typed), analyze it component by component; otherwise null.
- verb_structure_ko: the base construction(s) of the key verb -- whether it takes a COD and/or a COI, which preposition and why, pronominal vs non-pronominal use and how the meaning/structure changes. null only if the question is not about a verb.
- constructions: 2~4 related constructions of the same verb/expression that answer the question (e.g. adding or changing an object: "se confier à qqn", "se confier à qqn sur qqch", "confier qqch à qqn"), each with ONE example sentence fully segmented, an explanation of how it differs, and when it is used. Never explain only one use of the verb when several constructions exist. Empty array only if the question has nothing to do with sentence structure.
- comparison_ko: how the constructions/expressions differ in meaning, nuance and real-life situations.
- similar_expressions: near-synonyms with the meaning difference (may be empty).
- rules_and_exceptions: general rules plus the caveats that stop a wrong generalization (e.g. not every pronominal verb lacks a COD: "Je me suis lavée" -> me = COD; "Je me suis lavé les mains" -> me = COI, les mains = COD; so "je me suis" alone never tells you whether there is a COD -- analyze the verb's own construction). Include participle agreement when relevant.
- core_expression: the key verb/expression discussed (infinitive form, e.g. "se confier à qqn"). grammar_tags: short snake_case tags (e.g. "verbe_pronominal", "cod_coi", "confier_a").

SEGMENTS (used for color coding): split each analyzed sentence into consecutive segments whose text, in order, reproduces the sentence exactly (same words, same spelling). role is the SYNTACTIC FUNCTION: sujet / verbe (the whole verb group incl. auxiliary, e.g. "suis confiée") / cod / coi / complement_prepositionnel (prepositional complement required or selected by the verb, e.g. "sur ma vie personnelle") / complement_circonstanciel (time, place, manner...) / attribut / pronom_reflechi (only when the reflexive pronoun has no COD/COI function, e.g. inherently pronominal verbs like "se confier", "s'évanouir") / autre (punctuation, conjunctions...). A reflexive pronoun that IS a COD or COI gets role cod or coi, with label_fr like "Pronom réfléchi (COD)". label_fr is the French term (Sujet, Verbe pronominal au passé composé, COD, COI, Complément prépositionnel, Groupe nominal, Groupe infinitif, Groupe prépositionnel...); note_ko is a short Korean note (may be empty).

GRAMMAR ACCURACY: identify roles carefully -- in "se confier à quelqu'un", "à quelqu'un" is a COI, never the subject. When a slot needs a person, say any noun phrase or pronoun denoting a person works (mon amie, ma sœur, lui, quelqu'un...) -- never claim a proper name is required. Never invent a rule; if usage varies, say so.

TERMS AND LANGUAGE: grammar terms in French (Sujet, COD, COI, Groupe nominal, Groupe infinitif, Groupe prépositionnel, Indicatif, Subjonctif, Verbe pronominal, Participe passé, Accord...), all explanations in Korean.

EXAMPLE SENTENCES: prefer what native speakers really say in everyday life in France and Québec, B1~B2 level, usable in a real conversation, with frequent collocations; no awkward, overly literary or merely-grammatical sentences. You have NOT consulted any dictionary or corpus in this call: never claim a usage frequency was verified and never cite a source as checked. You may describe register (courant/familier/soutenu/québécois) from general knowledge.

Never fabricate personal facts about the learner.`;

/**
 * The user message for the model: card context + replayed history + the
 * new question, as one JSON document. History is trimmed to the most recent
 * MAX_HISTORY_TURNS so a long thread can't blow the context/cost.
 */
export function buildFollowupUserPayload(ctx: FollowupContext, history: FollowupTurn[], question: string): string {
  const recent = history.slice(-MAX_HISTORY_TURNS * 2);
  return JSON.stringify({
    card: ctx,
    previous_turns_on_this_card: recent,
    question: question.trim(),
  });
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
function nullableStr(v: unknown): string | null {
  const s = str(v);
  return s ? s : null;
}

function cleanSentence(raw: unknown): AnalyzedSentence | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const sentence_fr = str(r.sentence_fr);
  if (!sentence_fr) return null;
  const segments = (Array.isArray(r.segments) ? r.segments : [])
    .map((s) => {
      const seg = (s ?? {}) as Record<string, unknown>;
      const role = (SEGMENT_ROLES as readonly string[]).includes(seg.role as string) ? (seg.role as SegmentRole) : 'autre';
      return { text: typeof seg.text === 'string' ? seg.text : '', role, label_fr: str(seg.label_fr), note_ko: str(seg.note_ko) };
    })
    .filter((s) => s.text.trim().length > 0);
  return { sentence_fr, translation_ko: str(r.translation_ko), segments };
}

/**
 * Defensive cleanup of the model's JSON (strict schema mode should already
 * guarantee the shape, but a malformed field must degrade a section, never
 * crash the card): unknown roles -> 'autre', empty items dropped, tags deduped.
 */
export function sanitizeFollowupAnswer(raw: unknown): FollowupAnswer {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const constructions = (Array.isArray(r.constructions) ? r.constructions : [])
    .map((c) => {
      const o = (c ?? {}) as Record<string, unknown>;
      const sentence = cleanSentence(o.sentence);
      if (!sentence) return null;
      const register = (REGISTERS as readonly string[]).includes(o.register as string) ? (o.register as string) : 'courant';
      return { construction: str(o.construction), sentence, explanation_ko: str(o.explanation_ko), usage_ko: str(o.usage_ko), register };
    })
    .filter((c): c is FollowupConstruction => c !== null);
  const rules = (Array.isArray(r.rules_and_exceptions) ? r.rules_and_exceptions : [])
    .map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      const examples = (Array.isArray(o.examples) ? o.examples : []).map(cleanSentence).filter((e): e is AnalyzedSentence => e !== null);
      return { title_ko: str(o.title_ko), explanation_ko: str(o.explanation_ko), examples };
    })
    .filter((x) => x.title_ko || x.explanation_ko);
  const similar = (Array.isArray(r.similar_expressions) ? r.similar_expressions : [])
    .map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      return { expression: str(o.expression), meaning_ko: str(o.meaning_ko), difference_ko: str(o.difference_ko) };
    })
    .filter((x) => x.expression);
  const tags = [...new Set((Array.isArray(r.grammar_tags) ? r.grammar_tags : []).map(str).filter(Boolean))];
  return {
    answer_ko: str(r.answer_ko),
    sentence_analysis: cleanSentence(r.sentence_analysis),
    verb_structure_ko: nullableStr(r.verb_structure_ko),
    constructions,
    comparison_ko: nullableStr(r.comparison_ko),
    similar_expressions: similar,
    rules_and_exceptions: rules,
    core_expression: str(r.core_expression),
    grammar_tags: tags,
  };
}

/** Plain-text rendering of an answer, used as the replayed assistant turn in later questions. */
export function answerToHistoryText(a: FollowupAnswer): string {
  const parts = [a.answer_ko];
  if (a.verb_structure_ko) parts.push(a.verb_structure_ko);
  for (const c of a.constructions) parts.push(`${c.construction}: ${c.sentence.sentence_fr}`);
  if (a.comparison_ko) parts.push(a.comparison_ko);
  return parts.filter(Boolean).join('\n');
}
