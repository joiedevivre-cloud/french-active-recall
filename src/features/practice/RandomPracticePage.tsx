import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { koGlossFor } from '@/lib/grammarTerms';
import { PracticeSession } from '@/features/practice/PracticeSession';
import { pickRandomTarget, type PracticeCandidate, type PracticeTarget } from '@/features/practice/randomTarget';

/**
 * "랜덤 문장 만들기": a separate menu that draws a random saved expression
 * (and, if analyzed, one of its constructions) from the whole 표현장 and runs
 * a sentence-making round on it. Unanalyzed expressions are included too --
 * the exercise then targets the expression's own main grammar.
 */
export default function RandomPracticePage() {
  const { user } = useAuth();
  const [target, setTarget] = useState<PracticeTarget | null>(null);
  const [round, setRound] = useState(0);

  const { data: candidates, isLoading, error } = useQuery({
    queryKey: ['random-practice-candidates', user?.id],
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error: qError } = await supabase
        .from('expressions')
        .select('id, expression_fr, meaning_ko, grammar_points:detailed_analysis->grammar_points, core_pattern:detailed_analysis->core_pattern')
        .eq('user_id', user!.id)
        .is('deleted_at', null)
        .limit(2000);
      if (qError) throw qError;
      return (data ?? []) as unknown as PracticeCandidate[];
    },
  });

  function next() {
    if (!candidates) return;
    setTarget((prev) => pickRandomTarget(candidates, prev));
    setRound((r) => r + 1);
  }

  useEffect(() => {
    if (candidates && !target) next();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates]);

  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">🎲 랜덤 문장 만들기</h1>
        <Link to="/practice" className="text-sm text-slate-400">
          ← 연습 홈
        </Link>
      </div>

      {isLoading && <p className="text-sm text-slate-400">표현장을 불러오는 중...</p>}
      {error && <p className="text-sm text-red-500">표현을 불러오지 못했습니다: {(error as Error).message}</p>}
      {candidates && candidates.length === 0 && (
        <p className="text-sm text-slate-500">
          아직 저장한 표현이 없어요. <Link to="/" className="text-blue-600 underline">표현을 추가</Link>하면 여기서 연습할 수 있어요.
        </p>
      )}

      {target && (
        <>
          <div className="rounded-2xl border border-blue-200 p-4 dark:border-blue-800">
            <p className="text-xs text-slate-400">표현장에서 뽑은 표현</p>
            <Link to={`/expression/${target.expressionId}`} className="mt-1 block font-medium">
              {target.expressionFr}
            </Link>
            {target.meaningKo && <p className="text-sm text-slate-500">{target.meaningKo}</p>}
            <p className="mt-2 text-xs text-slate-400">목표 문법</p>
            {target.pattern ? (
              <>
                <p className="font-semibold italic">{target.pattern}</p>
                {koGlossFor(target.pattern) && <p className="text-xs text-slate-500">{koGlossFor(target.pattern)}</p>}
              </>
            ) : (
              <p className="text-sm text-slate-500">이 표현의 핵심 문법 (아직 상세 분석 전)</p>
            )}
          </div>

          <PracticeSession
            key={`${round}`}
            expressionId={target.expressionId}
            pattern={target.pattern}
            renderDone={(retry, generating) => (
              <>
                <button onClick={next} className="rounded-full bg-blue-600 py-3 text-sm font-semibold text-white">
                  🎲 다음 랜덤 문제
                </button>
                <button
                  onClick={retry}
                  disabled={generating}
                  className="rounded-full border border-slate-300 py-3 text-sm disabled:opacity-40 dark:border-slate-700"
                >
                  같은 문법, 새 상황으로 한 번 더
                </button>
              </>
            )}
          />

          <button onClick={next} className="self-center text-xs text-slate-400 underline">
            이 문제 건너뛰기
          </button>
        </>
      )}
    </div>
  );
}
