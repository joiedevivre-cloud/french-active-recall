// 단어장 v3 분석 프롬프트 (analyze-lemma action 'sense_analysis').
//
// Two AI calls, same count as the old seed_dictionary (generate + verify):
//   1. RESEARCH (cheaper model): the lemma ALONE -- existing vocabulary is
//      deliberately NOT sent, so the survey is never bent to fit what is
//      already saved (§8 "기존에 저장된 의미에 맞추기 위해 새로운 의미를 누락하지 않는다").
//      Cached per (user, lemma, RESEARCH_PROMPT_VERSION).
//   2. VERIFY (stronger model): independent review of every sense /
//      construction / example AND of the excluded list, missing usages,
//      plus the semantic comparison with the learner's existing entries.
//      Returns PATCHES (not the whole tree) to keep output -- and latency --
//      small. Code then applies the patches and the deterministic rules
//      (_shared/vocab/senseRules.ts, senseMerge.ts).
//
// Bump the version constants whenever a prompt or schema changes; they are
// stored on every lemma_analysis_runs row.
import { CEFR, CERTAINTY, COMPLEMENT_TYPES, DECISIONS, EQUIVALENCE, FREQUENCIES, LIMITS, MOODS, REGISTERS, RELATION_TYPES, SENSE_KINDS, VALIDATION_STATUSES, VOICES } from '../vocab/senseTypes.ts';
import type { ResearchResult } from '../vocab/senseTypes.ts';

export const RESEARCH_PROMPT_VERSION = 'sense-research-v1';
export const VERIFY_PROMPT_VERSION = 'sense-verify-v1';
export const RESEARCH_MAX_OUTPUT_TOKENS = 12000;
export const VERIFY_MAX_OUTPUT_TOKENS = 9000;

const NOTATION = `Pattern notation (canonical_pattern): dictionary style with the lemma itself --
qqn = a person, qqch = a thing, qqn/qqch = either, "+ inf." = an infinitive, "+ proposition" = a clause,
"+ adj." = an adjective, "en + domaine" style placeholders are allowed when the slot is a bare noun of a domain.
Examples: "former qqn à qqch", "former qqn à + inf.", "se former en + domaine", "permettre à qqn de + inf.",
"se rendre compte que + proposition", "en avoir assez de qqch / de + inf.", "être formé à qqch" (voix passive).
Never write Korean inside the pattern. Write the preposition exactly as it is used.`;

const ROLE_RULES = `Roles (subject_role / object_role): describe WHO does what in THIS construction, from the real sentences.
role_fr: a short French term (agent, bénéficiaire, destinataire, patient, thème, expérient, lieu, cause...); role_ko: who that is, in Korean
(e.g. "배달원(행위를 수행하는 사람)", "배송되는 물건"). Never force agent/bénéficiaire when it does not fit.
object_role is {"role_fr":"","role_ko":""} when there is no object. perspective_ko: whose point of view the construction takes
(e.g. "Je me fais livrer un colis" = 배송 서비스를 받는 사람의 관점).`;

