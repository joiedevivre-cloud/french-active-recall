// Usage profile of a French expression: the reference data that example
// generation AND example review both follow.
//
// It describes the EXPRESSION only. It is built from the expression text
// alone -- never from a learner's topic, level, place, sentence or personal
// data -- so one profile serves every learner and every request (shared
// table expression_usage_profiles, migration 0028). Topic and level are
// applied later, when examples are generated.
//
// Life cycle: build (model A) -> cross-check by a different model (model B,
// which corrects it) -> code validation -> stored with its provenance.
// verification_status says honestly what was done:
//   ai_generated      built by one model, not cross-checked (check failed)
//   ai_cross_checked  built by one model and corrected by another
//   source_verified   a person checked it against named sources (set by hand,
//                     never by the Edge Function)
// No dictionary is queried automatically: the dictionaries reachable from
// here have no public API and their reuse terms were not confirmed.
//
// Pure / no Deno APIs (Edge Function, Vitest, scripts/eval-*.ts).

export const USAGE_PROFILE_VERSION = 'usage-v2';
export const USAGE_PROFILE_PROMPT_VERSION = 'usage-prompt-v2';

export type VerificationStatus = 'ai_generated' | 'ai_cross_checked' | 'source_verified';
export const VERIFICATION_STATUS_KO: Record<VerificationStatus, string> = {
  ai_generated: 'AI 생성 (교차 검증 전)',
  ai_cross_checked: 'AI 교차 검증 (사전·원어민 검증 아님)',
  source_verified: '출처 검증',
};

export const REGISTERS = ['familier', 'courant', 'soutenu'] as const;
export const VARIETIES = ['standard', 'quebec', 'both'] as const;
export const PATTERN_KINDS = ['grammar', 'meaning', 'collocation', 'normative', 'translation'] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];

export interface UsageSense {
  sense_id: string;
  definition_ko: string;
  construction: string;
  required_preposition: string;
  subject_constraint: string;
  complement_constraint: string;
  collocations: string[];
  natural_contexts: string[];
  avoid_contexts: string[];
  register: (typeof REGISTERS)[number];
  variety: (typeof VARIETIES)[number];
  model_sentence_fr: string;
}

export interface ErrorPattern {
  pattern_id: string;
  /** sense it belongs to, or "*" for every sense */
  sense_id: string;
  kind: PatternKind;
  wrong_example_fr: string;
  correct_example_fr: string;
  explanation_ko: string;
  /** when the "wrong" form is in fact acceptable (speech, Québec, another sense...) */
  exceptions_ko: string;
}

export interface UsageProfile {
  base_form: string;
  part_of_speech: string;
  senses: UsageSense[];
  error_patterns: ErrorPattern[];
  confusables: { expression_fr: string; difference_ko: string; example_fr: string }[];
  /** what a Korean translation typically gets wrong for this expression */
  translation_notes_ko: string[];
}

/** Stored next to the profile (columns of expression_usage_profiles). */
export interface ProfileProvenance {
  cache_key: string;
  profile_version: string;
  prompt_version: string;
  model: string;
  check_model: string | null;
  verification_status: VerificationStatus;
  sources: { title: string; url: string }[];
  check_issues: { path: string; problem_ko: string }[];
  check_confidence: 'high' | 'medium' | 'low' | null;
}

const S = (description?: string) => (description ? { type: 'string', description } : { type: 'string' });
const arr = (items: unknown) => ({ type: 'array', items });
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const SENSE_SCHEMA = obj({
  sense_id: S('S1, S2, ... unique'),
  definition_ko: S('Korean definition of THIS sense'),
  construction: S('construction in French grammar terms, e.g. "qqch manque à qqn"'),
  required_preposition: S('the préposition this sense requires and where, or "aucune"'),
  subject_constraint: S('what the grammatical subject must be (personne / chose / impersonnel il / ...), e.g. "la chose ou la personne absente (pas la personne qui ressent le manque)"'),
  complement_constraint: S('what the complements must be'),
  collocations: arr(S('frequent natural combinations')),
  natural_contexts: arr(S('typical real-life situations, spread over DIFFERENT domains (not one topic)')),
  avoid_contexts: arr(S('situations / meanings where this sense must NOT be used')),
  register: { type: 'string', enum: [...REGISTERS] },
  variety: { type: 'string', enum: [...VARIETIES] },
  model_sentence_fr: S('one short sentence a native speaker would really say with this sense'),
});

