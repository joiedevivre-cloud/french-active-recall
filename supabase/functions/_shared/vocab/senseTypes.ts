// 단어장 v3 (migration 0022): Word -> Sense -> Construction -> Example.
//
// Shared by the analyze-lemma Edge Function (action 'sense_analysis'),
// scripts/eval-sense-analysis.ts and the Vitest suite. Pure: no Deno/Node APIs.
//
// Everything that comes from the AI or from the client goes through the
// sanitize* functions here before any rule or DB write sees it.

export const CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export const REGISTERS = ['familier', 'courant', 'soutenu', 'technique'] as const;
export const FREQUENCIES = ['high', 'medium', 'low', 'rare'] as const;
export const SENSE_KINDS = ['regular', 'idiom', 'specialized'] as const;
export const COMPLEMENT_TYPES = ['GN', 'infinitif', 'proposition', 'adjectif', 'adverbe', 'lieu', 'none'] as const;
export const MOODS = ['indicatif', 'subjonctif', 'conditionnel', 'none'] as const;
export const VOICES = ['active', 'passive', 'pronominal', 'causative'] as const;
export const CERTAINTY = ['certain', 'uncertain'] as const;
export const RELATION_TYPES = [
  'synonym', 'near_synonym', 'opposite', 'active_passive', 'agent_recipient', 'causative', 'pronominal_variant', 'nominalization', 'reformulation',
] as const;
export const EQUIVALENCE = ['exact', 'context_dependent'] as const;

/** §9 validation states, per item */
export const VALIDATION_STATUSES = ['VALID', 'CORRECTED', 'ADDED', 'RECLASSIFIED', 'RESTORED', 'UNCERTAIN', 'INVALID'] as const;
/** §7 merge decisions */
export const DECISIONS = [
  'ADD_EXAMPLE', 'ADD_CONSTRUCTION', 'ADD_SENSE', 'LINK_RELATED', 'UPDATE_EXISTING', 'SKIP_DUPLICATE', 'REQUIRES_REVIEW', 'REJECT_INVALID',
] as const;

export type Cefr = (typeof CEFR)[number];
export type Register = (typeof REGISTERS)[number];
export type Frequency = (typeof FREQUENCIES)[number];
export type SenseKind = (typeof SENSE_KINDS)[number];
export type ComplementType = (typeof COMPLEMENT_TYPES)[number];
export type Mood = (typeof MOODS)[number];
export type Voice = (typeof VOICES)[number];
export type Certainty = (typeof CERTAINTY)[number];
export type RelationType = (typeof RELATION_TYPES)[number];
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];
export type Decision = (typeof DECISIONS)[number];

export const LIMITS = {
  senses: 10,
  constructionsPerSense: 6,
  examplesPerConstruction: 3,
  relatedPerSense: 6,
  reformulationsPerSense: 4,
  excluded: 12,
} as const;

export interface Role {
  role_fr: string;
  role_ko: string;
}

export interface Example {
  fr: string;
  ko: string;
  note_ko: string;
}

export interface RelatedExpression {
  expression: string;
  relation_type: RelationType;
  note_ko: string;
}

export interface Reformulation {
  original_expression: string;
  reformulated_expression: string;
  construction: string;
  meaning_ko: string;
  nuance_difference_ko: string;
  equivalence: (typeof EQUIVALENCE)[number];
  register: Register;
  cefr_level: Cefr;
  example_fr: string;
  example_ko: string;
}

export interface Construction {
  key: string;
  canonical_pattern: string;
  grammatical_category: string;
  preposition: string;
  complement_types: ComplementType[];
  optional_complements: string[];
  mood_requirement: Mood;
  voice: Voice;
  subject_role: Role;
  object_role: Role;
  perspective_ko: string;
  usage_conditions_ko: string;
  grammar_explanation_ko: string;
  common_mistakes_ko: string[];
  certainty: Certainty;
  examples: Example[];
}

export interface Sense {
  key: string;
  meaning_ko: string;
  meaning_fr: string;
  nuance_ko: string;
  cefr_level: Cefr;
  register: Register;
  frequency: Frequency;
  sense_kind: SenseKind;
  is_quebec: boolean;
  certainty: Certainty;
  constructions: Construction[];
  related_expressions: RelatedExpression[];
  reformulations: Reformulation[];
}

export interface ExcludedItem {
  key: string;
  expression: string;
  reason_ko: string;
}

export interface ResearchResult {
  lemma: string;
  part_of_speech: string;
  pronunciation_ipa: string;
  core_meaning_ko: string;
  core_meaning_fr: string;
  senses: Sense[];
  excluded: ExcludedItem[];
}

// --- sanitizers ----------------------------------------------------------------

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}
function strList(v: unknown, maxItems: number, maxLen = 200): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems);
}

export function sanitizeRole(v: unknown): Role {
  const r = isRec(v) ? v : {};
  return { role_fr: str(r.role_fr, 80), role_ko: str(r.role_ko, 160) };
}

export function sanitizeExamples(v: unknown, max: number = LIMITS.examplesPerConstruction): Example[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: Example[] = [];
  for (const raw of v) {
    if (!isRec(raw)) continue;
    const fr = str(raw.fr, 300);
    if (!fr) continue;
    const k = exampleKey(fr);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ fr, ko: str(raw.ko, 300), note_ko: str(raw.note_ko, 300) });
  }
  return out.slice(0, max);
}

/** comparison key for an example sentence (case, accents, punctuation, apostrophes folded) */
export function exampleKey(fr: string): string {
  return fold(fr).replace(/[^a-z0-9]+/g, ' ').trim();
}