export const RESEARCH_SYSTEM_PROMPT = `You are a French lexicographer (France + Québec) building a learner's dictionary entry for a Korean-speaking learner (A2~B2, Montréal) preparing DELF/TCF. Input: ONE French lemma. Output: its senses, the constructions of each sense, and examples.

STEP ORDER (mandatory):
1. Identify the lemma and part of speech. Write core_meaning_ko / core_meaning_fr: the common idea behind most senses. Do NOT force idioms into it.
2. SEPARATE THE MEANINGS FIRST. A sense = one independent meaning. Then, for each sense, list the constructions that express it.
3. Decide sense vs construction vs example with these rules -- they apply to EVERY word:
   - Same grammar, different meaning -> different SENSES. "recevoir un cadeau"(받다) / "recevoir un invité"(맞이하다) / "recevoir un patient"(진료하다) all take a COD but are 3 senses. "former une équipe"(구성하다) and "former un employé"(교육하다) are 2 senses.
   - ALWAYS ask whether qqn vs qqch changes the meaning. If it does, they are different senses.
   - Same meaning, different REQUIRED preposition or complement -> different CONSTRUCTIONS of the same sense ("se former à qqch" / "se former en + domaine" / "se former à + inf.").
   - Same meaning and construction, only the object or situation changes -> just another EXAMPLE ("former une équipe" / "former un groupe").
   - Pronominal forms: if "se + lemma" has its own meaning (se former = 교육받다, se former = 생기다), it is its own sense; a pronominal or passive form with the same meaning seen from the other side is a construction of the related sense (voice "pronominal"/"passive").
   - Voix passive ("être formé à qqch") is NOT a separate lexical sense: put it as a construction (voice "passive") of the sense it is the passive of, or of the sense it serves for learning (e.g. 교육받다).
   - Locutions / expressions idiomatiques (mettre en valeur, mettre à jour, se rendre compte) are their own senses (sense_kind "idiom"); never fold them into the basic meaning.
4. For every construction give: the REQUIRED preposition ("" if none), every complement type it REALLY takes (complement_types: ${COMPLEMENT_TYPES.join(' | ')}; list all that are genuinely possible -- "en avoir assez de" takes GN AND infinitif), optional complements, the mood of a "que" clause, voice, roles.
5. Examples: natural, current French that uses EXACTLY that construction -- same preposition, same complement type, same pronominal/passive form. A sentence with "en" never goes under an "à" construction. Korean translations must express THIS sense (e.g. "former qqn à qqch" = ~에게 ~을 가르치다/훈련시키다, never "형성하게 하다").
6. Collocations, locutions verbales, related words seen from the other side (livrer / recevoir, prêter / emprunter, enseigner / apprendre, former / se former / être formé, soigner / se faire soigner) go in related_expressions with a precise relation_type (${RELATION_TYPES.join(', ')}). Same Korean translation is NOT a reason to call two expressions synonyms.
7. reformulations: up to ${LIMITS.reformulationsPerSense} DELF/TCF-style paraphrases of the sense (e.g. "être au chômage" -> "être sans emploi", "se rendre compte que" -> "prendre conscience que"); equivalence "exact" only if interchangeable in most contexts, otherwise "context_dependent".
8. Coverage: everyday senses first (A2~B2), frequent C1 allowed; transitif direct / indirect / intransitif / pronominal / passive / locutions / collocations; common professional uses; Québec usage (is_quebec true); register differences. Rare or dated senses: include only if notable, frequency "rare".
9. Uncertainty: when you are not sure a sense/construction is real or correctly classified, KEEP it with certainty "uncertain" -- do not silently drop it. Put expressions you considered and decided to leave out in "excluded" with the reason (a reviewer will check them).
10. Never claim to have checked a dictionary or corpus. You are working from your own knowledge.

${NOTATION}

${ROLE_RULES}

Limits: at most ${LIMITS.senses} senses, ${LIMITS.constructionsPerSense} constructions per sense, ${LIMITS.examplesPerConstruction} examples per construction (2 is usually enough), ${LIMITS.relatedPerSense} related expressions per sense. Keep Korean texts short. Explanations in Korean, grammar terms in French (verbe transitif direct, complément d'objet indirect, préposition, infinitif, proposition subordonnée, subjonctif, voix passive, verbe pronominal...). No Korean phonetic transliteration.`;

export function buildResearchUserPrompt(lemma: string): string {
  return JSON.stringify({ lemma });
}

// --- JSON schemas (OpenAI strict structured outputs) -------------------------

const S = { type: 'string' };
const ROLE = { type: 'object', properties: { role_fr: S, role_ko: S }, required: ['role_fr', 'role_ko'], additionalProperties: false };
const EXAMPLE = { type: 'object', properties: { fr: S, ko: S, note_ko: S }, required: ['fr', 'ko', 'note_ko'], additionalProperties: false };
const enumOf = (values: readonly string[]) => ({ type: 'string', enum: [...values] });

const CONSTRUCTION_SCHEMA = {
  type: 'object',
  properties: {
    canonical_pattern: S,
    grammatical_category: S,
    preposition: S,
    complement_types: { type: 'array', items: enumOf(COMPLEMENT_TYPES) },
    optional_complements: { type: 'array', items: S },
    mood_requirement: enumOf(MOODS),
    voice: enumOf(VOICES),
    subject_role: ROLE,
    object_role: ROLE,
    perspective_ko: S,
    usage_conditions_ko: S,
    grammar_explanation_ko: S,
    common_mistakes_ko: { type: 'array', items: S },
    certainty: enumOf(CERTAINTY),
    examples: { type: 'array', items: EXAMPLE },
  },
  required: [
    'canonical_pattern', 'grammatical_category', 'preposition', 'complement_types', 'optional_complements', 'mood_requirement', 'voice',
    'subject_role', 'object_role', 'perspective_ko', 'usage_conditions_ko', 'grammar_explanation_ko', 'common_mistakes_ko', 'certainty', 'examples',
  ],
  additionalProperties: false,
};

