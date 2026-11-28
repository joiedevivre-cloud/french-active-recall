/**
 * Pure logic for practice sessions (/practice): which targets exist, which
 * a source picks, the item queue, per-construction stats/mastery, priority,
 * the FSRS anti-inflation rule, measured fluency, and the ChatGPT
 * conversation prompt. No I/O -- everything here is unit-tested.
 *
 * A "target" is one construction of one saved expression
 * (expression_id + construction_key). The same verb with different
 * constructions ("confier qqch à qqn" / "se confier à qqn") is therefore
 * several independent targets.
 */
import { normalizeFr } from '@/lib/normalizeFr';
import type { DbRating } from '@/lib/fsrs';
import { patternsOf, type PracticeCandidate } from './randomTarget';

export const MAIN_CONSTRUCTION = '__main__';

export function constructionKeyOf(pattern: string | null | undefined): string {
  const p = (pattern ?? '').trim();
  return p ? normalizeFr(p).replace(/\s+/g, ' ') : MAIN_CONSTRUCTION;
}

export function targetKey(expressionId: string, constructionKey: string): string {
  return `${expressionId}::${constructionKey}`;
}

export interface CatalogExpression extends PracticeCandidate {
  is_favorite: boolean;
  created_at: string;
  lemma: string | null;
}

export interface PracticeTargetDef {
  key: string;
  expressionId: string;
  pattern: string | null;
  constructionKey: string;
  expressionFr: string;
  meaningKo: string | null;
  lemma: string | null;
  isFavorite: boolean;
  createdAt: string;
}

/** Every selectable target: one per analyzed construction, or one "main" target for an unanalyzed expression. */
export function buildCatalog(expressions: CatalogExpression[]): PracticeTargetDef[] {
  const out: PracticeTargetDef[] = [];
  for (const e of expressions) {
    const patterns = patternsOf(e);
    const base = {
      expressionId: e.id,
      expressionFr: e.expression_fr,
      meaningKo: e.meaning_ko,
      lemma: e.lemma,
      isFavorite: e.is_favorite,
      createdAt: e.created_at,
    };
    if (patterns.length === 0) out.push({ ...base, key: targetKey(e.id, MAIN_CONSTRUCTION), pattern: null, constructionKey: MAIN_CONSTRUCTION });
    for (const p of patterns) {
      const ck = constructionKeyOf(p);
      out.push({ ...base, key: targetKey(e.id, ck), pattern: p, constructionKey: ck });
    }
  }
  return out;
}

// ---- stats ----------------------------------------------------------------------

export interface AttemptRow {
  expression_id: string | null;
  construction_key: string | null;
  attempt_type: string;
  self_rating: DbRating | null;
  hint_used: boolean;
  exercise_id: string | null;
  created_at: string;
  practice_meta: { response_start_ms?: number | null } | null;
}

export interface ReviewStateLite {
  expression_id: string;
  due_at: string;
  last_reviewed_at: string | null;
}

export interface ModeStats {
  attempts: number;
  correct: number;
  /** 0..100 from the most recent attempts, null when never practiced in this mode */
  mastery: number | null;
}

export interface TargetStats {
  writing: ModeStats;
  speaking: ModeStats;
  avgResponseStartMs: number | null;
  hintCount: number;
  situationCount: number;
  lastPracticedAt: string | null;
  lastRating: DbRating | null;
  lastRatingAt: string | null;
  nextDueAt: string | null;
  lastReviewedAt: string | null;
}

const RATING_SCORE: Record<DbRating, number> = { again: 0, hard: 0.45, good: 0.8, easy: 1 };
const MASTERY_WINDOW = 6;

export function isCorrectRating(r: DbRating | null | undefined): boolean {
  return r === 'good' || r === 'easy';
}

/** Recent-window average (hint use costs 0.2) -- a few lucky answers can't max it out, one bad day can't zero it. */
export function masteryFrom(rows: AttemptRow[]): number | null {
  const graded = rows.filter((r) => r.self_rating).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, MASTERY_WINDOW);
  if (graded.length === 0) return null;
  const avg = graded.reduce((s, r) => s + Math.max(0, RATING_SCORE[r.self_rating!] - (r.hint_used ? 0.2 : 0)), 0) / graded.length;
  // fewer than 3 data points: cap at 70 so "숙련" needs repeated success
  const capped = graded.length < 3 ? Math.min(avg, 0.7) : avg;
  return Math.round(capped * 100);
}