const PATTERN_SCHEMA = obj({
  pattern_id: S('P1, P2, ...'),
  sense_id: S('sense_id it concerns, or "*"'),
  kind: { type: 'string', enum: [...PATTERN_KINDS] },
  wrong_example_fr: S('a sentence showing the mistake'),
  correct_example_fr: S('the corrected sentence'),
  explanation_ko: S('why it is wrong, in Korean; grammar terms in French'),
  exceptions_ko: S('cases where the form IS acceptable (spoken usage, Québec, another sense, a fixed phrase); empty if none'),
});

export const USAGE_PROFILE_SCHEMA = obj({
  base_form: S(),
  part_of_speech: S('French term'),
  senses: arr(SENSE_SCHEMA),
  error_patterns: arr(PATTERN_SCHEMA),
  confusables: arr(obj({ expression_fr: S(), difference_ko: S(), example_fr: S() })),
  translation_notes_ko: arr(S('Korean: what a Korean translation of this expression typically gets wrong (who feels/does what, direction of movement, time reference, negation, nuance)')),
});

export const USAGE_PROFILE_CHECK_SCHEMA = obj({
  issues: arr(obj({ path: S('e.g. senses[0].subject_constraint'), problem_ko: S() })),
  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  profile: USAGE_PROFILE_SCHEMA,
});

export const USAGE_PROFILE_SYSTEM_PROMPT =
  'You are a French lexicographer (standard French and Québec French) and an FLE teacher writing reference usage data for Korean-speaking learners. Be precise and conservative: describe real, attested usage; never invent a sense, a rule or a source. Grammar terms in French; explanations for the learner in Korean. Output JSON only.';

/** Built from the expression alone: no topic, level, learner sentence or personal data can leak in. */
export function buildUsageProfilePrompt(expressionFr: string): string {
  return [
    `Reference usage data for the French expression: "${expressionFr}".`,
    'Describe the expression in general -- not for one situation, topic or level.',
    '',
    'senses: one entry per REAL distinct sense or construction in current use (most frequent first; at most 5). For each: Korean definition, construction, required préposition, the semantic condition on the SUBJECT and on the complements (who/what can fill each slot), frequent collocations, natural contexts spread over different domains of life, contexts/meanings to avoid, register (familier / courant / soutenu), variety (standard / quebec / both), and one model sentence a native speaker would really say.',
    'error_patterns: 3-8 mistakes that learners or text generators really make with THIS expression, each tied to a sense (or "*"). Consider, where relevant: wrong or missing préposition; wrong or missing pronom réfléchi; agreement of the participe passé in compound tenses (including expressions where it stays invariable); mood after a trigger; inversion of who does what / who feels what; the direction of movement verbs; the time reference of time expressions (moment vs duration vs ongoing state); combinations with conjunctions or adverbs that the construction does not allow; using the meaning of a look-alike expression; calques from English or Korean. kind = grammar | meaning | collocation | normative | translation. Use "normative" when grammarians object but the form is attested or common in speech (say so in exceptions_ko). Only list a pattern if the wrong form is really wrong (or normatively disputed); list in exceptions_ko every case where it is acceptable (another sense, a fixed phrase, negation, a past reference point, spoken or Québec usage).',
    'confusables: expressions learners really mix up with this one, with the difference in Korean and one example each.',
    'translation_notes_ko: what Korean translations of this expression typically get wrong.',
  ].join('\n');
}

