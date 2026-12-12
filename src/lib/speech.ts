import { claimSpeech } from '@/lib/speechBus';

/**
 * Browser TTS for French: a fr-CA voice when the device has one, otherwise
 * fr-FR, otherwise any French voice. This is the device's own synthetic
 * voice -- no claim about pronunciation accuracy is made anywhere in the UI.
 */
export function speakFrench(text: string): void {
  if (typeof window === 'undefined' || !window.speechSynthesis || !text.trim()) return;
  claimSpeech(null);
  const { voice, blocked } = frenchVoiceFor(window.speechSynthesis.getVoices(), 'fr-CA');
  window.speechSynthesis.cancel();
  if (blocked) return; // never read French with an English (or other) voice
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice?.lang ?? 'fr-CA';
  window.speechSynthesis.speak(utterance);
}

/** YouGlish: real French speakers saying the word in YouTube videos (opens in a new tab). */
export function youglishUrl(word: string): string {
  return `https://youglish.com/pronounce/${encodeURIComponent(word.trim())}/french`;
}

/**
 * Plays `text` repeatedly (model answer "전체 반복 재생") until the returned
 * stop() is called. Uses the same voice choice as speakFrench.
 */
export function speakFrenchLoop(text: string, onStateChange?: (playing: boolean) => void): { stop: () => void } {
  if (typeof window === 'undefined' || !window.speechSynthesis || !text.trim()) return { stop: () => {} };
  let stopped = false;
  const stopLoop = () => {
    stopped = true;
    window.speechSynthesis.cancel();
    onStateChange?.(false);
  };
  claimSpeech(stopLoop);
  const { voice, blocked } = frenchVoiceFor(window.speechSynthesis.getVoices(), 'fr-CA');
  const playOnce = () => {
    if (stopped || blocked) return;
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice ?? null;
    u.lang = voice?.lang ?? 'fr-CA';
    u.onend = () => {
      if (!stopped) window.setTimeout(playOnce, 700);
    };
    window.speechSynthesis.speak(u);
  };
  window.speechSynthesis.cancel();
  onStateChange?.(true);
  playOnce();
  return { stop: stopLoop };
}

// ---- 듣기 · 따라 말하기 (accent / speed / repeat) -------------------------------

export type FrenchAccent = 'fr-FR' | 'fr-CA';
export const TTS_RATES = [0.7, 0.85, 1] as const;
export type TtsRate = (typeof TTS_RATES)[number];
/** 0 = 무한 반복 */
export const TTS_REPEATS = [1, 3, 6, 0] as const;
export type TtsRepeat = (typeof TTS_REPEATS)[number];

interface VoiceLike {
  lang: string;
  name: string;
  localService?: boolean;
}

function normLang(l: string): string {
  return l.replace('_', '-').toLowerCase();
}

/**
 * Best installed voice for the accent. Among same-accent voices, prefer the
 * natural-sounding ones (Android/Chrome "Google", "Natural", "Neural",
 * "Online", "Premium", "Enhanced") over compact/eSpeak voices. When the
 * device has no voice of that accent, fall back to any French voice and say
 * so (matched=false) -- never pretend it is Canadian French.
 */
export function pickFrenchVoice<V extends VoiceLike>(voices: readonly V[], accent: FrenchAccent): { voice: V | null; matched: boolean } {
  const quality = (v: V) => (/(natural|neural|online|premium|enhanced|google|wavenet)/i.test(v.name) ? 2 : 0) + (/(compact|espeak)/i.test(v.name) ? -2 : 0);
  const best = (list: V[]) => [...list].sort((a, b) => quality(b) - quality(a))[0] ?? null;
  const exact = voices.filter((v) => normLang(v.lang) === accent.toLowerCase());
  if (exact.length) return { voice: best(exact), matched: true };
  const french = voices.filter((v) => normLang(v.lang).startsWith('fr'));
  const preferred = french.filter((v) => normLang(v.lang) === (accent === 'fr-CA' ? 'fr-fr' : 'fr-ca'));
  return { voice: best(preferred.length ? preferred : french), matched: false };
}

/**
 * The French voice to read with. `blocked` = the device lists voices but none
 * is French: then nothing is spoken, because the browser would read the
 * French text with its default (often English) voice. An explicitly chosen
 * voice is used only if it really is French. When the list is empty (voices
 * not loaded / not reported), the browser gets lang=fr-* and decides.
 */
