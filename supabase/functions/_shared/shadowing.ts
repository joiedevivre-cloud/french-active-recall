// Shadowing — 원어민 듣기: pure server logic (Deno Edge Function + Vitest).
// Speech-to-text of the ORIGINAL native audio with real timestamps, and the
// optional text AI steps (Korean translation, chunk split, colloquial
// analysis). No TTS anywhere: the learner always hears the original file.

// whisper-1 is the only OpenAI transcription model documented with WORD
// timestamps (verbose_json + timestamp_granularities[]=word,segment; checked
// 2026-12-12 on developers.openai.com/api/docs/guides/speech-to-text). OpenAI
// lists it as deprecated (shutdown 2027-02-26): the model is a setting, and
// gpt-4o-transcribe-diarize (segment times only, diarized_json) is supported
// as the fallback below.
export const SHADOWING_STT_MODEL_DEFAULT = 'whisper-1';
export const STT_PRICE_PER_MINUTE: Record<string, number> = { 'whisper-1': 0.006, 'gpt-4o-transcribe-diarize': 0.006 };
/** one piece of audio per request (the browser cuts at quiet moments) */
export const STT_MAX_PIECE_SECONDS = 120;
export const STT_MAX_PIECE_BYTES = 4_200_000; // 120 s of 16 kHz mono 16-bit WAV = 3.84 MB
export const SHADOWING_PROMPT_VERSION = 'shadowing-v1';

export function sttCostUsd(model: string, seconds: number): number {
  return (Math.max(0, seconds) / 60) * (STT_PRICE_PER_MINUTE[model] ?? 0.006);
}

/**
 * Prompt for the transcriber: style hint only. It asks for the words as spoken
 * (Québec colloquial forms kept, nothing "corrected" to standard French). The
 * previous piece's last words keep sentences continuous across cuts.
 */
export function buildSttPrompt(o: { title?: string | null; previousText?: string | null }): string {
  const parts = [
    'Transcription mot à mot d’un locuteur natif (français québécois ou de France), telle que prononcée.',
    'Ne pas corriger ni reformuler en français standard : garder les tournures orales et régionales (ex. « on est mieux de », « se fier sur », « pas mal »).',
  ];
  const t = (o.title ?? '').trim();
  if (t) parts.push(`Sujet : ${t.slice(0, 80)}.`);
  const prev = (o.previousText ?? '').trim();
  if (prev) parts.push(prev.split(/\s+/).slice(-30).join(' '));
  return parts.join(' ').slice(0, 800);
}

export interface SttWord {
  w: string;
  s: number;
  e: number;
}
export interface SttSegmentOut {
  s: number;
  e: number;
  text: string;
  uncertain: boolean;
  reason: string | null;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Whisper segment confidence -> "uncertain" flag with a Korean reason.
 * Thresholds follow Whisper's own fallback rules (avg_logprob < -1,
 * compression_ratio > 2.4, no_speech_prob > 0.6); a slightly stricter
 * avg_logprob (-0.8) catches doubtful words in clear speech.
 */
export function segmentDoubt(seg: { avg_logprob?: number; no_speech_prob?: number; compression_ratio?: number }): string | null {
  if (typeof seg.no_speech_prob === 'number' && seg.no_speech_prob > 0.6) return '음성이 없거나 매우 약한 구간일 수 있습니다';
  if (typeof seg.compression_ratio === 'number' && seg.compression_ratio > 2.4) return '같은 말이 반복 인식되었을 수 있습니다';
  if (typeof seg.avg_logprob === 'number' && seg.avg_logprob < -0.8) return '인식 확신도가 낮습니다';
  return null;
}

