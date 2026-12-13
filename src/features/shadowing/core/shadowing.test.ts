import { describe, expect, it } from 'vitest';
import { checkCueTimes, detectFormat, formatTime, parseClock, parseScript, splitSentencesFr } from './scriptParse';
import { alignTokens, expandingSteps, neighbourSpan, nudge, padBoundaries, sentencesFromStt, spanAt, timeTexts, tokenize, type Word } from './timing';
import { gapMs, planSteps, type Clip, type Step } from './playPlan';
import { compareDictation } from './dictation';
import { encodeWav16, peaks, quietestPoint, splitPoints } from './audioPrep';
import { describeMediaError, extOf, guessKind, isAcceptedFile, mimeOf } from './media';
import { buildSttPrompt, cleanAnalysis, parseDiarizedJson, parseVerboseJson, segmentDoubt, sttCostUsd, validChunks, type ShadowingAnalysis } from '../../../../supabase/functions/_shared/shadowing';

// The sentence from the request, with word times as Whisper returns them (no punctuation on words).
const SENT = 'On est donc pas mal mieux de se fier sur le verre de lait qui accompagne deux ou trois de ces biscuits pour nous fournir du calcium.';
const W = (list: [string, number, number][]): Word[] => list.map(([w, s, e]) => ({ w, s, e }));
const WORDS = W([
  ['On', 10.0, 10.12], ['est', 10.12, 10.25], ['donc', 10.25, 10.5], ['pas', 10.5, 10.68], ['mal', 10.68, 10.9], ['mieux', 10.9, 11.3],
  ['de', 11.4, 11.5], ['se', 11.5, 11.6], ['fier', 11.6, 11.9], ['sur', 11.9, 12.05], ['le', 12.05, 12.15], ['verre', 12.15, 12.4], ['de', 12.4, 12.5], ['lait', 12.5, 12.9],
  ['qui', 13.0, 13.1], ['accompagne', 13.1, 13.6], ['deux', 13.6, 13.8], ['ou', 13.8, 13.9], ['trois', 13.9, 14.2], ['de', 14.2, 14.3], ['ces', 14.3, 14.45], ['biscuits', 14.45, 15.0],
  ['pour', 15.1, 15.3], ['nous', 15.3, 15.45], ['fournir', 15.45, 15.8], ['du', 15.8, 15.9], ['calcium', 15.9, 16.6],
]);