export function frenchVoiceFor<V extends VoiceLike & { voiceURI?: string }>(voices: readonly V[], accent: FrenchAccent, voiceURI?: string | null): { voice: V | null; blocked: boolean } {
  if (voiceURI) {
    const chosen = voices.find((v) => v.voiceURI === voiceURI && normLang(v.lang).startsWith('fr'));
    if (chosen) return { voice: chosen, blocked: false };
  }
  const { voice } = pickFrenchVoice(voices, accent);
  return { voice, blocked: voices.length > 0 && !voice };
}

/** Voices load asynchronously on Chrome/Android: wait briefly for them. */
export function loadVoices(timeoutMs = 1200): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !window.speechSynthesis) return Promise.resolve([]);
  const now = window.speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', done);
      resolve(window.speechSynthesis.getVoices());
    };
    window.speechSynthesis.addEventListener?.('voiceschanged', done);
    window.setTimeout(done, timeoutMs);
  });
}

export interface PlaybackHandle {
  stop: () => void;
}

/**
 * Speaks `text` `repeat` times (0 = until stop()), with a short gap between
 * repetitions. onEach(i) fires as repetition i (1-based) starts -- used for
 * the 듣기 횟수 record. onDone fires once at the natural end OR on stop.
 */
export function playFrench(
  text: string,
  opts: { accent: FrenchAccent; rate: number; repeat: number; gapMs?: number; onEach?: (i: number) => void; onDone?: (completed: boolean) => void }
): PlaybackHandle {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!synth || !text.trim()) {
    opts.onDone?.(false);
    return { stop: () => {} };
  }
  let stopped = false;
  let finished = false;
  let count = 0;
  let timer: number | null = null;
  const finish = (completed: boolean) => {
    if (finished) return;
    finished = true;
    opts.onDone?.(completed);
  };
  const handle: PlaybackHandle = {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      synth.cancel();
      finish(false);
    },
  };
  claimSpeech(handle.stop);
  void loadVoices().then((voices) => {
    if (stopped) return;
    const { voice, blocked } = frenchVoiceFor(voices, opts.accent);
    if (blocked) {
      synth.cancel();
      finish(false);
      return;
    }
    const playOnce = () => {
      if (stopped) return;
      count += 1;
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice ?? null;
      u.lang = voice?.lang ?? opts.accent;
      u.rate = opts.rate;
      u.onend = () => {
        if (stopped) return;
        if (opts.repeat === 0 || count < opts.repeat) timer = window.setTimeout(playOnce, opts.gapMs ?? 800);
        else finish(true);
      };
      u.onerror = (e) => {
        if (stopped || (e as SpeechSynthesisErrorEvent).error === 'interrupted' || (e as SpeechSynthesisErrorEvent).error === 'canceled') return;
        finish(false);
      };
      opts.onEach?.(count);
      synth.speak(u);
    };
    synth.cancel();
    // Android Chrome drops an utterance queued in the same tick as cancel()
    timer = window.setTimeout(playOnce, 60);
  });
  return handle;
}

export interface FrenchVoiceStatus {
  /** ok: a voice of the wanted accent; other_accent: only another French accent;
   *  none: voices listed but no French one (nothing is played); unknown: the browser lists no voices */
  state: 'ok' | 'other_accent' | 'none' | 'unknown';
  voice: { name: string; lang: string; local: boolean } | null;
  frenchVoices: { name: string; lang: string; local: boolean }[];
  hasCA: boolean;
  hasFR: boolean;
}

/** What the app will actually read French with on this device, for the settings screen. */
export function frenchVoiceStatus(voices: readonly (VoiceLike & { voiceURI?: string })[], accent: FrenchAccent): FrenchVoiceStatus {
  const french = voices.filter((v) => normLang(v.lang).startsWith('fr'));
  const info = (v: VoiceLike) => ({ name: v.name, lang: v.lang, local: v.localService ?? true });
  const { voice, matched } = pickFrenchVoice(voices, accent);
  const hasCA = french.some((v) => normLang(v.lang) === 'fr-ca');
  const hasFR = french.some((v) => normLang(v.lang) === 'fr-fr');
  const state = voices.length === 0 ? 'unknown' : !voice ? 'none' : matched ? 'ok' : 'other_accent';
  return { state, voice: voice ? info(voice) : null, frenchVoices: french.map(info), hasCA, hasFR };
}
