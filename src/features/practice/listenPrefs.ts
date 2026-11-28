import { TTS_RATES, TTS_REPEATS, type FrenchAccent, type TtsRate, type TtsRepeat } from '@/lib/speech';

/** Per-device listening preferences (a convenience only -- safe to lose). */
export interface ListenPrefs {
  accent: FrenchAccent;
  rate: TtsRate;
  repeat: TtsRepeat;
  hideText: boolean;
  /** 따라 말하기: start recording automatically when the native voice finishes */
  autoRecord: boolean;
}

export const DEFAULT_LISTEN_PREFS: ListenPrefs = { accent: 'fr-CA', rate: 0.85, repeat: 1, hideText: false, autoRecord: true };
const KEY = 'listen-prefs:v1';

export function parseListenPrefs(raw: string | null | undefined): ListenPrefs {
  let o: Record<string, unknown> = {};
  try {
    o = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    o = {};
  }
  const d = DEFAULT_LISTEN_PREFS;
  return {
    accent: o.accent === 'fr-FR' || o.accent === 'fr-CA' ? o.accent : d.accent,
    rate: (TTS_RATES as readonly number[]).includes(o.rate as number) ? (o.rate as TtsRate) : d.rate,
    repeat: (TTS_REPEATS as readonly number[]).includes(o.repeat as number) ? (o.repeat as TtsRepeat) : d.repeat,
    hideText: typeof o.hideText === 'boolean' ? o.hideText : d.hideText,
    autoRecord: typeof o.autoRecord === 'boolean' ? o.autoRecord : d.autoRecord,
  };
}

export function loadListenPrefs(): ListenPrefs {
  try {
    return parseListenPrefs(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_LISTEN_PREFS;
  }
}

export function saveListenPrefs(p: ListenPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* per-device convenience only */
  }
}

export interface TapToken {
  text: string;
  /** what to speak when tapped; null for punctuation / spaces */
  speak: string | null;
}

/** Splits a sentence into tappable words (elisions like "l'école" stay one word). */
export function tokenizeForTap(sentence: string): TapToken[] {
  const out: TapToken[] = [];
  const re = /([A-Za-zÀ-ÖØ-öø-ÿœŒæÆç]+(?:[’'-][A-Za-zÀ-ÖØ-öø-ÿœŒæÆç]+)*[’']?)|([^A-Za-zÀ-ÖØ-öø-ÿœŒæÆç]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence)) !== null) {
    if (m[1]) out.push({ text: m[1], speak: m[1].replace(/[’']$/, '') });
    else out.push({ text: m[2], speak: null });
  }
  return out;
}

export function repeatLabel(r: TtsRepeat): string {
  return r === 0 ? '무한' : `${r}회`;
}
