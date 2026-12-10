// 단어장 v3 §13: review cards for ONE construction (lemma_usages row) of a
// word, built deterministically from the saved data -- no AI call.
//
// The FSRS state stays per usage (review_states.lemma_usage_id, 0016), so
// knowing "recevoir un cadeau" never hides "recevoir un patient": each
// construction has its own card and history. The exercise TYPE rotates
// with reps so the same usage is met from several angles.

export interface UsageForReview {
  id: string;
  lemma: string;
  label: string;
  meaning_ko: string | null;
  pattern: string | null;
  preposition?: string | null;
  complement_types?: string[] | null;
  voice?: string | null;
  subject_role?: { role_fr?: string; role_ko?: string } | null;
  object_role?: { role_fr?: string; role_ko?: string } | null;
  examples: { fr: string; ko: string }[];
  sense_meaning_ko?: string | null;
  reformulations?: { original_expression: string; reformulated_expression: string; nuance_difference_ko?: string }[];
}

export type UsageExerciseType =
  | 'usage_fr_ko'
  | 'usage_ko_fr'
  | 'usage_preposition'
  | 'usage_complement'
  | 'usage_role'
  | 'usage_sense_choice'
  | 'usage_listening'
  | 'usage_reformulation';

export interface UsageExercise {
  type: UsageExerciseType;
  /** review_attempts.mode (0015 check list) */
  mode: 'meaning_recall' | 'fill_blank';
  promptKo: string;
  /** French text shown on the front ('' when hidden, e.g. listening) */
  front: string;
  /** text to speak (listening) */
  audio?: string;
  options?: string[];
  /** indexes of correct options (several for complement types) */
  correct?: number[];
  multi?: boolean;
  /** shown after answering */
  answerFr: string;
  answerKo: string;
}

const PREPOSITION_POOL = ['à', 'de', 'en', 'pour', 'sur', 'avec', 'par', 'dans', 'chez', 'contre'];
export const COMPLEMENT_OPTIONS = ['GN', 'infinitif', 'proposition'] as const;
const COMPLEMENT_LABEL: Record<string, string> = { GN: 'groupe nominal (GN)', infinitif: 'infinitif', proposition: 'proposition' };

const meaningOf = (u: UsageForReview) => u.sense_meaning_ko || u.meaning_ko || u.label;

/** deterministic shuffle so a re-render never reorders the options */
function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 13), 1597334677) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** first preposition of the pattern (after the lemma) that the example contains as a standalone word */
export function blankPreposition(pattern: string, lemma: string, example: string): { blanked: string; answer: string } | null {
  const tokens = pattern.toLowerCase().split(/[\s+]+/).filter(Boolean);
  const stem = lemma.toLowerCase().slice(0, Math.max(3, Math.min(lemma.length - 2, 5)));
  const start = Math.max(0, tokens.findIndex((t) => t.startsWith(stem)));
  for (const prep of tokens.slice(start + 1).filter((t) => PREPOSITION_POOL.includes(t))) {
    const re = new RegExp(`(^|[\\s'’(])(${prep})(?=\\s)`, 'i');
    const m = re.exec(example);
    if (!m) continue;
    const at = m.index + m[1].length;
    return { blanked: `${example.slice(0, at)}____${example.slice(at + prep.length)}`, answer: prep };
  }
  return null;
}

