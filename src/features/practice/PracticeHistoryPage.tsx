import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { speakFrench } from '@/lib/speech';
import { normalizeFr } from '@/lib/normalizeFr';
import { grammarTagFromPattern } from '@/lib/grammarTerms';
import type { DbRating } from '@/lib/fsrs';
import type { CorrectionResult } from '@/features/today/writingPracticeClient';
import { CorrectionView } from '@/features/review/cards/CorrectionView';
import { fetchThreadForCard } from '@/features/review/followup/followupClient';
import { FollowupAnswerView } from '@/features/review/followup/FollowupAnswerView';
import { constructionKeyOf, isCorrectRating, type SessionItem } from './practiceCore';
import { createSession, listRecentSessions, usePracticeCatalog, type SessionTarget } from './practiceData';

interface HistoryRow {
  id: string;
  expression_id: string;
  construction_key: string | null;
  attempt_type: string;
  mode: string;
  exercise_id: string | null;
  response_text: string | null;
  self_rating: DbRating | null;
  ai_feedback: CorrectionResult | null;
  hint_used: boolean;
  response_time_ms: number | null;
  practice_meta: Record<string, any> | null;
  session_id: string | null;
  fsrs_applied: boolean;
  created_at: string;
  expressions: { expression_fr: string; meaning_ko: string | null } | null;
  writing_exercises: { prompt_ko: string | null; model_answer_fr: string | null; question_fr: string | null; prompt_fr_pattern: string | null } | null;
}

type ModeFilter = 'all' | 'writing' | 'speaking';
type ResultFilter = 'all' | 'correct' | 'wrong';