describe('script parsing (times only from the text itself)', () => {
  it('clocks', () => {
    expect(parseClock('02:02')).toBe(122);
    expect(parseClock('00:00:01,500')).toBe(1.5);
    expect(parseClock('1:02:03.25')).toBe(3723.25);
    expect(parseClock('2:75')).toBeNull();
    expect(parseClock('hello')).toBeNull();
    expect(formatTime(122.36)).toBe('02:02.3');
    expect(formatTime(3723.25)).toBe('1:02:03.2');
    expect(formatTime(null)).toBe('--:--');
  });

  it('the example from the request: "02:02 ~ 02:29" with FR: and KO: lines', () => {
    const p = parseScript("02:02 ~ 02:29\n\nFR: Finalement, c'est important aussi de prendre un peu de recul devant la mention source de...\n\nKO: 마지막으로 한발 물러서서 살펴볼 필요가 있습니다...");
    expect(p.format).toBe('timestamped');
    expect(p.cues).toEqual([{ start: 122, end: 149, fr: "Finalement, c'est important aussi de prendre un peu de recul devant la mention source de...", ko: '마지막으로 한발 물러서서 살펴볼 필요가 있습니다...' }]);
  });

  it('start-only timestamps end at the next start; the last one stays open (never guessed)', () => {
    const p = parseScript('[00:05] Bonjour tout le monde.\n안녕하세요 여러분.\n[00:09] On commence.\n시작합니다.');
    expect(p.cues.map((c) => [c.start, c.end, c.fr, c.ko])).toEqual([
      [5, 9, 'Bonjour tout le monde.', '안녕하세요 여러분.'],
      [9, null, 'On commence.', '시작합니다.'],
    ]);
    expect(p.warnings.join()).toMatch(/끝 위치/);
  });

  it('SRT with French + Korean lines and markup', () => {
    const srt = '1\n00:00:01,000 --> 00:00:04,200\n<i>On est donc pas mal mieux</i>\n그러니 훨씬 나아요\n\n2\n00:00:04,300 --> 00:00:06,000\nde se fier sur le verre de lait.\n';
    const p = parseScript(srt, 'clip.srt');
    expect(p.format).toBe('srt');
    expect(p.cues).toEqual([
      { start: 1, end: 4.2, fr: 'On est donc pas mal mieux', ko: '그러니 훨씬 나아요' },
      { start: 4.3, end: 6, fr: 'de se fier sur le verre de lait.', ko: null },
    ]);
  });

  it('VTT: header, NOTE, cue ids, settings and karaoke tags', () => {
    const vtt = 'WEBVTT\n\nNOTE made by hand\n\nc1\n00:01.000 --> 00:03.500 align:start\n<v Marie>Pis là, <00:02.000>on y va.</v>\n\n00:03.600 --> 00:05.000\nFR: Ben oui.\nKO: 그럼요.';
    const p = parseScript(vtt);
    expect(p.format).toBe('vtt');
    expect(p.cues).toEqual([
      { start: 1, end: 3.5, fr: 'Pis là, on y va.', ko: null },
      { start: 3.6, end: 5, fr: 'Ben oui.', ko: '그럼요.' },
    ]);
  });

  it('plain text: sentences without times; bilingual lines pair FR with the KO below', () => {
    const plain = parseScript('On est donc pas mal mieux. M. Tremblay est arrivé! Pis après?');
    expect(plain.format).toBe('plain');
    expect(plain.cues.map((c) => [c.fr, c.start, c.end])).toEqual([
      ['On est donc pas mal mieux.', null, null],
      ['M. Tremblay est arrivé!', null, null],
      ['Pis après?', null, null],
    ]);
    const bi = parseScript('Je suis tanné.\n나 지쳤어.\nOn y va?\n갈까?');
    expect(bi.format).toBe('bilingual');
    expect(bi.cues).toEqual([
      { start: null, end: null, fr: 'Je suis tanné.', ko: '나 지쳤어.' },
      { start: null, end: null, fr: 'On y va?', ko: '갈까?' },
    ]);
    expect(detectFormat('1\n00:00:01,000 --> 00:00:02,000\nx')).toBe('srt');
  });

  it('times beyond the media or out of order are reported, not moved', () => {
    const warn = checkCueTimes([{ start: 5, end: 6, fr: 'a', ko: null }, { start: 2, end: 3, fr: 'b', ko: null }, { start: 99, end: 100, fr: 'c', ko: null }], 60);
    expect(warn.length).toBe(2);
  });

  it('sentence split keeps abbreviations', () => {
    expect(splitSentencesFr('Mme. Roy parle. Elle dit: « Allô! » Puis elle part…')).toEqual(['Mme. Roy parle.', 'Elle dit: « Allô! »', 'Puis elle part…']);
  });
});

