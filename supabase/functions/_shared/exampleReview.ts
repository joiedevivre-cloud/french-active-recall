// Simulation orale "Expressions variées": Generate -> Validate -> Regenerate
// -> Final validate -> Save.
//
// The review is a SEPARATE model call with its own reviewer prompt: it never
// sees the generator's self_check, only the sentences, the key expression and
// its meaning. The pass / fail decision is made HERE from the scores (not by
// the model's own "ok"), so the thresholds are testable:
//   - any grammar or meaning error            -> dropped
//   - naturalness or usage below 90           -> regenerated
//   - not one of the above but uncertain      -> not shown (검증 불확실)
// At most EXAMPLE_REVIEW_MAX_REGENERATIONS regeneration rounds, then the
// shortfall is reported with the reasons instead of padding with weaker
// sentences. Scores are the model's estimate -- never presented as a
// native-speaker or dictionary verification.
//
// Pure / no Deno APIs: the AI calls are injected (roleplay/index.ts,
// scripts/eval-expression-quality.ts, Vitest).
import { pickVariedExamples, type ExampleAccessors } from './exampleQuality.ts';

export const REVIEW_PROMPT_VERSION = 'review-v1';
export const EXAMPLE_REVIEW_MAX_REGENERATIONS = 3;
export const REVIEW_PASS_SCORE = 90;
export const REVIEW_TRANSLATION_SCORE = 85;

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

export const SCORE_KEYS = ['grammar', 'meaning', 'naturalness', 'collocation', 'realism', 'translation', 'usage', 'cefr'] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];

export interface ReviewVerdict {
  index: number;
  /** false = the reviewer returned nothing for this sentence */
  reviewed: boolean;
  scores: Record<ScoreKey, number>;
  grammar_error: boolean;
  meaning_error: boolean;
  /** the reviewer is not sure the usage is idiomatic (rare / regional / debatable) */
  uncertain: boolean;
  /** index (1-based) of an earlier / existing sentence it duplicates, 0 if none */
  duplicate_of: number;
  cefr_estimate: string;
  reason_ko: string;
  corrected_fr: string;
  corrected_ko: string;
}

const int100 = { type: 'integer', minimum: 0, maximum: 100 };
export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          scores: {
            type: 'object',
            properties: Object.fromEntries(SCORE_KEYS.map((k) => [k, int100])),
            required: [...SCORE_KEYS],
            additionalProperties: false,
          },
          grammar_error: { type: 'boolean' },
          meaning_error: { type: 'boolean' },
          uncertain: { type: 'boolean' },
          duplicate_of: { type: 'integer' },
          cefr_estimate: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
          reason_ko: { type: 'string' },
          corrected_fr: { type: 'string' },
          corrected_ko: { type: 'string' },
        },
        required: ['index', 'scores', 'grammar_error', 'meaning_error', 'uncertain', 'duplicate_of', 'cefr_estimate', 'reason_ko', 'corrected_fr', 'corrected_ko'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

export const REVIEW_SYSTEM_PROMPT = `You are an independent reviewer: a native French linguist (Québec French and standard French), an FLE teacher and a CEFR assessor. You did NOT write these sentences. Review each one strictly and on its own, for a Korean-speaking learner who will memorize it and say it in real conversations in Québec.

For EACH sentence give integer scores 0-100:
- grammar: agreement, conjugation, mood after its trigger, élision, pronoun position, prepositions.
- meaning: the sentence says something coherent and true to life; the key expression keeps its REAL meaning.
- naturalness: a native speaker would really say exactly this (no calque from Korean/English, no stiff textbook French, no rare word where a common one is used).
- collocation: the word combinations are idiomatic (e.g. "prendre une décision", not "faire une décision").
- realism: the situation is plausible in daily life, work, public services or formal talk.
- translation: the Korean (ko) is faithful (tense, negation, modality, who does what) and natural; no grammar commentary.
- usage: the KEY EXPRESSION is used with its own meaning and construction -- not the meaning of a similar-looking expression. Example: "s'accompagner de" means that something comes with / is accompanied by something ("Cette promotion s'accompagne de nouvelles responsabilités."); "Nous nous accompagnons de nos collations au travail" (meaning "we bring our snacks") is a MEANING ERROR -- that idea is "Nous apportons nos collations au travail". Likewise do not confuse accompagner qqn / être accompagné de qqn / aller avec qqn / apporter / emporter.
- cefr: the stated cefr_level fits the sentence (±1 level = still fine).

Flags: grammar_error = at least one real grammar error. meaning_error = the key expression is used with a wrong meaning or construction, or the sentence is incoherent. uncertain = you are not sure this usage is idiomatic (rare, regional, debatable) -- be honest, do not guess. duplicate_of = the 1-based index of an EARLIER sentence in this list (or of an "existing" sentence, numbered after the list) that has the same frame with only the subject / a noun / a place swapped; 0 if none.
reason_ko: in Korean, what is wrong or could be better (empty when everything is ≥ 90 and no flag). Grammar terms stay in French (subjonctif, COD, préposition...).
corrected_fr / corrected_ko: a corrected natural sentence that keeps the key expression with its real meaning, and its Korean translation; empty strings when no correction is needed. Never claim that a dictionary or a native speaker confirmed anything. Output JSON only.`;

export interface ReviewCandidate {
  text_fr: string;
  text_ko: string;
  /** the expression this sentence must use (key expression, or a comparison-card expression) */
  expression: string;
  structure_fr?: string;
  cefr_level?: string;
}

export function buildReviewUserMessage(input: { meaningKo?: string | null; construction?: string | null; candidates: ReviewCandidate[]; existing?: string[] }): string {
  return JSON.stringify({
    key_expression_meaning_ko: input.meaningKo ?? '',
    key_expression_construction: input.construction ?? '',
    sentences: input.candidates.map((c, i) => ({ index: i + 1, expression: c.expression, fr: c.text_fr, ko: c.text_ko, structure_fr: c.structure_fr ?? '', cefr_level: c.cefr_level ?? '' })),
    existing: (input.existing ?? []).slice(0, 30).map((fr, i) => ({ index: input.candidates.length + i + 1, fr })),
  });
}

const clamp = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0);

