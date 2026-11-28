import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { TargetPicker } from './TargetPicker';
import {
  buildSessionItems,
  selectBySource,
  SOURCE_LABEL,
  type Niveau,
  type PracticeSource,
  type SessionMode,
  type SessionOrder,
} from './practiceCore';
import { createSession, listRecentSessions, toSessionTarget, usePracticeCatalog, type SessionConfig } from './practiceData';

const CONFIG_KEY = 'practice-last-config';
type SetupConfig = Omit<SessionConfig, 'source' | 'mode'> & { mode: SessionMode };
const DEFAULT_CONFIG: SetupConfig = { mode: 'writing', perTarget: 5, order: 'by_target', niveau: 2, timerSec: 10 };

function readSavedConfig(): SetupConfig {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(localStorage.getItem(CONFIG_KEY) ?? '{}') };
  } catch {
    return DEFAULT_CONFIG;
  }
}

const SOURCES: PracticeSource[] = ['manual', 'random', 'recent_added', 'recent_wrong', 'due', 'low_mastery', 'favorite'];

/**
 * 새 연습 만들기: pick targets (a source pre-fills, the learner edits), then
 * mode / 문제 수 / 순서 / Niveau / 답변 시작 시간. Only the selected targets
 * are ever used as 목표 표현 in the session.
 *
 * URL presets: ?targets=<expressionId,...> (all constructions of those
 * expressions), ?keys=<targetKey,...>, ?reuse=<sessionId>, ?preset=focus.
 */