describe('timing from real word timestamps', () => {
  it('chunks of the request get their own start/end from the words', () => {
    const chunks = ['On est donc pas mal mieux', 'de se fier sur le verre de lait', 'qui accompagne deux ou trois de ces biscuits', 'pour nous fournir du calcium.'];
    const t = timeTexts(chunks, WORDS);
    expect(t.map((c) => [c.start, c.end, c.matchRatio])).toEqual([
      [10.0, 11.3, 1],
      [11.4, 12.9, 1],
      [13.0, 15.0, 1],
      [15.1, 16.6, 1],
    ]);
  });

  it('a text that is not in the audio gets no time (no proportional guess)', () => {
    const t = timeTexts(['Il vaut donc beaucoup mieux se fier au verre de lait.'], WORDS);
    // standardised wording: the boundary words do not match the speech
    expect(t[0].start).toBeNull();
    const none = timeTexts(['Bonjour à tous'], WORDS);
    expect([none[0].start, none[0].end, none[0].matchRatio]).toEqual([null, null, 0]);
  });

  it('alignment does not jump to a far "de" when the next word disagrees', () => {
    const m = alignTokens(['de', 'calcium'], ['de', 'se', 'fier', 'de', 'calcium']);
    expect(m).toEqual([0, 4]);
    const m2 = alignTokens(['xx', 'de', 'calcium'], ['se', 'fier', 'de', 'calcium']);
    expect(m2).toEqual([-1, 2, 3]);
  });

  it('tokenize keeps elisions in one token like Whisper', () => {
    expect(tokenize("C'est l'eau, « pis » là.")).toEqual(["C'est", "l'eau,", '«', 'pis', '»', 'là.'].filter((t) => /[a-zà-ÿ]/i.test(t)));
  });

  it('sentences from STT segments: punctuation from segments, times from words, doubt flagged', () => {
    const segs = [
      { s: 10, e: 12.9, text: 'On est donc pas mal mieux de se fier sur le verre de lait', uncertain: false },
      { s: 13, e: 16.6, text: 'qui accompagne deux ou trois de ces biscuits pour nous fournir du calcium. Pis après?', uncertain: true, reason: '인식 확신도가 낮습니다' },
    ];
    const words = [...WORDS, ...W([['Pis', 17, 17.2], ['après', 17.2, 17.7]])];
    const s = sentencesFromStt(segs, words, splitSentencesFr);
    expect(s.map((x) => [x.text, x.start, x.end, x.uncertain])).toEqual([
      [SENT, 10, 16.6, true],
      ['Pis après?', 17, 17.7, false],
    ]);
    expect(s[0].reason).toBe('인식 확신도가 낮습니다');
    // segment-only models: one sentence per segment
    expect(sentencesFromStt(segs, [], splitSentencesFr).map((x) => [x.start, x.end])).toEqual([
      [10, 12.9],
      [13, 16.6],
    ]);
  });

  it('padding never overlaps the neighbour and stays in the media', () => {
    const p = padBoundaries(
      [
        { start: 0.05, end: 1.0 },
        { start: 1.1, end: 2.0 },
        { start: null, end: null },
      ],
      2.05
    );
    expect(p[0]).toEqual({ start: 0, end: 1.05 });
    expect(p[1]).toEqual({ start: 1.05, end: 2.05 });
    expect(p[2]).toEqual({ start: null, end: null });
  });

  it('0.1 s nudges keep start < end and inside the media', () => {
    expect(nudge(1, 2, 'start', 0.1, 10)).toEqual({ start: 1.1, end: 2 });
    expect(nudge(1, 1.1, 'start', 0.1, 10)).toEqual({ start: 1, end: 1.1 });
    expect(nudge(1, 9.95, 'end', 0.1, 10)).toEqual({ start: 1, end: 10 });
    expect(nudge(0.05, 2, 'start', -0.1, 10)).toEqual({ start: 0, end: 2 });
  });

  it('current / previous / next sentence', () => {
    const spans = [
      { id: 'a', start: 0, end: 2 },
      { id: 'b', start: 2, end: 5 },
      { id: 'x', start: null, end: null },
      { id: 'c', start: 6, end: 8 },
    ];
    expect(spanAt(spans, 2.5)?.id).toBe('b');
    expect(spanAt(spans, 5.5)).toBeNull();
    expect(neighbourSpan(spans, 2.5, 1)?.id).toBe('c');
    expect(neighbourSpan(spans, 2.5, -1)?.id).toBe('a');
    expect(neighbourSpan(spans, 4.0, -1)?.id).toBe('b'); // > 1.5 s in: restart the sentence
  });

  it('expanding steps: from chunks, from words, or not available', () => {
    const sentence = { start: 9.9, end: 16.75, text: SENT, words: WORDS };
    const chunks = timeTexts(['On est donc pas mal mieux', 'de se fier sur le verre de lait', 'qui accompagne deux ou trois de ces biscuits', 'pour nous fournir du calcium.'], WORDS).map((c) => ({ ...c }));
    const steps = expandingSteps(sentence, chunks)!;
    expect(steps.map((s) => [s.start, s.end])).toEqual([
      [9.9, 11.3],
      [9.9, 12.9],
      [9.9, 15.0],
      [9.9, 16.75],
    ]);
    expect(steps[1].text).toBe('On est donc pas mal mieux de se fier sur le verre de lait');
    const byWords = expandingSteps(sentence, [])!;
    expect(byWords.length).toBeGreaterThanOrEqual(2);
    expect(byWords.every((s) => s.start === 9.9)).toBe(true);
    expect(byWords[byWords.length - 1].end).toBe(16.75);
    expect(expandingSteps({ start: null, end: null, text: SENT, words: null }, [])).toBeNull();
    expect(expandingSteps({ start: 1, end: 3, text: 'Oui.', words: null }, [])).toBeNull();
  });
});

