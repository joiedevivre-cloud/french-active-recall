// Supabase Edge Function: shadowing
//
// Shadowing — 원어민 듣기. The media file never comes here whole: the browser
// sends the AUDIO of the original, decoded at 16 kHz mono and cut at quiet
// moments into pieces of <= 120 s, only when the learner taps "자동 받아쓰기".
// Playback, speed, A-B loops, repeats and recordings never call this function.
//
// Actions (POST JSON, Authorization: Bearer <user jwt>):
//   transcribe { audioBase64 (wav), durationSec, offsetSec, title?, previousText? }
//              -> { words[{w,s,e}], segments[{s,e,text,uncertain,reason}], model }
//   translate  { lines[{i, fr}] (<= 60), title? }          -> { items[{i, ko}] }
//   chunk      { sentences[{i, fr}] (<= 30) }              -> { sentences[{i, chunks[{fr,ko}]}], rejected[i] }
//   analyze    { sentence, previous?, next?, title? }      -> { analysis }
// The client saves every result in its own rows (RLS) and never asks twice.
//
// Gates: AI kill switch, daily + monthly money budget (shared), own daily caps
// (ai_rate_limits.daily_shadowing_stt_seconds / daily_shadowing_ai_calls),
// one request at a time per learner. The OpenAI key stays server-side.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { base64ByteLength } from '../_shared/transcribe.ts';
import { chatBody, costUsd } from '../_shared/openaiChat.ts';
import {
  ANALYZE_SCHEMA,
  ANALYZE_SYSTEM_PROMPT,
  CHUNK_SCHEMA,
  CHUNK_SYSTEM_PROMPT,
  SHADOWING_STT_MODEL_DEFAULT,
  STT_MAX_PIECE_BYTES,
  STT_MAX_PIECE_SECONDS,
  TRANSLATE_SCHEMA,
  TRANSLATE_SYSTEM_PROMPT,
  buildAnalyzeMessage,
  buildSttPrompt,
  buildTranslateMessage,
  cleanAnalysis,
  parseDiarizedJson,
  parseVerboseJson,
  sttCostUsd,
  validChunks,
  type ShadowingAnalysis,
} from '../_shared/shadowing.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY');
const STT_MODEL = Deno.env.get('SHADOWING_STT_MODEL') ?? SHADOWING_STT_MODEL_DEFAULT;
// translation / chunks: many short lines -> fast model; analysis: one line, needs the most care
const FAST_MODEL = Deno.env.get('SHADOWING_FAST_MODEL') ?? 'gpt-6-luna';
const ANALYZE_MODEL = Deno.env.get('SHADOWING_ANALYZE_MODEL') ?? 'gpt-6.1-terra';

// deno-lint-ignore no-explicit-any
type Json = any;
// deno-lint-ignore no-explicit-any
type Admin = SupabaseClient<any, 'public', any>;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return jsonResponse({ error: 'missing_authorization' }, 401);
  const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: userData, error: authError } = await authClient.auth.getUser(jwt);
  if (authError || !userData?.user) return jsonResponse({ error: 'invalid_or_expired_token' }, 401);
  const userId = userData.user.id;

  let body: Record<string, Json>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'invalid_json_body' }, 400);
  }
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) as unknown as Admin;
  const handlers: Record<string, (a: Admin, u: string, b: Record<string, Json>) => Promise<Response>> = {
    transcribe: handleTranscribe,
    translate: handleTranslate,
    chunk: handleChunk,
    analyze: handleAnalyze,
  };
  const h = handlers[String(body.action)];
  if (!h) return jsonResponse({ error: 'unknown_action' }, 400);
  try {
    return await h(admin, userId, body);
  } catch (err) {
    console.error('[shadowing] unhandled', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: 'internal_error', message: '예상치 못한 서버 오류가 발생했습니다.' }, 500);
  }
});

type Kind = 'stt' | 'text';