export type MasteryLevel = 'new' | 'weak' | 'medium' | 'strong';
export function masteryLevel(m: number | null): MasteryLevel {
  if (m === null) return 'new';
  if (m < 50) return 'weak';
  if (m < 80) return 'medium';
  return 'strong';
}
export const MASTERY_LABEL: Record<MasteryLevel, string> = { new: '새로움', weak: '약함', medium: '보통', strong: '숙련' };

export function overallMastery(s: TargetStats): number | null {
  const v = [s.writing.mastery, s.speaking.mastery].filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}

/**
 * Per-target stats from review_attempts. Attempts with a construction_key
 * count for that construction; legacy attempts without one (made before
 * practice sessions existed) count for the expression's main/first target
 * only, so old history isn't lost but isn't multiplied either.
 */
export function computeTargetStats(
  catalog: PracticeTargetDef[],
  attempts: AttemptRow[],
  reviewStates: ReviewStateLite[]
): Map<string, TargetStats> {
  const firstKeyByExpr = new Map<string, string>();
  for (const t of catalog) if (!firstKeyByExpr.has(t.expressionId)) firstKeyByExpr.set(t.expressionId, t.key);
  const validKeys = new Set(catalog.map((t) => t.key));
  const byKey = new Map<string, AttemptRow[]>();
  for (const a of attempts) {
    if (!a.expression_id) continue;
    let key = a.construction_key ? targetKey(a.expression_id, a.construction_key) : firstKeyByExpr.get(a.expression_id);
    if (key && !validKeys.has(key)) key = firstKeyByExpr.get(a.expression_id);
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push(a);
    byKey.set(key, list);
  }
  const rsByExpr = new Map(reviewStates.map((r) => [r.expression_id, r]));
  const out = new Map<string, TargetStats>();
  for (const t of catalog) {
    const rows = byKey.get(t.key) ?? [];
    const w = rows.filter((r) => r.attempt_type === 'writing');
    const sp = rows.filter((r) => r.attempt_type === 'speaking');
    const starts = rows.map((r) => r.practice_meta?.response_start_ms).filter((x): x is number => typeof x === 'number' && x >= 0);
    const sorted = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
    const lastGraded = sorted.find((r) => r.self_rating);
    const rs = rsByExpr.get(t.expressionId);
    out.set(t.key, {
      writing: { attempts: w.length, correct: w.filter((r) => isCorrectRating(r.self_rating)).length, mastery: masteryFrom(w) },
      speaking: { attempts: sp.length, correct: sp.filter((r) => isCorrectRating(r.self_rating)).length, mastery: masteryFrom(sp) },
      avgResponseStartMs: starts.length ? Math.round(starts.reduce((a, b) => a + b, 0) / starts.length) : null,
      hintCount: rows.filter((r) => r.hint_used).length,
      situationCount: new Set(rows.map((r) => r.exercise_id).filter(Boolean)).size,
      lastPracticedAt: sorted[0]?.created_at ?? null,
      lastRating: lastGraded?.self_rating ?? null,
      lastRatingAt: lastGraded?.created_at ?? null,
      nextDueAt: rs?.due_at ?? null,
      lastReviewedAt: rs?.last_reviewed_at ?? null,
    });
  }
  return out;
}

const DAY = 86_400_000;

export function isRecentlyWrong(s: TargetStats, now: Date): boolean {
  return (s.lastRating === 'again' || s.lastRating === 'hard') && !!s.lastRatingAt && now.getTime() - new Date(s.lastRatingAt).getTime() < 14 * DAY;
}

export function isDue(s: TargetStats, now: Date): boolean {
  return !!s.nextDueAt && new Date(s.nextDueAt).getTime() <= now.getTime();
}

/**
 * Who should come first in 숙련도 낮은 / 집중 훈련: recently wrong, slow to
 * start answering, hint-dependent, fine in writing but weak (or untried) in
 * speaking, due for review, low mastery.
 */
export type PriorityReason = 'recent_wrong' | 'slow' | 'hint' | 'speaking_gap' | 'due';
export const PRIORITY_REASON_LABEL: Record<PriorityReason, string> = {
  recent_wrong: '최근 틀림',
  slow: '답변 시작이 느림',
  hint: '힌트를 자주 씀',
  speaking_gap: '작문은 되는데 말하기가 약함',
  due: '복습 예정',
};

