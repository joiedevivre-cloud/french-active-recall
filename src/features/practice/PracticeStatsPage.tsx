import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MasteryBadge, filterTargets, type PickerFilters } from './TargetPicker';
import { isDue, priorityScore, type PracticeTargetDef, type TargetStats } from './practiceCore';
import { usePracticeCatalog } from './practiceData';

function pct(c: number, n: number) {
  return n ? `${Math.round((c / n) * 100)}% (${c}/${n})` : '-';
}
function fmtDate(s: string | null) {
  return s ? new Date(s).toLocaleDateString('ko-KR') : '-';
}

export function TargetStatsRows({ s }: { s: TargetStats }) {
  return (
    <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
      <dt>작문 정답률</dt>
      <dd>{pct(s.writing.correct, s.writing.attempts)}</dd>
      <dt>말하기 정답률</dt>
      <dd>{pct(s.speaking.correct, s.speaking.attempts)}</dd>
      <dt>평균 답변 시작</dt>
      <dd>{s.avgResponseStartMs === null ? '-' : `${Math.round(s.avgResponseStartMs / 100) / 10}초`}</dd>
      <dt>힌트 사용</dt>
      <dd>{s.hintCount}회</dd>
      <dt>상황별 활용</dt>
      <dd>{s.situationCount}개 상황</dd>
      <dt>마지막 복습</dt>
      <dd>{fmtDate(s.lastReviewedAt ?? s.lastPracticedAt)}</dd>
      <dt>다음 복습</dt>
      <dd>{fmtDate(s.nextDueAt)}</dd>
    </dl>
  );
}

/** 표현별 학습 통계: per construction, writing and speaking mastery kept separately; select → 집중 연습. */
export default function PracticeStatsPage() {
  const navigate = useNavigate();
  const { data, isLoading } = usePracticeCatalog();
  const [f, setF] = useState<PickerFilters>({ q: '', verb: '', construction: '', mastery: 'all' });
  const [sort, setSort] = useState<'priority' | 'recent'>('priority');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const rows = useMemo(() => {
    if (!data) return [] as PracticeTargetDef[];
    const now = new Date();
    const list = filterTargets(data.catalog, data.stats, f);
    return [...list].sort((a, b) =>
      sort === 'priority'
        ? priorityScore(data.stats.get(b.key)!, now) - priorityScore(data.stats.get(a.key)!, now)
        : (data.stats.get(b.key)!.lastPracticedAt ?? '').localeCompare(data.stats.get(a.key)!.lastPracticedAt ?? '')
    );
  }, [data, f, sort]);

  function toggle(k: string) {
    const n = new Set(selected);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setSelected(n);
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">📈 표현별 학습 통계</h1>
        <Link to="/practice" className="text-sm text-slate-400">
          ← 연습 홈
        </Link>
      </div>
      <input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="표현 / 뜻 검색" className="rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
      <div className="flex gap-2 text-xs">
        <button onClick={() => setSort('priority')} className={`rounded-full border px-3 py-1 ${sort === 'priority' ? 'border-blue-600 text-blue-600' : 'border-slate-300 dark:border-slate-700'}`}>
          연습이 필요한 순
        </button>
        <button onClick={() => setSort('recent')} className={`rounded-full border px-3 py-1 ${sort === 'recent' ? 'border-blue-600 text-blue-600' : 'border-slate-300 dark:border-slate-700'}`}>
          최근 연습 순
        </button>
      </div>
      {isLoading && <p className="text-sm text-slate-400">불러오는 중...</p>}
      <ul className="flex flex-col gap-2 pb-20">
        {data &&
          rows.slice(0, 200).map((t) => {
            const s = data.stats.get(t.key)!;
            return (
              <li key={t.key} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <div className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={selected.has(t.key)} onChange={() => toggle(t.key)} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium italic">{t.pattern ?? t.expressionFr}</p>
                    {t.pattern && <p className="truncate text-xs text-slate-500">{t.expressionFr}</p>}
                    <p className="mt-1 flex flex-wrap gap-1">
                      <MasteryBadge label="작문 숙련도" value={s.writing.mastery} />
                      <MasteryBadge label="말하기 숙련도" value={s.speaking.mastery} />
                      {isDue(s, new Date()) && <span className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600 dark:bg-blue-950/40">복습 예정</span>}
                    </p>
                    <TargetStatsRows s={s} />
                  </div>
                  <button onClick={() => navigate(`/practice/new?keys=${encodeURIComponent(t.key)}`)} className="shrink-0 rounded-full border border-blue-300 px-2 py-1 text-[11px] text-blue-600 dark:border-blue-800 dark:text-blue-400">
                    집중 연습
                  </button>
                </div>
              </li>
            );
          })}
      </ul>
      {selected.size > 0 && (
        <div className="fixed inset-x-0 bottom-16 mx-auto max-w-md px-4">
          <button onClick={() => navigate(`/practice/new?keys=${encodeURIComponent([...selected].join(','))}`)} className="w-full rounded-full bg-blue-600 py-3 text-sm font-semibold text-white shadow-lg">
            선택한 {selected.size}개 집중 연습
          </button>
        </div>
      )}
    </div>
  );
}
