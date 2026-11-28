import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { scheduleReview, type DbRating, type ReviewStateRow } from '@/lib/fsrs';
import { speakFrench, speakFrenchLoop } from '@/lib/speech';
import { koGlossFor, grammarTagFromPattern } from '@/lib/grammarTerms';
import { enqueueForReview } from '@/features/capture/addExpression';
import { confirmReviewGrade } from '@/features/review/confirmReviewGrade';
import { correctAnswer, generateExercise, type CorrectionResult, type GeneratedExercise } from '@/features/today/writingPracticeClient';
import { RatingButtons } from '@/features/review/cards/RatingButtons';
import { CorrectionView } from '@/features/review/cards/CorrectionView';
import { FollowupPanel } from '@/features/review/followup/FollowupPanel';
import { SpeechAnswerInput, type SpeechCapture } from './SpeechAnswerInput';
import { HintPanel } from './HintPanel';
import { ListenShadowPanel, type ListenCounts } from './ListenShadowPanel';
import {
  EMPTY_SPEAKING_COUNTS,
  buildHintStages,
  openedHintStages,
  fluencyLabel,
  isCorrectRating,
  responseStartLabel,
  shouldApplyFsrs,
  wordsPerMinute,
  type Niveau,
  type PendingAnswer,
  type SpeakingCounts,
  type SessionItem,
} from './practiceCore';
import type { SessionTarget } from './practiceData';

export interface ItemDoneResult {
  attemptId: string;
  rating: DbRating;
  correct: boolean;
  answer: string;
  responseStartMs: number | null;
  hintUsed: boolean;
  fsrsApplied: boolean;
}

const EXERCISE_COLS = 'id, mode, prompt_ko, prompt_fr_pattern, scenario_context, grammar_tags, model_answer_fr, question_fr, situation_ko, validation';

function rowToExercise(r: Record<string, any>): GeneratedExercise {
  return {
    id: r.id,
    mode: r.mode,
    promptKo: r.prompt_ko,
    promptFrPattern: r.prompt_fr_pattern,
    scenarioContext: r.scenario_context ?? null,
    grammarTags: r.grammar_tags ?? [],
    modelAnswerFr: r.model_answer_fr,
    questionFr: r.question_fr,
    situationKo: r.situation_ko,
    validation: r.validation,
  };
}

function draftKey(itemId: string) {
  return `practice-draft:${itemId}`;
}
function readDraft(itemId: string): string {
  try {
    return localStorage.getItem(draftKey(itemId)) ?? '';
  } catch {
    return '';
  }
}
function writeDraft(itemId: string, v: string | null) {
  try {
    if (v) localStorage.setItem(draftKey(itemId), v);
    else localStorage.removeItem(draftKey(itemId));
  } catch {
    /* per-device convenience only */
  }
}

/**
 * One item of a practice session. Every step is persisted through
 * `onPersist` (exercise id right after generation, the correction right
 * after it arrives), so a refresh or closed tab resumes exactly here
 * without calling the AI again.
 */