export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'");
}

export function sanitizeComplementTypes(v: unknown): ComplementType[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,/|]/) : [];
  const out = new Set<ComplementType>();
  for (const raw of list) {
    const s = str(raw, 40);
    const hit = COMPLEMENT_TYPES.find((c) => fold(c) === fold(s)) ?? complementAlias(s);
    if (hit) out.add(hit);
  }
  if (out.size > 1) out.delete('none');
  return [...out];
}

function complementAlias(s: string): ComplementType | null {
  const f = fold(s);
  if (/^(groupe nominal|nom|sn|qqch|qqn|cod|coi)/.test(f)) return 'GN';
  if (/^inf/.test(f)) return 'infinitif';
  if (/^(proposition|clause|que)/.test(f)) return 'proposition';
  if (/^adj/.test(f)) return 'adjectif';
  return null;
}

export function sanitizeConstruction(v: unknown, key: string): Construction | null {
  if (!isRec(v)) return null;
  const canonical_pattern = str(v.canonical_pattern, 160);
  if (!canonical_pattern) return null;
  return {
    key,
    canonical_pattern,
    grammatical_category: str(v.grammatical_category, 80),
    preposition: str(v.preposition, 30),
    complement_types: sanitizeComplementTypes(v.complement_types),
    optional_complements: strList(v.optional_complements, 4, 120),
    mood_requirement: oneOf(v.mood_requirement, MOODS, 'none'),
    voice: oneOf(v.voice, VOICES, 'active'),
    subject_role: sanitizeRole(v.subject_role),
    object_role: sanitizeRole(v.object_role),
    perspective_ko: str(v.perspective_ko, 200),
    usage_conditions_ko: str(v.usage_conditions_ko, 300),
    grammar_explanation_ko: str(v.grammar_explanation_ko, 600),
    common_mistakes_ko: strList(v.common_mistakes_ko, 3),
    certainty: oneOf(v.certainty, CERTAINTY, 'certain'),
    examples: sanitizeExamples(v.examples),
  };
}

function sanitizeRelated(v: unknown): RelatedExpression[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(isRec)
    .map((r) => ({ expression: str(r.expression, 160), relation_type: oneOf(r.relation_type, RELATION_TYPES, 'near_synonym'), note_ko: str(r.note_ko, 300) }))
    .filter((r) => r.expression)
    .slice(0, LIMITS.relatedPerSense);
}

function sanitizeReformulations(v: unknown): Reformulation[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(isRec)
    .map((r) => ({
      original_expression: str(r.original_expression, 160),
      reformulated_expression: str(r.reformulated_expression, 160),
      construction: str(r.construction, 160),
      meaning_ko: str(r.meaning_ko, 200),
      nuance_difference_ko: str(r.nuance_difference_ko, 300),
      equivalence: oneOf(r.equivalence, EQUIVALENCE, 'context_dependent'),
      register: oneOf(r.register, REGISTERS, 'courant'),
      cefr_level: oneOf(r.cefr_level, CEFR, 'B1'),
      example_fr: str(r.example_fr, 300),
      example_ko: str(r.example_ko, 300),
    }))
    .filter((r) => r.original_expression && r.reformulated_expression)
    .slice(0, LIMITS.reformulationsPerSense);
}

export function sanitizeSense(v: unknown, key: string): Sense | null {
  if (!isRec(v)) return null;
  const meaning_ko = str(v.meaning_ko, 200);
  if (!meaning_ko) return null;
  const constructions = (Array.isArray(v.constructions) ? v.constructions : [])
    .map((c, i) => sanitizeConstruction(c, `${key}c${i + 1}`))
    .filter((c): c is Construction => c !== null)
    .slice(0, LIMITS.constructionsPerSense);
  return {
    key,
    meaning_ko,
    meaning_fr: str(v.meaning_fr, 300),
    nuance_ko: str(v.nuance_ko, 400),
    cefr_level: oneOf(v.cefr_level, CEFR, 'B1'),
    register: oneOf(v.register, REGISTERS, 'courant'),
    frequency: oneOf(v.frequency, FREQUENCIES, 'medium'),
    sense_kind: oneOf(v.sense_kind, SENSE_KINDS, 'regular'),
    is_quebec: v.is_quebec === true,
    certainty: oneOf(v.certainty, CERTAINTY, 'certain'),
    constructions,
    related_expressions: sanitizeRelated(v.related_expressions),
    reformulations: sanitizeReformulations(v.reformulations),
  };
}

/** Research output -> ResearchResult with stable keys s1, s1c1, x1 (AI keys are ignored). */
export function sanitizeResearch(v: unknown): ResearchResult {
  const r = isRec(v) ? v : {};
  const senses = (Array.isArray(r.senses) ? r.senses : [])
    .map((s, i) => sanitizeSense(s, `s${i + 1}`))
    .filter((s): s is Sense => s !== null)
    .slice(0, LIMITS.senses);
  const excluded = (Array.isArray(r.excluded) ? r.excluded : [])
    .filter(isRec)
    .map((x, i) => ({ key: `x${i + 1}`, expression: str(x.expression, 160), reason_ko: str(x.reason_ko, 300) }))
    .filter((x) => x.expression)
    .slice(0, LIMITS.excluded);
  return {
    lemma: str(r.lemma, 60),
    part_of_speech: str(r.part_of_speech, 40),
    pronunciation_ipa: str(r.pronunciation_ipa, 80),
    core_meaning_ko: str(r.core_meaning_ko, 300),
    core_meaning_fr: str(r.core_meaning_fr, 300),
    senses,
    excluded,
  };
}
