import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useEffect, useState } from 'react';
import type { DbRating } from '@/lib/fsrs';
import { RatingButtons } from '@/features/review/cards/RatingButtons';
import { speakFrench } from '@/lib/speech';
import { ForvoButton } from '@/components/ForvoButton';
import { isCorrect, type UsageExercise } from '@/features/review/usageExercises';

const TYPE_LABEL: Record<UsageExercise['type'], string> = {
  usage_fr_ko: '프랑스어 → 한국어',
  usage_ko_fr: '한국어 → 프랑스어',
  usage_preposition: 'préposition 빈칸',
  usage_complement: 'GN / infinitif / proposition',
  usage_role: '행위 주체 구분',
  usage_sense_choice: '문맥 속 의미',
  usage_listening: '듣고 의미 고르기',
  usage_reformulation: 'reformulation',
};

/** One construction of a word (단어장 쓰임) -- the exercise type rotates with reps. */
export function UsageReviewCard({ lemma, exercise, onRate }: { lemma: string; exercise: UsageExercise; onRate: (rating: DbRating, hintUsed: boolean, responseTimeMs: number) => void }) {
  const [chosen, setChosen] = useState<number[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [startedAt] = useState(() => Date.now());
  const hasOptions = !!exercise.options?.length;
  const correct = hasOptions && revealed ? isCorrect(exercise, chosen) : null;

  useEffect(() => {
    if (exercise.audio) speakFrench(exercise.audio);
  }, [exercise.audio]);

  const pick = (i: number) => {
    if (revealed) return;
    if (exercise.multi) setChosen((c) => (c.includes(i) ? c.filter((x) => x !== i) : [...c, i]));
    else {
      setChosen([i]);
      setRevealed(true);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-3xl border border-slate-200 p-6 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-400">
            단어장 · {lemma} · {TYPE_LABEL[exercise.type]}
          </p>
          <ForvoButton word={lemma} />
        </div>
        <p className="mt-2 whitespace-pre-line text-sm text-slate-500">{exercise.promptKo}</p>
        {exercise.front && <p className="mt-3 whitespace-pre-line text-xl font-semibold">{exercise.front}</p>}
        {exercise.audio && (
          <button onClick={() => speakFrench(exercise.audio!)} className="mt-3 rounded-full border border-slate-300 px-4 py-2 text-sm dark:border-slate-700">
            🔊 다시 듣기
          </button>
        )}
        {revealed && (
          <div className="mt-4 border-t border-slate-100 pt-3 text-left dark:border-slate-800">
            {correct !== null && <p className={`text-sm font-semibold ${correct ? 'text-emerald-600' : 'text-rose-500'}`}>{correct ? '정답이에요' : '다시 확인해 보세요'}</p>}
            <p className="mt-1 whitespace-pre-line font-medium">
              <ClickableSentence text={exercise.answerFr} selKey={`review-usage:${exercise.answerFr}`} />
            </p>
            {exercise.answerKo && <p className="text-sm text-slate-500">{exercise.answerKo}</p>}
          </div>
        )}
      </div>

      {hasOptions && (
        <div className="flex flex-col gap-2">
          {exercise.options!.map((o, i) => {
            const isRight = exercise.correct?.includes(i);
            const picked = chosen.includes(i);
            const tone = revealed ? (isRight ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950' : picked ? 'border-rose-400 bg-rose-50 dark:bg-rose-950' : 'border-slate-200 dark:border-slate-800') : picked ? 'border-blue-500' : 'border-slate-200 dark:border-slate-800';
            return (
              <button key={o} onClick={() => pick(i)} className={`rounded-xl border p-3 text-left text-sm ${tone}`}>
                {exercise.multi && <span className="mr-2">{picked ? '☑' : '☐'}</span>}
                {o}
              </button>
            );
          })}
          {exercise.multi && !revealed && (
            <button onClick={() => setRevealed(true)} disabled={chosen.length === 0} className="rounded-full bg-blue-600 py-3 font-semibold text-white disabled:opacity-40">
              확인
            </button>
          )}
        </div>
      )}

      {!hasOptions && !revealed && (
        <button
          onClick={() => {
            setRevealed(true);
            if (exercise.type === 'usage_ko_fr' || exercise.type === 'usage_fr_ko') speakFrench(exercise.answerFr.split('\n').pop() ?? '');
          }}
          className="rounded-full bg-blue-600 py-4 text-lg font-semibold text-white"
        >
          정답 보기
        </button>
      )}

      {revealed && <RatingButtons suggestedRating={correct === null ? null : correct ? 'good' : 'again'} suggestionLabel="정답 기준" onRate={(r) => onRate(r, false, Date.now() - startedAt)} />}
    </div>
  );
}