/** every exercise this usage's data can support (siblings = the lemma's other usages, for distractors) */
export function availableExercises(u: UsageForReview, siblings: UsageForReview[]): UsageExercise[] {
  const ex = u.examples[0] ?? null;
  const pattern = u.pattern ?? u.label;
  const out: UsageExercise[] = [];
  out.push({
    type: 'usage_fr_ko',
    mode: 'meaning_recall',
    promptKo: '이 쓰임의 뜻은?',
    front: ex ? `${pattern}\n${ex.fr}` : pattern,
    answerFr: pattern,
    answerKo: [meaningOf(u), ex?.ko].filter(Boolean).join(' — '),
  });
  out.push({
    type: 'usage_ko_fr',
    mode: 'meaning_recall',
    promptKo: `프랑스어로 말해 보세요: ${meaningOf(u)}${ex?.ko ? `\n(${ex.ko})` : ''}`,
    front: '',
    answerFr: ex ? `${pattern}\n${ex.fr}` : pattern,
    answerKo: meaningOf(u),
  });

  if (ex && u.pattern) {
    const b = blankPreposition(u.pattern, u.lemma, ex.fr);
    if (b) {
      const pool = [...new Set([b.answer, ...siblings.map((s) => s.preposition ?? '').flatMap((p) => p.split(/[,\s]+/)), ...PREPOSITION_POOL])]
        .filter((p) => PREPOSITION_POOL.includes(p));
      const options = seededShuffle([b.answer, ...pool.filter((p) => p !== b.answer).slice(0, 3)], u.id);
      out.push({ type: 'usage_preposition', mode: 'fill_blank', promptKo: '빈칸에 알맞은 préposition은?', front: b.blanked, options, correct: [options.indexOf(b.answer)], answerFr: ex.fr, answerKo: ex.ko });
    }
  }

  const comps = (u.complement_types ?? []).filter((c) => (COMPLEMENT_OPTIONS as readonly string[]).includes(c));
  if (comps.length > 0 && u.pattern) {
    const options = COMPLEMENT_OPTIONS.map((c) => COMPLEMENT_LABEL[c]);
    out.push({
      type: 'usage_complement',
      mode: 'meaning_recall',
      promptKo: `"${stripSlots(u.pattern)} ..." 뒤에 올 수 있는 것을 모두 고르세요.`,
      front: stripSlots(u.pattern),
      options,
      correct: comps.map((c) => COMPLEMENT_OPTIONS.indexOf(c as (typeof COMPLEMENT_OPTIONS)[number])),
      multi: true,
      answerFr: u.pattern,
      answerKo: ex ? `${ex.fr} — ${ex.ko}` : meaningOf(u),
    });
  }

  const role = u.subject_role?.role_ko;
  const otherRoles = [...new Set(siblings.map((s) => s.subject_role?.role_ko).filter((r): r is string => !!r && r !== role))];
  if (ex && role && otherRoles.length > 0) {
    const options = seededShuffle([role, ...otherRoles.slice(0, 3)], `${u.id}-role`);
    out.push({ type: 'usage_role', mode: 'meaning_recall', promptKo: '이 문장의 주어는 어떤 역할인가요?', front: ex.fr, options, correct: [options.indexOf(role)], answerFr: u.pattern ?? '', answerKo: `주어: ${role}${u.object_role?.role_ko ? ` · 대상: ${u.object_role.role_ko}` : ''}` });
  }

  const meaning = meaningOf(u);
  const otherMeanings = [...new Set(siblings.map(meaningOf).filter((m) => m && m !== meaning))];
  if (ex && otherMeanings.length > 0) {
    const options = seededShuffle([meaning, ...otherMeanings.slice(0, 3)], `${u.id}-sense`);
    out.push({ type: 'usage_sense_choice', mode: 'meaning_recall', promptKo: `이 문장에서 "${u.lemma}"의 뜻은?`, front: ex.fr, options, correct: [options.indexOf(meaning)], answerFr: u.pattern ?? '', answerKo: ex.ko });
    out.push({ type: 'usage_listening', mode: 'meaning_recall', promptKo: `듣고 "${u.lemma}"의 뜻을 고르세요.`, front: '', audio: ex.fr, options, correct: [options.indexOf(meaning)], answerFr: ex.fr, answerKo: ex.ko });
  }

  const refo = (u.reformulations ?? [])[0];
  const otherRefos = siblings.flatMap((s) => s.reformulations ?? []).map((r) => r.reformulated_expression).filter((r) => r && r !== refo?.reformulated_expression);
  if (refo && otherRefos.length > 0) {
    const options = seededShuffle([refo.reformulated_expression, ...[...new Set(otherRefos)].slice(0, 3)], `${u.id}-refo`);
    out.push({ type: 'usage_reformulation', mode: 'meaning_recall', promptKo: '같은 뜻으로 바꿔 말한 표현은?', front: refo.original_expression, options, correct: [options.indexOf(refo.reformulated_expression)], answerFr: refo.reformulated_expression, answerKo: refo.nuance_difference_ko ?? '' });
  }
  return out;
}

function stripSlots(pattern: string): string {
  return pattern.replace(/\s*\+\s*(inf\.|proposition.*|adj\.)$/i, '').replace(/\s+(qqch|qqn|qqn\/qqch)$/i, '').trim();
}

/** rotates through the available exercise types with the number of past reviews */
export function pickExercise(u: UsageForReview, siblings: UsageForReview[], reps: number): UsageExercise {
  const list = availableExercises(u, siblings);
  return list[reps % list.length];
}

export function isCorrect(ex: UsageExercise, chosen: number[]): boolean {
  const want = [...(ex.correct ?? [])].sort().join(',');
  return want === [...chosen].sort().join(',');
}