describe('play plans', () => {
  const a: Clip = { id: 'a', start: 0, end: 4 };
  const b: Clip = { id: 'b', start: 4, end: 6 };
  const take = (g: Iterable<Step>, n: number) => {
    const out: Step[] = [];
    for (const s of g) {
      out.push(s);
      if (out.length >= n) break;
    }
    return out;
  };
  const short = (s: Step) => (s.kind === 'play' ? `play ${s.clip.id} ${s.round}/${s.of}` : `wait ${s.reason} ${s.ms}`);

  it('listen: N repeats with the pause between, no pause after the very last', () => {
    expect([...planSteps([a, b], { mode: 'listen', repeat: 2, gap: { kind: 'fixed', sec: 1 }, rate: 1 })].map(short)).toEqual(['play a 1/2', 'wait gap 1000', 'play a 2/2', 'wait gap 1000', 'play b 1/2', 'wait gap 1000', 'play b 2/2']);
  });

  it('Listen & Repeat: speaking time as long as the clip at the current speed (4 s at 0.5x = 8 s)', () => {
    expect([...planSteps([a], { mode: 'repeat', repeat: 1, gap: { kind: 'fixed', sec: 0 }, rate: 0.5 })].map(short)).toEqual(['play a 1/1', 'wait speak 8000']);
    expect(gapMs({ kind: 'ratio', ratio: 1.5 }, a, 1)).toBe(6000);
  });

  it('endless repeat and list loop never end by themselves', () => {
    expect(take(planSteps([a], { mode: 'listen', repeat: Infinity, gap: { kind: 'fixed', sec: 0 }, rate: 1 }), 50).length).toBe(50);
    const looped = take(planSteps([a, b], { mode: 'listen', repeat: 1, gap: { kind: 'fixed', sec: 0 }, rate: 1, loopList: true }), 5).map(short);
    expect(looped).toEqual(['play a 1/1', 'play b 1/1', 'play a 1/1', 'play b 1/1', 'play a 1/1']);
  });

  it('nothing playable -> empty plan (even endless)', () => {
    expect([...planSteps([{ id: 'x', start: 3, end: 3 }], { mode: 'listen', repeat: Infinity, gap: { kind: 'fixed', sec: 0 }, rate: 1, loopList: true })]).toEqual([]);
  });
});

describe('dictée comparison (no AI)', () => {
  it('ok / accent / missing / wrong / extra', () => {
    const r = compareDictation('on est donc pas mal mieu de se fiez sur le verre de lait lait', 'On est donc pas mal mieux de se fier sur le verre de lait.');
    expect(r.total).toBe(14);
    expect(r.tokens.filter((t) => t.mark === 'wrong').map((t) => [t.original, t.typed])).toEqual([
      ['mieux', 'mieu'],
      ['fier', 'fiez'],
    ]);
    expect(r.tokens.filter((t) => t.mark === 'extra').map((t) => t.typed)).toEqual(['lait']);
    expect(r.correct).toBe(12);
    const acc = compareDictation('Ca va tres bien', 'Ça va très bien');
    expect(acc.accentOnly).toBe(2);
    expect(acc.correct).toBe(2);
    expect(compareDictation('', 'Allô').tokens).toEqual([{ mark: 'missing', original: 'Allô' }]);
  });
});

describe('audio preparation', () => {
  it('WAV header and samples', () => {
    const wav = encodeWav16(new Float32Array([0, 1, -1, 0.5]), 16000);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(40, true)).toBe(8);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)]).toEqual([0, 32767, -32768]);
  });

  it('cuts at the quiet moment near the target, every piece under the maximum', () => {
    const sr = 100; // 100 samples per second keeps the test small
    const total = 300 * sr;
    const s = new Float32Array(total).map((_, i) => Math.sin(i) * 0.5);
    // silence around 95 s and 190 s
    for (let i = 94 * sr; i < 96 * sr; i++) s[i] = 0;
    for (let i = 189 * sr; i < 191 * sr; i++) s[i] = 0;
    const cuts = splitPoints(s, sr, 90, 115, 15);
    expect(cuts[cuts.length - 1]).toBe(total);
    expect(Math.abs(cuts[0] / sr - 95)).toBeLessThan(1.1);
    expect(Math.abs(cuts[1] / sr - 190)).toBeLessThan(1.1);
    let prev = 0;
    for (const c of cuts) {
      expect((c - prev) / sr).toBeLessThanOrEqual(115);
      prev = c;
    }
    expect(quietestPoint(s, sr, 0, 10 * sr)).toBeGreaterThanOrEqual(0);
  });

  it('waveform peaks', () => {
    const pk = peaks(new Float32Array([0.1, -0.9, 0.2, 0.3]), 2);
    expect(pk[0]).toBeCloseTo(0.9, 5);
    expect(pk[1]).toBeCloseTo(0.3, 5);
  });
});