export function SessionItemCard({
  sessionId,
  item,
  target,
  niveau,
  timerSec,
  appliedThisSession,
  onPersist,
  onDone,
}: {
  sessionId: string;
  item: SessionItem;
  target: SessionTarget;
  niveau: Niveau;
  timerSec: number | null;
  appliedThisSession: Set<string>;
  onPersist: (patch: Partial<SessionItem>) => Promise<void>;
  onDone: (r: ItemDoneResult) => Promise<void>;
}) {
  const { user } = useAuth();
  const [exercise, setExercise] = useState<GeneratedExercise | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [answer, setAnswer] = useState(() => item.pending?.answer ?? readDraft(item.id));
  const [hintLevel, setHintLevel] = useState(item.pending?.hintLevel ?? 0);
  // 듣기/따라 말하기/녹음/전사 counts for the 학습 기록 (restored with the pending answer)
  const [counts, setCounts] = useState<SpeakingCounts>(
    () => item.pending?.counts ?? { ...EMPTY_SPEAKING_COUNTS, reRecords: item.pending?.reRecordCount ?? 0 }
  );
  const bump = (k: keyof SpeakingCounts) => setCounts((c) => ({ ...c, [k]: c[k] + 1 }));
  const [listenOpen, setListenOpen] = useState(false);
  const [shownAt, setShownAt] = useState<number | null>(null);
  const [startedMs, setStartedMs] = useState<number | null>(item.pending?.responseStartMs ?? null);
  const [now, setNow] = useState(Date.now());
  const [speech, setSpeech] = useState<SpeechCapture | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [correction, setCorrection] = useState<CorrectionResult | null>((item.pending?.correction as CorrectionResult) ?? null);
  const [suggested, setSuggested] = useState<DbRating | null>(item.pending?.suggestedRating ?? null);
  const [pendingSpeech, setPendingSpeech] = useState<PendingAnswer['speech']>(item.pending?.speech ?? null);
  const [grading, setGrading] = useState(false);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [looping, setLooping] = useState(false);
  const loopRef = useRef<{ stop: () => void } | null>(null);
  const genMode = item.mode === 'writing' ? 'korean_prompt' : 'speaking';

  // ---- exercise: reuse saved one, else generate (v2: analyzed + validated) ----
  async function loadExercise(forceNew: boolean) {
    setGenError(null);
    if (item.exerciseId && !forceNew) {
      const { data, error } = await supabase.from('writing_exercises').select(EXERCISE_COLS).eq('id', item.exerciseId).maybeSingle();
      if (!error && data) {
        setExercise(rowToExercise(data));
        return;
      }
    }
    setGenerating(true);
    const out = await generateExercise(target.expressionId, genMode, {
      grammarTags: target.pattern ? [grammarTagFromPattern(target.pattern)] : [],
      targetPattern: target.pattern,
      forceNew,
      v2: true,
      variation: item.variation,
    });
    setGenerating(false);
    if (out.status === 'failed' || !out.exercise) {
      setGenError(out.error ?? 'unknown_error');
      return;
    }
    setExercise(out.exercise);
    await onPersist({ exerciseId: out.exercise.id, pending: null });
  }

  useEffect(() => {
    void loadExercise(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  useEffect(() => {
    if (exercise && shownAt === null) setShownAt(Date.now());
  }, [exercise, shownAt]);

  useEffect(() => {
    if (!timerSec || startedMs !== null || correction) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [timerSec, startedMs, correction]);

  useEffect(() => () => loopRef.current?.stop(), []);

  const { data: reviewRow } = useQuery({
    queryKey: ['practice-review-state', target.expressionId],
    enabled: !!user,
    queryFn: async () => {
      await enqueueForReview(user!.id, target.expressionId);
      const { data, error } = await supabase
        .from('review_states')
        .select('id, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_reviewed_at')
        .eq('user_id', user!.id)
        .eq('expression_id', target.expressionId)
        .single();
      if (error) throw error;
      return data;
    },
  });

  // previous answer on this same construction (outside this session) for comparison
  const { data: previous } = useQuery({
    queryKey: ['practice-previous', target.expressionId, target.constructionKey, sessionId],
    enabled: !!user && !!correction,
    queryFn: async () => {
      const { data } = await supabase
        .from('review_attempts')
        .select('response_text, self_rating, created_at')
        .eq('user_id', user!.id)
        .eq('expression_id', target.expressionId)
        .eq('construction_key', target.constructionKey)
        .or(`session_id.is.null,session_id.neq.${sessionId}`)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      return data;
    },
  });

  function markStarted() {
    if (startedMs === null && shownAt !== null) setStartedMs(Date.now() - shownAt);
  }

  function changeAnswer(v: string) {
    if (v && item.mode === 'writing') markStarted();
    setAnswer(v);
    writeDraft(item.id, v);
  }

  async function submit() {
    if (!exercise || !answer.trim() || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    const speechPayload =
      item.mode === 'speaking' && speech?.transcriptRaw
        ? { transcriptRaw: speech.transcriptRaw, edited: speech.transcriptRaw.trim() !== answer.trim() }
        : null;
    const out = await correctAnswer({
      exerciseId: exercise.id,
      expressionId: target.expressionId,
      mode: genMode,
      grammarTags: exercise.grammarTags,
      userAnswerFr: answer,
      targetGrammar: exercise.promptFrPattern,
      speech: speechPayload,
    });
    setSubmitting(false);
    if (out.status === 'failed' || !out.correction) {
      setSubmitError(out.error ?? 'unknown_error'); // answer stays
      return;
    }
    // keep the recording length even when recognition failed and the answer was typed
    const sp =
      item.mode === 'speaking' && speech
        ? { transcriptRaw: speech.transcriptRaw, edited: speech.transcriptRaw.trim() !== answer.trim(), durationMs: speech.durationMs ?? null }
        : null;
    setCorrection(out.correction);
    setSuggested(out.aiSuggestedRating ?? null);
    setPendingSpeech(sp);
    await onPersist({
      pending: { answer, correction: out.correction, suggestedRating: out.aiSuggestedRating ?? null, speech: sp, responseStartMs: startedMs, hintLevel, reRecordCount: counts.reRecords, counts },
    });
  }

  async function reRecord() {
    // 재녹음 및 재평가: same exercise, new answer; the grade is still given only once
    bump('reRecords');
    setCorrection(null);
    setSuggested(null);
    setSpeech(null);
    setPendingSpeech(null);
    setAnswer('');
    await onPersist({ pending: null });
  }

  async function rate(rating: DbRating) {
    if (!reviewRow || !exercise || !correction || grading) return;
    setGrading(true);
    setGradeError(null);
    const state: ReviewStateRow = {
      due_at: reviewRow.due_at,
      stability: reviewRow.stability,
      difficulty: reviewRow.difficulty,
      elapsed_days: reviewRow.elapsed_days,
      scheduled_days: reviewRow.scheduled_days,
      reps: reviewRow.reps,
      lapses: reviewRow.lapses,
      state: reviewRow.state,
      last_reviewed_at: reviewRow.last_reviewed_at,
    };
    const nowDate = new Date();
    const apply = shouldApplyFsrs({ expressionId: target.expressionId, appliedThisSession, lastReviewedAt: reviewRow.last_reviewed_at, rating, now: nowDate });
    const next = scheduleReview(state, rating, nowDate);
    const wpm = pendingSpeech ? wordsPerMinute(answer, pendingSpeech.durationMs) : null;
    try {
      const res = await confirmReviewGrade(item.id, {
        reviewStateId: reviewRow.id,
        expressionId: target.expressionId,
        rating,
        attemptType: item.mode,
        mode: genMode,
        newReviewState: next,
        exerciseId: exercise.id,
        responseText: answer,
        responseTimeMs: startedMs,
        hintUsed: hintLevel > 0,
        aiSuggestedRating: suggested,
        aiFeedback: correction as unknown as Record<string, unknown>,
        grammarTags: [...new Set([...exercise.grammarTags, ...(correction.grammar_error_tags ?? [])])],
        applyFsrs: apply,
        sessionId,
        constructionKey: target.constructionKey,
        practiceMeta: {
          niveau,
          hint_used: hintLevel > 0,
          hint_level: hintLevel,
          hint_stages: openedHintStages(hintLevel),
          rerecord_count: item.mode === 'speaking' ? counts.reRecords : null,
          record_count: item.mode === 'speaking' ? counts.recordings : null,
          transcribe_count: item.mode === 'speaking' ? counts.transcribes : null,
          listening:
            item.mode === 'speaking'
              ? { sentence_count: counts.sentenceListens, word_count: counts.wordListens, shadow_count: counts.shadows }
              : null,
          input_method: item.mode === 'speaking' ? (pendingSpeech?.transcriptRaw ? (pendingSpeech.edited ? 'voice_edited' : 'voice') : 'typed') : 'typed',
          response_start_ms: startedMs,
          timer_sec: timerSec,
          speech: pendingSpeech ? { transcript_raw: pendingSpeech.transcriptRaw, final_text: answer, edited: pendingSpeech.edited, duration_ms: pendingSpeech.durationMs, wpm } : null,
          model_answer_fr: exercise.modelAnswerFr ?? null,
          question_fr: exercise.questionFr ?? null,
          prompt_ko: exercise.promptKo,
          situation_ko: exercise.situationKo ?? null,
          pattern: target.pattern,
          next_due_at: apply ? next.due_at : reviewRow.due_at,
        },
      });
      writeDraft(item.id, null);
      loopRef.current?.stop();
      await onDone({
        attemptId: res.attemptId,
        rating,
        correct: isCorrectRating(rating),
        answer,
        responseStartMs: startedMs,
        hintUsed: hintLevel > 0,
        fsrsApplied: apply,
      });
    } catch (err) {
      setGradeError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrading(false);
    }
  }

  function toggleLoop() {
    if (!exercise?.modelAnswerFr) return;
    if (looping) {
      loopRef.current?.stop();
      loopRef.current = null;
      return;
    }
    loopRef.current = speakFrenchLoop(exercise.modelAnswerFr, setLooping);
  }

  // ---- prompt by niveau (hints are a separate, staged panel) ----
  const showPattern = niveau <= 2;
  const showExpression = niveau === 1;
  const elapsed = shownAt ? now - shownAt : 0;
  const remaining = timerSec ? Math.max(0, timerSec * 1000 - elapsed) : null;

  if (generating || (!exercise && !genError)) return <p className="text-sm text-slate-400">AI가 목표 문법을 분석하고 문제를 만드는 중...</p>;
  if (genError || !exercise) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-red-500">문제 생성 실패: {genError}</p>
        <button onClick={() => void loadExercise(false)} className="rounded-full border border-slate-300 py-2 text-sm dark:border-slate-700">
          다시 시도
        </button>
      </div>
    );
  }

  function countListen(kind: keyof ListenCounts) {
    bump(kind === 'sentence' ? 'sentenceListens' : kind === 'word' ? 'wordListens' : 'shadows');
  }
  const listenSentences = [
    ...(exercise.modelAnswerFr ? [{ key: 'model', label: '모범 답안', fr: exercise.modelAnswerFr, ko: exercise.promptKo }] : []),
    ...(correction?.corrected_fr && correction.corrected_fr.trim() !== (exercise.modelAnswerFr ?? '').trim()
      ? [{ key: 'corrected', label: '내 문장 교정본', fr: correction.corrected_fr, ko: null }]
      : []),
  ];

  const measured: { label: string; value: string }[] = [];
  const rs = responseStartLabel(startedMs, timerSec);
  measured.push({ label: 'Temps de réponse 답변 시작', value: rs ?? '측정 데이터 없음' });
  if (item.mode === 'speaking') {
    const wpm = pendingSpeech ? wordsPerMinute(answer, pendingSpeech.durationMs) : null;
    measured.push({ label: 'Fluidité 말하기 속도', value: wpm !== null ? `${wpm} 단어/분 · ${fluencyLabel(wpm)}` : '측정 데이터 없음 (녹음 시간 없음)' });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-3xl border border-slate-200 p-5 dark:border-slate-800">
        <p className="text-xs text-slate-400">
          {item.mode === 'writing' ? '✍️ 작문 Production écrite' : '🎙️ 말하기 Production orale'} · Niveau {niveau}
          {exercise.situationKo && ` · ${exercise.situationKo}`}
        </p>
        {showExpression && <p className="mt-2 text-sm text-slate-500">표현: {target.expressionFr}</p>}
        {showPattern && (
          <p className="mt-1 text-sm">
            목표 문법: <span className="font-semibold italic">{exercise.promptFrPattern ?? target.pattern ?? '이 표현의 핵심 문법'}</span>
            {koGlossFor(exercise.promptFrPattern) && <span className="text-xs text-slate-400"> ({koGlossFor(exercise.promptFrPattern)})</span>}
          </p>
        )}
        <p className="mt-3 text-lg">{exercise.promptKo}</p>
        {niveau === 3 && exercise.questionFr && (
          <p className="mt-2 flex items-center gap-2 italic text-slate-600 dark:text-slate-300">
            <button onClick={() => speakFrench(exercise.questionFr!)} aria-label="질문 듣기">
              🔊
            </button>
            {exercise.questionFr}
          </p>
        )}
        {exercise.validation && exercise.validation.passed === false && (
          <p className="mt-2 text-xs text-amber-600">⚠ 자동 검증에서 이 문제가 목표 문법을 꼭 요구하지 않을 수 있다고 나왔어요: {exercise.validation.issue_ko}</p>
        )}
        {(!correction || hintLevel > 0) && (
          <div className="flex flex-col">
            <HintPanel
              stages={buildHintStages({
                expressionFr: target.expressionFr,
                meaningKo: target.meaningKo,
                pattern: exercise.promptFrPattern ?? target.pattern,
                patternGlossKo: koGlossFor(exercise.promptFrPattern ?? target.pattern) ?? null,
                componentsKo: exercise.validation?.target_analysis?.components_ko ?? null,
                modelAnswerFr: exercise.modelAnswerFr ?? null,
                promptKo: exercise.promptKo,
              })}
              level={hintLevel}
              onReveal={(lv) => {
                if (correction) return; // after grading, hints are view-only
                setHintLevel((h) => Math.max(h, lv));
              }}
              onSpeak={speakFrench}
            />
          </div>
        )}
      </div>

      {!correction && timerSec !== null && (
        <p className={`text-center text-sm ${startedMs !== null ? 'text-green-600' : remaining === 0 ? 'text-amber-600' : 'text-slate-500'}`}>
          {startedMs !== null
            ? `✓ ${Math.round(startedMs / 100) / 10}초 만에 답변 시작 — 천천히 끝까지 말해요`
            : remaining === 0
              ? '⏱ 목표 시간이 지났어요 — 괜찮아요, 지금 시작하세요 (오답 처리 안 됨)'
              : `⏱ ${Math.ceil((remaining ?? 0) / 1000)}초 안에 답변을 시작해 보세요`}
        </p>
      )}

      {!correction && item.mode === 'speaking' && exercise.modelAnswerFr && (
        listenOpen ? (
          <ListenShadowPanel sentences={[{ key: 'model', label: '예시 문장', fr: exercise.modelAnswerFr, ko: exercise.promptKo }]} onCount={countListen} />
        ) : (
          <button
            type="button"
            onClick={() => {
              setListenOpen(true);
              setHintLevel((h) => Math.max(h, 3)); // hearing the example = seeing the answer
            }}
            className="rounded-full border border-indigo-200 py-2.5 text-sm text-indigo-700 dark:border-indigo-900 dark:text-indigo-300"
          >
            🎧 예시 문장 듣기 · 따라 말하기 <span className="text-xs text-slate-400">(답이 공개돼요 — 힌트 3단계로 기록)</span>
          </button>
        )
      )}

      {!correction && (
        <div className="flex flex-col gap-3">
          {item.mode === 'speaking' ? (
            <SpeechAnswerInput
              value={answer}
              onChange={(v) => changeAnswer(v)}
              onStart={markStarted}
              onCapture={(c) => setSpeech(c)}
              onRecorded={(isReRecord) => {
                bump('recordings');
                if (isReRecord) bump('reRecords');
              }}
              onTranscribeRequested={() => bump('transcribes')}
              context={{ expressionFr: target.expressionFr }}
            />
          ) : (
            <textarea
              autoFocus
              value={answer}
              onChange={(e) => changeAnswer(e.target.value)}
              placeholder="프랑스어로 작성하세요"
              className="w-full rounded-xl border border-slate-300 p-3 text-base dark:border-slate-700 dark:bg-slate-900"
              rows={3}
            />
          )}
          <button
            onClick={() => void submit()}
            disabled={submitting || !answer.trim()}
            className="rounded-full bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40"
          >
            {submitting ? '교정 중...' : '제출'}
          </button>
          {submitError && <p className="text-center text-sm text-red-500">교정 요청 실패: {submitError} — 답변은 그대로 있어요, 다시 제출해 보세요.</p>}
        </div>
      )}

      {correction && (
        <div className="flex flex-col gap-3">
          <CorrectionView answer={answer} correction={correction} modelAnswerFr={exercise.modelAnswerFr} measured={measured} onSpeakModel={speakFrench} />

          {item.mode === 'speaking' && listenSentences.length > 0 && <ListenShadowPanel sentences={listenSentences} onCount={countListen} />}

          {item.mode === 'writing' && exercise.modelAnswerFr && (
            <div className="flex gap-2">
              <button onClick={() => speakFrench(exercise.modelAnswerFr!)} className="flex-1 rounded-full border border-slate-300 py-2 text-sm dark:border-slate-700">
                🔊 모범 답안 듣기
              </button>
              <button onClick={toggleLoop} className={`flex-1 rounded-full border py-2 text-sm ${looping ? 'border-indigo-500 text-indigo-600' : 'border-slate-300 dark:border-slate-700'}`}>
                {looping ? '⏹ 반복 멈춤' : '🔁 전체 반복 재생'}
              </button>
            </div>
          )}

          {previous?.response_text && (
            <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-900">
              <p className="text-xs font-semibold text-slate-400">이전 답변과 비교</p>
              <p className="mt-1">
                <span className="text-xs text-slate-400">{new Date(previous.created_at).toLocaleDateString('ko-KR')} ({previous.self_rating ?? '-'}): </span>
                {previous.response_text}
              </p>
              <p>
                <span className="text-xs text-slate-400">지금: </span>
                {answer}
              </p>
            </div>
          )}

          {item.mode === 'speaking' && (
            <button onClick={() => void reRecord()} className="rounded-full border border-slate-300 py-2 text-sm dark:border-slate-700">
              🎙️ 다시 녹음해서 재평가
            </button>
          )}

          <FollowupPanel
            expressionId={target.expressionId}
            exerciseId={exercise.id}
            mode={genMode}
            userAnswerFr={answer}
            correction={correction}
            targetGrammar={exercise.promptFrPattern}
          />

          {appliedThisSession.has(target.expressionId) && (
            <p className="text-center text-[11px] text-slate-400">이 표현은 이번 세션에서 이미 복습 일정에 반영했어요 — 이번 결과는 기록·통계에만 저장돼요.</p>
          )}
          <RatingButtons onRate={(r) => void rate(r)} suggestedRating={suggested} />
          {grading && <p className="text-center text-xs text-slate-400">저장 중...</p>}
          {gradeError && <p className="text-center text-sm text-red-500">저장 실패: {gradeError} — 다시 눌러 주세요 (중복 저장되지 않아요)</p>}
        </div>
      )}
    </div>
  );
}
