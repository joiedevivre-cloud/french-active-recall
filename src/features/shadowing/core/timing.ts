// Real timestamps only. Sentence and chunk boundaries come from speech-to-text
// WORD timestamps (or subtitles / the learner). When a piece of text cannot be
// matched to recognised words, its time stays null for the learner to set --
// it is never spread across the sentence by character count.

export interface Word {
  w: string;
  s: number;
  e: number;
}

export interface SttSegment {
  s: number;
  e: number;
  text: string;
  uncertain: boolean;
  reason?: string | null;
}

export interface TimedText {
  text: string;
  start: number | null;
  end: number | null;
  /** STT words inside (absolute times) */
  words: Word[];
  /** share of the text's words matched to recognised words (1 = all) */
  matchRatio: number;
}

/** Comparable form of a token: lower case, no accents, no punctuation, apostrophes unified. */
export function normToken(t: string): string {
  return t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’`´]/g, "'")
    .replace(/[^a-z0-9']/g, '')
    .replace(/^'+|'+$/g, '');
}

/** Words of a text as the learner sees them; "l'eau" stays one token like STT words. */
export function tokenize(text: string): string[] {
  return text
    .replace(/[’`´]/g, "'")
    .split(/[\s ]+|(?<=[^\s'-])(?=[«»"“”()[\]])|(?<=[«»"“”()[\]])/)
    .map((t) => t.trim())
    .filter((t) => normToken(t) !== '');
}

/**
 * Monotonic token alignment with a look-ahead window (both sides are the same
 * speech, so they mostly match in order). Returns, for every token of `a`, the
 * index of the matched token of `b`, or -1. Hyphen / apostrophe splits are
 * tolerated by also comparing a token with two joined tokens of `b`.
 */
export function alignTokens(a: string[], b: string[], window = 40): number[] {
  const flat = (t: string) => normToken(t).replace(/'/g, '');
  const na = a.map(flat);
  const nb = b.map(flat);
  const out = new Array<number>(na.length).fill(-1);
  const same = (i: number, k: number) => k < nb.length && i < na.length && !!na[i] && (nb[k] === na[i] || (k + 1 < nb.length && nb[k] + nb[k + 1] === na[i]));
  let j = 0;
  for (let i = 0; i < na.length; i++) {
    if (!na[i]) continue;
    for (let k = j; k < Math.min(nb.length, j + window); k++) {
      if (!same(i, k)) continue;
      // a jump over recognised words must be confirmed by the next token (short words like "de" repeat often)
      const jump = k - j;
      if (jump > 1 && i + 1 < na.length && !same(i + 1, k + 1) && !same(i + 1, k + 2)) continue;
      out[i] = k;
      j = k + 1;
      break;
    }
  }
  return out;
}

function timedFromMatches(text: string, tokens: string[], matches: number[], words: Word[]): TimedText {
  const hit = matches.filter((m) => m >= 0);
  const matchRatio = tokens.length ? hit.length / tokens.length : 0;
  if (!hit.length) return { text, start: null, end: null, words: [], matchRatio };
  const first = Math.min(...hit);
  const last = Math.max(...hit);
  // the first / last token of the text must be matched; otherwise the boundary is unknown
  const firstOk = matches[0] >= 0 || (matches.findIndex((m) => m >= 0) <= 1 && tokens.length > 4);
  const lastOk = matches[matches.length - 1] >= 0 || (matches.length - 1 - lastIndexOf(matches) <= 1 && tokens.length > 4);
  return {
    text,
    start: firstOk ? words[first].s : null,
    end: lastOk ? words[last].e : null,
    words: words.slice(first, last + 1),
    matchRatio,
  };
}

function lastIndexOf(matches: number[]): number {
  for (let i = matches.length - 1; i >= 0; i--) if (matches[i] >= 0) return i;
  return -1;
}

/**
 * Times for a list of texts (sentences of a pasted script, or chunks of one
 * sentence) from recognised words, aligned in order across the whole list.
 */
export function timeTexts(texts: string[], words: Word[]): TimedText[] {
  const tokensPer = texts.map(tokenize);
  const all = tokensPer.flat();
  const matches = alignTokens(
    all,
    words.map((w) => w.w)
  );
  const out: TimedText[] = [];
  let k = 0;
  texts.forEach((text, i) => {
    const n = tokensPer[i].length;
    out.push(timedFromMatches(text, tokensPer[i], matches.slice(k, k + n), words));
    k += n;
  });
  return out;
}

/**
 * Sentences from a speech-to-text result: the punctuated segment text gives
 * the sentence ends, the words give the times.
 */
export function sentencesFromStt(segments: SttSegment[], words: Word[], splitSentences: (t: string) => string[]): (TimedText & { uncertain: boolean; reason: string | null })[] {
  const texts = splitSentences(segments.map((s) => s.text.trim()).join(' '));
  if (!words.length) {
    // segment-only models (no word timestamps): one sentence per segment, segment times
    return segments.map((s) => ({ text: s.text.trim(), start: s.s, end: s.e, words: [], matchRatio: 1, uncertain: s.uncertain, reason: s.reason ?? null }));
  }
  return timeTexts(texts, words).map((t) => {
    const overl = segments.filter((s) => t.start !== null && t.end !== null && s.s < t.end && s.e > t.start && s.uncertain);
    const lowMatch = t.matchRatio < 0.8;
    return {
      ...t,
      uncertain: overl.length > 0 || lowMatch || t.start === null || t.end === null,
      reason: overl[0]?.reason ?? (lowMatch ? '인식된 단어와 문장이 잘 맞지 않습니다' : t.start === null || t.end === null ? '문장 경계 시간을 찾지 못했습니다' : null),
    };
  });
}

/**
 * Small padding so a clip does not start / end inside a sound: word timestamps
 * tend to be tight. Never past the middle of the gap to the neighbour, never
 * outside the media.
 */
export function padBoundaries<T extends { start: number | null; end: number | null }>(items: T[], durationSec: number | null, pre = 0.1, post = 0.15): T[] {
  return items.map((it, i) => {
    if (it.start === null || it.end === null) return it;
    const prevEnd = items[i - 1]?.end ?? null;
    const nextStart = items[i + 1]?.start ?? null;
    const minStart = prevEnd !== null && prevEnd <= it.start ? (prevEnd + it.start) / 2 : 0;
    const maxEnd = nextStart !== null && nextStart >= it.end ? (it.end + nextStart) / 2 : durationSec ?? it.end + post;
    return { ...it, start: round3(Math.max(minStart, it.start - pre, 0)), end: round3(Math.min(maxEnd, it.end + post)) };
  });
}

export const round3 = (x: number) => Math.round(x * 1000) / 1000;
export const round1 = (x: number) => Math.round(x * 10) / 10;

/** Move a boundary by 0.1 s steps, kept inside [0, duration] and before / after the other boundary. */
export function nudge(start: number, end: number, which: 'start' | 'end', delta: number, durationSec: number | null): { start: number; end: number } {
  const max = durationSec ?? Number.POSITIVE_INFINITY;
  if (which === 'start') return { start: round3(Math.min(Math.max(0, start + delta), end - 0.1)), end };
  return { start, end: round3(Math.max(Math.min(max, end + delta), start + 0.1)) };
}

export interface Span {
  id: string;
  start: number | null;
  end: number | null;
}

/** The segment playing at time t (the last one that started), or null. */
export function spanAt<T extends Span>(spans: T[], t: number): T | null {
  let best: T | null = null;
  for (const s of spans) {
    if (s.start === null || s.end === null) continue;
    if (t >= s.start - 0.02 && t < s.end) {
      if (!best || s.start >= (best.start ?? 0)) best = s;
    }
  }
  return best;
}

/** Previous / next timed span relative to time t. */
export function neighbourSpan<T extends Span>(spans: T[], t: number, dir: -1 | 1): T | null {
  const timed = spans.filter((s) => s.start !== null && s.end !== null).sort((a, b) => a.start! - b.start!);
  if (dir === 1) return timed.find((s) => s.start! > t + 0.05) ?? null;
  const cur = spanAt(timed, t);
  const before = timed.filter((s) => s.start! < (cur ? cur.start! - 0.05 : t - 0.05));
  // pressing "previous" more than 1.5 s into a sentence restarts it, like most players
  if (cur && t - cur.start! > 1.5) return cur;
  return before[before.length - 1] ?? cur ?? null;
}

export interface ExpandStep {
  start: number;
  end: number;
  text: string;
}

/**
 * Mode 5 (문장 확장 듣기): from the sentence start to the end of each chunk
 * (or every few words), each step a real clip of the original. Null when the
 * sentence has neither timed chunks nor word timestamps.
 */
export function expandingSteps(sentence: { start: number | null; end: number | null; text: string; words: Word[] | null }, chunks: { start: number | null; end: number | null; text: string }[]): ExpandStep[] | null {
  if (sentence.start === null || sentence.end === null) return null;
  const timedChunks = chunks.filter((c) => c.start !== null && c.end !== null);
  if (timedChunks.length >= 2 && timedChunks.length === chunks.length) {
    let text = '';
    return timedChunks.map((c, i) => {
      text = text ? `${text} ${c.text}` : c.text;
      return { start: sentence.start!, end: i === timedChunks.length - 1 ? sentence.end! : c.end!, text };
    });
  }
  const words = sentence.words ?? [];
  if (words.length < 3) return null;
  const steps = Math.min(6, Math.max(2, Math.ceil(words.length / 3)));
  const size = Math.ceil(words.length / steps);
  const out: ExpandStep[] = [];
  for (let n = size; n < words.length; n += size) {
    const last = words[n - 1];
    const next = words[n];
    out.push({ start: sentence.start, end: round3(next ? Math.min(next.s, last.e + 0.15) : last.e), text: words.slice(0, n).map((w) => w.w).join(' ') });
  }
  out.push({ start: sentence.start, end: sentence.end, text: sentence.text });
  return out;
}