const RELATED_SCHEMA = {
  type: 'object',
  properties: { expression: S, relation_type: enumOf(RELATION_TYPES), note_ko: S },
  required: ['expression', 'relation_type', 'note_ko'],
  additionalProperties: false,
};

const REFORMULATION_SCHEMA = {
  type: 'object',
  properties: {
    original_expression: S, reformulated_expression: S, construction: S, meaning_ko: S, nuance_difference_ko: S,
    equivalence: enumOf(EQUIVALENCE), register: enumOf(REGISTERS), cefr_level: enumOf(CEFR), example_fr: S, example_ko: S,
  },
  required: ['original_expression', 'reformulated_expression', 'construction', 'meaning_ko', 'nuance_difference_ko', 'equivalence', 'register', 'cefr_level', 'example_fr', 'example_ko'],
  additionalProperties: false,
};

function senseSchema(extra: Record<string, unknown> = {}) {
  const properties = {
    meaning_ko: S, meaning_fr: S, nuance_ko: S,
    cefr_level: enumOf(CEFR), register: enumOf(REGISTERS), frequency: enumOf(FREQUENCIES), sense_kind: enumOf(SENSE_KINDS),
    is_quebec: { type: 'boolean' }, certainty: enumOf(CERTAINTY),
    constructions: { type: 'array', items: CONSTRUCTION_SCHEMA },
    related_expressions: { type: 'array', items: RELATED_SCHEMA },
    reformulations: { type: 'array', items: REFORMULATION_SCHEMA },
    ...extra,
  };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export const RESEARCH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    lemma: S, part_of_speech: S, pronunciation_ipa: S, core_meaning_ko: S, core_meaning_fr: S,
    senses: { type: 'array', items: senseSchema() },
    excluded: {
      type: 'array',
      items: { type: 'object', properties: { expression: S, reason_ko: S }, required: ['expression', 'reason_ko'], additionalProperties: false },
    },
  },
  required: ['lemma', 'part_of_speech', 'pronunciation_ipa', 'core_meaning_ko', 'core_meaning_fr', 'senses', 'excluded'],
  additionalProperties: false,
};

// --- verification ----------------------------------------------------------------

export const SENSE_CHANGE_FIELDS = ['meaning_ko', 'meaning_fr', 'nuance_ko', 'cefr_level', 'register', 'frequency', 'sense_kind'] as const;
export const CONSTRUCTION_CHANGE_FIELDS = [
  'canonical_pattern', 'grammatical_category', 'preposition', 'complement_types', 'mood_requirement', 'voice',
  'subject_role_fr', 'subject_role_ko', 'object_role_fr', 'object_role_ko', 'perspective_ko', 'usage_conditions_ko', 'grammar_explanation_ko',
] as const;
export const EXISTING_ISSUE_FIELDS = ['label', 'meaning_ko', 'pattern', 'grammar_explanation_ko'] as const;
const ITEM_STATUSES = VALIDATION_STATUSES.filter((s) => s !== 'ADDED' && s !== 'RESTORED');

const changeList = (fields: readonly string[]) => ({
  type: 'array',
  items: { type: 'object', properties: { field: enumOf(fields), after: S }, required: ['field', 'after'], additionalProperties: false },
});

