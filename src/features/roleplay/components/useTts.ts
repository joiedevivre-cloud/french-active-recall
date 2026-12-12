import { useCallback, useEffect, useRef, useState } from 'react';
import {
  assignRoleVoices,
  browserSpeak,
  browserWait,
  listFrenchVoices,
  runPlaylist,
  type FrenchVoiceInfo,
  type PlaylistHandle,
  type PlaylistItem,
} from '../core/ttsPlaylist';
import { claimSpeech, releaseSpeech } from '@/lib/speechBus';

export interface TtsPrefs {
  accent: 'fr-CA' | 'fr-FR';
  rate: number;
  gapMs: number;
  rounds: number; // 0 = unlimited
}

const PREFS_KEY = 'roleplay:tts-prefs';
const DEFAULT: TtsPrefs = { accent: 'fr-CA', rate: 0.9, gapMs: 800, rounds: 1 };

function loadPrefs(): TtsPrefs {
  try {
    return { ...DEFAULT, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<TtsPrefs>) };
  } catch {
    return DEFAULT;
  }
}

/**
 * One playback at a time for the whole page: starting a new playlist stops
 * the previous one, and leaving the page (unmount) stops everything.
 */
export function useTts(opts?: { dialogueId?: string | null; roleKeys?: string[] }) {
  const [prefs, setPrefsState] = useState<TtsPrefs>(loadPrefs);
  const [voices, setVoices] = useState<FrenchVoiceInfo[] | null>(null);
  const [roleVoices, setRoleVoicesState] = useState<Record<string, string | null>>({});
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [current, setCurrent] = useState<{ key: string; index: number; round: number } | null>(null);
  const handleRef = useRef<PlaylistHandle | null>(null);
  const supported = typeof window !== 'undefined' && !!window.speechSynthesis;
  const roleKeyStr = (opts?.roleKeys ?? []).join(',');

  useEffect(() => {
    let alive = true;
    void listFrenchVoices().then((v) => alive && setVoices(v));
    return () => {
      alive = false;
    };
  }, []);

  // per-dialogue role voices (saved), defaulting to distinct voices when the device has several
  useEffect(() => {
    if (!voices || !opts?.dialogueId) return;
    const keys = roleKeyStr ? roleKeyStr.split(',') : [];
    let saved: Record<string, string | null> = {};
    try {
      saved = JSON.parse(localStorage.getItem(`roleplay:voices:${opts.dialogueId}`) ?? '{}');
    } catch {
      saved = {};
    }
    const defaults = assignRoleVoices(keys, voices, prefs.accent);
    const merged: Record<string, string | null> = {};
    for (const k of keys) merged[k] = saved[k] && voices.some((v) => v.voiceURI === saved[k]) ? saved[k] : defaults[k];
    setRoleVoicesState(merged);
  }, [voices, opts?.dialogueId, roleKeyStr, prefs.accent]);

  const stop = useCallback(() => {
    handleRef.current?.stop();
    handleRef.current = null;
    setPlaying(false);
    setPaused(false);
    setCurrent(null);
  }, []);

  useEffect(() => () => stop(), [stop]);

  const setPrefs = (p: Partial<TtsPrefs>) =>
    setPrefsState((old) => {
      const next = { ...old, ...p };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });

  const setRoleVoice = (role: string, uri: string | null) =>
    setRoleVoicesState((old) => {
      const next = { ...old, [role]: uri };
      if (opts?.dialogueId) localStorage.setItem(`roleplay:voices:${opts.dialogueId}`, JSON.stringify(next));
      return next;
    });

  /** Plays items in order. `rounds` overrides the saved repeat setting (e.g. 1 for a single tap). */
  const play = useCallback(
    (items: (PlaylistItem & { role?: string })[], o?: { rounds?: number; rate?: number; onEach?: (key: string) => void }): Promise<boolean> => {
      handleRef.current?.stop();
      // stops any other player in the app (another page section, speakFrench loops...)
      claimSpeech(stop);
      setPaused(false);
      if (!items.length) return Promise.resolve(true);
      const withVoices = items.map((i) => ({ ...i, voiceURI: i.voiceURI ?? (i.role ? roleVoices[i.role] ?? null : null) }));
      setPlaying(true);
      const h = runPlaylist({
        items: withVoices,
        rate: o?.rate ?? prefs.rate,
        gapMs: prefs.gapMs,
        rounds: o?.rounds ?? prefs.rounds,
        speak: browserSpeak(prefs.accent),
        wait: browserWait,
        onItem: (index, round) => {
          setCurrent({ key: withVoices[index].key, index, round });
          o?.onEach?.(withVoices[index].key);
        },
        onDone: () => {
          if (handleRef.current === h) {
            handleRef.current = null;
            setPlaying(false);
            setPaused(false);
            setCurrent(null);
            releaseSpeech(stop);
          }
        },
      });
      handleRef.current = h;
      return h.done;
    },
    [prefs, roleVoices, stop]
  );

  const pause = useCallback(() => {
    if (!handleRef.current) return;
    handleRef.current.pause();
    setPaused(true);
  }, []);
  const resume = useCallback(() => {
    if (!handleRef.current) return;
    handleRef.current.resume();
    setPaused(false);
  }, []);

  const say = (text: string, role?: string) => play([{ key: `say:${text}`, text, role }], { rounds: 1 });

  return { supported, prefs, setPrefs, voices, roleVoices, setRoleVoice, play, say, stop, pause, resume, playing, paused, current };
}

export type Tts = ReturnType<typeof useTts>;