/** Model output -> verdicts by candidate position; a missing verdict counts as uncertain. */
export function normalizeVerdicts(raw: unknown, count: number): ReviewVerdict[] {
  const items = Array.isArray((raw as { items?: unknown })?.items) ? ((raw as { items: Record<string, unknown>[] }).items) : [];
  return Array.from({ length: count }, (_, i) => {
    const v = items.find((x) => x?.index === i + 1) ?? null;
    const s = (v?.scores ?? {}) as Record<string, unknown>;
    return {
      index: i + 1,
      reviewed: !!v,
      scores: Object.fromEntries(SCORE_KEYS.map((k) => [k, clamp(s[k])])) as Record<ScoreKey, number>,
      grammar_error: v ? v.grammar_error === true : false,
      meaning_error: v ? v.meaning_error === true : false,
      uncertain: v ? v.uncertain === true : true,
      duplicate_of: typeof v?.duplicate_of === 'number' && v.duplicate_of !== i + 1 ? v.duplicate_of : 0,
      cefr_estimate: typeof v?.cefr_estimate === 'string' ? v.cefr_estimate : '',
      reason_ko: typeof v?.reason_ko === 'string' ? v.reason_ko.slice(0, 600) : v ? '' : '검수 결과가 없습니다.',
      corrected_fr: typeof v?.corrected_fr === 'string' ? v.corrected_fr.trim().slice(0, 400) : '',
      corrected_ko: typeof v?.corrected_ko === 'string' ? v.corrected_ko.trim().slice(0, 400) : '',
    };
  });
}

/** Status shown to the learner -- decided from the scores, not by the model. */
export function reviewStatus(v: ReviewVerdict): ReviewStatus {
  if (!v.reviewed) return 'uncertain';
  if (v.grammar_error || v.scores.grammar < 70) return 'grammar_error';
  if (v.meaning_error || v.scores.meaning < 70 || v.scores.usage < 70) return 'meaning_error';
  if (v.scores.naturalness < 70 || v.scores.collocation < 70) return 'unnatural';
  if (v.uncertain) return 'uncertain';
  const core: ScoreKey[] = ['grammar', 'meaning', 'naturalness', 'usage', 'collocation', 'realism'];
  if (v.duplicate_of > 0 || core.some((k) => v.scores[k] < REVIEW_PASS_SCORE) || v.scores.translation < REVIEW_TRANSLATION_SCORE) return 'revise';
  return 'pass';
}

/**
 * Accept = status pass. One exception: everything French is ≥ 90 and only
 * the Korean needs a fix -> accept with the reviewer's corrected Korean.
 */