export interface PriorityBreakdown {
  score: number;
  reasons: PriorityReason[];
  /** writing is fine but speaking is weak or never tried -> prefer a speaking exercise */
  speakingGap: boolean;
}

export function priorityBreakdown(s: TargetStats, now: Date): PriorityBreakdown {
  let score = 0;
  const reasons: PriorityReason[] = [];
  if (isRecentlyWrong(s, now)) {
    score += 3;
    reasons.push('recent_wrong');
  }
  if (s.avgResponseStartMs !== null && s.avgResponseStartMs > 10_000) {
    score += 1.5;
    reasons.push('slow');
  }
  const total = s.writing.attempts + s.speaking.attempts;
  if (total > 0 && s.hintCount / total > 0.3) {
    score += 1.5;
    reasons.push('hint');
  }
  let speakingGap = false;
  if (s.writing.mastery !== null && s.writing.mastery >= 70) {
    if (s.speaking.mastery === null) {
      score += 1;
      speakingGap = true;
    } else if (s.speaking.mastery < s.writing.mastery - 25) {
      score += 2;
      speakingGap = true;
    }
    if (speakingGap) reasons.push('speaking_gap');
  }
  if (isDue(s, now)) {
    score += 2;
    reasons.push('due');
  }
  const m = overallMastery(s);
  score += m === null ? 0.5 : (100 - m) / 50;
  return { score: Math.round(score * 100) / 100, reasons, speakingGap };
}

export function priorityScore(s: TargetStats, now: Date): number {
  return priorityBreakdown(s, now).score;
}

/**
 * The same priority rules rolled up per expression (the 오늘의 학습 queue is
 * per expression, not per construction): the expression's most urgent
 * construction sets its score; reasons and the speaking gap are unioned.
 */
export function expressionPrioritySignals(catalog: PracticeTargetDef[], stats: Map<string, TargetStats>, now: Date): Map<string, PriorityBreakdown> {
  const out = new Map<string, PriorityBreakdown>();
  for (const t of catalog) {
    const s = stats.get(t.key);
    if (!s) continue;
    const b = priorityBreakdown(s, now);
    const cur = out.get(t.expressionId);
    if (!cur) {
      out.set(t.expressionId, { ...b, reasons: [...b.reasons] });
      continue;
    }
    cur.score = Math.max(cur.score, b.score);
    cur.speakingGap = cur.speakingGap || b.speakingGap;
    for (const r of b.reasons) if (!cur.reasons.includes(r)) cur.reasons.push(r);
  }
  return out;
}

// ---- sources --------------------------------------------------------------------

export type PracticeSource = 'manual' | 'random' | 'recent_added' | 'recent_wrong' | 'due' | 'low_mastery' | 'favorite';
export const SOURCE_LABEL: Record<PracticeSource, string> = {
  manual: '직접 선택',
  random: '랜덤 선택',
  recent_added: '최근 추가한 표현',
  recent_wrong: '최근 틀린 표현',
  due: '복습 예정 표현',
  low_mastery: '숙련도가 낮은 표현',
  favorite: '즐겨찾기 표현',
};

/** Target keys a source pre-selects (the learner can still edit the selection). 'manual' selects nothing. */
export function selectBySource(
  source: PracticeSource,
  catalog: PracticeTargetDef[],
  stats: Map<string, TargetStats>,
  now: Date,
  limit: number,
  rand: () => number = Math.random
): string[] {
  const st = (t: PracticeTargetDef) => stats.get(t.key)!;
  let list: PracticeTargetDef[];
  switch (source) {
    case 'manual':
      return [];
    case 'random': {
      const pool = [...catalog];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      list = pool;
      break;
    }
    case 'recent_added':
      list = [...catalog].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      break;
    case 'recent_wrong':
      list = catalog.filter((t) => isRecentlyWrong(st(t), now)).sort((a, b) => (st(b).lastRatingAt ?? '').localeCompare(st(a).lastRatingAt ?? ''));
      break;
    case 'due':
      list = catalog.filter((t) => isDue(st(t), now)).sort((a, b) => (st(a).nextDueAt ?? '').localeCompare(st(b).nextDueAt ?? ''));
      break;
    case 'low_mastery':
      list = [...catalog].sort((a, b) => priorityScore(st(b), now) - priorityScore(st(a), now));
      break;
    case 'favorite':
      list = catalog.filter((t) => t.isFavorite);
      break;
  }
  return list.slice(0, limit).map((t) => t.key);
}

