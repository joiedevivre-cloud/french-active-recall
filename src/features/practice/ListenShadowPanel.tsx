import { useEffect, useRef, useState } from 'react';
import { TTS_RATES, TTS_REPEATS, loadVoices, pickFrenchVoice, playFrench, type PlaybackHandle } from '@/lib/speech';
import { loadListenPrefs, repeatLabel, saveListenPrefs, tokenizeForTap, type ListenPrefs } from './listenPrefs';
import { useAudioRecorder } from './useAudioRecorder';
import { RecordingPlayer, playRecordingOnce } from './RecordingPlayer';

export interface ListenSentence {
  key: string;
  label: string;
  fr: string;
  ko?: string | null;
}

export interface ListenCounts {
  sentence: number;
  word: number;
  shadow: number;
}

/**
 * 듣기 · 따라 말하기. Device TTS (Android: Google voices) with accent,
 * speed and repeat choices, tap-a-word listening, a hidden-text mode, and
 * shadowing recordings (record after the native voice, alternate native /
 * mine, unlimited re-takes). Shadowing recordings stay on the device: they
 * are never transcribed or sent anywhere.
 */
export function ListenShadowPanel({
  sentences,
  onCount,
}: {
  sentences: ListenSentence[];
  /** one event per sentence repetition played / word played / shadow take recorded */
  onCount: (kind: keyof ListenCounts) => void;
}) {
  const [prefs, setPrefs] = useState<ListenPrefs>(loadListenPrefs);
  const [selKey, setSelKey] = useState(sentences[0]?.key);
  const [playing, setPlaying] = useState<null | 'listen' | 'shadow' | 'alternate'>(null);
  const [rep, setRep] = useState(0);
  const [accentMissing, setAccentMissing] = useState(false);
  const handleRef = useRef<PlaybackHandle | null>(null);
  const altRef = useRef<{ stopped: boolean; current?: HTMLAudioElement | null }>({ stopped: true });
  const rec = useAudioRecorder({ maxMs: 30_000 });
  const lastTakeRef = useRef<number | null>(null);

  const sentence = sentences.find((s) => s.key === selKey) ?? sentences[0];

  function update(p: Partial<ListenPrefs>) {
    setPrefs((old) => {
      const next = { ...old, ...p };
      saveListenPrefs(next);
      return next;
    });
  }

  useEffect(() => {
    let alive = true;
    void loadVoices().then((v) => alive && setAccentMissing(v.length > 0 && !pickFrenchVoice(v, prefs.accent).matched));
    return () => {
      alive = false;
    };
  }, [prefs.accent]);

  useEffect(() => {
    if (rec.take && rec.take.take !== lastTakeRef.current) {
      lastTakeRef.current = rec.take.take;
      onCount('shadow');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec.take]);

  useEffect(() => () => stopAll(), []); // eslint-disable-line react-hooks/exhaustive-deps

  function stopAll() {
    handleRef.current?.stop();
    handleRef.current = null;
    altRef.current.stopped = true;
    altRef.current.current?.pause();
    setPlaying(null);
    setRep(0);
  }

  function speakOnce(text: string, countAs: keyof ListenCounts | null): Promise<boolean> {
    return new Promise((resolve) => {
      handleRef.current = playFrench(text, {
        accent: prefs.accent,
        rate: prefs.rate,
        repeat: 1,
        onEach: () => countAs && onCount(countAs),
        onDone: (completed) => resolve(completed),
      });
    });
  }

  function listen() {
    if (!sentence) return;
    stopAll();
    setPlaying('listen');
    handleRef.current = playFrench(sentence.fr, {
      accent: prefs.accent,
      rate: prefs.rate,
      repeat: prefs.repeat,
      onEach: (i) => {
        setRep(i);
        onCount('sentence');
      },
      onDone: () => {
        setPlaying(null);
        setRep(0);
      },
    });
  }

  function speakWord(w: string) {
    stopAll();
    onCount('word');
    handleRef.current = playFrench(w, { accent: prefs.accent, rate: prefs.rate, repeat: 1 });
  }

  async function shadow() {
    if (!sentence) return;
    stopAll();
    setPlaying('shadow');
    const completed = await speakOnce(sentence.fr, 'sentence');
    setPlaying(null);
    if (completed && prefs.autoRecord && rec.supported) {
      await new Promise((r) => window.setTimeout(r, 250)); // let the speaker go quiet
      void rec.start();
    }
  }

  async function alternate() {
    if (!sentence || !rec.take) return;
    stopAll();
    const sig = { stopped: false, current: null as HTMLAudioElement | null };
    altRef.current = sig;
    setPlaying('alternate');
    const url = rec.take.url;
    for (let i = 1; prefs.repeat === 0 || i <= prefs.repeat; i++) {
      setRep(i);
      if (sig.stopped || !(await speakOnce(sentence.fr, 'sentence')) || sig.stopped) break;
      await new Promise((r) => window.setTimeout(r, 300));
      if (sig.stopped) break;
      await playRecordingOnce(url, sig);
      if (sig.stopped) break;
      await new Promise((r) => window.setTimeout(r, 500));
    }
    if (altRef.current === sig) {
      setPlaying(null);
      setRep(0);
    }
  }

  if (!sentence) return null;
  const chip = (on: boolean) =>
    `rounded-full px-2.5 py-1 text-xs ${on ? 'bg-indigo-600 text-white' : 'border border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`;
  const busy = playing !== null;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-indigo-200 p-4 dark:border-indigo-900">
      <p className="text-sm font-semibold">🎧 듣기 · 따라 말하기</p>

      {sentences.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {sentences.map((s) => (
            <button key={s.key} type="button" onClick={() => (stopAll(), setSelKey(s.key))} className={chip(s.key === sentence.key)}>
              {s.label}
            </button>
          ))}
        </div>
      )}

      <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
        {prefs.hideText ? (
          <p className="text-sm italic text-slate-400">🙈 문장 숨김 — 소리만 듣고 따라 해 보세요</p>
        ) : (
          <>
            <p className="text-base leading-relaxed">
              {tokenizeForTap(sentence.fr).map((t, i) =>
                t.speak ? (
                  <button key={i} type="button" onClick={() => speakWord(t.speak!)} className="rounded px-0.5 underline decoration-dotted underline-offset-4 hover:bg-indigo-100 dark:hover:bg-indigo-900">
                    {t.text}
                  </button>
                ) : (
                  <span key={i}>{t.text}</span>
                )
              )}
            </p>
            {sentence.ko && <p className="mt-1 text-xs text-slate-500">{sentence.ko}</p>}
            <p className="mt-1 text-[11px] text-slate-400">단어를 누르면 그 단어만 들을 수 있어요</p>
          </>
        )}
        <button type="button" onClick={() => update({ hideText: !prefs.hideText })} className="mt-2 text-xs text-slate-500 underline">
          {prefs.hideText ? '문장 보기' : '문장 숨기고 듣기'}
        </button>
      </div>

      <div className="flex flex-col gap-2 text-xs text-slate-500">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10">발음</span>
          {(['fr-FR', 'fr-CA'] as const).map((a) => (
            <button key={a} type="button" onClick={() => update({ accent: a })} className={chip(prefs.accent === a)}>
              {a === 'fr-FR' ? '🇫🇷 fr-FR' : '🇨🇦 fr-CA'}
            </button>
          ))}
        </div>
        {accentMissing && <p className="text-[11px] text-amber-600">이 기기에 {prefs.accent} 음성이 없어 다른 프랑스어 음성으로 재생돼요. (Android: 설정 → 텍스트 음성 변환 → Google 음성 데이터에서 추가할 수 있어요)</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10">속도</span>
          {TTS_RATES.map((r) => (
            <button key={r} type="button" onClick={() => update({ rate: r })} className={chip(prefs.rate === r)}>
              {r}배
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10">반복</span>
          {TTS_REPEATS.map((r) => (
            <button key={r} type="button" onClick={() => update({ repeat: r })} className={chip(prefs.repeat === r)}>
              {repeatLabel(r)}
            </button>
          ))}
        </div>
      </div>

      {playing ? (
        <button type="button" onClick={stopAll} className="rounded-full bg-slate-700 py-3 text-sm font-semibold text-white">
          ⏹ 멈춤 {playing !== 'shadow' && rep > 0 && `(${rep}${prefs.repeat ? `/${prefs.repeat}` : ''}회)`}
        </button>
      ) : (
        <button type="button" onClick={listen} className="rounded-full bg-indigo-600 py-3 text-sm font-semibold text-white">
          🔊 예시 문장 듣기 ({prefs.rate}배 · {repeatLabel(prefs.repeat)})
        </button>
      )}

      <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
        <p className="text-xs font-semibold text-slate-500">🗣️ 따라 말하기 (Shadowing) — 녹음은 이 기기에만 있고 전송되지 않아요</p>
        <label className="flex items-center gap-2 text-xs text-slate-500">
          <input type="checkbox" checked={prefs.autoRecord} onChange={(e) => update({ autoRecord: e.target.checked })} />
          원어민 음성이 끝나면 자동으로 녹음 시작
        </label>
        {rec.recording ? (
          <button type="button" onClick={rec.stop} className="rounded-full bg-red-500 py-3 text-sm font-semibold text-white">
            ⏹ 따라 말하기 녹음 종료 ({Math.floor(rec.elapsedMs / 1000)}초)
          </button>
        ) : (
          <div className="flex gap-2">
            <button type="button" onClick={() => void shadow()} disabled={busy} className="flex-1 rounded-full border border-indigo-300 py-3 text-sm font-semibold text-indigo-700 disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300">
              {prefs.autoRecord ? '▶ 듣고 바로 따라 말하기' : '▶ 한 번 듣기'}
            </button>
            {rec.supported && (
              <button type="button" onClick={() => (stopAll(), void rec.start())} disabled={busy} className="flex-1 rounded-full border border-slate-300 py-3 text-sm disabled:opacity-40 dark:border-slate-700">
                {rec.take ? '🎙️ 다시 따라 말하기' : '🎙️ 바로 녹음'}
              </button>
            )}
          </div>
        )}
        {rec.error && <p className="text-xs text-red-500">{rec.error}</p>}
        {rec.take && !rec.recording && (
          <>
            <RecordingPlayer src={rec.take.url} knownDurationMs={rec.take.durationMs} label="내 따라 말하기" />
            <button type="button" onClick={() => void alternate()} disabled={busy} className="rounded-full border border-slate-300 py-2.5 text-sm disabled:opacity-40 dark:border-slate-700">
              🔁 원어민 ↔ 내 녹음 번갈아 듣기 ({repeatLabel(prefs.repeat)})
            </button>
          </>
        )}
      </div>
      <p className="text-[11px] text-slate-400">기기에 설치된 음성(TTS)이라 실제 원어민 녹음과 조금 다를 수 있어요. 발음 점수는 매기지 않아요.</p>
    </div>
  );
}
