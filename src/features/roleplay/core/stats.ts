// Progression statistics (spec §20). Each rate is computed from its own
// evidence and stays null when there is none -- memorization, question
// completion, expression use and communication success are independent.

import { parseState } from './engine';

export interface StatsSession {
  id: string;
  dialogue_id: string;
  user_role: string;
  mode: string;
  status: string;
  elapsed_ms: number;
  state: unknown;
  evaluation: { evidence_sufficient?: boolean; cefr_estimate?: string | null; quebec_scale_estimate?: number | null; total?: { score: number; max: number } } | null;
  created_at: string;
}

export interface StatsAnswer {
  session_id: string;
  hint_level: number;
  memorization_score: number | null;
  communicative_ok: boolean | null;
  feedback: { is_correct_french?: boolean } | null;
  used_expression_ids: string[];
}

export interface StatsExpression {
  id: string;
  dialogue_id: string | null;
  mastery_level: number;
  applied_success_count: number;
  applied_attempt_count: number;
}

export interface StatsError {
  error_type: string;
  resolved: boolean;
}

const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);

export function computeStats(input: { sessions: StatsSession[]; answers: StatsAnswer[]; expressions: StatsExpression[]; errors: StatsError[]; dialogueId?: string | null }) {
  const sessions = input.dialogueId ? input.sessions.filter((s) => s.dialogue_id === input.dialogueId) : input.sessions;
  const sessionIds = new Set(sessions.map((s) => s.id));
  const answers = input.answers.filter((a) => sessionIds.has(a.session_id));
  const expressions = input.dialogueId ? input.expressions.filter((e) => e.dialogue_id === input.dialogueId) : input.expressions;

  let totalQuestions = 0;
  let doneQuestions = 0;
  const byRole: Record<string, number> = {};
  const byMode: Record<string, number> = {};
  for (const s of sessions) {
    byRole[s.user_role] = (byRole[s.user_role] ?? 0) + 1;
    byMode[s.mode] = (byMode[s.mode] ?? 0) + 1;
    const st = parseState(s.state);
    if (!st) continue;
    totalQuestions += st.requiredQuestionIds.length;
    doneQuestions += st.requiredQuestionIds.filter((id) => st.completedQuestionIds.includes(id)).length;
  }

  const memo = answers.filter((a) => typeof a.memorization_score === 'number');
  const judged = answers.filter((a) => a.communicative_ok !== null);
  const graded = answers.filter((a) => a.feedback && typeof a.feedback.is_correct_french === 'boolean');
  const usedIds = new Set(answers.flatMap((a) => a.used_expression_ids ?? []));
  const exprIds = new Set(expressions.map((e) => e.id));
  const appliedAttempts = expressions.reduce((n, e) => n + e.applied_attempt_count, 0);
  const appliedOk = expressions.reduce((n, e) => n + e.applied_success_count, 0);

  const errorCounts = new Map<string, number>();
  for (const e of input.errors) errorCounts.set(e.error_type, (errorCounts.get(e.error_type) ?? 0) + 1);

  const levels = sessions
    .filter((s) => s.evaluation && s.evaluation.evidence_sufficient && (s.evaluation.cefr_estimate || s.evaluation.quebec_scale_estimate))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((s) => ({ at: s.created_at, cefr: s.evaluation!.cefr_estimate ?? null, quebec: s.evaluation!.quebec_scale_estimate ?? null, total: s.evaluation!.total ?? null }));

  return {
    totalTimeMs: sessions.reduce((n, s) => n + (s.elapsed_ms || 0), 0),
    sessionCount: sessions.length,
    byRole,
    byMode,
    questions: { total: totalQuestions, done: doneQuestions, notDone: totalQuestions - doneQuestions, rate: ratio(doneQuestions, totalQuestions) },
    expressionLearnedRate: ratio(expressions.filter((e) => e.mastery_level >= 2).length, expressions.length),
    expressionUsedRate: ratio([...usedIds].filter((id) => exprIds.has(id)).length, expressions.length),
    masteryDistribution: [0, 1, 2, 3, 4, 5].map((l) => expressions.filter((e) => e.mastery_level === l).length),
    memorizationRate: memo.length ? memo.reduce((n, a) => n + (a.memorization_score ?? 0), 0) / memo.length : null,
    applicationRate: ratio(appliedOk, appliedAttempts),
    hintRate: ratio(answers.filter((a) => a.hint_level > 0).length, answers.length),
    grammarAccuracy: ratio(graded.filter((a) => a.feedback!.is_correct_french).length, graded.length),
    communicationRate: ratio(judged.filter((a) => a.communicative_ok).length, judged.length),
    topErrors: [...errorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
    openErrors: input.errors.filter((e) => !e.resolved).length,
    levels,
    answerCount: answers.length,
  };
}

export function pct(v: number | null): string {
  return v === null ? '—' : `${Math.round(v * 100)}%`;
}

export function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}
