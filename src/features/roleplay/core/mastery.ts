// Expression mastery (spec §18) and the 1/3/7/14-day review ladder (§19).
//
// Mastery is evidence-based, not a counter: each level needs a specific
// kind of success, so repeating the same easy exercise can never push an
// expression to the top. Level 5 ("can apply it to a new situation") is
// reachable ONLY through an AI-checked application in a new context.

export const REVIEW_LADDER_DAYS = [1, 3, 7, 14] as const;

export const MASTERY_LABELS = [
  'Niveau 0 · 처음 보는 표현',
  'Niveau 1 · 들으면 이해',
  'Niveau 2 · 한국어 뜻 기억',
  'Niveau 3 · 힌트 보고 말하기',
  'Niveau 4 · 힌트 없이 말하기',
  'Niveau 5 · 다른 상황에 응용',
] as const;

export type MasteryEvent =
  | { type: 'listen' }
  | { type: 'loop' }
  | { type: 'understood_audio'; correct: boolean } // listen -> meaning
  | { type: 'recalled_meaning'; correct: boolean } // fr -> ko
  | { type: 'spoke'; correct: boolean; withHint: boolean } // ko -> fr, fill blank, role-play use
  | { type: 'grammar_error' }
  | { type: 'applied'; correct: boolean }; // new sentence in a new situation (AI-checked)

export interface MasteryCounters {
  mastery_level: number;
  listen_count: number;
  loop_count: number;
  speak_attempts: number;
  correct_count: number;
  hint_count: number;
  grammar_error_count: number;
  applied_success_count: number;
  applied_attempt_count: number;
  review_count: number;
  review_step: number;
  next_review_date: string | null;
  last_studied_at: string | null;
}

