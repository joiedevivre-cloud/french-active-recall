import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { SessionItemCard, type ItemDoneResult } from './SessionItemCard';
import { buildSessionItems, resumeIndex, wrongTargetIndices, type SessionItem } from './practiceCore';
import { createSession, loadSession, modeLabel, saveSessionProgress, type PracticeSessionRow } from './practiceData';

/**
 * Runs one practice session. Progress is saved to practice_sessions after
 * every step, so leaving (중간 종료), refreshing or reconnecting resumes at
 * the first unfinished item with its already generated exercise / already
 * received correction -- no repeated AI calls.
 */
export default function PracticeSessionPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: loaded, error } = useQuery({ queryKey: ['practice-session', id], enabled: !!id, queryFn: () => loadSession(id!), staleTime: Infinity });
  const [session, setSession] = useState<PracticeSessionRow | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const itemsRef = useRef<SessionItem[]>([]);
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (loaded && !session) {
      setSession(loaded);
      itemsRef.current = loaded.items;
    }
  }, [loaded, session]);

  const index = session ? resumeIndex(session.items) : 0;
  const item = session?.items[index];
  const target = item && session ? session.targets[item.targetIdx] : null;
  const appliedThisSession = useMemo(() => {
    const s = new Set<string>();
    for (const it of session?.items ?? []) if (it.result?.fsrsApplied) s.add(session!.targets[it.targetIdx].expressionId);
    return s;
  }, [session]);

  /** serialize writes so a slow save can't overwrite a newer one */
  function persist(items: SessionItem[], extra: Partial<Pick<PracticeSessionRow, 'cursor' | 'status'>> & { completed_at?: string | null } = {}) {
    itemsRef.current = items;
    setSession((s) => (s ? { ...s, items, ...extra } : s));
    const run = saveChain.current.then(async () => {
      try {
        await saveSessionProgress(id!, { items: itemsRef.current, ...extra });
        setSaveError(null);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : String(err));
      }
    });
    saveChain.current = run;
    return run;
  }

  function patchItem(itemId: string, patch: Partial<SessionItem>) {
    const items = itemsRef.current.map((it) => (it.id === itemId ? { ...it, ...patch } : it));
    return persist(items);
  }

  async function done(itemId: string, r: ItemDoneResult) {
    const items = itemsRef.current.map((it) => (it.id === itemId ? { ...it, status: 'done' as const, pending: null, result: r } : it));
    const next = resumeIndex(items);
    const finished = next >= items.length;
    await persist(items, finished ? { cursor: next, status: 'completed', completed_at: new Date().toISOString() } : { cursor: next });
    queryClient.invalidateQueries({ queryKey: ['practice-catalog'] });
    queryClient.invalidateQueries({ queryKey: ['practice-review-state'] });
  }

  async function skip(itemId: string) {
    const items = itemsRef.current.map((it) => (it.id === itemId ? { ...it, status: 'skipped' as const } : it));
    const next = resumeIndex(items);
    await persist(items, next >= items.length ? { cursor: next, status: 'completed', completed_at: new Date().toISOString() } : { cursor: next });
  }

  async function newSessionFrom(targetIdxs: number[], titleSuffix: string) {
    if (!session || !user || targetIdxs.length === 0) return;
    const targets = targetIdxs.map((i) => session.targets[i]);
    const config = { ...session.config, source: 'retry_wrong' as const };
    const mode = config.mode === 'writing' || config.mode === 'speaking' || config.mode === 'focus' ? config.mode : 'writing';
    const items = buildSessionItems({ targetCount: targets.length, perTarget: config.perTarget, mode, order: config.order });
    const newId = await createSession(user.id, { title: `${session.title ?? '연습'} · ${titleSuffix}`, config, targets, items });
    setSession(null);
    navigate(`/practice/session/${newId}`);
  }

  if (error) return <p className="p-5 text-sm text-red-500">세션을 불러오지 못했어요: {(error as Error).message}</p>;
  if (!session) return <p className="p-5 text-sm text-slate-400">불러오는 중...</p>;

  const doneCount = session.items.filter((i) => i.status !== 'pending').length;
  const total = session.items.length;

  if (!item || !target) {
    const results = session.items.filter((i) => i.result);
    const correct = results.filter((i) => i.result!.correct).length;
    const wrong = wrongTargetIndices(session.items);
    return (
      <div className="flex flex-col gap-4 p-5">
        <h1 className="text-lg font-bold">🎉 연습 완료</h1>
        <p className="text-sm text-slate-500">
          {results.length}문제 중 {correct}문제 Good/Easy · 건너뜀 {session.items.filter((i) => i.status === 'skipped').length}
        </p>
        <ul className="flex flex-col gap-2">
          {session.targets.map((t, idx) => {
            const its = session.items.filter((i) => i.targetIdx === idx && i.result);
            return (
              <li key={idx} className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800">
                <p className="font-medium italic">{t.pattern ?? t.expressionFr}</p>
                <p className="text-xs text-slate-500">
                  {its.map((i) => (i.result!.correct ? '✓' : '✗')).join(' ')} {its.some((i) => i.result!.hintUsed) && '· 힌트 사용'}
                </p>
              </li>
            );
          })}
        </ul>
        {wrong.length > 0 && (
          <button onClick={() => void newSessionFrom(wrong, '틀린 것 다시')} className="rounded-full bg-red-500 py-3 text-sm font-semibold text-white">
            틀린 표현만 다시 연습 ({wrong.length})
          </button>
        )}
        <button onClick={() => void newSessionFrom(session.targets.map((_, i) => i), '다시')} className="rounded-full bg-blue-600 py-3 text-sm font-semibold text-white">
          같은 표현으로 새 문제 연습
        </button>
        <Link to={`/practice/conversation?session=${session.id}`} className="rounded-full border border-slate-300 py-3 text-center text-sm dark:border-slate-700">
          🗣 이 표현들로 ChatGPT 실전 회화 프롬프트 만들기
        </Link>
        <Link to="/practice/history" className="text-center text-sm text-slate-500 underline">
          학습 기록 보기
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{session.title}</p>
          <p className="text-xs text-slate-400">
            {doneCount + 1}/{total} · {modeLabel(item.mode)} · 표현 {item.targetIdx + 1}/{session.targets.length}
          </p>
        </div>
        <button onClick={() => navigate('/practice')} className="shrink-0 rounded-full border border-slate-300 px-3 py-1 text-xs dark:border-slate-700">
          중간 종료 (저장됨)
        </button>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className="h-full bg-blue-600" style={{ width: `${Math.round((doneCount / Math.max(1, total)) * 100)}%` }} />
      </div>
      {saveError && <p className="text-xs text-red-500">진행 저장 실패({saveError}) — 연결되면 다음 단계에서 다시 저장돼요.</p>}

      <SessionItemCard
        key={item.id}
        sessionId={session.id}
        item={item}
        target={target}
        niveau={session.config.niveau}
        timerSec={session.config.timerSec}
        appliedThisSession={appliedThisSession}
        onPersist={(patch) => patchItem(item.id, patch)}
        onDone={(r) => done(item.id, r)}
      />

      <button onClick={() => void skip(item.id)} className="self-center text-xs text-slate-400 underline">
        이 문제 건너뛰기
      </button>
    </div>
  );
}