export function acceptance(v: ReviewVerdict): { accepted: boolean; status: ReviewStatus; fixedKo: string | null } {
  const status = reviewStatus(v);
  if (status === 'pass') return { accepted: true, status, fixedKo: null };
  if (status === 'revise' && v.duplicate_of === 0 && v.corrected_ko && v.scores.translation < REVIEW_TRANSLATION_SCORE) {
    const onlyKo = { ...v, scores: { ...v.scores, translation: 100 } };
    if (reviewStatus(onlyKo) === 'pass') return { accepted: true, status: 'pass', fixedKo: v.corrected_ko };
  }
  return { accepted: false, status, fixedKo: null };
}

export interface StoredReview {
  status: ReviewStatus;
  scores: Record<ScoreKey, number>;
  reason_ko: string;
  corrected_fr: string;
  corrected_ko: string;
  cefr_estimate: string;
  uncertain: boolean;
  duplicate_of: number;
  model: string;
  version: string;
  /** set when the Korean was replaced by the reviewer's correction */
  ko_fixed?: boolean;
  previous?: { text_fr: string; text_ko: string | null };
}

export function toStoredReview(v: ReviewVerdict, model: string, extra: Partial<StoredReview> = {}): StoredReview {
  return {
    status: reviewStatus(v),
    scores: v.scores,
    reason_ko: v.reason_ko,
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

export interface GeneratedExample {
  text_fr: string;
  text_ko: string;
  structure_fr: string;
  cefr_level: string;
  is_quebec: boolean;
  topic: string;
  expression_span: string;
  self_check?: Record<string, boolean> | null;
}

export interface Rejection {
  text_fr: string;
  status: ReviewStatus | 'filtered';
  reason_ko: string;
}

export interface ValidatedExamples {
  examples: (GeneratedExample & { review: StoredReview })[];
  rejected: Rejection[];
  /** regeneration rounds used (0..EXAMPLE_REVIEW_MAX_REGENERATIONS) */
  regenerations: number;
  /** examples still missing after the last round */
  shortfall: number;
}

const GEN_ACC: ExampleAccessors<GeneratedExample> = {
  text: (e) => e.text_fr ?? '',
  frame: (e) => e.structure_fr ?? '',
  check: (e) => e.self_check ?? null,
};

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
}): Promise<ValidatedExamples> {
  const maxRegen = opts.maxRegenerations ?? EXAMPLE_REVIEW_MAX_REGENERATIONS;
  const kept: (GeneratedExample & { review: StoredReview })[] = [];
  const rejected: Rejection[] = [];
  let round = 0;
  for (;;) {
    const need = opts.target - kept.length;
    if (need <= 0) break;
    let generated: GeneratedExample[];
    try {
      generated = await opts.generate(round === 0 ? need : need + 1, [...kept], [...rejected]);
    } catch (err) {
      if (round === 0) throw err; // nothing to show at all: the caller reports the failure
      break;
    }
    const fresh = pickVariedExamples(generated, GEN_ACC, { avoidTexts: opts.avoidTexts, kept });
    for (const g of generated) if (!fresh.includes(g) && g?.text_fr) rejected.push({ text_fr: g.text_fr, status: 'filtered', reason_ko: '중복·같은 문장 틀이거나 생성 단계 자체 점검에서 실패' });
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
      fresh.forEach((f, i) => {
        const v = verdicts[i];
        const a = acceptance(v);
        if (a.accepted && kept.length < opts.target) {
          kept.push({ ...f, text_ko: a.fixedKo ?? f.text_ko, review: toStoredReview(v, opts.model, a.fixedKo ? { ko_fixed: true, status: 'pass' } : {}) });
        } else if (!a.accepted) {
          rejected.push({ text_fr: f.text_fr, status: a.status, reason_ko: v.reason_ko || '' });
        }
      });
    }
    if (kept.length >= opts.target || round >= maxRegen || (opts.canContinue && !opts.canContinue())) break;
    round++;
  }
  return { examples: kept, rejected, regenerations: round, shortfall: Math.max(0, opts.target - kept.length) };
}

/** Short Korean summary of why examples were rejected (for the "부족" notice). */
export function summarizeRejections(rejected: Rejection[]): string {
  const counts = new Map<string, number>();
  for (const r of rejected) {
    const label = r.status === 'filtered' ? '중복·같은 구조' : REVIEW_STATUS_KO[r.status];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(', ');
}

/** Character range of the key expression in the sentence, for highlighting. */
export function spanRange(text: string, span: string | null | undefined): [number, number] | null {
  const s = (span ?? '').trim();
  if (!s) return null;
  const fold = (x: string) => x.normalize('NFC').replace(/[’ʼ]/g, "'").toLowerCase();
  const i = fold(text).indexOf(fold(s));
  return i >= 0 ? [i, i + s.length] : null;
}
