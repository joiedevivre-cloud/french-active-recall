// Playback engine over the ORIGINAL media element. Plays clips [start, end],
// waits between repeats, and stops cleanly: starting anything new (another
// sentence, a loop, the global speech channel) cancels the running plan and
// its timers first, so two clips never overlap.
import { useCallback, useEffect, useRef, useState } from 'react';
import { claimSpeech, releaseSpeech } from '@/lib/speechBus';
import { setPreservesPitch } from './core/media';
import type { Clip, Step } from './core/playPlan';

export interface RunState {
  label: string;
  clip: Clip | null;
  round: number;
  of: number;
  waiting: { reason: 'gap' | 'speak'; ms: number; until: number } | null;
}

export interface PlanCallbacks {
  /** a clip played to its end (counts as one listen) */
  onPlayed?: (clip: Clip) => void;
  /** a speaking pause finished (Listen & Repeat: counts as one repetition) */
  onSpoke?: (clip: Clip) => void;
  onDone?: () => void;
}

const sleep = (ms: number, alive: () => boolean) =>
  new Promise<boolean>((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (!alive()) return resolve(false);
      if (Date.now() - started >= ms) return resolve(true);
      setTimeout(tick, Math.min(50, ms));
    };
    tick();
  });

export function usePlayer() {
  const elRef = useRef<HTMLMediaElement | null>(null);
  const [el, setEl] = useState<HTMLMediaElement | null>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRateState] = useState(1);
  const [loopAll, setLoopAllState] = useState(false);
  const [run, setRun] = useState<RunState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  const internalPause = useRef(false);
  const rateRef = useRef(1);

  /** ref callback for the <video>/<audio> element */
  const attach = useCallback((node: HTMLMediaElement | null) => {
    elRef.current = node;
    setEl(node);
    if (node) {
      setPreservesPitch(node, true);
      node.playbackRate = rateRef.current;
    }
  }, []);

  const cancelRun = useCallback(() => {
    tokenRef.current++;
    setRun(null);
  }, []);

  const stopAll = useCallback(() => {
    cancelRun();
    const m = elRef.current;
    if (m && !m.paused) {
      internalPause.current = true;
      m.pause();
    }
  }, [cancelRun]);

  // one voice in the whole app: TTS elsewhere stops this player and vice versa
  const claim = useCallback(() => claimSpeech(stopAll), [stopAll]);
  useEffect(() => () => releaseSpeech(stopAll), [stopAll]);

  useEffect(() => {
    if (!el) return;
    const onTime = () => setTime(el.currentTime);
    const onMeta = () => setDuration(Number.isFinite(el.duration) ? el.duration : null);
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setPlaying(false);
      // the learner paused (button, keyboard, the video's own controls): the running plan stops too
      if (!internalPause.current) {
        tokenRef.current++;
        setRun(null);
      }
      internalPause.current = false;
    };
    const onRate = () => {
      rateRef.current = el.playbackRate;
      setRateState(el.playbackRate);
    };
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('seeked', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ratechange', onRate);
    onMeta();
    // smoother clock than timeupdate (about 4 per second) while playing
    const iv = window.setInterval(() => {
      if (!el.paused) setTime(el.currentTime);
    }, 100);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('seeked', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ratechange', onRate);
      window.clearInterval(iv);
    };
  }, [el]);

  async function startPlayback(m: HTMLMediaElement): Promise<boolean> {
    try {
      await m.play();
      setError(null);
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name !== 'AbortError') setError(name === 'NotAllowedError' ? '브라우저가 자동 재생을 막았어요. 재생 버튼을 한 번 눌러 주세요.' : `재생할 수 없어요 (${name || String(err)}).`);
      return false;
    }
  }

  const seek = useCallback((t: number) => {
    const m = elRef.current;
    if (!m) return;
    const max = Number.isFinite(m.duration) ? m.duration : t;
    m.currentTime = Math.max(0, Math.min(max, t));
    setTime(m.currentTime);
  }, []);

  /** Free playback from the current position. */
  const play = useCallback(async () => {
    const m = elRef.current;
    if (!m) return;
    cancelRun();
    claim();
    m.loop = loopAll;
    await startPlayback(m);
  }, [cancelRun, claim, loopAll]);

  const pause = useCallback(() => {
    const m = elRef.current;
    cancelRun();
    if (m && !m.paused) m.pause();
  }, [cancelRun]);

  const stop = useCallback(() => {
    stopAll();
    seek(0);
  }, [seek, stopAll]);

  const setRate = useCallback((r: number) => {
    rateRef.current = r;
    setRateState(r);
    const m = elRef.current;
    if (m) {
      setPreservesPitch(m, true);
      m.playbackRate = r;
    }
  }, []);

  const setLoopAll = useCallback((on: boolean) => {
    setLoopAllState(on);
    if (elRef.current) elRef.current.loop = on;
  }, []);

  /** Plays a plan (sentences, chunks, A-B loop...). Anything already running stops first. */
  const runPlan = useCallback(
    async (steps: Iterable<Step>, label: string, cb: PlanCallbacks = {}) => {
      const m = elRef.current;
      if (!m) return;
      const token = ++tokenRef.current;
      const alive = () => tokenRef.current === token;
      claim();
      m.loop = false;
      if (!m.paused) {
        internalPause.current = true;
        m.pause();
      }
      setRun({ label, clip: null, round: 0, of: 0, waiting: null });
      for (const step of steps) {
        if (!alive()) return;
        if (step.kind === 'wait') {
          setRun({ label, clip: step.clip, round: 0, of: 0, waiting: { reason: step.reason, ms: step.ms, until: Date.now() + step.ms } });
          if (!(await sleep(step.ms, alive))) return;
          if (step.reason === 'speak') cb.onSpoke?.(step.clip);
          continue;
        }
        const { clip } = step;
        setRun({ label, clip, round: step.round, of: step.of, waiting: null });
        m.currentTime = clip.start;
        if (!(await startPlayback(m)) || !alive()) {
          if (alive()) setRun(null);
          return;
        }
        // stop at the clip end (checked every ~15 ms: timeupdate alone is too coarse)
        const finished = await new Promise<boolean>((resolve) => {
          const check = () => {
            if (!alive()) return resolve(false);
            if (m.currentTime >= clip.end - 0.01 || m.ended) return resolve(true);
            if (m.paused && !m.seeking) return resolve(false);
            setTimeout(check, 15);
          };
          check();
        });
        if (alive() && !m.paused) {
          internalPause.current = true;
          m.pause();
        }
        if (!finished || !alive()) return;
        cb.onPlayed?.(clip);
      }
      if (alive()) {
        setRun(null);
        cb.onDone?.();
      }
    },
    [claim]
  );

  const skip = useCallback(
    (delta: number) => {
      const m = elRef.current;
      if (m) seek(m.currentTime + delta);
    },
    [seek]
  );

  return { attach, el, time, duration, playing, rate, loopAll, run, error, setError, play, pause, stop, seek, skip, setRate, setLoopAll, runPlan, cancelRun, stopAll };
}

export type Player = ReturnType<typeof usePlayer>;