export function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function todayIso(now = new Date()): string {
  // local calendar day (the learner's "today"), not UTC
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Next ladder position: correct climbs 1 -> 3 -> 7 -> 14 days (then stays at 14); wrong restarts at 1 day. */
export function nextReview(step: number, correct: boolean, today: string): { step: number; date: string; days: number } {
  if (!correct) return { step: 0, date: addDays(today, REVIEW_LADDER_DAYS[0]), days: REVIEW_LADDER_DAYS[0] };
  const idx = Math.min(step, REVIEW_LADDER_DAYS.length - 1);
  const days = REVIEW_LADDER_DAYS[idx];
  return { step: step + 1, date: addDays(today, days), days };
}

/** An error-note item counts as resolved after it was answered correctly at every ladder interval. */
export function isResolved(step: number): boolean {
  return step >= REVIEW_LADDER_DAYS.length;
}

export function applyMasteryEvent<T extends MasteryCounters>(c: T, ev: MasteryEvent, now = new Date()): T {
  const n = { ...c, last_studied_at: now.toISOString() };
  const today = todayIso(now);
  const graded = (correct: boolean) => {
    const r = nextReview(n.review_step, correct, today);
    n.review_step = r.step;
    n.next_review_date = r.date;
    n.review_count += 1;
  };
  switch (ev.type) {
    case 'listen':
      n.listen_count += 1;
      if (!n.next_review_date) n.next_review_date = addDays(today, 1);
      break;
    case 'loop':
      n.loop_count += 1;
      break;
    case 'understood_audio':
      if (ev.correct) n.mastery_level = Math.max(n.mastery_level, 1);
      else n.mastery_level = Math.min(n.mastery_level, 1);
      graded(ev.correct);
      break;
    case 'recalled_meaning':
      if (ev.correct) n.mastery_level = Math.max(n.mastery_level, 2);
      else n.mastery_level = Math.min(n.mastery_level, 1);
      graded(ev.correct);
      break;
    case 'spoke':
      n.speak_attempts += 1;
      if (ev.withHint) n.hint_count += 1;
      if (ev.correct) {
        n.correct_count += 1;
        n.mastery_level = Math.max(n.mastery_level, ev.withHint ? 3 : 4);
      } else n.mastery_level = Math.min(n.mastery_level, ev.withHint ? 2 : 3); // failing a level's test puts you below it
      graded(ev.correct);
      break;
    case 'grammar_error':
      n.grammar_error_count += 1;
      break;
    case 'applied':
      n.applied_attempt_count += 1;
      if (ev.correct) {
        n.applied_success_count += 1;
        // the top level needs the learner to already produce it without help
        n.mastery_level = n.mastery_level >= 4 ? 5 : Math.max(n.mastery_level, 4);
      } else if (n.mastery_level === 5) n.mastery_level = 4;
      graded(ev.correct);
      break;
  }
  return n;
}

export function isDue(nextReviewDate: string | null, today: string): boolean {
  return !!nextReviewDate && nextReviewDate <= today;
}

// ---------------------------------------------------------------------------
// 6-stage evidence per key expression (spec §6). Knowing the textbook line by
// heart (stages 1-4) is NOT mastery of the expression: stages 5-6 need the
// expression in another context / used unprompted in a role-play.
// ---------------------------------------------------------------------------

export const STAGES = ['listen', 'meaning', 'repeat', 'ko_fr', 'apply', 'spontaneous'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  listen: '① 듣고 이해',
  meaning: '② 한국어 의미 설명',
  repeat: '③ 원문 문장 따라 말하기',
  ko_fr: '④ 한국어 보고 프랑스어로 말하기',
  apply: '⑤ 다른 문맥에서 사용',
  spontaneous: '⑥ 역할극에서 힌트 없이 자발적 사용',
};

export interface StageEntry {
  ok: number;
  fail: number;
  lastOk: boolean;
  at: string;
}
export type StageProgress = Partial<Record<Stage, StageEntry>>;

export function recordStage(p: StageProgress | null | undefined, stage: Stage, ok: boolean, now = new Date()): StageProgress {
  const cur = p?.[stage] ?? { ok: 0, fail: 0, lastOk: false, at: now.toISOString() };
  return { ...(p ?? {}), [stage]: { ok: cur.ok + (ok ? 1 : 0), fail: cur.fail + (ok ? 0 : 1), lastOk: ok, at: now.toISOString() } };
}

/** A stage is passed when it succeeded at least once and the latest attempt succeeded. */
export function stagePassed(p: StageProgress | null | undefined, stage: Stage): boolean {
  const e = p?.[stage];
  return !!e && e.ok > 0 && e.lastOk;
}

/** Which mastery event a stage result also is (keeps mastery_level consistent with the stages). */
export function stageToMasteryEvent(stage: Stage, ok: boolean, opts: { newContext?: boolean } = {}): MasteryEvent[] {
  switch (stage) {
    case 'listen':
      return [{ type: 'understood_audio', correct: ok }];
    case 'meaning':
      return [{ type: 'recalled_meaning', correct: ok }];
    case 'repeat':
      return [{ type: 'spoke', correct: ok, withHint: true }]; // the model sentence is the help
    case 'ko_fr':
      return [{ type: 'spoke', correct: ok, withHint: false }];
    case 'apply':
      return [{ type: 'applied', correct: ok }];
    case 'spontaneous':
      return opts.newContext ? [{ type: 'spoke', correct: ok, withHint: false }, { type: 'applied', correct: ok }] : [{ type: 'spoke', correct: ok, withHint: false }];
  }
}

/**
 * Two independent rates over a set of expressions:
 *  - memorization: the textbook form can be reproduced (stages ③ and ④);
 *  - independent use: the expression works outside the textbook line (⑤ or ⑥).
 * An expression can be fully memorized and still count 0 for independent use.
 */
export function memorizationVsUse(exprs: { stage_progress?: StageProgress | null }[]) {
  if (!exprs.length) return { memorization: null as number | null, independentUse: null as number | null };
  const mem = exprs.filter((e) => stagePassed(e.stage_progress, 'repeat') && stagePassed(e.stage_progress, 'ko_fr')).length;
  const use = exprs.filter((e) => stagePassed(e.stage_progress, 'apply') || stagePassed(e.stage_progress, 'spontaneous')).length;
  return { memorization: mem / exprs.length, independentUse: use / exprs.length };
}