/** whisper-1 verbose_json -> words + segments, shifted by the piece's start in the file. */
// deno-lint-ignore no-explicit-any
export function parseVerboseJson(payload: any, offsetSec: number): { text: string; words: SttWord[]; segments: SttSegmentOut[] } {
  const words: SttWord[] = (Array.isArray(payload?.words) ? payload.words : [])
    // deno-lint-ignore no-explicit-any
    .filter((w: any) => typeof w?.word === 'string' && Number.isFinite(w?.start) && Number.isFinite(w?.end))
    // deno-lint-ignore no-explicit-any
    .map((w: any) => ({ w: String(w.word).trim(), s: r3(w.start + offsetSec), e: r3(Math.max(w.end, w.start) + offsetSec) }))
    .filter((w: SttWord) => w.w);
  const segments: SttSegmentOut[] = (Array.isArray(payload?.segments) ? payload.segments : [])
    // deno-lint-ignore no-explicit-any
    .filter((s: any) => typeof s?.text === 'string' && s.text.trim() && Number.isFinite(s?.start) && Number.isFinite(s?.end))
    // deno-lint-ignore no-explicit-any
    .map((s: any) => {
      const reason = segmentDoubt(s);
      return { s: r3(s.start + offsetSec), e: r3(s.end + offsetSec), text: String(s.text).trim(), uncertain: !!reason, reason };
    });
  return { text: String(payload?.text ?? '').trim(), words, segments };
}

/** gpt-4o-transcribe-diarize diarized_json -> segments only (no word timestamps). */
// deno-lint-ignore no-explicit-any
export function parseDiarizedJson(payload: any, offsetSec: number): { text: string; words: SttWord[]; segments: SttSegmentOut[] } {
  const segments: SttSegmentOut[] = (Array.isArray(payload?.segments) ? payload.segments : [])
    // deno-lint-ignore no-explicit-any
    .filter((s: any) => typeof s?.text === 'string' && s.text.trim() && Number.isFinite(s?.start) && Number.isFinite(s?.end))
    // deno-lint-ignore no-explicit-any
    .map((s: any) => ({ s: r3(s.start + offsetSec), e: r3(s.end + offsetSec), text: String(s.text).trim(), uncertain: false, reason: null }));
  return { text: String(payload?.text ?? '').trim(), words: [], segments };
}

// ---- translation ------------------------------------------------------------

export const TRANSLATE_SYSTEM_PROMPT = `You translate lines of a REAL spoken French recording (often Québec French, colloquial) into natural Korean for a Korean learner who studies this exact audio.
Rules:
1. Translate what is SAID, including colloquial and Québec forms, with their real meaning (e.g. « on est mieux de » = ~하는 게 낫다, « pas mal » = 꽤/훨씬). Never rewrite or correct the French.
2. Natural spoken Korean (해요체 unless the line is clearly formal), faithful in subject/object, tense, negation and nuance. No added information.
3. A line cut in the middle of a sentence is translated as a fragment; do not complete it.
4. One translation per given index. Output JSON only.`;

export const TRANSLATE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: { type: 'object', properties: { i: { type: 'integer' }, ko: { type: 'string' } }, required: ['i', 'ko'], additionalProperties: false },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

export function buildTranslateMessage(lines: { i: number; fr: string }[], context?: string | null): string {
  return JSON.stringify({ material: (context ?? '').slice(0, 120) || null, lines: lines.map((l) => ({ i: l.i, fr: l.fr.slice(0, 600) })) });
}

// ---- chunks (meaning units) -------------------------------------------------

export const CHUNK_SYSTEM_PROMPT = `You split spoken French sentences into short meaning units (chunks) for shadowing practice: groups a learner can repeat in one breath, cut where a native speaker naturally pauses or where the grammar groups words (subject + verb group, prepositional phrase, relative clause, infinitive clause).
Rules:
1. Copy the sentence EXACTLY: the chunks, joined with single spaces, must give back the sentence character for character (same words, spelling, punctuation). Never correct, normalise or translate.
2. 2 to 8 words per chunk usually; a very short sentence (≤ 5 words) stays one chunk.
3. Never cut inside a fixed expression, a liaison group (les_enfants, on_est) or a word.
4. ko: short Korean meaning of the chunk in context.
Output JSON only.`;

export const CHUNK_SCHEMA = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          chunks: { type: 'array', items: { type: 'object', properties: { fr: { type: 'string' }, ko: { type: 'string' } }, required: ['fr', 'ko'], additionalProperties: false } },
        },
        required: ['i', 'chunks'],
        additionalProperties: false,
      },
    },
  },
  required: ['sentences'],
  additionalProperties: false,
};

