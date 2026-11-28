import { useRef, useState } from 'react';
import type { WritingModeCardProps } from '@/features/review/cards/TransformCard';
import { WritingCardShell } from '@/features/review/cards/WritingCardShell';
import { SpeechAnswerInput, type SpeechCapture } from '@/features/practice/SpeechAnswerInput';
import { ListenShadowPanel } from '@/features/practice/ListenShadowPanel';
import { EMPTY_SPEAKING_COUNTS, type SpeakingCounts } from '@/features/practice/practiceCore';

export function SpeakingCard({ expressionId, reviewStateId, reviewState, exercise, onComplete }: WritingModeCardProps) {
  const countsRef = useRef<SpeakingCounts>({ ...EMPTY_SPEAKING_COUNTS });
  const captureRef = useRef<SpeechCapture | null>(null);
  const answerRef = useRef('');
  const [, force] = useState(0);
  const bump = (k: keyof SpeakingCounts) => {
    countsRef.current = { ...countsRef.current, [k]: countsRef.current[k] + 1 };
    force((n) => n + 1);
  };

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
        // record (free) -> optional AI transcription (button) -> editable text -> 제출
        <SpeechAnswerInput
          value={value}
          onChange={(v) => {
            answerRef.current = v;
            setValue(v);
          }}
          onStart={() => {}}
          onCapture={(c) => (captureRef.current = c)}
          onRecorded={(isReRecord) => {
            bump('recordings');
            if (isReRecord) bump('reRecords');
          }}
          onTranscribeRequested={() => bump('transcribes')}
        />
      )}
      renderAfterCorrection={(correctedFr, answer) => {
        const fr = correctedFr?.trim() || answer.trim();
        if (!fr) return null;
        return (
          <ListenShadowPanel
            sentences={[{ key: 'corrected', label: correctedFr ? '교정된 문장' : '내 문장', fr }]}
            onCount={(k) => bump(k === 'sentence' ? 'sentenceListens' : k === 'word' ? 'wordListens' : 'shadows')}
          />
        );
      }}
      getPracticeMeta={() => {
        const c = countsRef.current;
        const cap = captureRef.current;
        return {
          hint_used: false,
          rerecord_count: c.reRecords,
          record_count: c.recordings,
          transcribe_count: c.transcribes,
          listening: { sentence_count: c.sentenceListens, word_count: c.wordListens, shadow_count: c.shadows },
          speech: cap ? { transcript_raw: cap.transcriptRaw, final_text: answerRef.current, edited: !!cap.transcriptRaw && cap.transcriptRaw.trim() !== answerRef.current.trim(), duration_ms: cap.durationMs } : null,
        };
      }}
    />
  );
}
