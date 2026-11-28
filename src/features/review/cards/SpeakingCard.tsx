import type { WritingModeCardProps } from '@/features/review/cards/TransformCard';
import { WritingCardShell } from '@/features/review/cards/WritingCardShell';
import { SpeechAnswerInput } from '@/features/practice/SpeechAnswerInput';

export function SpeakingCard({ expressionId, reviewStateId, reviewState, exercise, onComplete }: WritingModeCardProps) {
  return (
    <WritingCardShell
      expressionId={expressionId}
      reviewStateId={reviewStateId}
      reviewState={reviewState}
      mode="speaking"
      exerciseId={exercise.id}
      grammarTags={exercise.grammarTags}
      targetGrammar={exercise.promptFrPattern}
      onComplete={onComplete}
      promptHeader={
        <div className="rounded-3xl border border-slate-200 p-8 dark:border-slate-800">
          <p className="text-xs text-slate-400">말하기 연습 — 먼저 소리 내어 말해보세요</p>
          <p className="mt-2 text-lg">{exercise.promptKo}</p>
        </div>
      }
      renderInput={(value, setValue) => (
        // record -> server French STT -> editable text (same component as 연습 세션)
        <SpeechAnswerInput value={value} onChange={setValue} onStart={() => {}} onCapture={() => {}} context={{ pattern: exercise.promptFrPattern }} />
      )}
    />
  );
}
