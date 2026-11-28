import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { resumeIndex } from './practiceCore';
import { listRecentSessions, modeLabel } from './practiceData';

const LINKS = [
  { to: '/practice/new', icon: '✍️', label: '새 연습 만들기', desc: '표현 직접 선택 · 랜덤 · 최근 틀린 표현 · 복습 예정 …' },
  { to: '/practice/new?preset=focus', icon: '🎯', label: '집중 말하기 훈련', desc: '숙련도 낮은 10개 × 5상황, 작문 → 말하기' },
  { to: '/practice/conversation', icon: '🗣', label: '실전 회화 프롬프트 (ChatGPT)', desc: '선택한 표현으로 음성 회화용 프롬프트 만들기' },
  { to: '/practice/stats', icon: '📈', label: '표현별 학습 통계', desc: '작문/말하기 숙련도, 답변 시간, 힌트' },
  { to: '/practice/history', icon: '📜', label: '학습 기록', desc: '날짜·표현·문법별로 다시 보기, 다시 풀기' },
  { to: '/practice/random', icon: '🎲', label: '랜덤 1문제', desc: '표현장에서 아무거나 하나 (기존 방식)' },
];

/** 문장 만들기 · 말하기 훈련 hub: resume unfinished sessions, start new ones, stats/history. */
export default function PracticeHomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data: sessions } = useQuery({
    queryKey: ['practice-recent-sessions', user?.id],
    enabled: !!user,
    queryFn: () => listRecentSessions(user!.id, 10),
  });
  const active = (sessions ?? []).filter((s) => s.status === 'active' && s.items.length > 0 && resumeIndex(s.items) < s.items.length);
  const past = (sessions ?? []).filter((s) => !active.includes(s)).slice(0, 5);

  return (
    <div className="flex flex-col gap-4 p-4">
      <h1 className="text-lg font-bold">문장 만들기 · 말하기 훈련</h1>

      {active.length > 0 && (
        <section className="flex flex-col gap-2">
          <p className="text-sm font-semibold">이어서 학습하기</p>
          {active.map((s) => {
            const done = s.items.filter((i) => i.status !== 'pending').length;
            return (
              <button key={s.id} onClick={() => navigate(`/practice/session/${s.id}`)} className="rounded-2xl border border-blue-300 p-3 text-left dark:border-blue-800">
                <p className="text-sm font-medium">▶ {s.title ?? '연습'}</p>
                <p className="text-xs text-slate-500">
                  {done}/{s.items.length} 완료 · {modeLabel(s.config.mode)} · {new Date(s.updated_at).toLocaleString('ko-KR')}
                </p>
              </button>
            );
          })}
        </section>
      )}

      <ul className="flex flex-col gap-2">
        {LINKS.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="flex items-center gap-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-800">
              <span className="text-xl">{l.icon}</span>
              <span>
                <span className="block text-sm font-medium">{l.label}</span>
                <span className="block text-xs text-slate-400">{l.desc}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>

      {past.length > 0 && (
        <section className="flex flex-col gap-2">
          <p className="text-sm font-semibold">최근 연습 — 같은 선택으로 다시</p>
          {past.map((s) => (
            <button key={s.id} onClick={() => navigate(`/practice/new?reuse=${s.id}`)} className="rounded-xl border border-slate-200 p-3 text-left text-sm dark:border-slate-800">
              {s.title ?? '연습'}
              <span className="block text-xs text-slate-400">
                {s.targets.length}개 표현 · {new Date(s.created_at).toLocaleDateString('ko-KR')}
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