const squash = (s: string) => s.replace(/[’`´]/g, "'").replace(/\s+/g, '');

/** Chunks must rebuild the sentence exactly (whitespace aside); otherwise they are refused. */
export function validChunks(sentence: string, chunks: { fr: string }[]): boolean {
  if (!chunks.length || chunks.some((c) => !c.fr.trim())) return false;
  return squash(chunks.map((c) => c.fr).join(' ')) === squash(sentence);
}

// ---- colloquial analysis ----------------------------------------------------

export const ANALYZE_SYSTEM_PROMPT = `You are a linguist of spoken Québec and European French, explaining ONE line of a real recording to a Korean learner (B1-B2) who shadows it.
The ORIGINAL line is what the speaker said: never rewrite it, never call it wrong. Keep these apart:
- standard_fr: how the same idea is usually written in standard French (null if the line is already standard).
- items: each colloquial / Québec / grammar / vocabulary point actually present in the line: fr (exact words from the line), kind, explanation_ko, standard_fr (the standard equivalent, or null).
  kind: "quebec" (regional usage), "colloquial" (spoken register anywhere), "grammar" (key structure), "vocab", "normative" (a form grammarians advise against but natives say, e.g. « se fier sur » vs standard « se fier à »).
- sound_notes: typical pronunciation features of these words in fast speech (liaison, elision such as « chu » for « je suis », dropped « ne », vowel changes). You did NOT hear the audio: describe what is COMMON, never claim what this speaker did. Each note: fr, note_ko.
- hard_to_hear_ko: why this line may be hard to catch by ear (general reasons).
- structure_ko: the key grammar structure in Korean, short.
- meaning_ko: natural Korean meaning of the original line.
Korean for every explanation; French examples in « ». Short. Output JSON only.`;

export const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    meaning_ko: { type: 'string' },
    standard_fr: { type: ['string', 'null'] },
    standard_note_ko: { type: ['string', 'null'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          fr: { type: 'string' },
          kind: { type: 'string', enum: ['quebec', 'colloquial', 'grammar', 'vocab', 'normative'] },
          explanation_ko: { type: 'string' },
          standard_fr: { type: ['string', 'null'] },
        },
        required: ['fr', 'kind', 'explanation_ko', 'standard_fr'],
        additionalProperties: false,
      },
    },
    sound_notes: { type: 'array', items: { type: 'object', properties: { fr: { type: 'string' }, note_ko: { type: 'string' } }, required: ['fr', 'note_ko'], additionalProperties: false } },
    hard_to_hear_ko: { type: 'string' },
    structure_ko: { type: 'string' },
  },
  required: ['meaning_ko', 'standard_fr', 'standard_note_ko', 'items', 'sound_notes', 'hard_to_hear_ko', 'structure_ko'],
  additionalProperties: false,
};

export interface ShadowingAnalysis {
  meaning_ko: string;
  standard_fr: string | null;
  standard_note_ko: string | null;
  items: { fr: string; kind: 'quebec' | 'colloquial' | 'grammar' | 'vocab' | 'normative'; explanation_ko: string; standard_fr: string | null }[];
  sound_notes: { fr: string; note_ko: string }[];
  hard_to_hear_ko: string;
  structure_ko: string;
}

export function buildAnalyzeMessage(o: { sentence: string; previous?: string | null; next?: string | null; title?: string | null }): string {
  return JSON.stringify({ original_line: o.sentence.slice(0, 600), previous_line: o.previous?.slice(0, 300) ?? null, next_line: o.next?.slice(0, 300) ?? null, material: o.title?.slice(0, 120) ?? null });
}

/** Items must quote the line; an item that is not in the line is dropped. */
export function cleanAnalysis(a: ShadowingAnalysis, sentence: string): ShadowingAnalysis {
  const norm = (s: string) => s.toLowerCase().replace(/[’`´]/g, "'").replace(/\s+/g, ' ').trim();
  const line = norm(sentence);
  return {
    ...a,
    standard_fr: a.standard_fr && norm(a.standard_fr) !== line ? a.standard_fr : null,
    items: (a.items ?? []).filter((it) => it.fr && line.includes(norm(it.fr).replace(/[.,!?…]+$/, ''))),
    sound_notes: (a.sound_notes ?? []).filter((n) => n.fr && n.note_ko),
  };
}