// ---- session queue --------------------------------------------------------------

export type ItemMode = 'writing' | 'speaking';
export type SessionMode = 'writing' | 'speaking' | 'focus';
export type SessionOrder = 'by_target' | 'shuffle';
export type Niveau = 1 | 2 | 3;

export interface PendingAnswer {
  answer: string;
  correction: unknown;
  suggestedRating: DbRating | null;
  speech: { transcriptRaw: string; edited: boolean; durationMs: number | null } | null;
  responseStartMs: number | null;
  hintLevel: number;
  /** 재녹음 count for this item (optional: older saved sessions lack it) */
  reRecordCount?: number;
  /** 말하기 연습 counts (optional: older saved sessions lack it) */
  counts?: SpeakingCounts;
}

/** Per-item speaking practice counts saved to the 학습 기록. */
export interface SpeakingCounts {
  /** example-sentence repetitions played (each repeat counts) */
  sentenceListens: number;
  /** single words tapped and played */
  wordListens: number;
  /** shadowing takes recorded */
  shadows: number;
  /** answer recordings made (first + re-records) */
  recordings: number;
  reRecords: number;
  /** AI transcription calls actually made */
  transcribes: number;
}

export const EMPTY_SPEAKING_COUNTS: SpeakingCounts = { sentenceListens: 0, wordListens: 0, shadows: 0, recordings: 0, reRecords: 0, transcribes: 0 };

export interface SessionItem {
  id: string;
  targetIdx: number;
  mode: ItemMode;
  variation: string;
  status: 'pending' | 'done' | 'skipped';
  exerciseId?: string | null;
  /** re-solving a past exercise: reuse this exercise instead of generating one */
  fixedExercise?: boolean;
  pending?: PendingAnswer | null;
  result?: { attemptId: string; rating: DbRating; correct: boolean; answer: string; responseStartMs: number | null; hintUsed: boolean; fsrsApplied: boolean } | null;
}

/** Situation axes so 5 exercises on one construction differ in more than a noun. */
export const VARIATIONS = [
  '일상생활, 주어 je, présent',
  '직장·업무, 주어 nous 또는 on, passé composé',
  '가족·친구, 주어 il/elle, futur proche',
  '여행·이동, 주어 tu (질문/권유), conditionnel 가능',
  '날씨·계절, 주어 je, imparfait 또는 présent, 짧은 문장',
  '건강·운동, 주어 ils/elles, présent, 이유를 덧붙인 긴 문장',
  '쇼핑·서비스(몬트리올), 주어 je, 정중한 요청',
  '학교·공부, 주어 on, passé composé + 결과',
  '주거·이웃, 주어 vous, présent, 부정문',
  '감정·관계, 주어 je, passé composé, 시간 표현 포함',
];

export function variationFor(targetIdx: number, n: number): string {
  return VARIATIONS[(targetIdx * 3 + n) % VARIATIONS.length];
}

export function buildSessionItems(input: {
  targetCount: number;
  perTarget: number;
  mode: SessionMode;
  order: SessionOrder;
  rand?: () => number;
  idFactory?: () => string;
}): SessionItem[] {
  const rand = input.rand ?? Math.random;
  const id = input.idFactory ?? (() => crypto.randomUUID());
  const perTarget = Math.max(1, Math.min(30, Math.floor(input.perTarget)));
  const items: SessionItem[] = [];
  for (let t = 0; t < input.targetCount; t++) {
    const writingCount = input.mode === 'writing' ? perTarget : input.mode === 'speaking' ? 0 : Math.ceil(perTarget / 2);
    for (let n = 0; n < perTarget; n++) {
      items.push({ id: id(), targetIdx: t, mode: n < writingCount ? 'writing' : 'speaking', variation: variationFor(t, n), status: 'pending' });
    }
  }
  if (input.order === 'by_target') return items;

  // shuffle, then avoid the same target twice in a row where possible
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (let i = 1; i < pool.length; i++) {
    if (pool[i].targetIdx !== pool[i - 1].targetIdx) continue;
    const swap = pool.findIndex((p, k) => k > i && p.targetIdx !== pool[i - 1].targetIdx);
    if (swap > 0) [pool[i], pool[swap]] = [pool[swap], pool[i]];
  }
  if (input.mode === 'focus') {
    // keep 작문 → 말하기 within each target even when shuffled
    const seen = new Map<number, number>();
    for (const it of pool) {
      const k = seen.get(it.targetIdx) ?? 0;
      const writingCount = Math.ceil(perTarget / 2);
      it.mode = k < writingCount ? 'writing' : 'speaking';
      seen.set(it.targetIdx, k + 1);
    }
  }
  return pool;
}

