// Simulation orale "Expressions variées": Generate -> Validate -> Regenerate
// -> Final validate -> Save.
//
// review-v2 (2026-12-12), after the real-model tests:
// - The reviewer gets the SAME usage profile as the generator (senses,
//   subject/complement conditions, error patterns with their exceptions) and
//   must check every error pattern against every sentence -- a per-expression
//   checklist built with the profile, not hard-coded per expression.
// - It answers with categorical checks, not eight 0-100 scores (fewer output
//   tokens, decisions that are easier to audit); the pass/fail decision is
//   made HERE from those checks.
// - Translation is a separate check: the reviewer first translates the French
//   itself (ko_independent), then compares the given Korean with it. A
//   correct French sentence with a wrong Korean is KEPT with a fixed Korean,
//   never regenerated.
// - "normative": disputed by grammarians but common in speech (se rappeler de
//   + nom...). Not shown as a model sentence for memorization, but not called
//   a grammar error either.
// - Duplicates: exact / mechanical word swaps are filtered in code before the
//   review; a sentence that only restates another one is flagged by the
//   reviewer. Sharing a grammatical frame is NOT a duplicate any more.
// Never presented as a native-speaker or dictionary verification.
//
// Pure / no Deno APIs: the AI calls are injected (roleplay/index.ts,
// scripts/eval-roleplay-examples.ts, Vitest).
import { pickVariedExamples, type ExampleAccessors } from './exampleQuality.ts';
import { isTruncation } from './openaiChat.ts';
import type { PatternKind } from './usageProfile.ts';

export const REVIEW_PROMPT_VERSION = 'review-v2';
export const EXAMPLE_REVIEW_MAX_REGENERATIONS = 3;
/** first call asks target + 2: the 2 spare candidates usually cover what the review rejects */
export const EXAMPLE_OVERGENERATE = 2;
/** naturalness (1-5) a sentence needs to be shown */
export const REVIEW_MIN_NATURALNESS = 4;

export type ReviewStatus = 'pass' | 'revise' | 'meaning_error' | 'grammar_error' | 'unnatural' | 'uncertain';
export const REVIEW_STATUSES: readonly ReviewStatus[] = ['pass', 'revise', 'meaning_error', 'grammar_error', 'unnatural', 'uncertain'];

export const REVIEW_STATUS_KO: Record<ReviewStatus, string> = {
  pass: '검수 통과',
  revise: '수정 권장',
  meaning_error: '의미 오류',
  grammar_error: '문법 오류',
  unnatural: '부자연스러운 표현',
  uncertain: '검증 불확실',
};

export interface ReviewChecks {
  grammar: 'ok' | 'error';
  usage: 'ok' | 'wrong_sense' | 'wrong_construction';
  /** 1-5; 5 = exactly what a native says, 4 = natural, 3 = understandable but not what a native says */
  naturalness: number;
  collocation: 'ok' | 'odd';
  normative: 'standard' | 'nonstandard';
  ko_match: 'ok' | 'minor' | 'wrong';
}