const RATING_KO: Record<DbRating, string> = { again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy' };

function patternOf(r: HistoryRow): string | null {
  return r.practice_meta?.pattern ?? r.writing_exercises?.prompt_fr_pattern ?? null;
}

/**
 * 학습 기록: every writing/speaking attempt (review_attempts is append-only,
 * nothing is overwritten) with its exercise, answer, STT result, model
 * answer, correction and follow-up Q&A. Re-study from here: same exercise
 * again (no new AI generation), wrong ones only, or new exercises.
 */
export default function PracticeHistoryPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data: catalog } = usePracticeCatalog();
  const [date, setDate] = useState('');
  const [q, setQ] = useState('');
  const [verb, setVerb] = useState('');
  const [construction, setConstruction] = useState('');
  const [mode, setMode] = useState<ModeFilter>('all');
  const [result, setResult] = useState<ResultFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const { data: rows, isLoading, error } = useQuery({
    queryKey: ['practice-history', user?.id, date, mode, result],
    enabled: !!user,
    queryFn: async () => {
      let query = supabase
        .from('review_attempts')
        .select(
          'id, expression_id, construction_key, attempt_type, mode, exercise_id, response_text, self_rating, ai_feedback, hint_used, response_time_ms, practice_meta, session_id, fsrs_applied, created_at, expressions(expression_fr, meaning_ko), writing_exercises(prompt_ko, model_answer_fr, question_fr, prompt_fr_pattern)'
        )
        .eq('user_id', user!.id)
        .in('attempt_type', mode === 'all' ? ['writing', 'speaking'] : [mode])
        .not('expression_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(300);
      if (date) {
        const start = new Date(`${date}T00:00:00`);
        const end = new Date(start.getTime() + 86_400_000);
        query = query.gte('created_at', start.toISOString()).lt('created_at', end.toISOString());
      }
      if (result === 'correct') query = query.in('self_rating', ['good', 'easy']);
      if (result === 'wrong') query = query.in('self_rating', ['again', 'hard']);
      const { data, error: qErr } = await query;
      if (qErr) throw qErr;
      return (data ?? []) as unknown as HistoryRow[];
    },
  });

  const { data: sessions } = useQuery({
    queryKey: ['practice-recent-sessions-logs', user?.id],
    enabled: !!user,
    queryFn: () => listRecentSessions(user!.id, 40),
  });
  const conversationLogs = (sessions ?? []).flatMap((s) => s.conversation_logs.map((l) => ({ ...l, session: s })));

  const lemmaByExpr = useMemo(() => new Map((catalog?.catalog ?? []).map((t) => [t.expressionId, t.lemma ?? ''])), [catalog]);

  const filtered = useMemo(() => {
    const nq = normalizeFr(q);
    const nv = normalizeFr(verb);
    return (rows ?? []).filter((r) => {
      const p = patternOf(r) ?? '';
      if (nq && !(normalizeFr(r.expressions?.expression_fr ?? '').includes(nq) || normalizeFr(r.expressions?.meaning_ko ?? '').includes(nq) || normalizeFr(p).includes(nq))) return false;
      if (nv && !(normalizeFr(lemmaByExpr.get(r.expression_id) ?? '').includes(nv) || normalizeFr(p).includes(nv))) return false;
      if (construction && grammarTagFromPattern(p) !== construction) return false;
      return true;
    });
  }, [rows, q, verb, construction, lemmaByExpr]);

  const constructionOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows ?? []) {
      const p = patternOf(r);
      if (p) m.set(grammarTagFromPattern(p), p);
    }
    return [...m.entries()];
  }, [rows]);

  const byDay = useMemo(() => {
    const m = new Map<string, HistoryRow[]>();
    for (const r of filtered) {
      const d = new Date(r.created_at).toLocaleDateString('ko-KR');
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    return [...m.entries()];
  }, [filtered]);

  function targetFromRow(r: HistoryRow): SessionTarget {
    const pattern = patternOf(r);
    return {
      expressionId: r.expression_id,
      pattern,
      constructionKey: r.construction_key ?? constructionKeyOf(pattern),
      expressionFr: r.expressions?.expression_fr ?? '',
      meaningKo: r.expressions?.meaning_ko ?? null,
    };
  }

  /** same exercises again (reuses the stored exercise -- no new AI generation) or new exercises on the same targets */
  async function restudy(list: HistoryRow[], kind: 'same' | 'new') {
    if (!user || list.length === 0 || busy) return;
    setBusy(true);
    try {
      const targets: SessionTarget[] = [];
      const items: SessionItem[] = [];
      for (const r of list) {
        const t = targetFromRow(r);
        let idx = targets.findIndex((x) => x.expressionId === t.expressionId && x.constructionKey === t.constructionKey);
        if (idx < 0) {
          targets.push(t);
          idx = targets.length - 1;
        }
        if (kind === 'new' && items.some((i) => i.targetIdx === idx)) continue;
        items.push({
          id: crypto.randomUUID(),
          targetIdx: idx,
          mode: r.attempt_type === 'speaking' ? 'speaking' : 'writing',
          variation: '',
          status: 'pending',
          exerciseId: kind === 'same' ? r.exercise_id : null,
          fixedExercise: kind === 'same' && !!r.exercise_id,
        });
      }
      const id = await createSession(user.id, {
        title: kind === 'same' ? `지난 문제 다시 풀기 · ${items.length}문제` : `새 문제 · ${targets.length}개 표현`,
        config: { source: 'history', mode: 'writing', perTarget: 1, order: 'by_target', niveau: 2, timerSec: 10 },
        targets,
        items,
      });
      navigate(`/practice/session/${id}`);
    } finally {
      setBusy(false);
    }
  }

  const wrongRows = filtered.filter((r) => r.self_rating && !isCorrectRating(r.self_rating));
  const selectedRows = filtered.filter((r) => selected.has(r.id));

  return (
    <div className="flex flex-col gap-3 p-4 pb-24">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">📜 학습 기록</h1>
        <Link to="/practice" className="text-sm text-slate-400">
          ← 연습 홈
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-2 text-sm">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="min-w-0 rounded-xl border border-slate-300 px-2 py-2 dark:border-slate-700 dark:bg-slate-900" />
        <input value={verb} onChange={(e) => setVerb(e.target.value)} placeholder="동사" className="min-w-0 rounded-xl border border-slate-300 px-3 py-2 dark:border-slate-700 dark:bg-slate-900" />
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="표현 / 뜻 검색" className="rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
      <select value={construction} onChange={(e) => setConstruction(e.target.value)} className="rounded-xl border border-slate-300 px-2 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">
        <option value="">문법 구조: 전체</option>
        {constructionOptions.map(([tag, label]) => (
          <option key={tag} value={tag}>
            {label}
          </option>
        ))}
      </select>
      <div className="flex flex-wrap gap-1 text-xs">
        {(['all', 'writing', 'speaking'] as ModeFilter[]).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={`rounded-full border px-3 py-1 ${mode === m ? 'border-blue-600 text-blue-600' : 'border-slate-300 dark:border-slate-700'}`}>
            {m === 'all' ? '전체' : m === 'writing' ? '작문' : '말하기'}
          </button>
        ))}
        <span className="mx-1 text-slate-300">|</span>
        {(['all', 'correct', 'wrong'] as ResultFilter[]).map((m) => (
          <button key={m} onClick={() => setResult(m)} className={`rounded-full border px-3 py-1 ${result === m ? 'border-blue-600 text-blue-600' : 'border-slate-300 dark:border-slate-700'}`}>
            {m === 'all' ? '전체' : m === 'correct' ? '정답' : '오답'}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button onClick={() => void restudy(wrongRows.filter((r) => r.exercise_id), 'same')} disabled={wrongRows.length === 0 || busy} className="rounded-full bg-red-500 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">
          틀린 문제만 다시 풀기 ({wrongRows.length})
        </button>
        {selectedRows.length > 0 && (
          <>
            <button onClick={() => void restudy(selectedRows, 'same')} disabled={busy} className="rounded-full bg-blue-600 px-3 py-2 text-xs font-semibold text-white">
              선택 {selectedRows.length}개 다시 풀기
            </button>
            <button onClick={() => void restudy(selectedRows, 'new')} disabled={busy} className="rounded-full border border-blue-600 px-3 py-2 text-xs text-blue-600">
              같은 표현 새 문제
            </button>
          </>
        )}
      </div>

      {isLoading && <p className="text-sm text-slate-400">불러오는 중...</p>}
      {error && <p className="text-sm text-red-500">불러오기 실패: {(error as Error).message}</p>}
      {rows && filtered.length === 0 && <p className="text-sm text-slate-400">기록이 없어요.</p>}

      {byDay.map(([day, list]) => (
        <section key={day} className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-slate-400">{day}</p>
          {list.map((r) => (
            <HistoryItem
              key={r.id}
              r={r}
              open={openId === r.id}
              checked={selected.has(r.id)}
              onToggleOpen={() => setOpenId(openId === r.id ? null : r.id)}
              onCheck={() => {
                const n = new Set(selected);
                if (n.has(r.id)) n.delete(r.id);
                else n.add(r.id);
                setSelected(n);
              }}
              onRedo={() => void restudy([r], 'same')}
              onNew={() => void restudy([r], 'new')}
            />
          ))}
        </section>
      ))}

      {conversationLogs.length > 0 && (
        <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <summary className="cursor-pointer text-sm font-semibold">🗣 실전 회화 기록 ({conversationLogs.length})</summary>
          <ul className="mt-2 flex flex-col gap-3">
            {conversationLogs.map((l, i) => (
              <li key={i} className="text-xs">
                <p className="text-slate-400">
                  {new Date(l.at).toLocaleString('ko-KR')} · {l.session.targets.map((t) => t.pattern ?? t.expressionFr).join(', ')}
                </p>
                <pre className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-2 font-sans dark:bg-slate-900">{l.raw}</pre>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function HistoryItem({
  r,
  open,
  checked,
  onToggleOpen,
  onCheck,
  onRedo,
  onNew,
}: {
  r: HistoryRow;
  open: boolean;
  checked: boolean;
  onToggleOpen: () => void;
  onCheck: () => void;
  onRedo: () => void;
  onNew: () => void;
}) {
  const { user } = useAuth();
  const meta = r.practice_meta ?? {};
  const modelAnswer = meta.model_answer_fr ?? r.writing_exercises?.model_answer_fr ?? null;
  const promptKo = meta.prompt_ko ?? r.writing_exercises?.prompt_ko ?? null;
  const { data: thread } = useQuery({
    queryKey: ['history-thread', r.id],
    enabled: open && !!user && !!r.response_text,
    queryFn: () => fetchThreadForCard(user!.id, r.expression_id, r.exercise_id, r.response_text ?? ''),
  });
  const correct = isCorrectRating(r.self_rating);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800">
      <div className="flex items-start gap-2 p-3">
        <input type="checkbox" className="mt-1" checked={checked} onChange={onCheck} />
        <button onClick={onToggleOpen} className="min-w-0 flex-1 text-left">
          <p className="text-sm">
            <span className={correct ? 'text-green-600' : 'text-red-500'}>{correct ? '✓' : '✗'}</span>{' '}
            <span className="font-medium italic">{patternOf(r) ?? r.expressions?.expression_fr}</span>
          </p>
          <p className="truncate text-xs text-slate-500">{promptKo}</p>
          <p className="text-[11px] text-slate-400">
            {r.attempt_type === 'speaking' ? '🎙️ 말하기' : '✍️ 작문'} · {r.self_rating ? RATING_KO[r.self_rating] : '-'} · {new Date(r.created_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}
            {r.hint_used && ' · 힌트'}
            {typeof r.response_time_ms === 'number' && ` · 시작 ${Math.round(r.response_time_ms / 100) / 10}초`}
          </p>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-3 border-t border-slate-100 p-3 dark:border-slate-800">
          {promptKo && <p className="text-sm">문제: {promptKo}</p>}
          {r.writing_exercises?.question_fr && <p className="text-sm italic text-slate-500">{r.writing_exercises.question_fr}</p>}
          {meta.speech?.transcript_raw && (
            <p className="text-xs text-slate-500">
              🎙️ 음성 인식 결과: {meta.speech.transcript_raw}
              {meta.speech.edited && ' (직접 수정함)'}
            </p>
          )}
          {r.ai_feedback ? (
            <CorrectionView answer={r.response_text ?? ''} correction={r.ai_feedback} modelAnswerFr={modelAnswer} onSpeakModel={speakFrench} />
          ) : (
            <p className="text-sm">내 답변: {r.response_text}</p>
          )}
          {modelAnswer && (
            <button onClick={() => speakFrench(modelAnswer)} className="self-start rounded-full border border-slate-300 px-3 py-1 text-xs dark:border-slate-700">
              🔊 모범 답안 다시 듣기
            </button>
          )}
          <p className="text-[11px] text-slate-400">
            다음 복습 예정일: {meta.next_due_at ? new Date(meta.next_due_at).toLocaleDateString('ko-KR') : '-'}
            {!r.fsrs_applied && ' · 이 시도는 기록만 (복습 일정 미반영)'}
          </p>
          {thread && thread.review_followup_messages.length > 0 && user && (
            <details className="rounded-xl border border-indigo-200 p-3 dark:border-indigo-900">
              <summary className="cursor-pointer text-sm font-semibold">💬 AI 추가 질문 ({thread.review_followup_messages.filter((m) => m.role === 'user').length})</summary>
              <div className="mt-2 flex flex-col gap-3">
                {thread.review_followup_messages.map((m, i) =>
                  m.role === 'user' ? (
                    <p key={m.id} className="self-end rounded-2xl bg-indigo-50 px-3 py-2 text-sm dark:bg-indigo-950/40">
                      {m.content}
                    </p>
                  ) : m.payload ? (
                    <FollowupAnswerView key={m.id} answer={m.payload} question={thread.review_followup_messages[i - 1]?.content ?? null} threadId={thread.id} originExpressionId={r.expression_id} userId={user.id} />
                  ) : (
                    <p key={m.id} className="text-sm">
                      {m.content}
                    </p>
                  )
                )}
              </div>
            </details>
          )}
          <div className="flex gap-2">
            {r.exercise_id && (
              <button onClick={onRedo} className="flex-1 rounded-full bg-blue-600 py-2 text-xs font-semibold text-white">
                이 문제 다시 풀기
              </button>
            )}
            <button onClick={onNew} className="flex-1 rounded-full border border-blue-600 py-2 text-xs text-blue-600">
              같은 표현 새 문제
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
