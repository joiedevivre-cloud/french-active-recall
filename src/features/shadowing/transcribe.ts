// Speech-to-text of the original file, only when the learner asks.
// The browser decodes the audio track at 16 kHz mono (the video picture is
// never sent), cuts it at quiet moments into pieces of about 90 s and sends
// them one by one. Times come back as real word timestamps of the audio.
import { STT_SAMPLE_RATE, bytesToBase64, encodeWav16, splitPoints } from './core/audioPrep';
import { splitSentencesFr } from './core/scriptParse';
import { padBoundaries, sentencesFromStt, timeTexts, type SttSegment, type Word } from './core/timing';
import { describeShadowingError, transcribePiece } from './client';
import type { DraftSentence } from './data';

/** Larger files are refused before decoding: the whole file must fit in memory to decode its audio. */
export const MAX_DECODE_BYTES = 600 * 1024 * 1024;

export async function decodeMono16k(file: Blob): Promise<Float32Array> {
  if (file.size > MAX_DECODE_BYTES) throw new Error('파일이 너무 커서(600MB 초과) 브라우저에서 오디오를 추출할 수 없어요. 오디오만 따로 저장한 파일(MP3·M4A)을 사용해 주세요.');
  const buf = await file.arrayBuffer();
  const Ctx = (window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext) as typeof OfflineAudioContext | undefined;
  if (!Ctx) throw new Error('이 브라우저는 오디오 추출(Web Audio)을 지원하지 않아요.');
  let audio: AudioBuffer;
  try {
    // decoding through a 16 kHz context resamples the track to 16 kHz
    audio = await new Ctx(1, 1, STT_SAMPLE_RATE).decodeAudioData(buf);
  } catch {
    throw new Error('이 파일에서 오디오를 추출하지 못했어요. 브라우저가 이 형식의 오디오 코덱을 해독하지 못하는 경우예요. MP3·M4A·MP4(AAC)로 변환해 다시 시도해 주세요.');
  }
  if (audio.sampleRate !== STT_SAMPLE_RATE) {
    // some browsers ignore the context rate: resample by rendering
    const ctx = new Ctx(1, Math.ceil(audio.duration * STT_SAMPLE_RATE), STT_SAMPLE_RATE);
    const src = ctx.createBufferSource();
    src.buffer = audio;
    src.connect(ctx.destination);
    src.start();
    audio = await ctx.startRendering();
  }
  const n = audio.length;
  const out = new Float32Array(n);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += ch[i] / audio.numberOfChannels;
  }
  return out;
}

export interface SttProgress {
  phase: 'decode' | 'send' | 'done';
  piece: number;
  pieces: number;
  seconds: number;
  totalSeconds: number;
}

export interface SttResult {
  model: string;
  wordTimestamps: boolean;
  words: Word[];
  segments: SttSegment[];
  /** seconds of audio covered (all of it unless an error stopped the run) */
  coveredSec: number;
  totalSec: number;
  error: string | null;
}

export async function transcribeFile(file: Blob, o: { title?: string; onProgress?: (p: SttProgress) => void; isCancelled?: () => boolean }): Promise<SttResult> {
  o.onProgress?.({ phase: 'decode', piece: 0, pieces: 0, seconds: 0, totalSeconds: 0 });
  const samples = await decodeMono16k(file);
  const totalSec = samples.length / STT_SAMPLE_RATE;
  const cuts = splitPoints(samples, STT_SAMPLE_RATE);
  const words: Word[] = [];
  const segments: SttSegment[] = [];
  let model = '';
  let wordTimestamps = true;
  let start = 0;
  let previousText = '';
  for (let i = 0; i < cuts.length; i++) {
    if (o.isCancelled?.()) return { model, wordTimestamps, words, segments, coveredSec: start / STT_SAMPLE_RATE, totalSec, error: '취소했어요.' };
    const end = cuts[i];
    const piece = samples.subarray(start, end);
    const durationSec = piece.length / STT_SAMPLE_RATE;
    o.onProgress?.({ phase: 'send', piece: i + 1, pieces: cuts.length, seconds: start / STT_SAMPLE_RATE, totalSeconds: totalSec });
    // a piece of pure silence is skipped (no cost)
    let loud = 0;
    for (let k = 0; k < piece.length; k += 160) loud = Math.max(loud, Math.abs(piece[k]));
    if (loud > 0.01) {
      const res = await transcribePiece({ audioBase64: bytesToBase64(encodeWav16(piece, STT_SAMPLE_RATE)), durationSec: Math.round(durationSec * 1000) / 1000, offsetSec: Math.round((start / STT_SAMPLE_RATE) * 1000) / 1000, title: o.title, previousText });
      if (!res.ok) return { model, wordTimestamps, words, segments, coveredSec: start / STT_SAMPLE_RATE, totalSec, error: describeShadowingError(res.error) };
      model = res.data.model;
      wordTimestamps = wordTimestamps && res.data.word_timestamps;
      words.push(...res.data.words);
      segments.push(...res.data.segments);
      previousText = res.data.text || previousText;
    }
    start = end;
  }
  o.onProgress?.({ phase: 'done', piece: cuts.length, pieces: cuts.length, seconds: totalSec, totalSeconds: totalSec });
  return { model, wordTimestamps, words, segments, coveredSec: totalSec, totalSec, error: null };
}

/** STT result -> sentences with real times (text exactly as recognised). */
export function sentencesFromResult(r: SttResult, durationSec: number | null): DraftSentence[] {
  const sentences = padBoundaries(sentencesFromStt(r.segments, r.words, splitSentencesFr), durationSec);
  return sentences
    .filter((s) => s.text.trim())
    .map((s) => ({
      text_fr: s.text,
      text_fr_original: s.text,
      text_ko: null,
      ko_source: null,
      start_sec: s.start,
      end_sec: s.end,
      timing_source: s.start !== null && s.end !== null ? 'stt' : 'none',
      words: s.words.length ? s.words : null,
      uncertain: s.uncertain,
      uncertain_note: s.reason,
    }));
}

/**
 * The learner's own script (pasted / subtitles) matched to the recognised
 * words: their text stays, the times come from the audio. Lines that could
 * not be matched keep their previous times (or none).
 */
export function alignScript(texts: string[], r: SttResult, durationSec: number | null): { start: number | null; end: number | null; words: Word[]; matchRatio: number }[] {
  if (!r.words.length) return texts.map(() => ({ start: null, end: null, words: [], matchRatio: 0 }));
  const timed = timeTexts(texts, r.words).map((t) => (t.matchRatio >= 0.5 ? t : { ...t, start: null, end: null }));
  return padBoundaries(timed, durationSec);
}
