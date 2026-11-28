import { describe, expect, it } from 'vitest';
import { EMPTY_GATE, gateButton, gateCanTranscribe, gateFinished, gateRecorded, gateRequest } from './transcribeGate';
import { DEFAULT_LISTEN_PREFS, parseListenPrefs, repeatLabel, tokenizeForTap } from './listenPrefs';
import { pickFrenchVoice } from '@/lib/speech';
import { effectiveDurationSec, formatClock } from '@/lib/audioClock';

describe('transcribeGate: recording never transcribes, one call per file', () => {
  it('recording and re-recording only produce a ready button, never a call', () => {
    let g = gateRecorded(EMPTY_GATE, 1);
    expect(gateButton(g)).toBe('ready');
    g = gateRecorded(g, 2); // 재녹음
    expect(g).toEqual({ take: 2, transcribedTake: null, inFlightTake: null, transcriptRaw: null });
    expect(gateButton(EMPTY_GATE)).toBe('hidden');
    expect(gateCanTranscribe(EMPTY_GATE)).toBe(false);
  });

  it('blocks a double tap while in flight and a second call after success', () => {
    const r1 = gateRequest(gateRecorded(EMPTY_GATE, 1));
    expect(r1.allowed).toBe(true);
    expect(gateButton(r1.gate)).toBe('busy');
    expect(gateRequest(r1.gate).allowed).toBe(false); // double tap
    const done = gateFinished(r1.gate, 1, { ok: true, text: 'Je fais du sport.' });
    expect(done.transcriptRaw).toBe('Je fais du sport.');
    expect(gateButton(done)).toBe('done');
    expect(gateRequest(done).allowed).toBe(false); // same file again
  });

  it('failure keeps the file and allows a retry', () => {
    const r = gateRequest(gateRecorded(EMPTY_GATE, 3));
    const failed = gateFinished(r.gate, 3, { ok: false });
    expect(failed.take).toBe(3);
    expect(gateButton(failed)).toBe('ready');
    expect(gateRequest(failed).allowed).toBe(true);
  });

  it('re-record clears the old transcript; a late result for the old take is ignored', () => {
    const r = gateRequest(gateRecorded(EMPTY_GATE, 1));
    const rerecorded = gateRecorded(r.gate, 2);
    const late = gateFinished(rerecorded, 1, { ok: true, text: 'old' });
    expect(late.transcriptRaw).toBeNull();
    expect(late.take).toBe(2);
    expect(gateButton(late)).toBe('ready'); // no auto call for take 2
  });
});

describe('listen prefs / tap tokens', () => {
  it('parses with safe defaults', () => {
    expect(parseListenPrefs(null)).toEqual(DEFAULT_LISTEN_PREFS);
    expect(parseListenPrefs('not json')).toEqual(DEFAULT_LISTEN_PREFS);
    expect(parseListenPrefs(JSON.stringify({ accent: 'fr-FR', rate: 0.7, repeat: 0, hideText: true, autoRecord: false }))).toEqual({
      accent: 'fr-FR',
      rate: 0.7,
      repeat: 0,
      hideText: true,
      autoRecord: false,
    });
    expect(parseListenPrefs(JSON.stringify({ rate: 2, repeat: 4, accent: 'en' }))).toEqual(DEFAULT_LISTEN_PREFS);
    expect(repeatLabel(0)).toBe('무한');
    expect(repeatLabel(6)).toBe('6회');
  });

  it('keeps elisions and hyphenated words as one tappable word', () => {
    const t = tokenizeForTap("J'aime l'école, est-ce que tu viens ?");
    expect(t.filter((x) => x.speak).map((x) => x.speak)).toEqual(["J'aime", "l'école", 'est-ce', 'que', 'tu', 'viens']);
    expect(t.map((x) => x.text).join('')).toBe("J'aime l'école, est-ce que tu viens ?");
  });
});

describe('pickFrenchVoice', () => {
  const voices = [
    { lang: 'fr-FR', name: 'French (France) compact' },
    { lang: 'fr-FR', name: 'Google français' },
    { lang: 'fr_CA', name: 'French Canada' },
    { lang: 'en-US', name: 'Google US English' },
  ];
  it('matches the accent (also fr_CA) and prefers natural voices', () => {
    expect(pickFrenchVoice(voices, 'fr-CA')).toEqual({ voice: voices[2], matched: true });
    expect(pickFrenchVoice(voices, 'fr-FR').voice?.name).toBe('Google français');
  });
  it('falls back to other French and reports matched=false', () => {
    const r = pickFrenchVoice(voices.slice(0, 2), 'fr-CA');
    expect(r.matched).toBe(false);
    expect(r.voice?.name).toBe('Google français');
    expect(pickFrenchVoice([voices[3]], 'fr-FR')).toEqual({ voice: null, matched: false });
  });
});

describe('recording duration (0:00 fix)', () => {
  it('uses the measured length when the webm header has none', () => {
    expect(effectiveDurationSec(Infinity, 4200)).toBe(4.2);
    expect(effectiveDurationSec(NaN, 4200)).toBe(4.2);
    expect(effectiveDurationSec(3.5, 4200)).toBe(3.5);
    expect(effectiveDurationSec(Infinity, null)).toBeNull();
    expect(formatClock(4.2)).toBe('0:04');
    expect(formatClock(75)).toBe('1:15');
    expect(formatClock(null)).toBe('-:--');
  });
});
