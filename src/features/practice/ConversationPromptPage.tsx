import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { TargetPicker } from './TargetPicker';
import { buildConversationPrompt, type ConversationPromptConfig } from './practiceCore';
import { createSession, loadSession, toSessionTarget, usePracticeCatalog, type SessionTarget } from './practiceData';

/**
 * 실전 회화: builds a ChatGPT voice-mode prompt from the selected
 * expressions. No realtime voice API here -- the learner copies the prompt
 * into ChatGPT, and pastes the final correction back through 붙여넣기 저장
 * (linked to a practice session so it counts as these expressions' history).
 * Nothing from ChatGPT is ever imported automatically.
 */
export default function ConversationPromptPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { data } = usePracticeCatalog();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sessionId, setSessionId] = useState<string | null>(params.get('session'));
  const [sessionTargets, setSessionTargets] = useState<SessionTarget[] | null>(null);
  const [cfg, setCfg] = useState<Omit<ConversationPromptConfig, 'targets'>>({ level: 'B1', perTarget: 3, topic: '', showTargets: false, correction: 'end' });
  const [copied, setCopied] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  useEffect(() => {
    const sid = params.get('session');
    if (sid) {
      void loadSession(sid).then((s) => {
        setSessionTargets(s.targets);
        setSelected(new Set(s.targets.map((t) => `${t.expressionId}::${t.constructionKey}`)));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const keys = params.get('keys');
    if (keys && data) setSelected(new Set(keys.split(',').filter(Boolean)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const targets: SessionTarget[] = useMemo(() => {
    if (data) return data.catalog.filter((t) => selected.has(t.key)).map(toSessionTarget);
    return sessionTargets ?? [];
  }, [data, selected, sessionTargets]);

  const prompt = useMemo(
    () => buildConversationPrompt({ ...cfg, targets: targets.map((t) => ({ expressionFr: t.expressionFr, pattern: t.pattern })) }),
    [cfg, targets]
  );

  /** A conversation needs a session row so the pasted result can be linked to these expressions. */
  async function ensureSession(): Promise<string | null> {
    if (!user || targets.length === 0) return null;
    const sameAsLoaded =
      sessionId &&
      sessionTargets &&
      sessionTargets.length === targets.length &&
      sessionTargets.every((t) => targets.some((x) => x.expressionId === t.expressionId && x.constructionKey === t.constructionKey));
    if (sameAsLoaded) return sessionId;
    setPreparing(true);
    setPrepError(null);
    try {
      const id = await createSession(user.id, {
        title: `실전 회화 · ${targets.length}개 표현`,
        config: { source: 'manual', mode: 'conversation', perTarget: cfg.perTarget, order: 'by_target', niveau: 3, timerSec: null },
        targets,
        items: [],
      });
      setSessionId(id);
      setSessionTargets(targets);
      return id;
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setPreparing(false);
    }
  }

  async function copy() {
    await ensureSession();
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setPrepError('클립보드 복사가 막혀 있어요 — 미리보기 글을 길게 눌러 직접 복사해 주세요.');
    }
  }

  async function openChatGpt() {
    await copy();
    window.open('https://chatgpt.com/', '_blank', 'noopener');
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">🗣 실전 회화 (ChatGPT)</h1>
        <Link to="/practice" className="text-sm text-slate-400">
          ← 연습 홈
        </Link>
      </div>

      <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-800" open={targets.length === 0}>
        <summary className="cursor-pointer text-sm font-semibold">선택한 표현 ({targets.length})</summary>
        {data ? (
          <div className="mt-2">
            <TargetPicker catalog={data.catalog} stats={data.stats} selected={selected} onChange={setSelected} />
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-400">불러오는 중...</p>
        )}
      </details>

      <section className="flex flex-col gap-2 text-sm">
        <label className="flex items-center justify-between gap-2">
          학습 수준
          <select value={cfg.level} onChange={(e) => setCfg({ ...cfg, level: e.target.value as ConversationPromptConfig['level'] })} className="rounded-lg border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900">
            <option>A2</option>
            <option>B1</option>
            <option>B2</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-2">
          표현당 연습 횟수
          <input type="number" min={1} max={10} value={cfg.perTarget} onChange={(e) => setCfg({ ...cfg, perTarget: Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1)) })} className="w-20 rounded-lg border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900" />
        </label>
        <label className="flex flex-col gap-1">
          회화 주제
          <input value={cfg.topic} onChange={(e) => setCfg({ ...cfg, topic: e.target.value })} placeholder="예: 스트레스 관리, 주말 계획, 직장 생활" className="rounded-lg border border-slate-300 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900" />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={cfg.showTargets} onChange={(e) => setCfg({ ...cfg, showTargets: e.target.checked })} /> 목표 표현을 나에게 보여주기
        </label>
        <div className="flex gap-2">
          {(['end', 'immediate'] as const).map((c) => (
            <button key={c} onClick={() => setCfg({ ...cfg, correction: c })} className={`flex-1 rounded-full border px-3 py-1.5 text-xs ${cfg.correction === c ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' : 'border-slate-300 dark:border-slate-700'}`}>
              {c === 'end' ? '대화 종료 후 교정' : '즉시 교정'}
            </button>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <p className="text-sm font-semibold">프롬프트 미리보기</p>
        <textarea readOnly value={prompt} rows={14} className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-900" />
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => void copy()} disabled={targets.length === 0 || preparing} className="rounded-full border border-slate-300 py-3 text-sm disabled:opacity-40 dark:border-slate-700">
            {copied ? '✓ 복사됨' : '📋 복사'}
          </button>
          <button onClick={() => void openChatGpt()} disabled={targets.length === 0 || preparing} className="rounded-full bg-emerald-600 py-3 text-sm font-semibold text-white disabled:opacity-40">
            ChatGPT 열기
          </button>
        </div>
        {prepError && <p className="text-xs text-red-500">{prepError}</p>}
      </section>

      <section className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-900">
        <p className="font-semibold">대화가 끝나면</p>
        <p className="mt-1 text-xs text-slate-500">
          ChatGPT 음성 모드에서 대화하고 "fin"이라고 말하면 교정 결과가 나와요. 마지막의 "교정된 문장 — 한국어 뜻" 목록을 복사해서 붙여넣기 저장으로 가져오세요. 앱이 ChatGPT 대화를 자동으로 가져오지는 않아요.
        </p>
        <Link
          to={sessionId ? `/paste-save?session=${sessionId}` : '/paste-save'}
          onClick={(e) => {
            if (!sessionId && targets.length > 0) {
              e.preventDefault();
              void ensureSession().then((id) => {
                if (id) navigate(`/paste-save?session=${id}`);
              });
            }
          }}
          className="mt-2 block rounded-full bg-blue-600 py-2 text-center text-sm font-semibold text-white"
        >
          📋 회화 결과 붙여넣기 저장으로 가져오기
        </Link>
      </section>
    </div>
  );
}