export const VERIFY_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    sense_reviews: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: S, status: enumOf(ITEM_STATUSES), changes: changeList(SENSE_CHANGE_FIELDS), reason_ko: S },
        required: ['ref', 'status', 'changes', 'reason_ko'],
        additionalProperties: false,
      },
    },
    construction_reviews: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: S, status: enumOf(ITEM_STATUSES), changes: changeList(CONSTRUCTION_CHANGE_FIELDS), move_to_sense_ref: S, reason_ko: S },
        required: ['ref', 'status', 'changes', 'move_to_sense_ref', 'reason_ko'],
        additionalProperties: false,
      },
    },
    example_reviews: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: S, status: enumOf(ITEM_STATUSES), fr: S, ko: S, move_to_construction_ref: S, reason_ko: S },
        required: ['ref', 'status', 'fr', 'ko', 'move_to_construction_ref', 'reason_ko'],
        additionalProperties: false,
      },
    },
    excluded_reviews: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: S, status: enumOf(['INVALID', 'RESTORED', 'UNCERTAIN']), reason_ko: S },
        required: ['ref', 'status', 'reason_ko'],
        additionalProperties: false,
      },
    },
    added_senses: { type: 'array', items: senseSchema({ restored_from: S, reason_ko: S }) },
    added_constructions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { parent_sense_ref: S, restored_from: S, reason_ko: S, construction: CONSTRUCTION_SCHEMA },
        required: ['parent_sense_ref', 'restored_from', 'reason_ko', 'construction'],
        additionalProperties: false,
      },
    },
    sense_matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: S, existing_sense_id: S, decision: enumOf(['ADD_SENSE', 'MATCH_EXISTING', 'REQUIRES_REVIEW']), reason_ko: S },
        required: ['ref', 'existing_sense_id', 'decision', 'reason_ko'],
        additionalProperties: false,
      },
    },
    construction_matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ref: S,
          existing_usage_id: S,
          decision: enumOf(DECISIONS.filter((d) => d !== 'ADD_SENSE' && d !== 'REJECT_INVALID')),
          relation_type: enumOf(['', ...RELATION_TYPES]),
          reason_ko: S,
        },
        required: ['ref', 'existing_usage_id', 'decision', 'relation_type', 'reason_ko'],
        additionalProperties: false,
      },
    },
    existing_issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: { existing_usage_id: S, field: enumOf(EXISTING_ISSUE_FIELDS), after: S, reason_ko: S },
        required: ['existing_usage_id', 'field', 'after', 'reason_ko'],
        additionalProperties: false,
      },
    },
  },
  required: [
    'sense_reviews', 'construction_reviews', 'example_reviews', 'excluded_reviews', 'added_senses', 'added_constructions',
    'sense_matches', 'construction_matches', 'existing_issues',
  ],
  additionalProperties: false,
};

export const VERIFY_SYSTEM_PROMPT = `You are an independent reviewer: a native-speaker French lexicographer (France + Québec). A smaller model produced a dictionary entry (senses -> constructions -> examples) for a Korean-speaking learner. Do NOT trust it: evaluate every item yourself. A wrong item is harmful, a WRONGLY REMOVED natural usage is equally harmful, and a missing frequent usage is a failure.

Refs: senses "s1", constructions "s1c2", examples "s1c2e1", excluded items "x1". Items you add: added_senses[i] gets ref "a{i+1}" (its constructions "a{i+1}c{j+1}"), added_constructions[i] gets ref "n{i+1}".

A. Meaning -- sense_reviews (one per sense, ALL senses):
 - Does meaning_ko/meaning_fr match real French usage and the examples? Were two different meanings merged (e.g. COD of a thing vs of a person with a different meaning)? Was one meaning split for no reason?
 - VALID, CORRECTED (give changes), RECLASSIFIED (meaning boundaries redrawn; explain), UNCERTAIN (you are not sure), INVALID (the sense does not exist in French).
B. Grammar -- construction_reviews (one per construction, ALL constructions): preposition, complement types (list every type really possible), mood of the clause (indicatif vs subjonctif), pronominal structure, passive vs active, past-participle agreement in examples. If the construction belongs to another sense, set move_to_sense_ref. "changes.after" for complement_types is a comma-separated list (${COMPLEMENT_TYPES.join(', ')}).
C. Examples -- example_reviews (ONLY examples with a problem; omit correct ones):
 - The example must use EXACTLY its construction. "Elle s'est formée en médecine." under "se former à qqch" is wrong: prefer moving it (move_to_construction_ref) to the matching construction ("se former en + domaine"), adding that construction in added_constructions if it is missing. Do not delete a natural sentence just because it is misfiled.
 - CORRECTED: give fixed fr/ko. INVALID: unnatural or ungrammatical and not fixable. RECLASSIFIED: moved. Korean must translate THIS sense exactly.
D. Excluded items -- excluded_reviews (one per excluded item): re-judge each independently. Natural usages that were wrongly excluded (e.g. "se former en informatique", "se former en gestion de projet" are normal French) must be RESTORED: add them back in added_senses / added_constructions with restored_from = the x-ref, in the right sense and construction.
E. Missing: add frequent, high-learning-value senses / constructions that are missing (added_senses / added_constructions with restored_from ""). Check: transitif direct / indirect, intransitif, pronominal, passive, se faire + inf., locutions, collocations, Québec usage.
F. Consistency: meaning, pattern, examples, translations, roles and your decisions must not contradict each other.

INVALID only when the usage is grammatically wrong or clearly not idiomatic French. Lack of certainty or of a source is NOT a reason for INVALID -- use UNCERTAIN.

G. Comparison with the learner's EXISTING entry ("existing": senses with ids, constructions = usages with ids, sense_id may be null for legacy usages):
 - sense_matches (one per sense incl. added ones): MATCH_EXISTING + existing_sense_id when it is the same meaning as an existing sense; ADD_SENSE when the meaning is new; REQUIRES_REVIEW when several interpretations are plausible. Same grammar is never enough to match -- the MEANING decides.
 - construction_matches (one per construction incl. added ones), against existing usages:
   ADD_EXAMPLE = same meaning AND same construction as existing_usage_id, only new example sentences;
   SKIP_DUPLICATE = same meaning, construction and examples as existing_usage_id (nothing new);
   ADD_CONSTRUCTION = new construction (no existing usage with this meaning + construction), existing_usage_id "";
   LINK_RELATED = an active/passive, causative, pronominal-variant or perspective counterpart of existing_usage_id that should be linked rather than duplicated (relation_type required);
   UPDATE_EXISTING = same as existing_usage_id but the existing one contains an error (also describe it in existing_issues);
   REQUIRES_REVIEW = you are not sure.
   Same pattern with a different meaning (recevoir qqn = 손님을 맞이하다 vs 환자를 진료하다) is NOT ADD_EXAMPLE.
 - existing_issues: concrete errors in existing usages (wrong meaning for the pattern, wrong preposition, mistranslation). Only real errors.

Use "" for unused string fields. reason_ko: one short Korean sentence. Never claim you consulted a dictionary or corpus.

${NOTATION}

${ROLE_RULES}`;

