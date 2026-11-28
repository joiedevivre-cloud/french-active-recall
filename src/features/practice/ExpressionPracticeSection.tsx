import { useNavigate } from 'react-router-dom';
import { MasteryBadge } from './TargetPicker';
import { TargetStatsRows } from './PracticeStatsPage';
import { usePracticeCatalog } from './practiceData';

/** Expression detail: "이 표현 집중 연습" + per-construction learning stats, each with its own 집중 연습. */
export function ExpressionPracticeSection({ expressionId }: { expressionId: string }) {
  const navigate = useNavigate();
  const { data } = usePracticeCatalog();
  const targets = (data?.catalog ?? []).filter((t) => t.expressionId === expressionId);

  return (
    <section className="flex flex-col gap-2">
      <button
        onClick={() => navigate(`/practice/new?targets=${expressionId}`)}
        className="rounded-full bg-indigo-600 py-3 text-sm font-semibold text-white"
      >
        🎯 이 표현 집중 연습
      </button>
      {data && targets.length > 0 && (
        <details className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <summary className="text-sm font-bold">학습 통계 (문법 구조별)</summary>
          <ul className="mt-2 flex flex-col gap-3">
            {targets.map((t) => {
              const s = data.stats.get(t.key)!;
              return (
                <li key={t.key} className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium italic">{t.pattern ?? '핵심 문법'}</p>
                    <p className="mt-1 flex flex-wrap gap-1">
                      <MasteryBadge label="작문" value={s.writing.mastery} />
                      <MasteryBadge label="말하기" value={s.speaking.mastery} />
                    </p>
                    <TargetStatsRows s={s} />
                  </div>
                  <button
                    onClick={() => navigate(`/practice/new?keys=${encodeURIComponent(t.key)}`)}
                    className="shrink-0 rounded-full border border-blue-300 px-2 py-1 text-[11px] text-blue-600 dark:border-blue-800 dark:text-blue-400"
                  >
                    집중 연습
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}
