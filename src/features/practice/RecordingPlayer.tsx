import { useEffect, useRef, useState } from 'react';
import { effectiveDurationSec, formatClock } from '@/lib/audioClock';

/**
 * Small player for a learner recording. Shows the real length even for
 * Chrome/Android webm files whose header has no duration (the native
 * <audio> control shows 0:00 for those): falls back to the length measured
 * while recording, and makes the browser compute the true duration with
 * the seek-to-end trick.
 */
export function RecordingPlayer({ src, knownDurationMs, label = '내 녹음' }: { src: string; knownDurationMs: number | null; label?: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const fixingRef = useRef(false);

  useEffect(() => {
    const a = new Audio();
    a.preload = 'metadata';
    a.src = src;
    audioRef.current = a;
    setCurrent(0);
    setMediaDuration(null);
    const onMeta = () => {
      if (!Number.isFinite(a.duration)) {
        fixingRef.current = true;
        a.currentTime = 1e101; // Chrome then scans the file and learns the real duration
      } else setMediaDuration(a.duration);
    };
    const onTime = () => {
      if (fixingRef.current) {
        fixingRef.current = false;
        if (Number.isFinite(a.duration)) setMediaDuration(a.duration);
        a.currentTime = 0;
        return;
      }
      setCurrent(a.currentTime);
    };
    const onDuration = () => {
      if (Number.isFinite(a.duration)) setMediaDuration(a.duration);
    };
    const onEnd = () => {
      setPlaying(false);
      setCurrent(0);
    };
    const onPause = () => setPlaying(false);
    const onPlay = () => setPlaying(true);
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('durationchange', onDuration);
    a.addEventListener('ended', onEnd);
    a.addEventListener('pause', onPause);
    a.addEventListener('play', onPlay);
    return () => {
      a.pause();
      a.removeAttribute('src');
      a.load();
      audioRef.current = null;
    };
  }, [src]);

  const total = effectiveDurationSec(mediaDuration, knownDurationMs);
  const pct = total ? Math.min(100, (current / total) * 100) : 0;

  function toggle() {
    const a = audioRef.current;
    if (!a) return;
    if (playing) a.pause();
    else {
      if (a.ended) a.currentTime = 0;
      void a.play().catch(() => setPlaying(false));
    }
  }

  return (
    <div className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? '일시정지' : `${label} 재생`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-sm shadow dark:bg-slate-900"
      >
        {playing ? '⏸' : '▶'}
      </button>
      <span className="shrink-0">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-300 dark:bg-slate-700">
        <div className="h-full bg-indigo-500" style={{ width: `${pct}%` }} />
      </div>
      <span className="shrink-0 tabular-nums">
        {formatClock(current)} / {formatClock(total)}
      </span>
    </div>
  );
}

/** Plays a recording URL once; resolves when it ends, fails, or is paused. */
export function playRecordingOnce(src: string, signal: { stopped: boolean; current?: HTMLAudioElement | null }): Promise<void> {
  return new Promise((resolve) => {
    if (signal.stopped) return resolve();
    const a = new Audio(src);
    signal.current = a;
    const end = () => resolve();
    a.addEventListener('ended', end);
    a.addEventListener('error', end);
    a.addEventListener('pause', end);
    void a.play().catch(end);
  });
}
