import { useEffect, useRef, useState } from 'react';
import { describeTranscribeError } from '@/lib/speechInput';
import { transcribeAudio } from '@/features/today/writingPracticeClient';
import { useAudioRecorder } from './useAudioRecorder';
import { RecordingPlayer } from './RecordingPlayer';
import { EMPTY_GATE, gateButton, gateFinished, gateRecorded, gateRequest, type TranscribeGate } from './transcribeGate';

export interface SpeechCapture {
  /** AI transcript of the latest recording, exactly as returned ('' = not transcribed) */
  transcriptRaw: string;
  durationMs: number | null;
  audioUrl: string | null;
}

/**
 * 말하기 답변 = three separate steps, each started by the learner:
 *   1. 녹음 / 재녹음 / 내 녹음 듣기 -- local only, never a network call
 *   2. "AI 음성 전사하기" -- sends the LATEST recording once (no duplicate
 *      call for the same file; a failure keeps the file for a retry)
 *   3. 제출 (in the parent) -- the AI grammar correction
 * The textbox is always editable, so typing an answer without recording or
 * transcribing is fine. No pronunciation score anywhere.
 */
export function SpeechAnswerInput({
  value,
  onChange,
  onStart,
  onCapture,
  onRecorded,
  onTranscribeRequested,
  context,
}: {
  value: string;
  onChange: (v: string) => void;
  /** recording started (answer-start timer) */
  onStart: () => void;
  onCapture: (c: SpeechCapture | null) => void;
  /** a recording file was produced (isReRecord: it replaced an earlier one in this input) */
  onRecorded?: (isReRecord: boolean) => void;
  /** an AI transcription call is actually being made */
  onTranscribeRequested?: () => void;
  /** helps the transcriber spell the practiced expression */
  context?: { expressionFr?: string | null };
}) {
  const rec = useAudioRecorder();
  const [gate, setGate] = useState<TranscribeGate>(EMPTY_GATE);
  const gateRef = useRef<TranscribeGate>(EMPTY_GATE);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const lastTakeRef = useRef<number | null>(null);

  function setG(g: TranscribeGate) {
    gateRef.current = g;
    setGate(g);
  }

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  // a new recording file arrived -> reset the transcript, NO automatic transcription
  useEffect(() => {
    const t = rec.take;
    if (!t || t.take === lastTakeRef.current) return;
    const isReRecord = lastTakeRef.current !== null;
    lastTakeRef.current = t.take;
    setG(gateRecorded(gateRef.current, t.take));
    setTranscribeError(null);
    onChange('');
    onCapture({ transcriptRaw: '', durationMs: t.durationMs, audioUrl: t.url });
    onRecorded?.(isReRecord);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec.take]);

  async function startRecording() {
    setTranscribeError(null);
    const ok = await rec.start();
    if (ok) onStart();
  }

  async function transcribe() {
    const t = rec.take;
    if (!t) return;
    const req = gateRequest(gateRef.current);
    if (!req.allowed) return; // same file already transcribed / in flight
    setG(req.gate);
    setTranscribeError(null);
    onTranscribeRequested?.();
    const out = await transcribeAudio({ audio: t.blob, durationMs: t.durationMs, expressionFr: context?.expressionFr });
    if (!mountedRef.current) return;
    if (out.status === 'success' && out.text) {
      const next = gateFinished(gateRef.current, t.take, { ok: true, text: out.text });
      setG(next);
      if (next.transcribedTake === t.take) {
        onChange(out.text);
        onCapture({ transcriptRaw: out.text, durationMs: t.durationMs, audioUrl: t.url });
      }
    } else {
      setG(gateFinished(gateRef.current, t.take, { ok: false }));
      if (gateRef.current.take === t.take) setTranscribeError(describeTranscribeError(out.error ?? 'unknown_error'));
    }
  }

  const button = gateButton(gate);
  const busy = button === 'busy';
  const edited = gate.transcriptRaw !== null && value.trim() !== gate.transcriptRaw.trim();

  return (
    <div className="flex flex-col gap-2">
      {!rec.supported ? (
        <p className="text-xs text-slate-400">이 브라우저는 녹음을 지원하지 않아요 — 문장을 아래에 직접 입력해 주세요.</p>
      ) : rec.recording ? (
        <button type="button" onClick={rec.stop} className="rounded-full bg-red-500 py-4 text-base font-semibold text-white">
          ⏹ 녹음 종료 <span className="text-sm font-normal opacity-80">({Math.floor(rec.elapsedMs / 1000)}초)</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void startRecording()}
          disabled={busy}
          className={`rounded-full py-4 text-base font-semibold disabled:opacity-40 ${rec.take ? 'border border-indigo-300 text-indigo-700 dark:border-indigo-800 dark:text-indigo-300' : 'bg-indigo-600 text-white'}`}
        >
          {rec.take ? '🎙️ 재녹음' : '🎙️ 녹음 시작 (프랑스어로 말하기)'}
        </button>
      )}

      {rec.recording && <p className="text-center text-sm italic text-slate-500">녹음 중... 다 말하면 종료를 눌러 주세요</p>}
      {rec.error && <p className="text-xs text-red-500">{rec.error}</p>}

      {rec.take && !rec.recording && (
        <>
          <RecordingPlayer src={rec.take.url} knownDurationMs={rec.take.durationMs} />
          {button === 'ready' && (
            <button type="button" onClick={() => void transcribe()} className="rounded-full bg-emerald-600 py-3 text-sm font-semibold text-white">
              🤖 AI 음성 전사하기
            </button>
          )}
          {busy && (
            <p className="flex items-center justify-center gap-2 rounded-xl bg-emerald-50 py-3 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" role="status">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
              AI 음성 전사 중...
            </p>
          )}
          {button === 'done' && <p className="text-center text-[11px] text-slate-400">✓ 이 녹음은 전사했어요 (다시 녹음하면 새로 전사할 수 있어요)</p>}
          {transcribeError && button === 'ready' && (
            <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-300" role="alert">
              {transcribeError} 녹음은 그대로 있어요 — 위 버튼으로 다시 전사할 수 있어요.
            </p>
          )}
        </>
      )}

      <label className="text-xs text-slate-400">
        제출할 문장 {gate.transcriptRaw !== null && (edited ? '· 전사 결과를 수정함' : '· AI 전사 결과')}
      </label>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={busy}
        placeholder={busy ? 'AI 음성 전사 중...' : '녹음 후 "AI 음성 전사하기"를 누르거나, 직접 입력하세요.'}
        className="w-full rounded-xl border border-slate-300 p-3 text-base disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
        rows={3}
      />
      {gate.transcriptRaw !== null && (
        <p className="text-[11px] text-slate-400">자동 전사는 기계 인식이라 실제로 말한 것과 다를 수 있어요. 다르게 나와도 발음이 틀렸다는 뜻은 아니에요 — 말한 대로 고쳐 주세요.</p>
      )}
    </div>
  );
}
