import { useEffect, useRef, useState } from 'react';
import {
  MAX_RECORDING_MS,
  MIN_RECORDING_MS,
  describeSpeechError,
  describeTranscribeError,
  isSpeechInputSupported,
  pickRecorderMimeType,
  startContinuousSpeech,
  type ContinuousSpeechHandle,
} from '@/lib/speechInput';
import { transcribeAudio } from '@/features/today/writingPracticeClient';

export interface SpeechCapture {
  /** recognized text exactly as returned (before the learner edits it) */
  transcriptRaw: string;
  durationMs: number | null;
  audioUrl: string | null;
}

type Phase = 'idle' | 'recording' | 'transcribing' | 'done' | 'failed';

/**
 * 말하기 답변.
 *
 * Record first, transcribe after: on Android Chrome the browser
 * SpeechRecognition and a MediaRecorder can't share the microphone (the
 * second one gets silence), which is why a recording could play back fine
 * while no text ever appeared. So the recording is the only mic user; when
 * it stops, the file goes to the server for French speech-to-text and the
 * text lands in the editable box. Browsers without MediaRecorder fall back
 * to live browser recognition (fr-CA / fr-FR).
 *
 * Every failure path leaves the textbox usable, so an answer can always be
 * typed and submitted. No pronunciation score anywhere.
 */
