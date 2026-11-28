import { supabase } from '@/lib/supabase';
import type { DbRating } from '@/lib/fsrs';

export type WritingMode = 'transform' | 'korean_prompt' | 'situational' | 'speaking';

export interface GeneratedExercise {
  id: string;
  mode: WritingMode;
  promptKo: string;
  promptFrPattern: string | null;
  scenarioContext: { situation: string; role_ko: string; constraints_ko: string } | null;
  grammarTags: string[];
  /** v2 (practice sessions) only */
  modelAnswerFr?: string | null;
  questionFr?: string | null;
  situationKo?: string | null;
  validation?: { passed?: boolean; issue_ko?: string | null; target_analysis?: { construction?: string; components_ko?: string } | null } | null;
}

export interface GenerateOutcome {
  status: 'success' | 'failed';
  exercise?: GeneratedExercise;
  cached?: boolean;
  error?: string;
}

export interface CorrectionResult {
  meaning_ok: boolean;
  grammar_errors: { text: string; note_ko: string }[];
  vocab_preposition_errors: { text: string; note_ko: string }[];
  tense_conjugation_errors: { text: string; note_ko: string }[];
  naturalness_notes_ko: string | null;
  target_grammar_used: boolean | null;
  corrected_fr: string | null;
  explanation_ko: string;
  grammar_error_tags: string[];
  /** Present on corrections made after migration 0021 / function v2; absent on older stored ones. */
  criteria?: Record<'respect_consigne' | 'structure_grammaticale' | 'grammaire' | 'vocabulaire' | 'naturel', { level: 'bien' | 'partiel' | 'a_revoir'; note_ko: string }>;
  stt_suspected_errors?: { heard: string; likely_intended: string; note_ko: string }[];
  analysis_segments?: { text: string; role: string; label_fr: string; note_ko: string }[];
}

export interface CorrectOutcome {
  status: 'success' | 'failed';
  correction?: CorrectionResult;
  aiSuggestedRating?: DbRating;
  error?: string;
}

/**
 * supabase-js's invoke() error.message is always a generic non-2xx
 * sentence -- the real status/body lives on the separate `response`
 * field. Same unwrapping as aiBatchClient.ts's describeInvokeError.
 */
async function describeInvokeError(response: Response | undefined): Promise<string> {
  if (!response) return 'network_error (no response reached the server)';
  try {
    const cloned = response.clone();
    const contentType = cloned.headers.get('content-type') ?? '';
    const body = contentType.includes('application/json') ? await cloned.json() : (await cloned.text()).slice(0, 300);
    const bodyText = typeof body === 'string' ? body : body?.message ?? body?.error ?? JSON.stringify(body);
    return `HTTP ${response.status}: ${String(bodyText).replace(/sk-[A-Za-z0-9_-]{10,}/g, '[REDACTED]')}`;
  } catch {
    return `HTTP ${response.status}: (response body could not be read)`;
  }
}

export async function generateExercise(
  expressionId: string,
  mode: WritingMode,
  options?: { grammarTags?: string[]; forceNew?: boolean; targetPattern?: string | null; v2?: boolean; variation?: string | null }
): Promise<GenerateOutcome> {
  try {
    const { data, error, response } = await supabase.functions.invoke('writing-practice', {
      body: { action: 'generate', expressionId, mode, grammarTags: options?.grammarTags ?? [], forceNew: options?.forceNew ?? false, targetPattern: options?.targetPattern ?? null, ...(options?.v2 ? { v2: true, variation: options.variation ?? null } : {}) },
    });
    if (error) return { status: 'failed', error: await describeInvokeError(response) };
    if (!data?.ok) return { status: 'failed', error: data?.error ?? 'invalid_response' };
    return { status: 'success', exercise: data.exercise, cached: data.cached };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

export async function correctAnswer(input: {
  exerciseId: string | null;
  expressionId: string;
  mode: WritingMode;
  grammarTags: string[];
  userAnswerFr: string;
  targetGrammar?: string | null;
  speech?: { transcriptRaw: string; edited: boolean } | null;
}): Promise<CorrectOutcome> {
  try {
    const { data, error, response } = await supabase.functions.invoke('writing-practice', {
      body: { action: 'correct', ...input },
    });
    if (error) return { status: 'failed', error: await describeInvokeError(response) };
    if (!data?.ok) return { status: 'failed', error: data?.error ?? 'invalid_response' };
    return { status: 'success', correction: data.correction, aiSuggestedRating: data.aiSuggestedRating };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

export interface TranscribeOutcome {
  status: 'success' | 'failed';
  text?: string;
  /** 'no_speech' | 'daily_limit_exceeded' | HTTP/other detail */
  error?: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result ?? '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read_failed'));
    reader.readAsDataURL(blob);
  });
}

/** Server-side French speech-to-text of a finished recording (words as spoken, uncorrected). */
export async function transcribeAudio(input: {
  audio: Blob;
  durationMs: number | null;
  expressionFr?: string | null;
  pattern?: string | null;
}): Promise<TranscribeOutcome> {
  try {
    const audioBase64 = await blobToBase64(input.audio);
    const { data, error, response } = await supabase.functions.invoke('writing-practice', {
      body: {
        action: 'transcribe',
        audioBase64,
        mimeType: input.audio.type || 'audio/webm',
        durationMs: input.durationMs,
        expressionFr: input.expressionFr ?? null,
        pattern: input.pattern ?? null,
      },
    });
    if (error) return { status: 'failed', error: await describeInvokeError(response) };
    if (!data?.ok) return { status: 'failed', error: data?.error ?? 'invalid_response' };
    return { status: 'success', text: String(data.text ?? '') };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : 'unknown_error' };
  }
}
