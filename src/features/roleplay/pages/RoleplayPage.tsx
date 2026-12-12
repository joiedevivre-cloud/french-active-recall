import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useRoleplay } from '../RoleplayContext';
import { NeedDialogue } from '../RoleplayLayout';
import {
  addErrors,
  createSessionRow,
  insertAnswer,
  loadSession,
  recordExpressionStage,
  recordMastery,
  saveSessionState,
  updateAnswerFeedback,
  useDialogueBundle,
  useDialogues,
  useInvalidate,
  useAnswers,
  useSessions,
  uuid,
  type DialogueBundle,
} from '../data';
import { errorsToRecord } from '../core/errorAnalysis';
import { sessionMetrics } from '../core/sessionMetrics';
import { pct } from '../core/stats';
import {
  addExtraQuestions,
  advance,
  aiSpoke,
  createState,
  currentStep,
  goBack,
  holdForPractice,
  parseState,
  progress,
  releaseHold,
  remainingRequired,
  remainingRequiredLines,
  requestFinish,
  restart,
  skip,
  submitAnswer,
  swapRoles,
  takeHint,
  type DialogueForEngine,
  type FinishReason,
  type RoleplayState,
  type Scope,
} from '../core/engine';
import { drawRoles } from '../core/promptBuilder';
import { describeRoleplayError, roleplayApi } from '../client';
import { useTts } from '../components/useTts';
import { AnswerInput, AnswerPrefsBar, loadAnswerPrefs, type AnswerPrefs } from '../components/AnswerInput';
import { Btn, Card, ErrorNote, Select, SourceBadge, SpeakBtn, Spinner, Toggle, TtsControls, VoicePicker, roleLabelOf, speakerColor } from '../components/ui';
import { EvaluationView } from '../components/EvaluationView';
import { turnText, type Evaluation, type Feedback, type RoleplayMode } from '../types';
import { formatClock } from '@/lib/audioClock';

const MODE_LABELS: Record<RoleplayMode, string> = {
  lecture: 'Mode 1 · Lecture du dialogue (보고 듣기)',
  guided: 'Mode 2 · Dialogue guidé (내 대사 보며 말하기)',
  hints: 'Mode 3 · Dialogue avec indices (단계별 힌트)',
  memorization: 'Mode 4 · Mémorisation (원문·힌트 숨김)',
  adaptive: 'Mode 5 · Dialogue adaptatif (상황 변형)',
  exam: 'Mode 6 · Examen oral (실전 시험)',
};

const CORRECTION_OPTIONS = [
  { value: 'all', label: '모든 문법 오류 즉시 교정' },
  { value: 'important', label: '중요한 오류만 교정' },
  { value: 'natural', label: '교정 + 자연스러운 표현' },
  { value: 'new_expression', label: '교정 + 새 표현 하나씩' },
  { value: 'on_request', label: '요청할 때만 교정' },
  { value: 'end', label: '대화 종료 후 전체 교정' },
];

interface Settings {
  roleChoice: string; // role key | 'random'
  mode: RoleplayMode;
  scope: 'all' | 'from' | 'difficult' | 'unfinished';
  fromTurnId: string;
  correction: string;
  holdAfterCorrection: boolean;
  includeAiQuestions: boolean;
  adaptiveExtra: number;
  prepSec: number;
  examSec: number;
  showAiText: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  roleChoice: 'random',
  mode: 'guided',
  scope: 'all',
  fromTurnId: '',
  correction: 'important',
  holdAfterCorrection: true,
  includeAiQuestions: false,
  adaptiveExtra: 3,
  prepSec: 60,
  examSec: 270,
  showAiText: true,
};

function toEngine(b: DialogueBundle): DialogueForEngine {
  return {
    id: b.dialogue.id,
    turns: b.turns.map((t) => ({ id: t.id, sequence: t.sequence, speakerKey: t.speaker_key, text: turnText(t), translationKo: t.translation_ko, isQuestion: t.is_question, required: t.required, importance: t.importance, learned: t.learned, sourceType: t.source_type })),
    questions: b.questions.map((q) => ({ id: q.id, sequence: q.sequence, turnId: q.turn_id, askerKey: q.asker_key, purposeKo: q.purpose_ko, questionFr: q.question_fr, required: q.required, sourceType: q.source_type })),
  };
}