/** Where to resume: the first item that isn't finished. */
export function resumeIndex(items: SessionItem[]): number {
  const i = items.findIndex((it) => it.status === 'pending');
  return i < 0 ? items.length : i;
}

/** Targets answered Again/Hard in this session (for "틀린 표현만 다시"). */
export function wrongTargetIndices(items: SessionItem[]): number[] {
  return [...new Set(items.filter((it) => it.result && !it.result.correct).map((it) => it.targetIdx))].sort((a, b) => a - b);
}

/**
 * FSRS anti-inflation: only the FIRST graded item of an expression in a
 * session moves its schedule; later items in the same session are logged
 * only. A same-day repeat success (good/easy within 12h of the last real
 * review) is logged only too -- but again/hard always applies, so a lapse
 * is never hidden.
 */
export function shouldApplyFsrs(input: {
  expressionId: string;
  appliedThisSession: Set<string>;
  lastReviewedAt: string | null;
  rating: DbRating;
  now: Date;
}): boolean {
  if (input.appliedThisSession.has(input.expressionId)) return false;
  if (isCorrectRating(input.rating) && input.lastReviewedAt && input.now.getTime() - new Date(input.lastReviewedAt).getTime() < 12 * 3_600_000) {
    return false;
  }
  return true;
}

// ---- measured speaking data (never guessed) -------------------------------------

export function wordsPerMinute(transcript: string, durationMs: number | null): number | null {
  if (!durationMs || durationMs < 1500) return null;
  const words = transcript.trim().split(/\s+/).filter(Boolean).length;
  if (words === 0) return null;
  return Math.round((words / durationMs) * 60_000);
}

export function fluencyLabel(wpm: number | null): string | null {
  if (wpm === null) return null;
  if (wpm < 60) return '천천히 (60 단어/분 미만)';
  if (wpm < 100) return '보통 속도';
  return '자연스러운 속도';
}

export function responseStartLabel(ms: number | null, timerSec: number | null): string | null {
  if (ms === null) return null;
  const sec = Math.round(ms / 100) / 10;
  if (!timerSec) return `${sec}초 만에 시작`;
  return ms <= timerSec * 1000 ? `${sec}초 만에 시작 (목표 ${timerSec}초 이내 ✓)` : `${sec}초 만에 시작 (목표 ${timerSec}초 초과)`;
}

// ---- ChatGPT conversation prompt ------------------------------------------------

export interface ConversationPromptConfig {
  targets: { expressionFr: string; pattern: string | null }[];
  level: 'A2' | 'B1' | 'B2';
  perTarget: number;
  topic: string;
  showTargets: boolean;
  correction: 'immediate' | 'end';
}

export function buildConversationPrompt(c: ConversationPromptConfig): string {
  const list = c.targets.map((t, i) => `${i + 1}. ${t.pattern ? `${t.pattern} (예: ${t.expressionFr})` : t.expressionFr}`).join('\n');
  const correction =
    c.correction === 'immediate'
      ? '- 내 답변에 목표 표현 관련 오류가 있으면 그 자리에서 짧게(한 문장) 고쳐 주고 바로 대화를 이어가. 사소한 오류로 흐름을 끊지는 마.'
      : '- 대화 중에는 사소한 문법 오류로 흐름을 끊지 마. 교정은 전부 대화가 끝난 뒤에 해.';
  return `너는 퀘벡(몬트리올)에 사는 친근한 프랑스어 원어민 대화 상대야. 나는 한국어 화자이고 프랑스어 ${c.level} 수준이야. 음성 대화로 연습할 거야.

[목표 표현]
${c.showTargets ? list : `(나에게는 보여주지 마. 아래 목록은 너만 알고 있어.)\n${list}`}

[대화 규칙]
- 주제: ${c.topic || '일상생활'}
- 모든 질문은 프랑스어로, ${c.level} 수준에 맞게 자연스럽게.
- 한 번에 하나의 질문만 하고, 내 답변을 기다려.
- 내가 목표 표현을 자연스럽게 써야 하는 상황을 만들어. 정답이나 목표 표현을 미리 말해 주지 마.
- 내 실제 답변 내용에 맞춰 자연스러운 꼬리 질문을 해.
- 목표 표현마다 약 ${c.perTarget}번, 서로 다른 상황(주어·시제·장소·상대를 바꿔서)에서 다시 쓰게 유도해.
${correction}
- 내가 "fin" 또는 "끝"이라고 말하면 대화를 끝내.

[대화가 끝나면]
1. 내가 말한 문장을 전부 분석해서, 목표 표현을 제대로 썼는지 / 문법 오류 / 더 자연스러운 표현을 한국어로 설명해. 문법 용어는 프랑스어(Sujet, Verbe, COD, COI, Groupe nominal, Groupe prépositionnel, Infinitif, Subjonctif...)로 써.
2. 마지막에 내 학습 앱에 붙여넣을 수 있도록, 교정된 문장만 아래 형식으로 한 줄씩 정리해 (다른 말 없이):
- 교정된 프랑스어 문장 — 한국어 뜻

시작해 줘. 첫 질문부터.`;
}