export interface ReviewVerdict {
  index: number;
  /** false = the reviewer returned nothing for this sentence */
  reviewed: boolean;
  sense_id: string;
  /** the reviewer's own translation of the French, written before comparing */
  ko_independent: string;
  checks: ReviewChecks;
  /** ids of the profile's error patterns this sentence commits */
  pattern_hits: string[];
  uncertain: boolean;
  /** index (1-based) of an earlier / existing sentence it merely restates, 0 if none */
  duplicate_of: number;
  cefr_estimate: string;
  reason_ko: string;
  ko_fixed: string;
  corrected_fr: string;
  corrected_ko: string;
}

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          ko_independent: { type: 'string', description: 'your own Korean translation of the FRENCH, written before reading the given Korean' },
          sense_id: { type: 'string', description: 'profile sense used, or "none"' },
          grammar: { type: 'string', enum: ['ok', 'error'] },
          usage: { type: 'string', enum: ['ok', 'wrong_sense', 'wrong_construction'] },
          pattern_hits: { type: 'array', items: { type: 'string' } },
          naturalness: { type: 'integer', minimum: 1, maximum: 5 },
          collocation: { type: 'string', enum: ['ok', 'odd'] },
          normative: { type: 'string', enum: ['standard', 'nonstandard'] },
          uncertain: { type: 'boolean' },
          duplicate_of: { type: 'integer' },
          cefr_estimate: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
          ko_match: { type: 'string', enum: ['ok', 'minor', 'wrong'] },
          ko_fixed: { type: 'string', description: 'corrected Korean when ko_match is not ok, else ""' },
          reason_ko: { type: 'string', description: 'Korean, 1 short sentence; REQUIRED whenever any check is not ok' },
          corrected_fr: { type: 'string', description: 'a corrected natural French sentence when the French is not ok, else ""' },
          corrected_ko: { type: 'string' },
        },
        required: ['index', 'ko_independent', 'sense_id', 'grammar', 'usage', 'pattern_hits', 'naturalness', 'collocation', 'normative', 'uncertain', 'duplicate_of', 'cefr_estimate', 'ko_match', 'ko_fixed', 'reason_ko', 'corrected_fr', 'corrected_ko'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

export const REVIEW_SYSTEM_PROMPT = `You are an independent reviewer: a native French linguist (Québec and standard French) and an FLE teacher. You did NOT write these sentences. A Korean-speaking learner will memorize each one and say it as is in real conversations in Québec.

For EACH sentence, in this order:
1. ko_independent: translate the FRENCH into Korean yourself, from the French alone.
2. sense_id: which sense of the USAGE PROFILE the key expression uses ("none" if none fits).
3. grammar: "error" only for a real error in standard French (agreement incl. participe passé, conjugation, mood after its trigger, élision, pronoun form and position, préposition). A form that is correct in some reading -- another sense, a negation, a past reference point, a fixed phrase -- is NOT an error.
4. usage: "wrong_sense" if the key expression is used with a meaning that is not one of its senses (e.g. a look-alike expression's meaning); "wrong_construction" if a sense's construction, préposition or subject/complement condition is broken (e.g. who feels / who is missed inverted, a person where a thing is required).
5. pattern_hits: check the sentence against EVERY error pattern of the profile and list the ids it commits. Respect each pattern's exceptions; do not list a pattern for a different sense.
6. naturalness 1-5: 5 = exactly what a native says, 4 = natural, 3 = understandable but not what a native would say (stiff, calque, forced situation, odd detail), 1-2 = wrong or absurd. collocation: "odd" for an unidiomatic word combination.
7. normative: "nonstandard" when the form is disputed by grammarians but common in speech (still not a grammar error).
8. uncertain: true when you are not sure (rare, regional, debatable). Do not guess.
9. duplicate_of: the 1-based index of an EARLIER sentence of this list or an "existing" sentence that says the same thing in the same situation with only a word swapped; 0 otherwise. Sharing a grammatical structure is NOT a duplicate.
10. ko_match: compare the given Korean with ko_independent: who does / feels what, direction of movement (가져가다/가져오다, 데려가다/데려오다), tense and time reference (부터 vs 째 vs 전에 vs 동안), negation, condition, nuance, register. "wrong" = the meaning differs; "minor" = same meaning but unnatural Korean. When not ok, write ko_fixed.
11. reason_ko: one short Korean sentence whenever anything is not ok; grammar terms stay in French. corrected_fr / corrected_ko: a corrected natural sentence keeping the key expression with its real meaning when the French is not ok; empty otherwise.
Be strict but fair: rejecting correct French is also an error. Never claim that a dictionary or a native speaker confirmed anything. Output JSON only.`;

export interface ReviewCandidate {
  text_fr: string;
  text_ko: string;
  /** the expression this sentence must use (key expression, or a comparison-card expression) */
  expression: string;
  structure_fr?: string;
  cefr_level?: string;
}

export function buildReviewUserMessage(input: {
  meaningKo?: string | null;
  construction?: string | null;
  /** profileBrief(profile, { forReview: true }) */
  profileText?: string | null;
  candidates: ReviewCandidate[];
  existing?: string[];
}): string {
  return JSON.stringify({
    key_expression_meaning_ko: input.meaningKo ?? '',
    key_expression_construction: input.construction ?? '',
    usage_profile: input.profileText ?? 'not available: judge from standard usage',
    sentences: input.candidates.map((c, i) => ({ index: i + 1, expression: c.expression, fr: c.text_fr, ko: c.text_ko, cefr_level: c.cefr_level ?? '' })),
    existing: (input.existing ?? []).slice(0, 30).map((fr, i) => ({ index: input.candidates.length + i + 1, fr })),
  });
}

const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = <T extends string>(v: unknown, list: readonly T[], dflt: T): T => (list.includes(v as T) ? (v as T) : dflt);

/** Model output -> verdicts by candidate position; a missing verdict counts as unreviewed (never shown). */
export function normalizeVerdicts(raw: unknown, count: number): ReviewVerdict[] {
  const items = Array.isArray((raw as { items?: unknown })?.items) ? (raw as { items: Record<string, unknown>[] }).items : [];
  return Array.from({ length: count }, (_, i) => {
    const v = items.find((x) => x?.index === i + 1) ?? null;
    const nat = typeof v?.naturalness === 'number' ? Math.max(1, Math.min(5, Math.round(v.naturalness))) : 1;
    return {
      index: i + 1,
      reviewed: !!v,
      sense_id: s(v?.sense_id, 8),
      ko_independent: s(v?.ko_independent, 400),
      checks: {
        grammar: v ? oneOf(v.grammar, ['ok', 'error'] as const, 'error') : 'error',
        usage: v ? oneOf(v.usage, ['ok', 'wrong_sense', 'wrong_construction'] as const, 'wrong_sense') : 'wrong_sense',
        naturalness: nat,
        collocation: oneOf(v?.collocation, ['ok', 'odd'] as const, 'odd'),
        normative: oneOf(v?.normative, ['standard', 'nonstandard'] as const, 'standard'),
        ko_match: oneOf(v?.ko_match, ['ok', 'minor', 'wrong'] as const, 'wrong'),
      },
      pattern_hits: Array.isArray(v?.pattern_hits) ? (v.pattern_hits as unknown[]).map((x) => s(x, 8)).filter(Boolean).slice(0, 8) : [],
      uncertain: v ? v.uncertain === true : true,
      duplicate_of: typeof v?.duplicate_of === 'number' && v.duplicate_of !== i + 1 ? v.duplicate_of : 0,
      cefr_estimate: s(v?.cefr_estimate, 2),
      reason_ko: v ? s(v.reason_ko, 600) : '검수 결과가 없습니다.',
      ko_fixed: s(v?.ko_fixed, 400),
      corrected_fr: s(v?.corrected_fr, 400),
      corrected_ko: s(v?.corrected_ko, 400),
    };
  });
}

/** Pattern id -> kind, from the profile, so a hit on a "normative" pattern is not called a grammar error. */
export type PatternKinds = Record<string, PatternKind>;

/** Status shown to the learner -- decided here from the checks, not by the model. */
export function reviewStatus(v: ReviewVerdict, kinds: PatternKinds = {}): ReviewStatus {
  if (!v.reviewed) return 'uncertain';
  const hits = v.pattern_hits.map((id) => kinds[id] ?? 'grammar');
  if (v.checks.grammar === 'error' || hits.includes('grammar')) return 'grammar_error';
  if (v.checks.usage !== 'ok' || hits.includes('meaning')) return 'meaning_error';
  if (v.checks.naturalness < REVIEW_MIN_NATURALNESS || v.checks.collocation === 'odd' || hits.includes('collocation')) return 'unnatural';
  if (v.uncertain) return 'uncertain';
  if (v.checks.normative === 'nonstandard' || hits.includes('normative') || v.duplicate_of > 0) return 'revise';
  return 'pass';
}

/** Short Korean reason when the model left reason_ko empty (it must never be blank on a rejection). */
export function fallbackReason(v: ReviewVerdict, status: ReviewStatus): string {
  if (v.reason_ko) return v.reason_ko;
  if (!v.reviewed) return '검수 결과가 없습니다.';
  const parts = [
    v.checks.grammar === 'error' && '문법 오류',
    v.checks.usage === 'wrong_sense' && '핵심 표현의 의미가 다름',
    v.checks.usage === 'wrong_construction' && '핵심 표현의 구조·주어/보어 조건 위반',
    v.pattern_hits.length > 0 && `대표 오류 패턴 ${v.pattern_hits.join(', ')}`,
    v.checks.naturalness < REVIEW_MIN_NATURALNESS && `자연스러움 ${v.checks.naturalness}/5`,
    v.checks.collocation === 'odd' && '어휘 결합 어색',
    v.checks.normative === 'nonstandard' && '규범 문법상 권장되지 않는 형태',
    v.uncertain && '용법 판단 불확실',
    v.duplicate_of > 0 && `${v.duplicate_of}번 문장과 같은 내용`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : REVIEW_STATUS_KO[status];
}

/**
 * Accept = the French passes. A Korean that does not match is replaced by
 * the reviewer's fix (or its own independent translation): the French is
 * never thrown away for a translation problem.
 */
export function acceptance(v: ReviewVerdict, kinds: PatternKinds = {}): { accepted: boolean; status: ReviewStatus; fixedKo: string | null } {
  const status = reviewStatus(v, kinds);
  if (status !== 'pass') return { accepted: false, status, fixedKo: null };
  if (v.checks.ko_match !== 'ok') {
    const fixed = v.ko_fixed || v.ko_independent;
    if (fixed) return { accepted: true, status, fixedKo: fixed };
    return { accepted: false, status: 'revise', fixedKo: null };
  }
  return { accepted: true, status, fixedKo: null };
}

export interface StoredReview {
  status: ReviewStatus;
  checks: ReviewChecks;
  sense_id: string;
  pattern_hits: string[];
  reason_ko: string;
  corrected_fr: string;
  corrected_ko: string;
  cefr_estimate: string;
  uncertain: boolean;
  duplicate_of: number;
  model: string;
  version: string;
  /** provenance of the usage profile the review followed */
  profile_version?: string | null;
  profile_status?: string | null;
  /** set when the Korean was replaced by the reviewer's correction */
  ko_fixed?: boolean;
  previous?: { text_fr: string; text_ko: string | null };
  /** review-v1 rows still carry 0-100 scores */
  scores?: Record<string, number>;
}

export function toStoredReview(v: ReviewVerdict, model: string, extra: Partial<StoredReview> = {}, kinds: PatternKinds = {}): StoredReview {
  const status = reviewStatus(v, kinds);
  return {
    status,
    checks: v.checks,
    sense_id: v.sense_id,
    pattern_hits: v.pattern_hits,
    reason_ko: fallbackReason(v, status) === REVIEW_STATUS_KO.pass ? '' : fallbackReason(v, status),
    corrected_fr: v.corrected_fr,
    corrected_ko: v.corrected_ko,
    cefr_estimate: v.cefr_estimate,
    uncertain: v.uncertain,
    duplicate_of: v.duplicate_of,
    model,
    version: REVIEW_PROMPT_VERSION,
    ...extra,
  };
}

// ---- the loop -----------------------------------------------------------------

const rank = (v: ReviewVerdict) => v.checks.naturalness * 10 + (v.checks.ko_match === 'ok' ? 1 : 0);

export interface GeneratedExample {
  text_fr: string;
  text_ko: string;
  structure_fr: string;
  cefr_level: string;
  is_quebec: boolean;
  topic: string;
  expression_span: string;
  sense_id?: string;
  /** v3 generations only */
  self_check?: Record<string, boolean> | null;
}

export interface Rejection {
  text_fr: string;
  text_ko?: string;
  status: ReviewStatus | 'filtered';
  reason_ko: string;
  round?: number;
}

export interface ValidatedExamples {
  examples: (GeneratedExample & { review: StoredReview })[];
  rejected: Rejection[];
  /** regeneration rounds used (0..EXAMPLE_REVIEW_MAX_REGENERATIONS) */
  regenerations: number;
  /** examples still missing after the last round */
  shortfall: number;
  /** a generation hit the output limit and was retried with fewer sentences */
  truncationRetries: number;
}

const GEN_ACC: ExampleAccessors<GeneratedExample> = {
  text: (e) => e.text_fr ?? '',
  frame: (e) => e.structure_fr ?? '',
  check: (e) => e.self_check ?? null,
};

/** Code-level check: the key expression must actually be in the sentence. */
export function spanPresent(e: GeneratedExample): boolean {
  return spanRange(e.text_fr ?? '', e.expression_span) !== null;
}

/**
 * generate(need, kept, rejected) -> candidates; review(candidates, kept) ->
 * raw review JSON. Kept examples are never reviewed again or dropped.
 */
export async function runValidatedExamples(opts: {
  target: number;
  expression: string;
  avoidTexts?: string[];
  model: string;
  generate: (need: number, kept: GeneratedExample[], rejected: Rejection[]) => Promise<GeneratedExample[]>;
  review: (candidates: ReviewCandidate[], kept: GeneratedExample[]) => Promise<unknown>;
  maxRegenerations?: number;
  /** false = out of time budget: stop regenerating, report the shortfall */
  canContinue?: () => boolean;
  /** extra candidates asked in the first call, so one generate + one review usually suffice */
  overGenerate?: number;
  /** pattern kinds from the usage profile */
  patternKinds?: PatternKinds;
  /** extra fields stored with each review */
  reviewExtra?: Partial<StoredReview>;
}): Promise<ValidatedExamples> {
  const maxRegen = opts.maxRegenerations ?? EXAMPLE_REVIEW_MAX_REGENERATIONS;
  const kinds = opts.patternKinds ?? {};
  const kept: (GeneratedExample & { review: StoredReview })[] = [];
  const rejected: Rejection[] = [];
  let round = 0;
  let truncationRetries = 0;
  for (;;) {
    const need = opts.target - kept.length;
    if (need <= 0) break;
    const ask = round === 0 ? need + (opts.overGenerate ?? EXAMPLE_OVERGENERATE) : need + 1;
    let generated: GeneratedExample[];
    try {
      generated = await opts.generate(ask, [...kept], [...rejected]);
    } catch (err) {
      // output limit hit (the model looped or wrote too much): one retry asking only what is needed
      if (isTruncation(err) && ask > need) {
        truncationRetries++;
        try {
          generated = await opts.generate(need, [...kept], [...rejected]);
        } catch (err2) {
          if (round === 0) throw err2;
          break;
        }
      } else {
        if (round === 0) throw err; // nothing to show at all: the caller reports the failure
        break;
      }
    }
    // exact duplicates and mechanical word swaps only; same frame is fine (review-v2)
    const distinct = pickVariedExamples(generated, GEN_ACC, { avoidTexts: opts.avoidTexts, kept, frames: false });
    const fresh = distinct.filter(spanPresent);
    for (const g of generated) {
      if (!g?.text_fr || fresh.includes(g)) continue;
      rejected.push({ text_fr: g.text_fr, text_ko: g.text_ko, round, status: 'filtered', reason_ko: distinct.includes(g) ? '핵심 표현이 문장에서 확인되지 않음' : '이미 있는 문장과 같거나 단어만 바꾼 문장' });
    }
    if (fresh.length) {
      let verdicts: ReviewVerdict[];
      try {
        verdicts = normalizeVerdicts(
          await opts.review(fresh.map((f) => ({ text_fr: f.text_fr, text_ko: f.text_ko, expression: opts.expression, structure_fr: f.structure_fr, cefr_level: f.cefr_level })), [...kept]),
          fresh.length
        );
      } catch {
        // unreviewed sentences are never shown
        verdicts = normalizeVerdicts({ items: [] }, fresh.length).map((v) => ({ ...v, reason_ko: '검수 호출 실패 — 검수되지 않은 문장은 표시하지 않습니다.' }));
      }
      const passed: { f: GeneratedExample; v: ReviewVerdict; fixedKo: string | null }[] = [];
      fresh.forEach((f, i) => {
        const v = verdicts[i];
        const a = acceptance(v, kinds);
        if (a.accepted) passed.push({ f, v, fixedKo: a.fixedKo });
        else rejected.push({ text_fr: f.text_fr, text_ko: f.text_ko, round, status: a.status, reason_ko: fallbackReason(v, a.status) });
      });
      // more passed than needed (over-generation): keep the most natural, in their original order
      const best = new Set([...passed].sort((x, y) => rank(y.v) - rank(x.v)).slice(0, Math.max(0, opts.target - kept.length)));
      for (const p of passed) {
        if (!best.has(p)) continue;
        kept.push({ ...p.f, text_ko: p.fixedKo ?? p.f.text_ko, review: toStoredReview(p.v, opts.model, { ...(opts.reviewExtra ?? {}), ...(p.fixedKo ? { ko_fixed: true } : {}) }, kinds) });
      }
    }
    if (kept.length >= opts.target || round >= maxRegen || (opts.canContinue && !opts.canContinue())) break;
    round++;
  }
  return { examples: kept, rejected, regenerations: round, shortfall: Math.max(0, opts.target - kept.length), truncationRetries };
}

/** Short Korean summary of why examples were rejected (for the "부족" notice). */
export function summarizeRejections(rejected: Rejection[]): string {
  const counts = new Map<string, number>();
  for (const r of rejected) {
    const label = r.status === 'filtered' ? '중복·핵심 표현 누락' : REVIEW_STATUS_KO[r.status];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(', ');
}

/** Character range of the key expression in the sentence, for highlighting. */
export function spanRange(text: string, span: string | null | undefined): [number, number] | null {
  const t = (span ?? '').trim();
  if (!t) return null;
  const fold = (x: string) => x.normalize('NFC').replace(/[’ʼ]/g, "'").toLowerCase();
  const i = fold(text).indexOf(fold(t));
  return i >= 0 ? [i, i + t.length] : null;
}