/** Kill switch, budgets, own caps, per-learner lock. On success the caller MUST release(). */
async function acquire(admin: Admin, userId: string, kind: Kind, sttSeconds = 0): Promise<{ error: Response } | { release: () => Promise<void> }> {
  const { data: config } = await admin.from('ai_system_config').select('*').eq('id', true).single();
  if (!config?.ai_enabled) return { error: jsonResponse({ error: 'ai_disabled', message: 'AI 기능이 현재 일시 중지되어 있습니다.' }, 503) };
  if (!OPENAI_API_KEY) return { error: jsonResponse({ error: 'openai_key_not_configured' }, 500) };
  const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
  if (!limits) return { error: jsonResponse({ error: 'rate_limits_not_provisioned' }, 500) };
  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from('ai_daily_usage').select('estimated_cost_usd, shadowing_stt_seconds, shadowing_ai_calls').eq('user_id', userId).eq('usage_date', today).maybeSingle();
  if ((usage?.estimated_cost_usd ?? 0) >= config.daily_budget_usd) return { error: jsonResponse({ error: 'daily_budget_exceeded' }, 429) };
  const month = `${today.slice(0, 7)}-01`;
  const { data: monthly } = await admin.from('ai_monthly_usage').select('estimated_cost_usd').eq('user_id', userId).eq('usage_month', month).maybeSingle();
  if ((monthly?.estimated_cost_usd ?? 0) >= config.monthly_budget_usd) return { error: jsonResponse({ error: 'monthly_budget_exceeded' }, 429) };
  if (kind === 'stt' && (usage?.shadowing_stt_seconds ?? 0) + sttSeconds > (limits.daily_shadowing_stt_seconds ?? 3600)) {
    return { error: jsonResponse({ error: 'daily_limit_exceeded', message: '오늘 자동 받아쓰기 가능 시간을 모두 사용했습니다.', used_seconds: usage?.shadowing_stt_seconds ?? 0, limit_seconds: limits.daily_shadowing_stt_seconds ?? 3600 }, 429) };
  }
  if (kind === 'text' && (usage?.shadowing_ai_calls ?? 0) >= (limits.daily_shadowing_ai_calls ?? 100)) {
    return { error: jsonResponse({ error: 'daily_limit_exceeded', message: '오늘 쉐도잉 AI 요청 한도를 모두 사용했습니다.' }, 429) };
  }
  await admin.rpc('sweep_stale_ai_locks', { p_max_age_seconds: 180 });
  const { error: lockError } = await admin.from('ai_active_requests').insert({ user_id: userId });
  if (lockError) return { error: jsonResponse({ error: 'concurrent_request_limit', message: '이전 요청이 아직 처리중입니다.' }, 429) };
  return { release: async () => void (await admin.from('ai_active_requests').delete().eq('user_id', userId)) };
}

