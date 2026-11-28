// Pure logic for the writing-practice "transcribe" action (server-side
// French speech-to-text of a finished recording). Imported by the Edge
// Function (Deno) AND by Vitest (src/features/practice/transcribe.test.ts).
// No Deno APIs.
//
// Why server-side: on Android Chrome the browser SpeechRecognition and a
// MediaRecorder cannot share the microphone -- whichever starts second gets
// silence, so the recording plays back fine while the transcript stays
// empty. Recording first and transcribing the finished file avoids that.

// gpt-4o-transcribe: noticeably better than the -mini variant and whisper-1
// on accented / learner French and short utterances; still cheap because a
// call only happens when the learner taps "AI 음성 전사하기".
export const TRANSCRIBE_MODEL = 'gpt-4o-transcribe';
/** USD per audio minute */
export const TRANSCRIBE_PRICE_PER_MINUTE = 0.006;
/** ~3 min of opus/aac at typical mobile bitrates; answers are one sentence */
export const MAX_AUDIO_BYTES = 4_000_000;
export const MAX_AUDIO_SECONDS = 180;
/** per-user daily cap on transcribed audio (cost guard; ai_daily_usage.speech_seconds) */
export const DAILY_SPEECH_SECONDS_LIMIT = 1800;

/** File extension OpenAI accepts for a MediaRecorder mime type. */
export function audioExtension(mime: string | null | undefined): string | null {
  const m = (mime ?? '').toLowerCase().split(';')[0].trim();
  if (m === 'audio/webm' || m === 'video/webm') return 'webm';
  if (m === 'audio/ogg' || m === 'application/ogg') return 'ogg';
  if (m === 'audio/mp4' || m === 'video/mp4' || m === 'audio/x-m4a' || m === 'audio/m4a' || m === 'audio/aac') return 'mp4';
  if (m === 'audio/mpeg' || m === 'audio/mp3') return 'mp3';
  if (m === 'audio/wav' || m === 'audio/x-wav' || m === 'audio/wave') return 'wav';
  return null;
}

/**
 * Prompt for the transcriber. Asks for the words exactly as spoken (no
 * correction): grammar mistakes must reach the grader untouched. Only the
 * saved expression is named, as spelling help -- never the model answer or
 * a target sentence, which would bias the output toward the "right" answer.
 */
export function buildTranscribePrompt(input: { expressionFr?: string | null }): string {
  const parts = [
    'Réponse orale d’un apprenant de français (accent non natif, Québec / France).',
    'Transcrire exactement les mots prononcés, y compris les fautes, hésitations et répétitions ; ne rien corriger, ne rien compléter.',
  ];
  const expr = (input.expressionFr ?? '').trim();
  if (expr) parts.push(`Vocabulaire possible : ${expr}.`);
  return parts.join(' ').slice(0, 600);
}

/** Collapse whitespace; treat transcriber "silence" artifacts as empty. */
export function cleanTranscript(text: string | null | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  // pure punctuation / ellipsis = nothing was said
  if (/^[\s.…,!?-]*$/.test(t)) return '';
  return t;
}

export function transcribeCostUsd(seconds: number): number {
  return (Math.max(0, seconds) / 60) * TRANSCRIBE_PRICE_PER_MINUTE;
}

/** Base64 length -> decoded byte count (without decoding). */
export function base64ByteLength(b64: string): number {
  const len = b64.length;
  if (!len) return 0;
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - pad;
}