export const USAGE_PROFILE_CHECK_SYSTEM_PROMPT =
  'You are a second, independent French lexicographer (standard and Québec French). Another model wrote this usage profile; it may contain false rules, missing senses, rules that are too strict (rejecting correct French) or too loose, or a wrong subject/complement condition. Check every field against real usage, correct it, and return the full corrected profile. Be conservative: when a usage is attested, do not call it an error; mark disputed usage as "normative" with the exception explained. Never invent a source. Output JSON only.';

export function buildUsageProfileCheckPrompt(expressionFr: string, profile: UsageProfile): string {
  return JSON.stringify({
    expression_fr: expressionFr,
    task: 'List each problem in issues (path + Korean explanation), then return the corrected full profile. confidence = how sure you are that the corrected profile is accurate.',
    profile,
  });
}

// ---- normalization / validation -------------------------------------------

/** One profile per expression, whatever the learner typed around it. */
export function usageCacheKey(expressionFr: string): string {
  return expressionFr
    .normalize('NFC')
    .replace(/[’ʼ]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?…;:,]+$/, '')
    .toLowerCase();
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strs = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);
const oneOf = <T extends string>(v: unknown, list: readonly T[], dflt: T): T => (list.includes(v as T) ? (v as T) : dflt);

/**
 * Model output -> a clean profile, or null when it is unusable (no sense).
 * Sense ids are made unique; a pattern pointing to an unknown sense is
 * attached to "*" rather than dropped.
 */
export function normalizeUsageProfile(raw: unknown): UsageProfile | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const seen = new Set<string>();
  const senses: UsageSense[] = (Array.isArray(r.senses) ? r.senses : []).slice(0, 5).map((s: Record<string, unknown>, i: number) => {
    let id = str(s?.sense_id, 8) || `S${i + 1}`;
    if (seen.has(id)) id = `S${i + 1}`;
    seen.add(id);
    return {
      sense_id: id,
      definition_ko: str(s?.definition_ko, 200),
      construction: str(s?.construction, 200),
      required_preposition: str(s?.required_preposition, 120),
      subject_constraint: str(s?.subject_constraint, 240),
      complement_constraint: str(s?.complement_constraint, 240),
      collocations: strs(s?.collocations, 10, 80),
      natural_contexts: strs(s?.natural_contexts, 8, 120),
      avoid_contexts: strs(s?.avoid_contexts, 8, 160),
      register: oneOf(s?.register, REGISTERS, 'courant'),
      variety: oneOf(s?.variety, VARIETIES, 'both'),
      model_sentence_fr: str(s?.model_sentence_fr, 200),
    };
  });
  const usable = senses.filter((s) => s.definition_ko && s.construction);
  if (!usable.length) return null;
  const ids = new Set(usable.map((s) => s.sense_id));
  const error_patterns: ErrorPattern[] = (Array.isArray(r.error_patterns) ? r.error_patterns : []).slice(0, 10).map((p: Record<string, unknown>, i: number) => ({
    pattern_id: str(p?.pattern_id, 8) || `P${i + 1}`,
    sense_id: ids.has(str(p?.sense_id, 8)) ? str(p?.sense_id, 8) : '*',
    kind: oneOf(p?.kind, PATTERN_KINDS, 'grammar'),
    wrong_example_fr: str(p?.wrong_example_fr, 200),
    correct_example_fr: str(p?.correct_example_fr, 200),
    explanation_ko: str(p?.explanation_ko, 300),
    exceptions_ko: str(p?.exceptions_ko, 300),
  }));
  return {
    base_form: str(r.base_form, 80),
    part_of_speech: str(r.part_of_speech, 60),
    senses: usable,
    error_patterns: error_patterns.filter((p) => p.explanation_ko),
    confusables: (Array.isArray(r.confusables) ? r.confusables : []).slice(0, 6).map((c: Record<string, unknown>) => ({ expression_fr: str(c?.expression_fr, 80), difference_ko: str(c?.difference_ko, 240), example_fr: str(c?.example_fr, 200) })).filter((c) => c.expression_fr),
    translation_notes_ko: strs(r.translation_notes_ko, 6, 240),
  };
}