export default function RoleplayPage({ exam = false }: { exam?: boolean }) {
  const { user } = useAuth();
  const { dialogueId, setDialogueId } = useRoleplay();
  const { data: dialogues } = useDialogues();
  const { data: bundle, isLoading } = useDialogueBundle(dialogueId);
  const { data: sessions } = useSessions(dialogueId);
  const [params, setParams] = useSearchParams();
  const [settings, setSettings] = useState<Settings>(() => ({ ...DEFAULT_SETTINGS, ...(exam ? { mode: 'exam' as const, showAiText: false } : {}) }));
  const [sessionId, setSessionId] = useState<string | null>(params.get('session'));
  const [state, setState] = useState<RoleplayState | null>(null);
  const [starting, setStarting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const engine = useMemo(() => (bundle ? toEngine(bundle) : null), [bundle]);

  // resume from URL (?session=) after a refresh
  useEffect(() => {
    const sid = params.get('session');
    if (!sid || state) return;
    void loadSession(sid).then((row) => {
      if (!row) return;
      const st = parseState(row.state);
      if (!st) return;
      if (row.dialogue_id !== dialogueId) setDialogueId(row.dialogue_id);
      setSettings((s) => ({ ...s, ...(row.settings as Partial<Settings>), mode: row.mode }));
      setSessionId(row.id);
      setState(st);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  async function start(random?: 'topic' | 'role' | 'both') {
    if (!user || !engine || !bundle) return;
    let b = bundle;
    let eng = engine;
    if (random === 'topic' || random === 'both') {
      const pool = (dialogues ?? []).filter((d) => d.id !== bundle.dialogue.id);
      if (pool.length) {
        setDialogueId(pool[Math.floor(Math.random() * pool.length)].id);
        setErr('다른 주제를 무작위로 골랐어요. 불러온 뒤 다시 “시작”을 눌러 주세요.');
        return;
      }
    }
    setStarting(true);
    setErr(null);
    try {
      const keys = b.dialogue.roles.map((r) => r.key);
      const roles = settings.roleChoice === 'random' || random === 'role' || random === 'both' ? drawRoles(keys) : { userRole: settings.roleChoice, aiRole: keys.find((k) => k !== settings.roleChoice) ?? keys[0] };
      const scope: Scope = settings.scope === 'from' ? { type: 'from', turnId: settings.fromTurnId || b.turns[0]?.id } : { type: settings.scope } as Scope;
      let st = createState(eng, { userRole: roles.userRole, aiRole: roles.aiRole, mode: settings.mode, scope, includeAiQuestions: settings.includeAiQuestions && settings.mode !== 'exam' });
      if (settings.mode === 'adaptive') {
        const r = await roleplayApi.adapt(b.dialogue.id, roles.aiRole, settings.adaptiveExtra);
        if (!r.ok) throw new Error(describeRoleplayError(r.error));
        const a = r.data.adaptation;
        st = { ...st, adapted: Object.fromEntries(a.turns.map((t) => [t.turn_id, { fr: t.text_fr, ko: t.text_ko }])) };
        st = addExtraQuestions(st, a.extra_questions.map((q) => ({ id: uuid(), fr: q.text_fr, ko: q.text_ko, purposeKo: `응용: ${q.purpose_ko}`, required: true })), eng);
        (st as RoleplayState & { scenarioKo?: string }).scenarioKo = a.scenario_ko;
      }
      const id = uuid();
      await createSessionRow({ id, user_id: user.id, dialogue_id: b.dialogue.id, user_role: roles.userRole, ai_role: roles.aiRole, mode: settings.mode, settings: settings as unknown as Record<string, unknown>, state: st });
      setSessionId(id);
      setState(st);
      setParams({ session: id }, { replace: true });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  if (!dialogueId) return <NeedDialogue />;
  if (isLoading || !bundle || !engine) return <Spinner label="불러오는 중" />;

  if (state && sessionId)
    return (
      <Runner
        key={sessionId}
        bundle={bundle}
        engine={engine}
        sessionId={sessionId}
        initial={state}
        settings={settings}
        onExit={() => {
          setState(null);
          setSessionId(null);
          setParams({}, { replace: true });
        }}
        onSwap={async (swapped) => {
          if (!user) return;
          const id = uuid();
          await createSessionRow({ id, user_id: user.id, dialogue_id: bundle.dialogue.id, user_role: swapped.userRole, ai_role: swapped.aiRole, mode: swapped.mode, settings: settings as unknown as Record<string, unknown>, state: swapped });
          setSessionId(id);
          setState(swapped);
          setParams({ session: id }, { replace: true });
        }}
      />
    );

  const active = (sessions ?? []).filter((s) => s.status === 'active' && parseState(s.state));
  const set = (p: Partial<Settings>) => setSettings((s) => ({ ...s, ...p }));
  const roles = bundle.dialogue.roles;

  return (
    <div className="flex flex-col gap-3">
      {active.length > 0 && (
        <Card className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-slate-500">이어서 하기</span>
          {active.slice(0, 3).map((s) => {
            const st = parseState(s.state)!;
            const p = progress(st);
            return (
              <button
                key={s.id}
                type="button"
                className="rounded-lg bg-slate-50 p-2 text-left text-sm dark:bg-slate-800"
                onClick={() => {
                  setSettings((x) => ({ ...x, ...(s.settings as Partial<Settings>), mode: s.mode }));
                  setSessionId(s.id);
                  setState(st);
                  setParams({ session: s.id }, { replace: true });
                }}
              >
                ▶ {MODE_LABELS[s.mode].split(' · ')[1]} · 나: {roleLabelOf(roles, s.user_role)} · 필수 {p.done}/{p.total} · {new Date(s.updated_at).toLocaleString()}
              </button>
            );
          })}
        </Card>
      )}
      <Card className="flex flex-col gap-2">
        <h2 className="text-sm font-bold">{exam ? '🎓 Examen oral — 실전 모의시험' : '🎭 Dialogue IA — 설정'}</h2>
        <div className="flex flex-wrap gap-1">
          {roles.map((r) => (
            <Btn key={r.key} variant={settings.roleChoice === r.key ? 'primary' : 'soft'} className="text-xs" onClick={() => set({ roleChoice: r.key })}>
              나 = {roleLabelOf(roles, r.key)}
            </Btn>
          ))}
          <Btn variant={settings.roleChoice === 'random' ? 'primary' : 'soft'} className="text-xs" onClick={() => set({ roleChoice: 'random' })}>
            🎲 무작위 역할
          </Btn>
        </div>
        {!exam && (
          <Select label="학습 모드" value={settings.mode} onChange={(mode) => set({ mode })} options={(Object.keys(MODE_LABELS) as RoleplayMode[]).map((m) => ({ value: m, label: MODE_LABELS[m] }))} />
        )}
        {settings.mode !== 'exam' && settings.mode !== 'lecture' && (
          <>
            <Select
              label="연습 범위"
              value={settings.scope}
              onChange={(scope) => set({ scope })}
              options={[
                { value: 'all', label: '전체 대사' },
                { value: 'from', label: '특정 대사부터' },
                { value: 'difficult', label: '어려운 대사만 (중요도 높음)' },
                { value: 'unfinished', label: '미완료(암기 안 된) 대사부터' },
              ]}
            />
            {settings.scope === 'from' && (
              <select value={settings.fromTurnId} onChange={(e) => set({ fromTurnId: e.target.value })} className="rounded-lg border px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950">
                {bundle.turns.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.sequence}. {turnText(t).slice(0, 50)}
                  </option>
                ))}
              </select>
            )}
            <Select label="교정 방식" value={settings.correction} onChange={(correction) => set({ correction })} options={CORRECTION_OPTIONS} />
            <Toggle checked={settings.holdAfterCorrection} onChange={(holdAfterCorrection) => set({ holdAfterCorrection })} label="교정이 있으면 다음 질문으로 자동 이동하지 않기 (다시 말해 보기)" />
            <Toggle checked={settings.includeAiQuestions} onChange={(includeAiQuestions) => set({ includeAiQuestions })} label="원문 질문을 모두 마친 뒤 AI 추가 학습 항목도 연습" />
            {settings.mode === 'adaptive' && (
              <Select label="응용 질문 추가" value={settings.adaptiveExtra} onChange={(adaptiveExtra) => set({ adaptiveExtra })} options={[0, 2, 3, 5].map((n) => ({ value: n, label: `${n}개` }))} />
            )}
          </>
        )}
        {settings.mode === 'exam' && (
          <div className="flex flex-wrap gap-2">
            <Select label="준비 시간" value={settings.prepSec} onChange={(prepSec) => set({ prepSec })} options={[0, 30, 60, 120].map((s) => ({ value: s, label: `${s}초` }))} />
            <Select label="시험 시간" value={settings.examSec} onChange={(examSec) => set({ examSec })} options={[180, 270, 360, 600].map((s) => ({ value: s, label: formatClock(s) }))} />
            <p className="w-full text-[11px] text-slate-500">시험 중에는 힌트·정답·중간 교정이 없고, 끝난 뒤 상세 평가를 해요. 평가는 학습용 추정치예요.</p>
          </div>
        )}
        <Toggle checked={settings.showAiText} onChange={(showAiText) => set({ showAiText })} label="상대(AI) 대사 텍스트 표시" />
        <div className="flex flex-wrap gap-2">
          <Btn variant="primary" className="py-2.5" disabled={starting} onClick={() => void start()}>
            {starting ? '준비 중…' : '▶ 시작'}
          </Btn>
          <Btn className="text-xs" disabled={starting || (dialogues?.length ?? 0) < 2} onClick={() => void start('topic')}>
            🎲 주제 무작위
          </Btn>
          <Btn className="text-xs" disabled={starting} onClick={() => void start('role')}>
            🎲 역할 무작위로 시작
          </Btn>
          <Btn className="text-xs" disabled={starting || (dialogues?.length ?? 0) < 2} onClick={() => void start('both')}>
            🎲 주제+역할 무작위
          </Btn>
        </div>
        {err && <ErrorNote>{err}</ErrorNote>}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------

interface FeedbackView {
  answerId: string;
  text: string;
  raw: string | null;
  feedback: Feedback | null;
  loading: boolean;
  error: string | null;
}

function Runner({
  bundle,
  engine,
  sessionId,
  initial,
  settings,
  onExit,
  onSwap,
}: {
  bundle: DialogueBundle;
  engine: DialogueForEngine;
  sessionId: string;
  initial: RoleplayState;
  settings: Settings;
  onExit: () => void;
  onSwap: (s: RoleplayState) => void;
}) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const { dialogue, expressions, turns } = bundle;
  const roles = dialogue.roles;
  const tts = useTts({ dialogueId: dialogue.id, roleKeys: roles.map((r) => r.key) });
  const [state, setStateRaw] = useState<RoleplayState>(initial);
  const [fb, setFb] = useState<FeedbackView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [explain, setExplain] = useState<{ q: string; a: string | null; ex: { text_fr: string; text_ko: string }[] } | null>(null);
  const [reveal, setReveal] = useState(false);
  const [panel, setPanel] = useState<string | null>(null);
  const [answerPrefs, setAnswerPrefs] = useState<AnswerPrefs>(loadAnswerPrefs);
  const [blocked, setBlocked] = useState<string[] | null>(null);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalErr, setEvalErr] = useState<string | null>(null);
  const [aiWaiting, setAiWaiting] = useState(false);
  const [history, setHistory] = useState<{ who: 'ai' | 'me'; text: string }[]>([]);
  const [errorsLog, setErrorsLog] = useState<string[]>([]);
  const [showAiText, setShowAiText] = useState(settings.showAiText);
  const isExam = state.mode === 'exam';
  const examTotalMs = settings.examSec * 1000;
  const [prepLeft, setPrepLeft] = useState(isExam && initial.answers.length === 0 ? settings.prepSec : 0);
  const [now, setNow] = useState(Date.now());
  const startRef = useRef(Date.now() - (initial.elapsedMs || 0));
  const saveTimer = useRef<number | null>(null);
  const lastAnswerId = useRef<string | null>(null);
  const step = currentStep(state, engine);
  const p = progress(state);
  const elapsed = now - startRef.current;
  const usedExpr = state.attemptedExpressionIds.length;

  // persist (debounced) + local backup so a refresh resumes exactly here
  const setState = useCallback(
    (next: RoleplayState) => {
      setStateRaw(next);
      try {
        localStorage.setItem(`roleplay:session:${sessionId}`, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void saveSessionState(sessionId, { state: next, status: next.status, elapsed_ms: Math.round(Date.now() - startRef.current) }).catch(() => {});
      }, 600);
    },
    [sessionId]
  );

  // clock + exam timer
  useEffect(() => {
    const t = window.setInterval(() => {
      setNow(Date.now());
      setPrepLeft((x) => (x > 0 ? x - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    if (prepLeft > 0) startRef.current = Date.now() - (initial.elapsedMs || 0);
  }, [prepLeft, initial.elapsedMs]);
  useEffect(() => {
    if (isExam && prepLeft === 0 && state.status === 'active' && elapsed >= examTotalMs) void finish('time_up');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  // AI turn: speak the line, then mark it spoken (only after the audio really ends)
  const slot = step.kind === 'end' ? -1 : step.slotIndex;
  useEffect(() => {
    if (step.kind !== 'ai' || state.status !== 'active' || prepLeft > 0 || state.mode === 'lecture') return;
    setHistory((h) => [...h, { who: 'ai', text: step.text }]);
    if (!tts.supported) {
      setAiWaiting(true);
      return;
    }
    let cancelled = false;
    setAiWaiting(false);
    void tts.say(step.text, step.speakerKey).then((completed) => {
      if (cancelled) return;
      if (completed) setState(aiSpoke(state, engine));
      else setAiWaiting(true); // stopped: wait for the learner
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot, state.status, prepLeft, state.cursor]);

  useEffect(() => {
    setReveal(false);
    setNote(null);
    setExplain(null);
  }, [slot]);

  const keyExprStrings = expressions.map((e) => e.expression_fr);

  async function onAnswer(text: string, raw: string | null) {
    if (step.kind !== 'user' || !user) return;
    const res = submitAnswer(state, engine, { text, hintLevel: state.hintUsage[step.turnId ?? `x:${step.questionIds[0]}`] ?? 0 });
    const prevAi = [...history].reverse().find((h) => h.who === 'ai')?.text ?? null;
    // everything except a real answer keeps the current question and progress untouched
    if (res.kind === 'ignored_filler') return setNote('추임새만 들렸어요 — 답변으로 처리하지 않았어요. 천천히 다시 말해 보세요.');
    if (res.kind === 'retry') return setNote('좋아요, 같은 질문을 유지할게요. 다시 말해 보세요.');
    if (res.kind === 'ask_original') {
      if (isExam) return setNote('시험 중에는 원문을 보여 주지 않아요.');
      if (!step.expected) return setNote('이 질문은 AI 추가 질문이라 교재 원문이 없어요. 자유롭게 답해 보세요.');
      setReveal(true);
      return setNote('교재 원문을 위에 표시했어요. 같은 질문이에요 — 이어서 말해 보세요.');
    }
    if (res.kind === 'meta_question' || res.kind === 'ask_alternative') {
      if (isExam) return setNote('시험 중에는 설명을 제공하지 않아요.');
      const q = res.kind === 'ask_alternative' ? `이 대답을 자연스럽게 말하는 다른 표현을 알려 주세요: ${step.expected ?? prevAi ?? ''}` : text;
      setExplain({ q: text, a: null, ex: [] });
      const r = await roleplayApi.explain({ question: q, promptFr: prevAi, expectedFr: step.expected, topic: dialogue.topic });
      setExplain(r.ok ? { q: text, a: r.data.explanation.answer_ko, ex: r.data.explanation.examples } : { q: text, a: describeRoleplayError(r.error), ex: [] });
      return;
    }
    if (res.kind === 'practice') {
      setState(res.state);
      setNote(
        res.match === 'wrong'
          ? `교정 문장과 아직 달라요 — 다시 말해 보세요: “${res.state.practiceHold?.target}”`
          : `${res.match === 'exact' ? '정확해요!' : '거의 같아요!'} 더 연습하거나 “다음 질문”으로 넘어가세요. (연습은 답변 기록에 들어가지 않아요)`
      );
      return;
    }
    setNote(res.record.selfCorrected ? `스스로 고친 문장으로 처리했어요: “${res.record.text}”` : null);
    setHistory((h) => [...h, { who: 'me', text: res.record.text }]);
    const st = res.state;
    const answerId = uuid();
    lastAnswerId.current = answerId;
    await insertAnswer({
      id: answerId,
      user_id: user.id,
      session_id: sessionId,
      dialogue_id: dialogue.id,
      turn_id: step.turnId,
      question_id: step.questionIds[0] ?? null,
      prompt_fr: prevAi,
      answer_text: res.record.text,
      // what was actually heard/typed, when the repaired sentence differs
      transcript_raw: raw ?? (res.record.text !== text.trim() ? text : null),
      hint_level: res.record.hintLevel,
      attempt_no: res.attemptNo,
      memorization_score: res.record.memorization,
      communicative_ok: null,
      feedback: null,
      used_expression_ids: [],
      context_kind: res.record.contextKind ?? 'original',
      self_corrected: !!res.record.selfCorrected,
    }).catch((e) => setNote(`답변 저장 실패: ${e instanceof Error ? e.message : e}`));

    const wantsFeedback = !isExam && !['on_request', 'end'].includes(settings.correction);
    if (!wantsFeedback) {
      setState(advance(st, engine));
      setFb(null);
      return;
    }
    setState(st);
    await requestFeedback({ answerId, text: res.record.text, raw, st, promptFr: prevAi, expected: step.expected, autoAdvance: true, mode: settings.correction });
  }

  async function requestFeedback(a: { answerId: string; text: string; raw: string | null; st: RoleplayState; promptFr: string | null; expected: string | null; autoAdvance: boolean; mode: string }) {
    setFb({ answerId: a.answerId, text: a.text, raw: a.raw, feedback: null, loading: true, error: null });
    const r = await roleplayApi.feedback({
      answer: a.text,
      promptFr: a.promptFr,
      expectedFr: a.expected,
      userRole: roleLabelOf(roles, a.st.userRole),
      situation: dialogue.situation_ko ?? dialogue.topic ?? '',
      keyExpressions: keyExprStrings,
      correctionMode: a.mode,
    });
    if (!r.ok) {
      setFb((f) => f && { ...f, loading: false, error: describeRoleplayError(r.error) });
      return;
    }
    const f = r.data.feedback;
    setFb((x) => x && { ...x, loading: false, feedback: f });
    const usedIds = expressions.filter((e) => f.used_key_expressions.includes(e.expression_fr)).map((e) => e.id);
    await updateAnswerFeedback(a.answerId, { feedback: f, communicative_ok: f.communicative_ok, used_expression_ids: usedIds }).catch(() => {});
    // mastery: using a key expression correctly in the role-play is production evidence
    const lastRec = a.st.answers[a.st.answers.length - 1];
    const hintLevel = lastRec?.hintLevel ?? 0;
    for (const e of expressions.filter((x) => usedIds.includes(x.id))) {
      // stage ⑥ = used unprompted (no hint); with a hint it is only "spoke with help"
      if (hintLevel === 0) await recordExpressionStage(e, 'spontaneous', f.is_correct_french, { newContext: (lastRec?.contextKind ?? 'original') !== 'original' }).catch(() => {});
      else await recordMastery(e, { type: 'spoke', correct: f.is_correct_french, withHint: true }).catch(() => {});
    }
    void invalidate('rp-bundle', 'rp-all-keys', 'rp-answers');
    let next: RoleplayState = {
      ...a.st,
      attemptedExpressionIds: [...new Set([...a.st.attemptedExpressionIds, ...usedIds])],
      masteredExpressionIds: f.is_correct_french && hintLevel === 0 ? [...new Set([...a.st.masteredExpressionIds, ...usedIds])] : a.st.masteredExpressionIds,
    };
    // only real errors: a correct sentence that differs from the textbook is not an error
    const realErrors = errorsToRecord(f);
    if (realErrors.length && user) {
      setErrorsLog((l) => [...l, ...realErrors.map((e) => `${e.wrong} → ${e.right}`)]);
      await addErrors(
        user.id,
        realErrors.map((e) => ({
          dialogue_id: dialogue.id,
          session_id: sessionId,
          key_expression_id: null,
          origin: 'roleplay' as const,
          question_fr: a.promptFr,
          user_answer: a.text,
          transcript_raw: a.raw,
          corrected_fr: f.corrected_fr,
          original_fr: a.expected,
          natural_alternatives: f.natural_alternatives,
          meaning_ko: null,
          explanation_ko: `${e.wrong} → ${e.right}: ${e.note_ko}`,
          expression_fr: e.right,
          examples: f.natural_alternatives.map((x) => x.text_fr),
          error_type: e.type,
          wrong: e.wrong,
          right: e.right,
        }))
      ).catch(() => {});
      void invalidate('rp-errors');
    }
    const hold = settings.holdAfterCorrection && (!!f.corrected_fr || realErrors.length > 0 || !f.communicative_ok);
    if (a.autoAdvance && !hold) {
      next = advance(next, engine);
      setFb(null);
    } else if (hold) {
      // the learner practises the corrected sentence; the AI does not start a new question meanwhile
      const target = f.corrected_fr ?? f.closer_to_original_fr ?? a.expected;
      if (target) next = holdForPractice(next, engine, target);
    }
    setState(next);
  }

  async function finish(reason: FinishReason) {
    tts.stop();
    const r = requestFinish({ ...state, elapsedMs: Date.now() - startRef.current }, reason);
    if (!r.ok) {
      setBlocked([...r.remaining, ...r.remainingLines]);
      return;
    }
    setBlocked(null);
    setStateRaw(r.state);
    await saveSessionState(sessionId, { state: r.state, status: r.state.status, elapsed_ms: Math.round(Date.now() - startRef.current), ended_at: new Date().toISOString() }).catch(() => {});
    void invalidate('rp-sessions');
    if (r.state.answers.length) void evaluate();
  }

  async function evaluate() {
    setEvalBusy(true);
    setEvalErr(null);
    const r = await roleplayApi.evaluate(sessionId);
    setEvalBusy(false);
    if (!r.ok) return setEvalErr(describeRoleplayError(r.error));
    setEvaluation(r.data.evaluation);
  }

  const questionLabel = (id: string) => {
    const q = bundle.questions.find((x) => x.id === id)?.purpose_ko ?? state.extras[id]?.purposeKo;
    if (q) return q;
    const t = turns.find((x) => x.id === id);
    return t ? `필수 대사 ${t.sequence}: ${turnText(t).slice(0, 40)}${turnText(t).length > 40 ? '…' : ''}` : id;
  };

  // ---- ended ----
  if (state.status !== 'active') {
    const left = [...remainingRequired(state), ...remainingRequiredLines(state)];
    return (
      <div className="flex flex-col gap-3">
        <MetricsCard state={state} sessionId={sessionId} keyCount={expressions.length} />
        <Card>
          <h2 className="font-bold">
            {state.status === 'completed' ? '✅ 모든 필수 대화 완료' : state.status === 'time_up' ? '⏰ 시험 시간 종료' : '⏹ 직접 종료'}
          </h2>
          <p className="text-sm">
            필수 질문 {p.done}/{p.total} · 필수 대사 {p.lines.done}/{p.lines.total} · 답변 {state.answers.length}개 · {formatClock(state.elapsedMs / 1000)}
          </p>
          {left.length > 0 && (
            <div className="mt-2 text-sm">
              <p className="font-semibold text-red-600">미완료 항목 (부분 평가)</p>
              <ul className="list-disc pl-5">
                {left.map((id) => (
                  <li key={id}>{questionLabel(id)}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        {evalBusy && <Spinner label="평가 중" />}
        {evalErr && <ErrorNote>{evalErr}</ErrorNote>}
        {!evaluation && !evalBusy && state.answers.length > 0 && <Btn onClick={() => void evaluate()}>🤖 평가 받기</Btn>}
        {evaluation && <EvaluationView ev={evaluation} />}
        <div className="flex gap-2">
          <Btn variant="primary" onClick={() => setStateRaw(restart(state, engine))}>
            처음부터 다시
          </Btn>
          <Btn onClick={onExit}>설정으로</Btn>
        </div>
      </div>
    );
  }

  const hintLevel = step.kind === 'user' ? state.hintUsage[step.turnId ?? `x:${step.questionIds[0]}`] ?? 0 : 0;
  const turnExpr = step.kind === 'user' && step.turnId ? expressions.filter((e) => e.source_turn_id === step.turnId) : [];
  const expectedTurn = step.kind === 'user' && step.turnId ? turns.find((t) => t.id === step.turnId) : null;
  const showExpected = step.kind === 'user' && (state.mode === 'guided' || reveal || state.mode === 'lecture');
  const scenarioKo = (state as RoleplayState & { scenarioKo?: string }).scenarioKo;

  return (
    <div className="flex flex-col gap-3 pb-6">
      {/* top bar */}
      <Card className="flex flex-col gap-1 text-xs">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <span className="font-semibold">{dialogue.topic ?? dialogue.title}</span>
          <span>나: {roleLabelOf(roles, state.userRole)}</span>
          <span>AI: {roleLabelOf(roles, state.aiRole)}</span>
          <span>{MODE_LABELS[state.mode].split(' · ')[1]}</span>
        </div>
        <div className="flex flex-wrap gap-x-3">
          <span>⏱ {isExam ? `${formatClock(Math.max(0, examTotalMs - elapsed) / 1000)} 남음` : formatClock(elapsed / 1000)}</span>
          <span>
            필수 질문 {p.done}/{p.total}
          </span>
          <span>
            필수 대사 {p.lines.done}/{p.lines.total}
          </span>
          <span>핵심 표현 활용 {usedExpr}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded bg-slate-200 dark:bg-slate-800">
          <div className="h-full bg-indigo-500" style={{ width: `${Math.round(p.rate * 100)}%` }} />
        </div>
        {scenarioKo && <p className="text-amber-700">변형 상황: {scenarioKo}</p>}
      </Card>

      {prepLeft > 0 ? (
        <Card className="text-center">
          <p className="text-sm">준비 시간</p>
          <p className="text-3xl font-bold">{formatClock(prepLeft)}</p>
          <p className="mt-1 text-xs text-slate-500">
            {dialogue.situation_ko} · 나: {roleLabelOf(roles, state.userRole)}
          </p>
          <Btn className="mt-2" onClick={() => setPrepLeft(0)}>
            바로 시작
          </Btn>
        </Card>
      ) : state.mode === 'lecture' ? (
        <LectureView bundle={bundle} tts={tts} />
      ) : (
        <>
          {/* center */}
          {step.kind === 'ai' && (
            <Card className={`border-l-4 ${speakerColor(roles, step.speakerKey)}`}>
              <p className="text-xs text-slate-500">
                {roleLabelOf(roles, step.speakerKey)} {step.adapted && <SourceBadge source="ai" />}
              </p>
              <p className="text-lg">{showAiText ? <ClickableSentence text={step.text} tts={tts} role={step.speakerKey} /> : '🔊 …'}</p>
              {showAiText && !isExam && step.textKo && <p className="text-xs text-slate-500">{step.textKo}</p>}
              {aiWaiting && (
                <Btn variant="primary" className="mt-2" onClick={() => (setAiWaiting(false), setState(aiSpoke(state, engine)))}>
                  들었어요 · 계속
                </Btn>
              )}
            </Card>
          )}
          {step.kind === 'user' && (
            <Card className="flex flex-col gap-2">
              <p className="text-xs font-semibold text-indigo-600">내 차례 ({roleLabelOf(roles, state.userRole)})</p>
              {showExpected && step.expected && (
                <div className={`rounded-lg border-l-4 p-2 ${speakerColor(roles, state.userRole)}`}>
                  <p className="text-base">
                    <span data-testid="expected-text">{step.expected}</span> <SpeakBtn tts={tts} text={step.expected} role={state.userRole} />
                  </p>
                  {step.expectedKo && <p className="text-xs text-slate-500">{step.expectedKo}</p>}
                  {reveal && <SourceBadge source={expectedTurn?.source_type ?? 'original'} />}
                </div>
              )}
              {step.free && <p className="text-sm text-slate-600">자유롭게 답하세요 (AI 추가 질문 — 교재 원문 없음)</p>}
              {!isExam && hintLevel > 0 && step.expected && (
                <div className="rounded-lg bg-amber-50 p-2 text-sm dark:bg-amber-950/40">
                  {hintLevel >= 1 && <p>① 핵심 표현: {turnExpr.length ? turnExpr.map((e) => e.expression_fr).join(' · ') : '(이 대사에 연결된 핵심 표현 없음)'}</p>}
                  {hintLevel >= 2 && <p>② 의미: {step.expectedKo ?? '—'}</p>}
                  {hintLevel >= 3 && <p>③ 첫 부분: {step.expected.split(' ').slice(0, Math.max(2, Math.ceil(step.expected.split(' ').length / 3))).join(' ')} …</p>}
                  {hintLevel >= 4 && <p>④ 전체: {step.expected}</p>}
                </div>
              )}
              {note && <p className="text-sm text-amber-600">{note}</p>}
              {explain && (
                <div className="rounded-lg bg-sky-50 p-2 text-sm dark:bg-sky-950/40">
                  <p className="text-xs text-slate-500">질문: {explain.q}</p>
                  {explain.a ? <p>{explain.a}</p> : <Spinner label="설명 준비 중" />}
                  {explain.ex.map((x) => (
                    <p key={x.text_fr}>
                      <SpeakBtn tts={tts} text={x.text_fr} /> <ClickableSentence text={x.text_fr} tts={tts} /> <span className="text-xs text-slate-500">{x.text_ko}</span>
                    </p>
                  ))}
                  <p className="mt-1 text-[11px] text-slate-500">설명이 끝났어요. 같은 질문에서 이어서 말해 보세요.</p>
                </div>
              )}
              {fb && <FeedbackPanel fb={fb} tts={tts} />}
              {state.practiceHold && (
                <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2 text-sm dark:border-emerald-800 dark:bg-emerald-950/40">
                  <p className="text-xs font-semibold text-emerald-700">🔁 교정 문장 연습 중 — 다음 질문으로 넘어가지 않아요</p>
                  <p>
                    {state.practiceHold.target} <SpeakBtn tts={tts} text={state.practiceHold.target} role={state.userRole} />
                  </p>
                  <p className="text-[11px] text-slate-500">
                    연습 {state.practiceHold.attempts}회{state.practiceHold.lastMatch ? ` · 마지막: ${state.practiceHold.lastMatch === 'wrong' ? '다름' : state.practiceHold.lastMatch === 'exact' ? '정확' : '거의 같음'}` : ''} · 준비되면 “다음 질문”을 누르세요.
                  </p>
                </div>
              )}
              <AnswerInput prefs={answerPrefs} onSubmit={(t, r) => void onAnswer(t, r)} disabled={fb?.loading} contextExpr={turnExpr[0]?.expression_fr ?? null} />
              <AnswerPrefsBar prefs={answerPrefs} onChange={setAnswerPrefs} />
            </Card>
          )}
          {step.kind === 'end' && (
            <Card>
              <p className="text-sm">마지막 대사까지 왔어요.</p>
              <Btn variant="primary" className="mt-2" onClick={() => void finish('complete')}>
                평가 및 종료
              </Btn>
            </Card>
          )}
          {blocked && (
            <ErrorNote>
              아직 끝나지 않은 필수 항목이 {blocked.length}개 있어서 완료할 수 없어요: {blocked.map(questionLabel).join(', ')}. 계속하거나 “그만하기”로 부분 평가를 받으세요.
            </ErrorNote>
          )}

          {/* bottom controls */}
          <div className="flex flex-wrap gap-1.5">
            <Btn className="text-xs" onClick={() => step.kind === 'ai' && void tts.say(step.text, step.speakerKey)} disabled={step.kind !== 'ai'}>
              🔁 다시 듣기
            </Btn>
            {step.kind === 'user' && (
              <Btn
                className="text-xs"
                onClick={() => {
                  const lastAi = [...history].reverse().find((h) => h.who === 'ai');
                  if (lastAi) void tts.say(lastAi.text, state.aiRole);
                }}
              >
                🔁 질문 다시 듣기
              </Btn>
            )}
            {step.kind === 'user' && fb && !state.practiceHold && (
              <Btn className="text-xs" onClick={() => (setFb(null), setNote('같은 질문이에요. 교정 문장으로 다시 말해 보세요.'))}>
                🗣 다시 말하기
              </Btn>
            )}
            {!isExam && step.kind === 'user' && step.expected && (
              <Btn className="text-xs" onClick={() => setState(takeHint(state, engine))} disabled={hintLevel >= 4}>
                💡 힌트 {hintLevel}/4
              </Btn>
            )}
            {!isExam && step.kind === 'user' && step.expected && state.mode !== 'guided' && (
              <Btn className="text-xs" onClick={() => setReveal((r) => !r)}>
                📖 원문 확인
              </Btn>
            )}
            {!isExam && settings.correction === 'on_request' && step.kind === 'user' && state.answers.some((x) => x.slotIndex === step.slotIndex) && !fb && (
              <Btn
                className="text-xs"
                onClick={() => {
                  const last = [...state.answers].reverse().find((x) => x.slotIndex === step.slotIndex)!;
                  void requestFeedback({ answerId: lastAnswerId.current ?? uuid(), text: last.text, raw: null, st: state, promptFr: [...history].reverse().find((h) => h.who === 'ai')?.text ?? null, expected: step.expected, autoAdvance: false, mode: 'on_request' });
                }}
              >
                ✏️ 교정 받기
              </Btn>
            )}
            <Btn
              className="text-xs"
              onClick={() => {
                tts.stop();
                setFb(null);
                const answered = step.kind === 'user' && state.answers.some((x) => x.slotIndex === step.slotIndex);
                // an AI line cut off before the end is NOT delivered: skipping keeps it open (it is replayed before the end)
                setState(step.kind === 'ai' ? skip(state, engine) : answered ? advance(releaseHold(state), engine) : skip(state, engine));
              }}
            >
              ⏭ 다음 질문
            </Btn>
            <Btn className="text-xs" onClick={() => (tts.stop(), setFb(null), setState(goBack(state, engine)))}>
              ⏮ 이전 질문
            </Btn>
            <Btn className="text-xs" onClick={() => (tts.stop(), onSwap(swapRoles(state, engine)))}>
              🔄 역할 교체
            </Btn>
            <Btn className="text-xs" onClick={() => (tts.stop(), setFb(null), setState(restart(state, engine)))}>
              ↺ 처음부터
            </Btn>
            <Btn variant="primary" className="text-xs" onClick={() => void finish('complete')}>
              🏁 평가 및 종료
            </Btn>
            <Btn variant="danger" className="text-xs" onClick={() => void finish(isExam ? 'time_up' : 'user_stop')}>
              그만하기
            </Btn>
            <Toggle checked={showAiText} onChange={setShowAiText} label="AI 대사 텍스트" />
          </div>
        </>
      )}

      {/* side panels */}
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1">
          {[
            ['script', '전체 스크립트'],
            ['checklist', '질문 체크리스트'],
            ['pending', `미완료 (${p.remaining})`],
            ['expr', '핵심 표현'],
            ['log', '대화 기록'],
            ['errors', `오류 (${errorsLog.length})`],
            ['voice', '음성 설정'],
          ].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setPanel(panel === k ? null : k)} className={`rounded-full px-2 py-0.5 text-[11px] ${panel === k ? 'bg-slate-700 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>
              {l}
            </button>
          ))}
        </div>
        {panel === 'script' &&
          (isExam && state.status === 'active' ? (
            <p className="text-xs text-slate-500">시험 중에는 스크립트를 볼 수 없어요.</p>
          ) : (
            <ol className="flex flex-col gap-1 text-sm">
              {turns.map((t) => (
                <li key={t.id} className={`rounded border-l-4 p-1 ${speakerColor(roles, t.speaker_key)} ${step.kind !== 'end' && 'turnId' in step && step.turnId === t.id ? 'ring-2 ring-indigo-400' : ''}`}>
                  {t.sequence}. <b>{roleLabelOf(roles, t.speaker_key)}</b>: {turnText(t)} {state.completedTurnIds.includes(t.id) && '✓'}
                </li>
              ))}
            </ol>
          ))}
        {(panel === 'checklist' || panel === 'pending') && (
          <ul className="flex flex-col gap-0.5 text-sm">
            {state.requiredQuestionIds
              .filter((id) => panel === 'checklist' || !state.completedQuestionIds.includes(id))
              .map((id) => (
                <li key={id}>
                  {state.completedQuestionIds.includes(id) ? '✅' : state.pendingQuestionIds.includes(id) ? '⏳' : state.skippedQuestionIds.includes(id) ? '⏭' : '⬜'} {questionLabel(id)}
                </li>
              ))}
          </ul>
        )}
        {panel === 'expr' && (
          <ul className="text-sm">
            {expressions.map((e) => (
              <li key={e.id}>
                {state.attemptedExpressionIds.includes(e.id) ? '✅' : '·'} {isExam && state.status === 'active' ? e.expression_ko : `${e.expression_fr} — ${e.expression_ko ?? ''}`}
              </li>
            ))}
          </ul>
        )}
        {panel === 'log' && (
          <ul className="text-sm">
            {history.map((h, i) => (
              <li key={i} className={h.who === 'me' ? 'text-indigo-700 dark:text-indigo-300' : ''}>
                {h.who === 'me' ? '나' : 'AI'}: {h.who === 'ai' ? <ClickableSentence text={h.text} tts={tts} /> : h.text}
              </li>
            ))}
          </ul>
        )}
        {panel === 'errors' && (
          <ul className="text-sm">
            {errorsLog.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
            {!errorsLog.length && <li className="text-slate-400">아직 없어요 (오답 노트에 자동 저장돼요)</li>}
          </ul>
        )}
        {panel === 'voice' && (
          <div className="flex flex-col gap-2">
            <TtsControls tts={tts} compact />
            <VoicePicker tts={tts} roles={roles.map((r) => ({ key: r.key, label: roleLabelOf(roles, r.key) }))} />
          </div>
        )}
      </Card>
    </div>
  );
}

function MetricsCard({ state, sessionId, keyCount }: { state: RoleplayState; sessionId: string; keyCount: number }) {
  const { data: answers = [] } = useAnswers(sessionId);
  const m = sessionMetrics(state, answers, keyCount);
  const row = (label: string, v: string, hint?: string) => (
    <div className="rounded-lg bg-slate-50 p-1.5 dark:bg-slate-800">
      <p className="text-[10px] text-slate-500">{label}</p>
      <p className="text-sm font-bold">{v}</p>
      {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
    </div>
  );
  return (
    <Card className="flex flex-col gap-2">
      <h3 className="text-sm font-bold">이번 세션 지표 (기록된 근거로 각각 계산)</h3>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {row('필수 질문 완료율', pct(m.questionCompletion), `${m.questions.done}/${m.questions.total}`)}
        {row('필수 대사 진행률', pct(m.lineProgress), `${m.lines.done}/${m.lines.total}`)}
        {row('질문 이해도', pct(m.comprehension), '의사소통 성공 (AI 판단)')}
        {row('문법 정확도', pct(m.grammarAccuracy), 'AI 교정 기준')}
        {row('핵심 표현 활용률', pct(m.keyExpressionUse), `핵심 표현 ${keyCount}개 중`)}
        {row('힌트 없이 답변', pct(m.noHintRate), `답변 ${m.answerCount}개`)}
        {row('스크립트 암기율', pct(m.memorization), '원문 질문 답변만')}
        {row('새 상황 응용 성공률', pct(m.novelSuccess), `변형·추가 질문 답변 ${m.novelCount}개`)}
        {row('스스로 교정', `${m.selfCorrections}회`)}
      </div>
      <p className="text-xs">
        자주 발생한 오류: {m.frequentErrors.length ? m.frequentErrors.map((e) => `${e.label} ${e.count}회`).join(' · ') : '—'}
      </p>
      <p className="text-[11px] text-slate-400">어휘 활용도는 아래 AI 평가 항목에 있어요. 근거가 없는 지표는 “—”예요. 음성 분석이 없어 발음·음향적 유창성은 평가하지 않아요.</p>
    </Card>
  );
}

function FeedbackPanel({ fb, tts }: { fb: FeedbackView; tts: ReturnType<typeof useTts> }) {
  const f = fb.feedback;
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-slate-200 p-2 text-sm dark:border-slate-700">
      <p>
        <span className="text-xs text-slate-500">내 답변:</span> {fb.text}
      </p>
      {fb.raw && fb.raw !== fb.text && <p className="text-xs text-slate-400">음성 인식 원문: {fb.raw}</p>}
      {fb.loading && <Spinner label="확인 중" />}
      {fb.error && <ErrorNote>{fb.error} — 답변은 저장됐어요. “다음 질문”으로 계속할 수 있어요.</ErrorNote>}
      {f && (
        <>
          <p className={f.communicative_ok ? 'text-emerald-700' : 'text-red-600'}>{f.communicative_ok ? '✓ 의사소통 성공' : '✗ 질문에 맞는 답이 아니에요'}</p>
          {f.corrected_fr ? (
            <p>
              교정: <b><ClickableSentence text={f.corrected_fr} tts={tts} /></b> <SpeakBtn tts={tts} text={f.corrected_fr} />
            </p>
          ) : (
            <p className="text-emerald-700">문법적으로 자연스러워요 — 고칠 곳 없음</p>
          )}
          {f.errors.map((e, i) => (
            <p key={i} className="text-xs">
              <span className="rounded bg-red-100 px-1 text-red-700">{e.type}</span> {e.wrong} → {e.right}: {e.note_ko}
            </p>
          ))}
          {f.explanation_ko && <p className="text-xs text-slate-600">{f.explanation_ko}</p>}
          {f.closer_to_original_fr && (
            <p className="text-xs">
              원문에 가까운 표현: <ClickableSentence text={f.closer_to_original_fr} tts={tts} /> <SpeakBtn tts={tts} text={f.closer_to_original_fr} />
            </p>
          )}
          {f.natural_alternatives.map((a) => (
            <p key={a.text_fr} className="text-xs">
              <SourceBadge source="ai" /> <ClickableSentence text={a.text_fr} tts={tts} /> <span className="text-slate-500">{a.text_ko}</span> <SpeakBtn tts={tts} text={a.text_fr} />
            </p>
          ))}
          {f.new_expression && (
            <p className="text-xs">
              🆕 새 표현: <ClickableSentence text={f.new_expression.text_fr} tts={tts} /> — {f.new_expression.text_ko}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function LectureView({ bundle, tts }: { bundle: DialogueBundle; tts: ReturnType<typeof useTts> }) {
  const roles = bundle.dialogue.roles;
  const lines = bundle.turns.filter((t) => turnText(t));
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Btn variant="primary" className="text-xs" onClick={() => void tts.play(lines.map((t) => ({ key: t.id, text: turnText(t), role: t.speaker_key })), { rounds: 1 })}>
          ▶ 전체 대화 듣기
        </Btn>
        {tts.playing && (
          <Btn variant="danger" className="text-xs" onClick={tts.stop}>
            ⏹
          </Btn>
        )}
      </div>
      {bundle.turns.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => void tts.say(turnText(t), t.speaker_key)}
          className={`rounded-lg border-l-4 p-2 text-left text-sm ${speakerColor(roles, t.speaker_key)} ${tts.current?.key === t.id ? 'ring-2 ring-indigo-400' : ''}`}
        >
          <span className="text-xs text-slate-500">{roleLabelOf(roles, t.speaker_key)}</span>
          <span className="block">{turnText(t) || '[판독 불가]'}</span>
          {t.translation_ko && <span className="block text-xs text-slate-500">{t.translation_ko}</span>}
        </button>
      ))}
    </Card>
  );
}
