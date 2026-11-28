import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import type { ReviewStateRow } from '@/lib/fsrs';
import { enqueueForReview } from '@/features/capture/addExpression';
import { generateExercise, type GeneratedExercise } from '@/features/today/writingPracticeClient';
import { KoreanPromptCard } from '@/features/review/cards/KoreanPromptCard';
import { grammarTagFromPattern } from '@/lib/grammarTerms';

/**
 * One "make a sentence" round for a saved expression, shared by
 * "이 문법으로 문장 만들기" (fixed construction) and "랜덤 문장 만들기".
 *
 * 1. AI gives a NEW Korean situation (writing-practice generate, mode
 *    korean_prompt). With `pattern`, it must need exactly that construction;
 *    with pattern=null (expression not analyzed yet), it targets the
 *    expression's own main grammar.
 * 2. Learner writes French; AI corrects (writing-practice correct).
 * 3. A construction's grammar_skills row records the hit/miss
 *    (grammarTagFromPattern) -- a miss raises it in the daily queue's
 *    weak-grammar priority.
 * 4. The learner's rating updates the expression's FSRS card through the
 *    same confirm_review_grade path as /today (WritingCardShell).
 *
 * `renderDone(retry)` draws the buttons after a round; `retry()` asks for a
 * new situation for the same expression/construction.
 */
export function PracticeSession({
  expressionId,
  pattern,
  renderDone,
}: {
  expressionId: string;
  pattern: string | null;
  renderDone: (retry: () => void, generating: boolean) => ReactNode;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [exercise, setExercise] = useState<GeneratedExercise | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const { data: reviewRow } = useQuery({
    queryKey: ['grammar-practice-review-state', expressionId],
    enabled: !!user && !!expressionId,
    queryFn: async () => {
      // A practiced expression must have an FSRS card to grade -- create it
      // if missing (same idempotent upsert every save path uses).
      await enqueueForReview(user!.id, expressionId);
      const { data, error: qError } = await supabase
        .from('review_states')
        .select('id, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_reviewed_at')
        .eq('user_id', user!.id)
        .eq('expression_id', expressionId)
        .single();
      if (qError) throw qError;
      return data;
    },
  });

  async function loadExercise(forceNew: boolean) {
    setGenerating(true);
    setError(null);
    setDone(false);
    setExercise(null);
    const outcome = await generateExercise(expressionId, 'korean_prompt', {
      grammarTags: pattern ? [grammarTagFromPattern(pattern)] : [],
      targetPattern: pattern,
      forceNew,
    });
    setGenerating(false);
    if (outcome.status === 'failed' || !outcome.exercise) {
      setError(outcome.error ?? 'unknown_error');
      return;
    }
    setExercise(outcome.exercise);
  }

  useEffect(() => {
    void loadExercise(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expressionId, pattern]);

  const reviewState: ReviewStateRow | null = reviewRow
    ? {
        due_at: reviewRow.due_at,
        stability: reviewRow.stability,
        difficulty: reviewRow.difficulty,
        elapsed_days: reviewRow.elapsed_days,
        scheduled_days: reviewRow.scheduled_days,
        reps: reviewRow.reps,
        lapses: reviewRow.lapses,
        state: reviewRow.state,
        last_reviewed_at: reviewRow.last_reviewed_at,
      }
    : null;

  return (
    <>
      {generating && <p className="text-sm text-slate-400">AI가 새 상황을 만드는 중...</p>}
      {error && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-red-500">문제 생성 실패: {error}</p>
          <button onClick={() => loadExercise(false)} className="rounded-full border border-slate-300 py-2 text-sm dark:border-slate-700">
            다시 시도
          </button>
        </div>
      )}

      {exercise && reviewRow && reviewState && !done && (
        <KoreanPromptCard
          key={exercise.id}
          expressionId={expressionId}
          reviewStateId={reviewRow.id}
          reviewState={reviewState}
          exercise={exercise}
          onComplete={() => {
            setDone(true);
            queryClient.invalidateQueries({ queryKey: ['grammar-practice-review-state', expressionId] });
          }}
        />
      )}

      {done && (
        <div className="flex flex-col gap-2">
          <p className="text-center text-sm text-slate-500">기록했어요. 틀린 문법은 복습 우선순위에 반영됩니다.</p>
          {renderDone(() => void loadExercise(true), generating)}
        </div>
      )}
    </>
  );
}
