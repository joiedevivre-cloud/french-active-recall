import { useEffect, useRef, useState } from 'react';
import { describeSpeechError, isSpeechInputSupported, startContinuousSpeech, type ContinuousSpeechHandle } from '@/lib/speechInput';

export interface SpeechCapture {
  transcriptRaw: string;
  durationMs: number | null;
  audioUrl: string | null;
}

/**
 * 말하기 답변: record (for "내 녹음 다시 듣기") + French speech recognition at
 * the same time, show the recognized sentence, let the learner fix
 * recognition errors in a textbox. Every failure path (permission denied,
 * unsupported browser, recognition/network error) leaves the textbox usable,
 * so an answer can always be submitted. No pronunciation score anywhere.
 */
export function SpeechAnswerInput({
  value,
  onChange,
  onStart,
  onCapture,
}: {
  value: string;
  onChange: (v: string) => void;
  /** first moment the learner starts answering (recording start) */
  onStart: () => void;
  onCapture: (c: SpeechCapture) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const recRef = useRef<ContinuousSpeechHandle | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const durationRef = useRef<number | null>(null);
  const rawRef = useRef<string>('');
  const audioUrlRef = useRef<string | null>(null);
  // recorder stop and recognition end arrive in either order -- each one
  // reports the latest combined values, so the last call is complete.
  const emit = () => onCapture({ transcriptRaw: rawRef.current, durationMs: durationRef.current, audioUrl: audioUrlRef.current });

  useEffect(
    () => () => {
      recRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  async function start() {
    setError(null);
    setInterim('');
    rawRef.current = '';
    onStart();
    startedAtRef.current = Date.now();
    durationRef.current = null;

    // 1) audio recording for playback (optional -- recognition still works without it)
    try {
      if (navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        const mr = new MediaRecorder(stream);
        chunksRef.current = [];
        mr.ondataavailable = (e) => e.data.size > 0 && chunksRef.current.push(e.data);
        mr.onstop = () => {
          const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' });
          if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
          const url = blob.size > 0 ? URL.createObjectURL(blob) : null;
          audioUrlRef.current = url;
          setAudioUrl(url);
          stream.getTracks().forEach((t) => t.stop());
          emit();
        };
        mr.start();
        mediaRef.current = mr;
      }
    } catch (err) {
      const name = err instanceof Error ? err.name || err.message : String(err);
      setError(describeSpeechError(name));
      if (/NotAllowed|permission/i.test(name)) return; // no mic at all -> typing only
    }

    // 2) speech recognition
    setRecording(true);
    recRef.current = startContinuousSpeech({
      onInterim: (t) => setInterim(t),
      onFinal: (t) => {
        // recognition can end on its own (silence timeout) before the learner taps stop
        if (durationRef.current === null) durationRef.current = Date.now() - startedAtRef.current;
        if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop();
        mediaRef.current = null;
        rawRef.current = t;
        if (t) onChange(t);
        setInterim('');
        setRecording(false);
        emit();
      },
      onError: (code) => setError(describeSpeechError(code)),
    });
    if (!recRef.current && !mediaRef.current) setRecording(false);
  }

  function stop() {
    durationRef.current = Date.now() - startedAtRef.current;
    recRef.current?.stop();
    recRef.current = null;
    if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop();
    mediaRef.current = null;
    setRecording(false);
  }

  const supported = isSpeechInputSupported();

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={recording ? stop : () => void start()}
        className={`rounded-full py-4 text-base font-semibold ${recording ? 'bg-red-500 text-white' : 'bg-indigo-600 text-white'}`}
      >
        {recording ? '⏹ 녹음 종료' : value ? '🎙️ 다시 녹음' : '🎙️ 녹음 시작 (프랑스어로 말하기)'}
      </button>
      {recording && <p className="min-h-[1.5rem] text-sm italic text-slate-500">{interim || '듣는 중...'}</p>}
      {!supported && <p className="text-xs text-slate-400">이 브라우저는 음성 인식을 지원하지 않아요 — 녹음은 들어볼 수 있고, 문장은 아래에 직접 입력해 주세요.</p>}
      {error && <p className="text-xs text-red-500">{error}</p>}
      {audioUrl && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>내 녹음</span>
          <audio src={audioUrl} controls className="h-8 flex-1" />
        </div>
      )}
      <label className="text-xs text-slate-400">인식된 문장 (인식이 틀렸으면 고쳐 주세요)</label>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="녹음하면 여기에 인식된 문장이 나와요. 직접 입력해도 돼요."
        className="w-full rounded-xl border border-slate-300 p-3 text-base dark:border-slate-700 dark:bg-slate-900"
        rows={3}
      />
    </div>
  );
}