export function SpeechAnswerInput({
  value,
  onChange,
  onStart,
  onCapture,
  onReRecord,
  context,
}: {
  value: string;
  onChange: (v: string) => void;
  /** first moment the learner starts answering (recording start) */
  onStart: () => void;
  onCapture: (c: SpeechCapture | null) => void;
  /** a new recording replaced an earlier one (재녹음) */
  onReRecord?: () => void;
  /** helps the transcriber spell the practiced expression */
  context?: { expressionFr?: string | null; pattern?: string | null };
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<ContinuousSpeechHandle | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const blobRef = useRef<Blob | null>(null);
  const startedAtRef = useRef(0);
  const durationRef = useRef<number | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const hadRecordingRef = useRef(false);
  /** bumps on every new recording so a late transcription of an old one is ignored */
  const takeRef = useRef(0);
  const autoStopRef = useRef<number | null>(null);
  const tickRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const canRecord = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
  const canLiveRecognize = isSpeechInputSupported();

  function clearTimers() {
    if (autoStopRef.current !== null) window.clearTimeout(autoStopRef.current);
    if (tickRef.current !== null) window.clearInterval(tickRef.current);
    autoStopRef.current = null;
    tickRef.current = null;
  }

  function releaseMic() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
      recRef.current?.stop();
      if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop();
      releaseMic();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 재녹음: drop the previous recording and its recognized text */
  function resetPrevious() {
    if (hadRecordingRef.current) onReRecord?.();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = null;
    setAudioUrl(null);
    blobRef.current = null;
    durationRef.current = null;
    setInterim('');
    setError(null);
    onChange('');
    onCapture(null);
  }

  async function runTranscription(take: number) {
    const blob = blobRef.current;
    if (!blob) return;
    setPhase('transcribing');
    setError(null);
    const out = await transcribeAudio({ audio: blob, durationMs: durationRef.current, expressionFr: context?.expressionFr, pattern: context?.pattern });
    if (!mountedRef.current || take !== takeRef.current) return; // a newer recording took over
    if (out.status === 'success' && out.text) {
      onChange(out.text);
      onCapture({ transcriptRaw: out.text, durationMs: durationRef.current, audioUrl: audioUrlRef.current });
      setPhase('done');
    } else {
      setError(describeTranscribeError(out.error ?? 'unknown_error'));
      onCapture({ transcriptRaw: '', durationMs: durationRef.current, audioUrl: audioUrlRef.current });
      setPhase('failed');
    }
  }

  async function startRecording() {
    resetPrevious();
    const take = ++takeRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      const name = err instanceof Error ? err.name || err.message : String(err);
      setError(describeSpeechError(name));
      setPhase('failed');
      return;
    }
    if (!mountedRef.current || take !== takeRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;
    const mimeType = pickRecorderMimeType((t) => MediaRecorder.isTypeSupported(t));
    let mr: MediaRecorder;
    try {
      mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      mr = new MediaRecorder(stream);
    }
    chunksRef.current = [];
    mr.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    mr.onstop = () => {
      releaseMic();
      if (!mountedRef.current || take !== takeRef.current) return;
      const type = (mr.mimeType || mimeType || 'audio/webm').split(';')[0];
      const blob = new Blob(chunksRef.current, { type });
      if (durationRef.current === null) durationRef.current = Date.now() - startedAtRef.current;
      if (blob.size === 0 || (durationRef.current ?? 0) < MIN_RECORDING_MS) {
        setError(describeTranscribeError('too_short'));
        setPhase('failed');
        return;
      }
      blobRef.current = blob;
      hadRecordingRef.current = true;
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      setAudioUrl(url);
      void runTranscription(take);
    };
    // timeslice: Android delivers data reliably in chunks rather than only on stop
    mr.start(1000);
    mediaRef.current = mr;
    startedAtRef.current = Date.now();
    onStart();
    setElapsedMs(0);
    setPhase('recording');
    tickRef.current = window.setInterval(() => setElapsedMs(Date.now() - startedAtRef.current), 250);
    autoStopRef.current = window.setTimeout(stopRecording, MAX_RECORDING_MS);
  }

  function stopRecording() {
    clearTimers();
    durationRef.current = Date.now() - startedAtRef.current;
    const mr = mediaRef.current;
    mediaRef.current = null;
    if (mr && mr.state !== 'inactive') {
      setPhase('transcribing'); // shown right away; onstop starts the upload
      try {
        mr.requestData();
      } catch {
        /* not all browsers allow requestData right before stop */
      }
      mr.stop();
    } else {
      releaseMic();
      setPhase('idle');
    }
  }

  // ---- fallback: no MediaRecorder (old browsers) -> live browser recognition ----
  function startLive() {
    resetPrevious();
    const take = ++takeRef.current;
    startedAtRef.current = Date.now();
    onStart();
    setPhase('recording');
    recRef.current = startContinuousSpeech({
      onInterim: (t) => setInterim(t),
      onFinal: (t) => {
        if (take !== takeRef.current || !mountedRef.current) return;
        if (durationRef.current === null) durationRef.current = Date.now() - startedAtRef.current;
        recRef.current = null;
        hadRecordingRef.current = true;
        setInterim('');
        if (t) {
          onChange(t);
          onCapture({ transcriptRaw: t, durationMs: durationRef.current, audioUrl: null });
          setPhase('done');
        } else {
          setError((e) => e ?? describeTranscribeError('no_speech'));
          setPhase('failed');
        }
      },
      onError: (code) => setError(describeSpeechError(code)),
    });
    if (!recRef.current) setPhase('failed');
  }

  function stopLive() {
    durationRef.current = Date.now() - startedAtRef.current;
    recRef.current?.stop(); // onFinal finishes the take
  }

  const recording = phase === 'recording';
  const busy = phase === 'transcribing';
  const hasTake = hadRecordingRef.current || phase === 'done';
  const start = canRecord ? () => void startRecording() : startLive;
  const stop = canRecord ? stopRecording : stopLive;

  return (
    <div className="flex flex-col gap-2">
      {!canRecord && !canLiveRecognize ? (
        <p className="text-xs text-slate-400">이 브라우저는 녹음과 음성 인식을 지원하지 않아요 — 문장을 아래에 직접 입력해 주세요.</p>
      ) : recording ? (
        <button type="button" onClick={stop} className="rounded-full bg-red-500 py-4 text-base font-semibold text-white">
          ⏹ 녹음 종료 <span className="text-sm font-normal opacity-80">({Math.floor(elapsedMs / 1000)}초)</span>
        </button>
      ) : !hasTake ? (
        <button type="button" onClick={start} disabled={busy} className="rounded-full bg-indigo-600 py-4 text-base font-semibold text-white disabled:opacity-40">
          🎙️ 녹음 시작 (프랑스어로 말하기)
        </button>
      ) : null}

      {recording && <p className="min-h-[1.5rem] text-center text-sm italic text-slate-500">{interim || '듣는 중... 다 말하면 종료를 눌러 주세요'}</p>}

      {busy && (
        <p className="flex items-center justify-center gap-2 rounded-xl bg-indigo-50 py-3 text-sm text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" role="status">
          <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-indigo-400 border-t-transparent" />
          음성 분석 중...
        </p>
      )}

      {error && !recording && (
        <div className="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-300" role="alert">
          <p>{error}</p>
          {phase === 'failed' && blobRef.current && canRecord && (
            <button type="button" onClick={() => void runTranscription(takeRef.current)} className="self-start rounded-full border border-red-300 px-3 py-1.5 text-xs font-semibold dark:border-red-800">
              🔄 다시 음성 인식
            </button>
          )}
        </div>
      )}

      {audioUrl && !recording && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>내 녹음</span>
          <audio src={audioUrl} controls className="h-8 flex-1" />
        </div>
      )}

      {hasTake && !recording && (canRecord || canLiveRecognize) && (
        <button type="button" onClick={start} disabled={busy} className="rounded-full border border-indigo-300 py-3 text-sm font-semibold text-indigo-700 disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300">
          🎙️ 재녹음
        </button>
      )}

      <label className="text-xs text-slate-400">인식된 문장 (틀린 부분은 직접 고쳐 주세요)</label>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={busy}
        placeholder={busy ? '음성 분석 중...' : '녹음을 마치면 여기에 인식된 문장이 나와요. 직접 입력해도 돼요.'}
        className="w-full rounded-xl border border-slate-300 p-3 text-base disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
        rows={3}
      />
    </div>
  );
}
