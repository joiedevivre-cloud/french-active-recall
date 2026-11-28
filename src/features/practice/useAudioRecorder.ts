import { useEffect, useRef, useState } from 'react';
import { MAX_RECORDING_MS, MIN_RECORDING_MS, describeSpeechError, pickRecorderMimeType } from '@/lib/speechInput';

export interface RecordedTake {
  /** increments per recording; identifies "the latest recording file" */
  take: number;
  blob: Blob;
  url: string;
  durationMs: number;
}

/**
 * Microphone recording ONLY -- no speech recognition and no network call.
 * Transcription is a separate, explicit user action (AI 음성 전사하기), so
 * recording / re-recording / playback never cost an API call. The previous
 * take's object URL is released when a new take replaces it.
 */
export function useAudioRecorder(opts?: { maxMs?: number }) {
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [take, setTake] = useState<RecordedTake | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const takeNoRef = useRef(0);
  const urlRef = useRef<string | null>(null);
  const timersRef = useRef<{ tick: number | null; auto: number | null }>({ tick: null, auto: null });
  const mountedRef = useRef(true);

  const supported = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  function clearTimers() {
    if (timersRef.current.tick !== null) window.clearInterval(timersRef.current.tick);
    if (timersRef.current.auto !== null) window.clearTimeout(timersRef.current.auto);
    timersRef.current = { tick: null, auto: null };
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
      if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop();
      releaseMic();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  function discard() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setTake(null);
  }

  /** Starts a new take (dropping the previous one). Resolves false if the mic could not be opened. */
  async function start(): Promise<boolean> {
    if (mediaRef.current) return false;
    setError(null);
    discard();
    const no = ++takeNoRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      setError(describeSpeechError(err instanceof Error ? err.name || err.message : String(err)));
      return false;
    }
    if (!mountedRef.current || no !== takeNoRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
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
      if (!mountedRef.current || no !== takeNoRef.current) return;
      const durationMs = Date.now() - startedAtRef.current;
      const blob = new Blob(chunksRef.current, { type: (mr.mimeType || mimeType || 'audio/webm').split(';')[0] });
      if (blob.size === 0 || durationMs < MIN_RECORDING_MS) {
        setError('녹음이 너무 짧아요. 버튼을 누른 뒤 말하고, 다 말한 다음 종료를 눌러 주세요.');
        return;
      }
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      setTake({ take: no, blob, url, durationMs });
    };
    mr.start(1000); // timeslice: Android delivers data reliably in chunks
    mediaRef.current = mr;
    startedAtRef.current = Date.now();
    setElapsedMs(0);
    setRecording(true);
    timersRef.current.tick = window.setInterval(() => setElapsedMs(Date.now() - startedAtRef.current), 250);
    timersRef.current.auto = window.setTimeout(stop, opts?.maxMs ?? MAX_RECORDING_MS);
    return true;
  }

  function stop() {
    clearTimers();
    const mr = mediaRef.current;
    mediaRef.current = null;
    setRecording(false);
    if (mr && mr.state !== 'inactive') {
      try {
        mr.requestData();
      } catch {
        /* optional */
      }
      mr.stop();
    } else releaseMic();
  }

  return { supported, recording, elapsedMs, take, error, start, stop, discard };
}