/**
 * Build + cross-check, with the AI calls injected. The cross-check result
 * replaces the first draft only when it is itself valid; otherwise the
 * draft is kept and marked ai_generated.
 */
export async function buildVerifiedUsageProfile(opts: {
  expressionFr: string;
  model: string;
  checkModel: string | null;
  build: (system: string, user: string) => Promise<unknown>;
  check: (system: string, user: string) => Promise<unknown>;
}): Promise<{ profile: UsageProfile; provenance: ProfileProvenance } | null> {
  const draft = normalizeUsageProfile(await opts.build(USAGE_PROFILE_SYSTEM_PROMPT, buildUsageProfilePrompt(opts.expressionFr)));
  if (!draft) return null;
  const base: ProfileProvenance = {
    cache_key: usageCacheKey(opts.expressionFr),
    profile_version: USAGE_PROFILE_VERSION,
    prompt_version: USAGE_PROFILE_PROMPT_VERSION,
    model: opts.model,
    check_model: null,
    verification_status: 'ai_generated',
    sources: [],
    check_issues: [],
    check_confidence: null,
  };
  if (!opts.checkModel) return { profile: draft, provenance: base };
  try {
    const raw = (await opts.check(USAGE_PROFILE_CHECK_SYSTEM_PROMPT, buildUsageProfileCheckPrompt(opts.expressionFr, draft))) as Record<string, unknown>;
    const checked = normalizeUsageProfile(raw?.profile);
    if (!checked) return { profile: draft, provenance: base };
    const issues = (Array.isArray(raw.issues) ? raw.issues : []).slice(0, 20).map((x: Record<string, unknown>) => ({ path: str(x?.path, 80), problem_ko: str(x?.problem_ko, 300) }));
    const confidence = oneOf(raw.confidence, ['high', 'medium', 'low'] as const, 'low');
    return { profile: checked, provenance: { ...base, check_model: opts.checkModel, verification_status: 'ai_cross_checked', check_issues: issues, check_confidence: confidence } };
  } catch {
    return { profile: draft, provenance: base };
  }
}

// ---- views for the prompts --------------------------------------------------

/** Compact text for the generation / review prompts (keeps their input small). */
export function profileBrief(p: UsageProfile, opts: { forReview?: boolean } = {}): string {
  const lines: string[] = [`${p.base_form} (${p.part_of_speech})`];
  for (const s of p.senses) {
    lines.push(
      `[${s.sense_id}] ${s.definition_ko} — ${s.construction}; prép.: ${s.required_preposition}; sujet: ${s.subject_constraint}; compléments: ${s.complement_constraint}; registre: ${s.register}${s.variety === 'quebec' ? ' (Québec)' : ''}` +
        (opts.forReview ? '' : `; collocations: ${s.collocations.join(', ')}; contextes naturels: ${s.natural_contexts.join(' / ')}`) +
        (s.avoid_contexts.length ? `; à éviter: ${s.avoid_contexts.join(' / ')}` : '') +
        (s.model_sentence_fr ? `; ex.: ${s.model_sentence_fr}` : '')
    );
  }
  if (p.error_patterns.length) {
    lines.push('ERROR PATTERNS:');
    for (const e of p.error_patterns) lines.push(`(${e.pattern_id}, ${e.kind}, sens ${e.sense_id}) ✗ ${e.wrong_example_fr} → ✓ ${e.correct_example_fr} — ${e.explanation_ko}${e.exceptions_ko ? ` | acceptable: ${e.exceptions_ko}` : ''}`);
  }
  if (p.confusables.length) lines.push(`CONFUSABLES: ${p.confusables.map((c) => `${c.expression_fr} (${c.difference_ko})`).join('; ')}`);
  if (p.translation_notes_ko.length) lines.push(`TRANSLATION NOTES: ${p.translation_notes_ko.join(' / ')}`);
  return lines.join('\n');
}
