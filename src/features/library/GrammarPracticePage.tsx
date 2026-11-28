import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { koGlossFor } from '@/lib/grammarTerms';
import { PracticeSession } from '@/features/practice/PracticeSession';

/**
 * "이 문법으로 문장 만들기": practice ONE construction of a saved expression.
 * The round itself (generate -> write -> correct -> grade) is PracticeSession.
 */
export default function GrammarPracticePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const pattern = searchParams.get('pattern') ?? '';
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-4 p-5">
      <button onClick={() => navigate(-1)} className="self-start text-sm text-slate-400">
        ← 뒤로
      </button>

      <div className="rounded-2xl border border-blue-200 p-4 dark:border-blue-800">
        <p className="text-xs text-slate-400">Construction grammaticale · 이 문법으로 문장 만들기</p>
        <p className="mt-1 font-semibold italic">{pattern || '(문법 없음)'}</p>
        {koGlossFor(pattern) && <p className="text-xs text-slate-500">{koGlossFor(pattern)}</p>}
      </div>

      {!pattern && <p className="text-sm text-red-500">연습할 문법이 지정되지 않았습니다.</p>}

      {id && pattern && (
        <PracticeSession
          expressionId={id}
          pattern={pattern}
          renderDone={(retry, generating) => (
            <>
              <button
                onClick={retry}
                disabled={generating}
                className="rounded-full bg-blue-600 py-3 text-sm font-semibold text-white disabled:opacity-40"
              >
                새 상황으로 한 번 더
              </button>
              <button onClick={() => navigate(`/expression/${id}`)} className="rounded-full border border-slate-300 py-3 text-sm dark:border-slate-700">
                표현으로 돌아가기
              </button>
            </>
          )}
        />
      )}
    </div>
  );
}
