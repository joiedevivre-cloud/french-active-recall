import { useState, type ReactNode } from 'react';
import type { ReviewStateRow, DbRating } from '@/lib/fsrs';
import { scheduleReview } from '@/lib/fsrs';
import { confirmReviewGrade } from '@/features/review/confirmReviewGrade';
import { correctAnswer, type WritingMode } from '@/features/today/writingPracticeClient';
import { RatingButtons } from '@/features/review/cards/RatingButtons';
import { FollowupPanel } from '@/features/review/followup/FollowupPanel';
import { CorrectionView } from '@/features/review/cards/CorrectionView';

export interface WritingCardShellProps {
  promptHeader: ReactNode;
  expressionId: string;
  reviewStateId: string;
  reviewState: ReviewStateRow;
  mode: WritingMode;
  exerciseId: string | null;
  grammarTags: string[];
  targetGrammar?: string | null;
  /** Renders the answer-input control (textarea, or a mic+textarea for speaking). Receives the current value + setter. */
  renderInput: (value: string, setValue: (v: string) => void) => ReactNode;
  onComplete: () => void;
  /** extra UI under the correction (e.g. 듣기 · 따라 말하기 for speaking) */
  renderAfterCorrection?: (correctedFr: string | null, answer: string) => ReactNode;
  /** extra fields for the attempt's practice_meta (read at grading time) */
  getPracticeMeta?: () => Record<string, unknown> | null;
}

/**
 * Shared submit -> AI correction -> model answer/explanation -> grade
 * flow for all 4 writing/speaking card types -- they differ only in
 * promptHeader/renderInput, not in this plumbing. Failed corrections
 * never clear the user's drafted answer (kept in this component's own
 * state until a successful response arrives), so a retry never loses
 * what they typed.
 */
export function WritingCardShell({
  promptHeader,
  expressionId,
  reviewStateId,
  reviewState,
  mode,
  exerciseId,
  grammarTags,
  targetGrammar,
  renderInput,
  onComplete,
  renderAfterCorrection,
  getPracticeMeta,
}: WritingCardShellProps) {
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [correction, setCorrection] = useState<Awaited<ReturnType<typeof correctAnswer>>['correction'] | null>(null);
  const [suggestedRating, setSuggestedRating] = useState<DbRating | null>(null);
  const [grading, setGrading] = useState(false);

  async function handleSubmit() {
    if (!answer.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    const outcome = await correctAnswer({ exerciseId, expressionId, mode, grammarTags, userAnswerFr: answer, targetGrammar });
    setSubmitting(false);
    if (outcome.status === 'failed') {
      setError(outcome.error ?? 'unknown_error');
      return; // answer stays in state -- nothing lost, retry button just re-submits
    }
    setCorrection(outcome.correction ?? null);
    setSuggestedRating(outcome.aiSuggestedRating ?? null);
  }

  async function handleRate(rating: DbRating) {
    if (grading) return;
    setGrading(true);
    const nextState = scheduleReview(reviewState, rating);
    await confirmReviewGrade(crypto.randomUUID(), {
      reviewStateId,
      expressionId,
      rating,
      attemptType: 'writing',
      mode,
      newReviewState: nextState,
      exerciseId,
      responseText: answer,
      aiSuggestedRating: suggestedRating,
      aiFeedback: correction as unknown as Record<string, unknown>,
      grammarTags: [...new Set([...grammarTags, ...(correction?.grammar_error_tags ?? [])])],
      ...(getPracticeMeta?.() ? { practiceMeta: getPracticeMeta()! } : {}),
    });
    setGrading(false);
    onComplete();
  }

  return (
    <div className="flex flex-col gap-4">
      {promptHeader}

      {!correction && (
        <div className="flex flex-col gap-3">
          {renderInput(answer, setAnswer)}
          <button
            onClick={handleSubmit}
            disabled={submitting || !answer.trim()}
            className="rounded-full bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40"
          >
            {submitting ? '교정 중...' : '제출'}
          </button>
          {error && (
            <p className="text-center text-sm text-red-500">
              교정 요청 실패: {error} — 답변은 그대로 남아 있어요, 다시 제출해 보세요.
            </p>
          )}
        </div>
      )}

      {correction && (
        <div className="flex flex-col gap-3">
          <CorrectionView answer={answer} correction={correction} />
          {renderAfterCorrection?.(correction.corrected_fr ?? null, answer)}

          {/* Questions are additive only: the correction above and the grade below are untouched by them. */}
          <FollowupPanel
            expressionId={expressionId}
            exerciseId={exerciseId}
            mode={mode}
            userAnswerFr={answer}
            correction={correction}
            targetGrammar={targetGrammar ?? null}
          />

          <RatingButtons onRate={handleRate} suggestedRating={suggestedRating} />
        </div>
      )}
    </div>
  );
}
