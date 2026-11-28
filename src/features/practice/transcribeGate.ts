// Pure state for "녹음은 무료, AI 음성 전사는 버튼을 눌렀을 때만".
// The component only calls the transcription API when requestTranscribe()
// says allowed -- recording, re-recording and playback never do.

export interface TranscribeGate {
  /** latest recording file (take number) or null */
  take: number | null;
  /** take whose transcription succeeded (no second call for the same file) */
  transcribedTake: number | null;
  /** take currently being transcribed (blocks double taps) */
  inFlightTake: number | null;
  /** raw transcript of the latest take (before the learner edits it) */
  transcriptRaw: string | null;
}

export const EMPTY_GATE: TranscribeGate = { take: null, transcribedTake: null, inFlightTake: null, transcriptRaw: null };

/** A new recording file replaced the previous one: its transcript is gone, nothing is sent. */
export function gateRecorded(_g: TranscribeGate, take: number): TranscribeGate {
  return { take, transcribedTake: null, inFlightTake: null, transcriptRaw: null };
}

export function gateCanTranscribe(g: TranscribeGate): boolean {
  return g.take !== null && g.inFlightTake === null && g.transcribedTake !== g.take;
}

export function gateRequest(g: TranscribeGate): { gate: TranscribeGate; allowed: boolean } {
  if (!gateCanTranscribe(g)) return { gate: g, allowed: false };
  return { gate: { ...g, inFlightTake: g.take }, allowed: true };
}

/** Result for `take`; ignored if a newer recording replaced it meanwhile. */
export function gateFinished(g: TranscribeGate, take: number, result: { ok: true; text: string } | { ok: false }): TranscribeGate {
  if (g.take !== take) return g.inFlightTake === take ? { ...g, inFlightTake: null } : g;
  if (!result.ok) return { ...g, inFlightTake: null }; // file kept -> may retry
  return { ...g, inFlightTake: null, transcribedTake: take, transcriptRaw: result.text };
}

export type TranscribeButtonState = 'hidden' | 'ready' | 'busy' | 'done';

export function gateButton(g: TranscribeGate): TranscribeButtonState {
  if (g.take === null) return 'hidden';
  if (g.inFlightTake === g.take) return 'busy';
  if (g.transcribedTake === g.take) return 'done';
  return 'ready';
}
