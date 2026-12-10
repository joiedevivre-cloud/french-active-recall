// Sequenced TTS playback (spec §5, §10.3): play selected lines in order,
// a number of rounds or forever, with a gap between lines; stop() halts at
// once and nothing queued plays afterwards. The speaking itself is injected
// so the scheduling is testable without a browser.

import { loadVoices } from '@/lib/speech';

export interface PlaylistItem {
  key: string;
  text: string;
  /** SpeechSynthesisVoice.voiceURI to use; null = best available French voice */
  voiceURI?: string | null;
}

export type SpeakFn = (item: PlaylistItem, rate: number, signal: { stopped: boolean }) => Promise<void>;
export type WaitFn = (ms: number, signal: { stopped: boolean }) => Promise<void>;

export const PLAY_RATES = [0.5, 0.75, 0.9, 1, 1.1, 1.25] as const;
export const GAP_CHOICES_MS = [300, 800, 1500, 3000, 5000] as const;
/** 0 = unlimited */
export const ROUND_CHOICES = [1, 2, 3, 5, 10, 0] as const;

export interface PlaylistOptions {
  items: PlaylistItem[];
  rate: number;
  gapMs: number;
  rounds: number; // 0 = until stop()
  speak: SpeakFn;
  wait: WaitFn;
  onItem?: (index: number, round: number) => void;
  onDone?: (completed: boolean) => void;
}

export interface PlaylistHandle {
  stop: () => void;
  readonly done: Promise<boolean>;
}

export function runPlaylist(opts: PlaylistOptions): PlaylistHandle {
  const signal = { stopped: false };
  let resolveDone!: (v: boolean) => void;
  const done = new Promise<boolean>((r) => (resolveDone = r));
  let finished = false;
  const finish = (completed: boolean) => {
    if (finished) return;
    finished = true;
    opts.onDone?.(completed);
    resolveDone(completed);
  };
  void (async () => {
    if (!opts.items.length) return finish(true);
    // Android Chrome drops an utterance queued in the same tick as cancel()
    await opts.wait(60, signal);
    for (let round = 1; opts.rounds === 0 || round <= opts.rounds; round++) {
      for (let i = 0; i < opts.items.length; i++) {
        if (signal.stopped) return finish(false);
        opts.onItem?.(i, round);
        try {
          await opts.speak(opts.items[i], opts.rate, signal);
        } catch {
          /* a failing line must not end the loop */
        }
        if (signal.stopped) return finish(false);
        const last = i === opts.items.length - 1 && opts.rounds !== 0 && round === opts.rounds;
        if (!last) await opts.wait(opts.gapMs, signal);
      }
      // unlimited playback of a single empty-ish list must still yield
      if (opts.rounds === 0) await opts.wait(0, signal);
    }
    finish(true);
  })();
  return {
    stop: () => {
      signal.stopped = true;
      cancelSpeech();
      finish(false);
    },
    done,
  };
}

function cancelSpeech() {
  if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
}

// ---- browser implementations -----------------------------------------------

export interface FrenchVoiceInfo {
  voiceURI: string;
  name: string;
  lang: string;
  local: boolean;
  region: 'fr-CA' | 'fr-FR' | 'fr-other';
}

/** Only voices the device REALLY has; fr-CA first, then fr-FR, then other French. */
export async function listFrenchVoices(): Promise<FrenchVoiceInfo[]> {
  const voices = await loadVoices(1500);
  return sortFrenchVoices(voices.map((v) => ({ voiceURI: v.voiceURI, name: v.name, lang: v.lang, localService: v.localService })));
}

export function sortFrenchVoices(voices: { voiceURI: string; name: string; lang: string; localService?: boolean }[]): FrenchVoiceInfo[] {
  const norm = (l: string) => l.replace('_', '-').toLowerCase();
  const fr = voices.filter((v) => norm(v.lang).startsWith('fr'));
  const region = (l: string): FrenchVoiceInfo['region'] => (norm(l) === 'fr-ca' ? 'fr-CA' : norm(l) === 'fr-fr' ? 'fr-FR' : 'fr-other');
  const rank = { 'fr-CA': 0, 'fr-FR': 1, 'fr-other': 2 } as const;
  return fr
    .map((v) => ({ voiceURI: v.voiceURI, name: v.name, lang: v.lang, local: v.localService ?? true, region: region(v.lang) }))
    .sort((a, b) => rank[a.region] - rank[b.region] || a.name.localeCompare(b.name));
}

/** Default per-role voices: different voices for different speakers when the device has several. */
export function assignRoleVoices(roleKeys: string[], voices: FrenchVoiceInfo[], preferred: 'fr-CA' | 'fr-FR'): Record<string, string | null> {
  const ordered = [...voices.filter((v) => v.region === preferred), ...voices.filter((v) => v.region !== preferred)];
  const out: Record<string, string | null> = {};
  roleKeys.forEach((k, i) => {
    out[k] = ordered.length ? ordered[i % ordered.length].voiceURI : null;
  });
  return out;
}

export function browserSpeak(fallbackLang: 'fr-CA' | 'fr-FR'): SpeakFn {
  return (item, rate, signal) =>
    new Promise<void>((resolve) => {
      const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
      if (!synth || signal.stopped || !item.text.trim()) return resolve();
      const all = synth.getVoices();
      const voice =
        (item.voiceURI ? all.find((v) => v.voiceURI === item.voiceURI) : undefined) ??
        all.find((v) => v.lang.replace('_', '-') === fallbackLang) ??
        all.find((v) => v.lang.toLowerCase().startsWith('fr')) ??
        null;
      const u = new SpeechSynthesisUtterance(item.text);
      u.voice = voice;
      u.lang = voice?.lang ?? fallbackLang;
      u.rate = rate;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      u.onend = done;
      u.onerror = done;
      // Chrome sometimes never fires onend for long utterances: hard timeout
      const guard = window.setTimeout(done, Math.max(4000, (item.text.length * 140) / Math.max(0.4, rate)));
      u.addEventListener('end', () => window.clearTimeout(guard));
      synth.speak(u);
    });
}

export const browserWait: WaitFn = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal.stopped) return resolve();
    const t = window.setTimeout(resolve, ms);
    const poll = window.setInterval(() => {
      if (signal.stopped) {
        window.clearTimeout(t);
        window.clearInterval(poll);
        resolve();
      }
    }, 100);
    window.setTimeout(() => window.clearInterval(poll), ms + 50);
  });
