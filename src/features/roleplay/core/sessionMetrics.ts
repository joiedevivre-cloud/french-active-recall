// Per-session evaluation metrics (spec §10), computed from recorded evidence
// only -- independent of the AI evaluation and never merged into one score.
// A metric with no evidence is null ("—"), not 0.

import { progress, type RoleplayState } from './engine';
import { classifyError, errorsToRecord, GRAMMAR_TAG_LABELS, type GrammarTag } from './errorAnalysis';

export interface MetricAnswer {
  hint_level: number;
  memorization_score: number | null;
  communicative_ok: boolean | null;
  feedback: { is_correct_french?: boolean; errors?: { type: string; wrong: string; right: string; note_ko: string }[] } | null;
  used_expression_ids: string[];
  context_kind?: 'original' | 'adapted' | 'extra' | null;
  self_corrected?: boolean | null;
}

const rate = (n: number, d: number) => (d > 0 ? n / d : null);

export function sessionMetrics(state: RoleplayState, answers: MetricAnswer[], keyExpressionCount: number) {
  const p = progress(state);
  const judged = answers.filter((a) => a.communicative_ok !== null);
  const graded = answers.filter((a) => typeof a.feedback?.is_correct_french === 'boolean');
  const original = answers.filter((a) => (a.context_kind ?? 'original') === 'original' && typeof a.memorization_score === 'number');
  const novel = answers.filter((a) => a.context_kind === 'adapted' || a.context_kind === 'extra');
  const novelJudged = novel.filter((a) => a.communicative_ok !== null);
  const used = new Set(answers.flatMap((a) => a.used_expression_ids ?? []));
  const tagCounts = new Map<GrammarTag, number>();
  for (const a of answers) {
    if (!a.feedback || typeof a.feedback.is_correct_french !== 'boolean') continue;
    for (const e of errorsToRecord({ is_correct_french: a.feedback.is_correct_french, errors: a.feedback.errors ?? [] })) {
      const c = classifyError({ wrong: e.wrong, right: e.right, aiType: e.type });
      if (c.asrSuspect) continue;
      tagCounts.set(c.tag, (tagCounts.get(c.tag) ?? 0) + 1);
    }
  }
  return {
    answerCount: answers.length,
    questionCompletion: p.total ? p.rate : null,
    questions: { done: p.done, total: p.total },
    lineProgress: p.lines.total ? p.lines.rate : null,
    lines: { done: p.lines.done, total: p.lines.total },
    comprehension: rate(judged.filter((a) => a.communicative_ok).length, judged.length),
    grammarAccuracy: rate(graded.filter((a) => a.feedback!.is_correct_french).length, graded.length),
    keyExpressionUse: keyExpressionCount ? used.size / keyExpressionCount : null,
    noHintRate: rate(answers.filter((a) => a.hint_level === 0).length, answers.length),
    memorization: original.length ? original.reduce((n, a) => n + (a.memorization_score ?? 0), 0) / original.length : null,
    novelSuccess: rate(novelJudged.filter((a) => a.communicative_ok && a.feedback?.is_correct_french !== false).length, novelJudged.length),
    novelCount: novel.length,
    frequentErrors: [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([tag, n]) => ({ tag, label: GRAMMAR_TAG_LABELS[tag], count: n })),
    selfCorrections: answers.filter((a) => a.self_corrected).length,
  };
}
export type SessionMetrics = ReturnType<typeof sessionMetrics>;
