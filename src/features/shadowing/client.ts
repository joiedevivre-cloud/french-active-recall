// Calls to the `shadowing` Edge Function (speech-to-text, translation, chunks,
// analysis). The OpenAI key stays in the function's secrets.
import { supabase } from '@/lib/supabase';
import type { ShadowingAnalysis } from './types';
import type { SttSegment, Word } from './core/timing';

export type Outcome<T> = { ok: true; data: T } | { ok: false; error: string };

async function describeInvokeError(response: Response | undefined): Promise<string> {
  if (!response) return 'network_error';
  try {
    const body = (response.headers.get('content-type') ?? '').includes('application/json') ? await response.clone().json() : (await response.clone().text()).slice(0, 300);
    const code = typeof body === 'string' ? body : body?.error ?? '';
    const msg = typeof body === 'string' ? '' : body?.message ?? '';
    return `${code || `HTTP ${response.status}`}${msg ? `: ${msg}` : ''}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

async function call<T>(action: string, body: Record<string, unknown>): Promise<Outcome<T>> {
  try {
    const { data, error, response } = await supabase.functions.invoke('shadowing', { body: { action, ...body } });
    if (error) return { ok: false, error: await describeInvokeError(response) };
    if (!data?.ok) return { ok: false, error: data?.error ?? 'invalid_response' };
    return { ok: true, data: data as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

export function describeShadowingError(code: string): string {
  if (/ai_disabled/.test(code)) return 'AI 기능이 일시 중지되어 있어요. 스크립트 붙여넣기나 자막 파일은 계속 쓸 수 있어요.';
  if (/daily_limit/.test(code)) return code.includes(':') ? code.split(':').slice(1).join(':').trim() : '오늘 쉐도잉 AI 사용 한도를 다 썼어요.';
  if (/daily_budget|monthly_budget/.test(code)) return '오늘(이번 달) AI 예산을 다 썼어요.';
  if (/concurrent/.test(code)) return '이전 AI 요청을 처리 중이에요. 잠시 후 다시 시도해 주세요.';
  if (/openai_key_not_configured/.test(code)) return '서버에 AI 키가 설정되어 있지 않아요.';
  if (/audio_too_large|invalid_duration/.test(code)) return '오디오 조각이 너무 커요. 다시 시도해 주세요.';
  if (/openai_http_429/.test(code)) return 'AI 서비스 사용량이 초과되었거나 크레딧이 부족해요 (OpenAI 429).';
  if (/transcription_failed/.test(code)) return `음성 인식에 실패했어요 (${code}).`;
  if (/network_error|Failed to fetch/.test(code)) return '네트워크 오류예요. 연결을 확인해 주세요.';
  return `AI 요청이 실패했어요 (${code}).`;
}

export interface TranscribePiece {
  model: string;
  word_timestamps: boolean;
  text: string;
  words: Word[];
  segments: SttSegment[];
}

export const transcribePiece = (o: { audioBase64: string; durationSec: number; offsetSec: number; title?: string; previousText?: string }) => call<TranscribePiece>('transcribe', o);

export const translateLines = (lines: { i: number; fr: string }[], title?: string) => call<{ items: { i: number; ko: string }[]; missing: number[]; model: string }>('translate', { lines, title });

export const chunkSentences = (sentences: { i: number; fr: string }[]) => call<{ sentences: { i: number; chunks: { fr: string; ko: string }[] }[]; rejected: number[]; model: string }>('chunk', { sentences });

export const analyzeSentence = (o: { sentence: string; previous?: string | null; next?: string | null; title?: string | null }) => call<{ analysis: ShadowingAnalysis; model: string }>('analyze', o);