export interface ExistingSenseContext {
  id: string;
  meaning_ko: string;
  meaning_fr: string | null;
}

export interface ExistingUsageContext {
  id: string;
  sense_id: string | null;
  label: string;
  meaning_ko: string | null;
  pattern: string | null;
  examples: string[];
}

/** Compact verify input. Examples are trimmed to keep input tokens bounded. */
export function buildVerifyUserPrompt(research: ResearchResult, existing: { senses: ExistingSenseContext[]; usages: ExistingUsageContext[] }): string {
  return JSON.stringify({
    lemma: research.lemma,
    part_of_speech: research.part_of_speech,
    core_meaning_ko: research.core_meaning_ko,
    senses: research.senses.map((s) => ({
      ref: s.key,
      meaning_ko: s.meaning_ko,
      meaning_fr: s.meaning_fr,
      nuance_ko: s.nuance_ko,
      cefr_level: s.cefr_level,
      register: s.register,
      frequency: s.frequency,
      sense_kind: s.sense_kind,
      certainty: s.certainty,
      constructions: s.constructions.map((c) => ({
        ref: c.key,
        pattern: c.canonical_pattern,
        category: c.grammatical_category,
        preposition: c.preposition,
        complement_types: c.complement_types,
        mood: c.mood_requirement,
        voice: c.voice,
        subject_role: c.subject_role,
        object_role: c.object_role,
        certainty: c.certainty,
        examples: c.examples.map((e, i) => ({ ref: `${c.key}e${i + 1}`, fr: e.fr, ko: e.ko })),
      })),
    })),
    excluded: research.excluded.map((x) => ({ ref: x.key, expression: x.expression, reason_ko: x.reason_ko })),
    existing: {
      senses: existing.senses.map((s) => ({ id: s.id, meaning_ko: s.meaning_ko, meaning_fr: s.meaning_fr ?? '' })),
      usages: existing.usages.map((u) => ({
        id: u.id,
        sense_id: u.sense_id ?? '',
        label: u.label,
        meaning_ko: u.meaning_ko ?? '',
        pattern: u.pattern ?? '',
        examples: u.examples.slice(0, 2),
      })),
    },
  });
}

/** Rough upper bound used for budgeting / reporting (OpenAI bills the real count). */
export const SENSE_ANALYSIS_AI_CALLS = 2;