// ---- 단계별 힌트 ------------------------------------------------------------------

export const HINT_STAGE_COUNT = 3;
export const HINT_STAGE_LABEL: Record<1 | 2 | 3, string> = {
  1: '1단계 · 핵심 어휘',
  2: '2단계 · 문법 구조와 문장 시작',
  3: '3단계 · 전체 예시 문장',
};

export interface HintStages {
  vocab: { fr: string; ko: string | null }[];
  structure: { pattern: string | null; glossKo: string | null; componentsKo: string | null };
  sentenceStart: string | null;
  example: { fr: string; ko: string | null } | null;
}

const FR_STOPWORDS = new Set(
  (
    "le la les l un une des du de d au aux à a et ou mais donc car ni que qu qui quoi dont où ce c cet cette ces se s sa son ses " +
    'mon ma mes ton ta tes notre nos votre vos leur leurs je j tu il elle on nous vous ils elles me m te t lui y en ne n pas plus ' +
    'très bien est sont suis es être avoir ai as avons avez ont été fait faire pour par avec sans dans sur sous chez entre vers ' +
    'comme si quand aussi tout tous toute toutes même cela ça ceci là ici alors puis encore déjà va vais vont'
  ).split(/\s+/)
);

function frWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .split(/[^a-zà-ÿœæç-]+/i)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

/** First words of the model answer (about a third, 2~4 words) + "…" */
export function sentenceStartOf(modelAnswerFr: string | null | undefined): string | null {
  const words = (modelAnswerFr ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return null;
  const n = Math.min(4, Math.max(2, Math.round(words.length / 3)));
  return `${words.slice(0, n).join(' ').replace(/[,;:]$/, '')} …`;
}

/**
 * Hints built only from data the exercise already has (no AI call, so they
 * show instantly and also work for exercises generated before this feature).
 */
export function buildHintStages(input: {
  expressionFr: string;
  meaningKo: string | null;
  pattern: string | null;
  patternGlossKo: string | null;
  componentsKo: string | null;
  modelAnswerFr: string | null;
  promptKo: string | null;
}): HintStages {
  const vocab: HintStages['vocab'] = [{ fr: input.expressionFr, ko: input.meaningKo }];
  if (input.modelAnswerFr) {
    const taken = new Set([...frWords(input.expressionFr), ...frWords(input.pattern ?? '')]);
    for (const w of frWords(input.modelAnswerFr)) {
      if (vocab.length >= 4) break;
      if (w.length < 4 || FR_STOPWORDS.has(w) || taken.has(w)) continue;
      taken.add(w);
      vocab.push({ fr: w, ko: null });
    }
  }
  return {
    vocab,
    structure: { pattern: input.pattern, glossKo: input.patternGlossKo, componentsKo: input.componentsKo },
    sentenceStart: sentenceStartOf(input.modelAnswerFr),
    example: input.modelAnswerFr ? { fr: input.modelAnswerFr, ko: input.promptKo } : null,
  };
}

/** Stages actually opened, for the 학습 기록 (e.g. level 2 -> [1, 2]). */
export function openedHintStages(level: number): number[] {
  return Array.from({ length: Math.max(0, Math.min(HINT_STAGE_COUNT, Math.floor(level))) }, (_, i) => i + 1);
}