export default function PracticeSetupPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data, isLoading, error } = usePracticeCatalog();
  const [source, setSource] = useState<PracticeSource>('manual');
  const [limit, setLimit] = useState(10);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cfg, setCfg] = useState(readSavedConfig);
  const [customCount, setCustomCount] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  const { data: recent } = useQuery({
    queryKey: ['practice-recent-sessions', user?.id],
    enabled: !!user,
    queryFn: () => listRecentSessions(user!.id, 8),
  });

  // apply URL presets once the catalog is loaded
  useEffect(() => {
    if (!data || initialized) return;
    const targets = params.get('targets');
    const keys = params.get('keys');
    const reuse = params.get('reuse');
    const preset = params.get('preset');
    if (targets) {
      const ids = new Set(targets.split(','));
      setSelected(new Set(data.catalog.filter((t) => ids.has(t.expressionId)).map((t) => t.key)));
    } else if (keys) {
      setSelected(new Set(keys.split(',').filter((k) => data.catalog.some((t) => t.key === k))));
    } else if (preset === 'focus') {
      setSource('low_mastery');
      setCfg((c) => ({ ...c, mode: 'focus', perTarget: 5 }));
      setSelected(new Set(selectBySource('low_mastery', data.catalog, data.stats, new Date(), 10)));
    }
    if (reuse) void reuseSession(reuse);
    setInitialized(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      /* convenience only */
    }
  }, [cfg]);

  async function reuseSession(id: string) {
    const s = (recent ?? []).find((r) => r.id === id) ?? (await listRecentSessions(user!.id, 30)).find((r) => r.id === id);
    if (!s || !data) return;
    const keys = s.targets.map((t) => `${t.expressionId}::${t.constructionKey}`).filter((k) => data.catalog.some((t) => t.key === k));
    setSelected(new Set(keys));
    const { source: _s, ...rest } = s.config;
    if (rest.mode === 'writing' || rest.mode === 'speaking' || rest.mode === 'focus') setCfg({ ...DEFAULT_CONFIG, ...rest, mode: rest.mode });
    setSource('manual');
  }

  function applySource(s: PracticeSource, n = limit) {
    setSource(s);
    if (!data || s === 'manual') return;
    setSelected(new Set(selectBySource(s, data.catalog, data.stats, new Date(), n)));
  }

  const selectedTargets = useMemo(() => (data ? data.catalog.filter((t) => selected.has(t.key)) : []), [data, selected]);
  const perTarget = customCount ? Math.max(1, Math.min(30, parseInt(customCount, 10) || 1)) : cfg.perTarget;
  const totalItems = selectedTargets.length * perTarget;

  async function start() {
    if (!user || selectedTargets.length === 0 || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const config: SessionConfig = { ...cfg, perTarget, source };
      const items = buildSessionItems({ targetCount: selectedTargets.length, perTarget, mode: cfg.mode, order: cfg.order });
      const title = `${selectedTargets.length === 1 ? selectedTargets[0].pattern ?? selectedTargets[0].expressionFr : `${selectedTargets.length}개 표현`} · ${
        cfg.mode === 'writing' ? '작문' : cfg.mode === 'speaking' ? '말하기' : '집중'
      }`;
      const id = await createSession(user.id, { title, config, targets: selectedTargets.map(toSessionTarget), items });
      navigate(`/practice/session/${id}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">새 연습 만들기</h1>
        <Link to="/practice" className="text-sm text-slate-400">
          ← 연습 홈
        </Link>
      </div>

      {isLoading && <p className="text-sm text-slate-400">표현장을 불러오는 중...</p>}
      {error && <p className="text-sm text-red-500">불러오기 실패: {(error as Error).message}</p>}

      {data && (
        <>
          <section className="flex flex-col gap-2">
            <p className="text-sm font-semibold">1. 출제 방식</p>
            <div className="flex flex-wrap gap-2">
              {SOURCES.map((s) => (
                <button
                  key={s}
                  onClick={() => applySource(s)}
                  className={`rounded-full border px-3 py-1.5 text-xs ${source === s ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 dark:border-slate-700'}`}
                >
                  {SOURCE_LABEL[s]}
                </button>
              ))}
            </div>
            {source !== 'manual' && (
              <label className="flex items-center gap-2 text-xs text-slate-500">
                최대
                <select
                  value={limit}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    setLimit(n);
                    applySource(source, n);
                  }}
                  className="rounded-lg border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
                >
                  {[1, 3, 5, 10, 15, 20, 30].map((n) => (
                    <option key={n} value={n}>
                      {n}개
                    </option>
                  ))}
                </select>
                를 골라 미리 선택해요. 아래에서 빼거나 더할 수 있어요.
              </label>
            )}
            {recent && recent.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer text-slate-500">이전 학습 선택 다시 쓰기</summary>
                <ul className="mt-1 flex flex-col gap-1">
                  {recent.map((r) => (
                    <li key={r.id}>
                      <button onClick={() => void reuseSession(r.id)} className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-left dark:border-slate-800">
                        {r.title ?? '연습'} · {r.targets.length}개 · {new Date(r.created_at).toLocaleDateString('ko-KR')}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <section className="flex flex-col gap-2">
            <p className="text-sm font-semibold">2. 연습할 표현 (문법 구조별로 따로 선택)</p>
            {data.catalog.length === 0 ? (
              <p className="text-sm text-slate-500">아직 저장한 표현이 없어요.</p>
            ) : (
              <TargetPicker catalog={data.catalog} stats={data.stats} selected={selected} onChange={(s) => setSelected(s)} />
            )}
          </section>

          <section className="flex flex-col gap-3">
            <p className="text-sm font-semibold">3. 학습 설정</p>
            <Choice
              label="학습 모드"
              value={cfg.mode}
              options={[
                ['writing', '작문'],
                ['speaking', '말하기'],
                ['focus', '집중 (작문→말하기)'],
              ]}
              onChange={(v) => setCfg({ ...cfg, mode: v as SessionMode })}
            />
            <div className="flex flex-col gap-1">
              <Choice
                label="표현당 문제 수"
                value={customCount ? 'custom' : String(cfg.perTarget)}
                options={[
                  ['3', '3'],
                  ['5', '5'],
                  ['10', '10'],
                  ['custom', '직접'],
                ]}
                onChange={(v) => {
                  if (v === 'custom') setCustomCount(String(cfg.perTarget));
                  else {
                    setCustomCount('');
                    setCfg({ ...cfg, perTarget: parseInt(v, 10) });
                  }
                }}
              />
              {customCount !== '' && (
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={customCount}
                  onChange={(e) => setCustomCount(e.target.value)}
                  className="w-24 rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                />
              )}
            </div>
            <Choice
              label="출제 순서"
              value={cfg.order}
              options={[
                ['by_target', '표현별 집중'],
                ['shuffle', '선택 전체 랜덤'],
              ]}
              onChange={(v) => setCfg({ ...cfg, order: v as SessionOrder })}
            />
            <Choice
              label="난이도 (목표 표현 숨기기)"
              value={String(cfg.niveau)}
              options={[
                ['1', 'Niveau 1'],
                ['2', 'Niveau 2'],
                ['3', 'Niveau 3'],
              ]}
              onChange={(v) => setCfg({ ...cfg, niveau: parseInt(v, 10) as Niveau })}
            />
            <p className="-mt-2 text-[11px] text-slate-400">
              {cfg.niveau === 1 ? '표현과 문법 구조를 보여줘요' : cfg.niveau === 2 ? '문법 구조만 보여줘요' : '한국어 상황과 프랑스어 질문만 보여줘요'} · 필요하면 힌트를 열 수 있어요
            </p>
            <Choice
              label="답변 시작 목표 시간"
              value={cfg.timerSec === null ? 'none' : String(cfg.timerSec)}
              options={[
                ['none', '없음'],
                ['5', '5초'],
                ['10', '10초'],
                ['20', '20초'],
                ['30', '30초'],
              ]}
              onChange={(v) => setCfg({ ...cfg, timerSec: v === 'none' ? null : parseInt(v, 10) })}
            />
            <p className="-mt-2 text-[11px] text-slate-400">이 시간 안에 '시작'하는 것이 목표예요. 넘겨도 오답 처리되지 않아요.</p>
          </section>

          <div className="sticky bottom-0 flex flex-col gap-2 bg-white pb-2 pt-2 dark:bg-slate-950">
            <button
              onClick={() => void start()}
              disabled={selectedTargets.length === 0 || creating}
              className="rounded-full bg-blue-600 py-3 text-base font-semibold text-white disabled:opacity-40"
            >
              {creating ? '만드는 중...' : `연습 시작 (${selectedTargets.length}개 표현 × ${perTarget} = ${totalItems}문제)`}
            </button>
            <button
              onClick={() => navigate(`/practice/conversation?keys=${encodeURIComponent([...selected].join(','))}`)}
              disabled={selectedTargets.length === 0}
              className="rounded-full border border-slate-300 py-2 text-sm disabled:opacity-40 dark:border-slate-700"
            >
              🗣 선택한 표현으로 ChatGPT 실전 회화 프롬프트 만들기
            </button>
            {createError && <p className="text-center text-sm text-red-500">세션 생성 실패: {createError}</p>}
          </div>
        </>
      )}
    </div>
  );
}

function Choice({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      <div className="flex flex-wrap gap-1">
        {options.map(([v, l]) => (
          <button
            key={v}
            onClick={() => onChange(v)}
            className={`rounded-full border px-3 py-1.5 text-xs ${value === v ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' : 'border-slate-300 dark:border-slate-700'}`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}