describe('media files', () => {
  it('accepted types and readable errors', () => {
    expect(isAcceptedFile({ name: 'Cours.MOV', type: '' })).toBe(true);
    expect(isAcceptedFile({ name: 'notes.pdf', type: 'application/pdf' })).toBe(false);
    expect(mimeOf({ name: 'a.m4a', type: '' })).toBe('audio/mp4');
    expect(guessKind({ name: 'a.mov', type: '' })).toBe('video');
    expect(extOf('x.tar.ogg')).toBe('ogg');
    expect(describeMediaError(4, { name: 'clip.mov', type: 'video/quicktime' })).toMatch(/MOV.*Safari/);
    expect(describeMediaError(3, { name: 'a.ogg', type: '' })).toMatch(/코덱/);
  });
});

describe('server: speech-to-text parsing and AI output guards', () => {
  it('verbose_json words + segments are shifted by the piece offset; doubtful segments flagged', () => {
    const out = parseVerboseJson(
      {
        text: 'On est mieux. Hum',
        words: [
          { word: 'On', start: 0.1, end: 0.2 },
          { word: ' est', start: 0.2, end: 0.35 },
          { word: '', start: 1, end: 1 },
        ],
        segments: [
          { text: ' On est mieux.', start: 0, end: 1.2, avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 },
          { text: ' Hum', start: 1.3, end: 2, avg_logprob: -1.2, no_speech_prob: 0.1 },
        ],
      },
      90
    );
    expect(out.words).toEqual([
      { w: 'On', s: 90.1, e: 90.2 },
      { w: 'est', s: 90.2, e: 90.35 },
    ]);
    expect(out.segments.map((s) => [s.s, s.e, s.text, s.uncertain])).toEqual([
      [90, 91.2, 'On est mieux.', false],
      [91.3, 92, 'Hum', true],
    ]);
    expect(segmentDoubt({ no_speech_prob: 0.9 })).toMatch(/음성이 없/);
    expect(parseDiarizedJson({ segments: [{ text: 'Oui', start: 1, end: 2 }] }, 10).segments[0]).toMatchObject({ s: 11, e: 12, text: 'Oui' });
  });

  it('chunks must rebuild the original exactly (no standardisation sneaks in)', () => {
    expect(validChunks(SENT, [{ fr: 'On est donc pas mal mieux' }, { fr: 'de se fier sur le verre de lait' }, { fr: 'qui accompagne deux ou trois de ces biscuits' }, { fr: 'pour nous fournir du calcium.' }])).toBe(true);
    expect(validChunks(SENT, [{ fr: 'Il vaut donc beaucoup mieux' }, { fr: 'se fier au verre de lait qui accompagne deux ou trois de ces biscuits pour nous fournir du calcium.' }])).toBe(false);
    expect(validChunks('Oui.', [])).toBe(false);
  });

  it('analysis items must quote the line; the original is never replaced', () => {
    const a: ShadowingAnalysis = {
      meaning_ko: '그러니 우유 한 잔에 의지하는 게 훨씬 나아요.',
      standard_fr: 'Il vaut donc beaucoup mieux se fier au verre de lait.',
      standard_note_ko: null,
      items: [
        { fr: 'se fier sur', kind: 'normative', explanation_ko: '표준은 se fier à', standard_fr: 'se fier à' },
        { fr: 'il vaut mieux', kind: 'grammar', explanation_ko: '원문에 없는 표현', standard_fr: null },
      ],
      sound_notes: [{ fr: 'pas mal', note_ko: '빠르게 말하면 이어서 발음되는 경우가 많음' }],
      hard_to_hear_ko: '',
      structure_ko: 'être mieux de + inf.',
    };
    const c = cleanAnalysis(a, SENT);
    expect(c.items.map((i) => i.fr)).toEqual(['se fier sur']);
    expect(c.standard_fr).toBe('Il vaut donc beaucoup mieux se fier au verre de lait.');
    expect(cleanAnalysis({ ...a, standard_fr: SENT }, SENT).standard_fr).toBeNull();
  });

  it('STT prompt asks for the words as spoken; cost per minute', () => {
    const p = buildSttPrompt({ title: 'Le lait', previousText: 'un deux trois' });
    expect(p).toMatch(/Ne pas corriger/);
    expect(p).toMatch(/un deux trois$/);
    expect(sttCostUsd('whisper-1', 90)).toBeCloseTo(0.009, 6);
  });
});