async function book(admin: Admin, userId: string, o: { model: string; action: string; cost: number; sttSeconds?: number; inputTokens?: number; outputTokens?: number; durationMs: number; status?: 'completed' | 'failed'; reason?: string }) {
  if (o.status !== 'failed') await admin.rpc('increment_shadowing_usage', { p_user_id: userId, p_stt_seconds: Math.ceil(o.sttSeconds ?? 0), p_ai_calls: o.sttSeconds ? 0 : 1, p_cost_usd: o.cost });
  try {
    await admin.from('ai_usage_log').insert({
      user_id: userId,
      feature: 'shadowing',
      model: o.model,
      status: o.status ?? 'completed',
      input_tokens: o.inputTokens ?? null,
      output_tokens: o.outputTokens ?? null,
      audio_seconds: o.sttSeconds ?? null,
      estimated_cost_usd: o.status === 'failed' ? 0 : o.cost,
      call_count: 1,
      duration_ms: o.durationMs,
      action: o.action,
      rejection_reason: o.reason?.slice(0, 200) ?? null,
    });
  } catch {
    /* usage log is informational */
  }
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');

async function handleTranscribe(admin: Admin, userId: string, body: Record<string, Json>) {
  const audioBase64 = str(body.audioBase64, 6_000_000);
  const durationSec = Number(body.durationSec);
  const offsetSec = Number(body.offsetSec ?? 0);
  if (!audioBase64) return jsonResponse({ error: 'missing_audio' }, 400);
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > STT_MAX_PIECE_SECONDS + 1) return jsonResponse({ error: 'invalid_duration', message: `한 번에 ${STT_MAX_PIECE_SECONDS}초까지 보낼 수 있습니다.` }, 400);
  if (!Number.isFinite(offsetSec) || offsetSec < 0) return jsonResponse({ error: 'invalid_offset' }, 400);
  if (base64ByteLength(audioBase64) > STT_MAX_PIECE_BYTES) return jsonResponse({ error: 'audio_too_large' }, 413);

  const gate = await acquire(admin, userId, 'stt', Math.ceil(durationSec));
  if ('error' in gate) return gate.error;
  const started = Date.now();
  try {
    let bytes: Uint8Array;
    try {
      const bin = atob(audioBase64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      return jsonResponse({ error: 'invalid_audio_encoding' }, 400);
    }
    const diarize = STT_MODEL.includes('diarize');
    const form = new FormData();
    form.append('file', new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/wav' }), 'piece.wav');
    form.append('model', STT_MODEL);
    form.append('language', 'fr');
    if (diarize) {
      form.append('response_format', 'diarized_json');
      form.append('chunking_strategy', 'auto');
    } else {
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('timestamp_granularities[]', 'segment');
      form.append('temperature', '0');
      form.append('prompt', buildSttPrompt({ title: str(body.title, 200), previousText: str(body.previousText, 600) }));
    }
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${OPENAI_API_KEY}` }, body: form });
    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      console.error('[shadowing] transcribe_failed', response.status, errorBody.slice(0, 500));
      await book(admin, userId, { model: STT_MODEL, action: 'transcribe', cost: 0, durationMs: Date.now() - started, status: 'failed', reason: `openai_http_${response.status}` });
      return jsonResponse({ error: 'transcription_failed', message: `openai_http_${response.status}` }, 502);
    }
    const payload = await response.json();
    const out = diarize ? parseDiarizedJson(payload, offsetSec) : parseVerboseJson(payload, offsetSec);
    await book(admin, userId, { model: STT_MODEL, action: 'transcribe', cost: sttCostUsd(STT_MODEL, durationSec), sttSeconds: durationSec, durationMs: Date.now() - started });
    return jsonResponse({ ok: true, model: STT_MODEL, word_timestamps: !diarize, ...out });
  } catch (err) {
    console.error('[shadowing] transcribe_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: 'transcription_failed', message: String(err).slice(0, 300) }, 502);
  } finally {
    await gate.release();
  }
}

async function chat(model: string, system: string, user: string, schema: unknown, name: string, maxTokens: number): Promise<{ result: Json; inputTokens: number; outputTokens: number }> {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody({ model, system, user, schema, name, maxTokens })),
  });
  if (!response.ok) throw new Error(`openai_http_${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`);
  const payload = await response.json();
  const choice = payload.choices?.[0];
  if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new Error(`output_truncated: ${choice.finish_reason}`);
  return { result: JSON.parse(choice?.message?.content ?? '{}'), inputTokens: payload.usage?.prompt_tokens ?? 0, outputTokens: payload.usage?.completion_tokens ?? 0 };
}

/** acquire -> one chat call -> book -> release */
async function withText(admin: Admin, userId: string, action: string, model: string, run: () => Promise<{ response: Json; inputTokens: number; outputTokens: number }>) {
  const gate = await acquire(admin, userId, 'text');
  if ('error' in gate) return gate.error;
  const started = Date.now();
  try {
    const out = await run();
    await book(admin, userId, { model, action, cost: costUsd(model, out.inputTokens, out.outputTokens), inputTokens: out.inputTokens, outputTokens: out.outputTokens, durationMs: Date.now() - started });
    return jsonResponse({ ok: true, model, ...out.response });
  } catch (err) {
    const message = String(err);
    console.error(`[shadowing] ${action}_failed`, message);
    await book(admin, userId, { model, action, cost: 0, durationMs: Date.now() - started, status: 'failed', reason: message });
    return jsonResponse({ error: message.includes('output_truncated') ? 'output_truncated' : 'openai_call_failed', message: message.slice(0, 300) }, 502);
  } finally {
    await gate.release();
  }
}

async function handleTranslate(admin: Admin, userId: string, body: Record<string, Json>) {
  const lines = (Array.isArray(body.lines) ? body.lines : [])
    .map((l: Json) => ({ i: Number(l?.i), fr: str(l?.fr, 600).trim() }))
    .filter((l: { i: number; fr: string }) => Number.isInteger(l.i) && l.fr)
    .slice(0, 60);
  if (!lines.length) return jsonResponse({ error: 'no_lines' }, 400);
  return withText(admin, userId, 'translate', FAST_MODEL, async () => {
    const r = await chat(FAST_MODEL, TRANSLATE_SYSTEM_PROMPT, buildTranslateMessage(lines, str(body.title, 200)), TRANSLATE_SCHEMA, 'shadowing_translate', 6000);
    const known = new Set(lines.map((l: { i: number }) => l.i));
    const items = (r.result.items ?? []).filter((it: Json) => known.has(it?.i) && typeof it?.ko === 'string' && it.ko.trim()).map((it: Json) => ({ i: it.i, ko: it.ko.trim() }));
    return { response: { items, missing: lines.filter((l: { i: number }) => !items.some((it: { i: number }) => it.i === l.i)).map((l: { i: number }) => l.i) }, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  });
}

async function handleChunk(admin: Admin, userId: string, body: Record<string, Json>) {
  const sentences = (Array.isArray(body.sentences) ? body.sentences : [])
    .map((l: Json) => ({ i: Number(l?.i), fr: str(l?.fr, 600).trim() }))
    .filter((l: { i: number; fr: string }) => Number.isInteger(l.i) && l.fr)
    .slice(0, 30);
  if (!sentences.length) return jsonResponse({ error: 'no_sentences' }, 400);
  return withText(admin, userId, 'chunk', FAST_MODEL, async () => {
    const r = await chat(FAST_MODEL, CHUNK_SYSTEM_PROMPT, JSON.stringify({ sentences }), CHUNK_SCHEMA, 'shadowing_chunks', 8000);
    const ok: { i: number; chunks: { fr: string; ko: string }[] }[] = [];
    const rejected: number[] = [];
    for (const s of sentences) {
      const got = (r.result.sentences ?? []).find((x: Json) => x?.i === s.i);
      const chunks = (got?.chunks ?? []).map((c: Json) => ({ fr: str(c?.fr, 300).trim(), ko: str(c?.ko, 300).trim() }));
      // never accept chunks that change the original words
      if (validChunks(s.fr, chunks)) ok.push({ i: s.i, chunks });
      else rejected.push(s.i);
    }
    return { response: { sentences: ok, rejected }, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  });
}

async function handleAnalyze(admin: Admin, userId: string, body: Record<string, Json>) {
  const sentence = str(body.sentence, 600).trim();
  if (!sentence) return jsonResponse({ error: 'missing_sentence' }, 400);
  return withText(admin, userId, 'analyze', ANALYZE_MODEL, async () => {
    const r = await chat(ANALYZE_MODEL, ANALYZE_SYSTEM_PROMPT, buildAnalyzeMessage({ sentence, previous: str(body.previous, 300) || null, next: str(body.next, 300) || null, title: str(body.title, 200) || null }), ANALYZE_SCHEMA, 'shadowing_analysis', 4000);
    return { response: { analysis: cleanAnalysis(r.result as ShadowingAnalysis, sentence) }, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  });
}
