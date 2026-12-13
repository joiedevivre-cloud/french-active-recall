// Supabase Edge Function: roleplay  (Simulation orale)
//
// One function, several actions of the same feature: analyze a textbook
// dialogue (text / images / PDF), generate application examples and
// variants, check a role-play answer, adapt a dialogue, evaluate a session,
// pronunciation notes, thematic vocabulary, the meaning of a tapped word.
//
// Same security scaffold as writing-practice: server-side JWT verification,
// global kill switch, 1 concurrent AI request per user, per-user daily cap
// (ai_rate_limits.daily_roleplay_calls) + daily/monthly budget, cost booked
// through increment_ai_usage. The OpenAI key never leaves this environment.
//
// Provenance: everything this function writes to the database is
// source_type='ai'. Textbook ("original") rows are only ever created by the
// learner confirming the analysis on the client.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  ADAPT_SCHEMA,
  ANALYZE_SCHEMA,
  CHECK_SCHEMA,
  CHECK_SYSTEM_PROMPT,
  CORRECTION_MODES,
  EVALUATE_SCHEMA,
  EVALUATE_SYSTEM_PROMPT,
  EXPLAIN_SCHEMA,
  EXPLAIN_SYSTEM_PROMPT,
  FEEDBACK_SCHEMA,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_SOURCE_CHARS,
  PRONUNCIATION_SCHEMA,
  PRONUNCIATION_SYSTEM_PROMPT,
  ROLEPLAY_MODEL_DEFAULT,
  VARIANTS_SCHEMA,
  VOCAB_SCHEMA,
  WORD_SCHEMA,
  WORD_SYSTEM_PROMPT,
  buildAdaptPrompt,
  buildAnalyzeSystemPrompt,
  buildExamplesPrompt,
  buildFeedbackSystemPrompt,
  buildVariantsPrompt,
  buildVocabPrompt,
  sanitizeEvaluation,
  sanitizeWordInfo,
  EXAMPLES_SCHEMA,
  EXAMPLES_SYSTEM_PROMPT,
  wordCacheKey,
  verbatimCheck,
  type CorrectionMode,
} from '../_shared/roleplay.ts';
import { base64ByteLength } from '../_shared/transcribe.ts';
import {
  REVIEW_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
  acceptance,
  buildReviewUserMessage,
  normalizeVerdicts,
  runValidatedExamples,
  summarizeRejections,
  toStoredReview,
  type PatternKinds,
} from '../_shared/exampleReview.ts';
import { OutputTruncatedError, chatBody, costUsd, type ReasoningEffort } from '../_shared/openaiChat.ts';
import {
  USAGE_PROFILE_SCHEMA,
  USAGE_PROFILE_CHECK_SCHEMA,
  USAGE_PROFILE_VERSION,
  buildVerifiedUsageProfile,
  profileBrief,
  usageCacheKey,
  type ProfileProvenance,
  type UsageProfile,
} from '../_shared/usageProfile.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY');
// Optional: a stronger model for reading textbook photos (e.g. gpt-4o). Default = the user's allowed model.
const VISION_MODEL = Deno.env.get('ROLEPLAY_VISION_MODEL') ?? null;

// Expressions variées: models per step (Supabase secrets override). Default gpt-6-luna for both:
// combination E2 of the 2026-12-12 small comparison (docs/deploy/2026-12-example-review-2/README.md).
const EXAMPLES_MODEL = Deno.env.get('ROLEPLAY_EXAMPLES_MODEL') ?? 'gpt-6-luna';
const REVIEW_MODEL = Deno.env.get('ROLEPLAY_REVIEW_MODEL') ?? 'gpt-6-luna';
// usage profile: built once per expression for every learner, so a stronger model is affordable
const PROFILE_MODEL = Deno.env.get('USAGE_PROFILE_MODEL') ?? 'gpt-4.1';
const PROFILE_CHECK_MODEL = Deno.env.get('USAGE_PROFILE_CHECK_MODEL') ?? 'gpt-6.1-terra';

// deno-lint-ignore no-explicit-any
type Json = any;
// No generated Database types in this repo: an untyped client (supabase-js
// otherwise infers every table as `never` and `deno check` fails).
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
    analyze: handleAnalyze,
    examples: handleExamples,
    reviewExamples: handleReviewExamples,
    replaceExample: handleReplaceExample,
    applyExampleProposal: handleApplyExampleProposal,
    discardExampleProposal: handleDiscardExampleProposal,
    variants: handleVariants,
    feedback: handleFeedback,
    check: handleCheck,
    adapt: handleAdapt,
    evaluate: handleEvaluate,
    pronunciation: handlePronunciation,
    vocab: handleVocab,
    explain: handleExplain,
    word: handleWord,
  };
  const h = handlers[String(body.action)];
  if (!h) return jsonResponse({ error: 'unknown_action' }, 400);
  try {
    return await h(admin, userId, body);
  } catch (err) {
    console.error('[roleplay] unhandled', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: 'internal_error', message: '예상치 못한 서버 오류가 발생했습니다.' }, 500);
  }
});

// ---------------------------------------------------------------------------
// shared scaffolding
// ---------------------------------------------------------------------------

/** Kill switch, per-user lock, daily call cap and budgets. On success the caller MUST release(). */
async function acquire(admin: Admin, userId: string): Promise<{ error: Response } | { model: string; release: () => Promise<void> }> {
  const { data: config } = await admin.from('ai_system_config').select('*').eq('id', true).single();
  if (!config?.ai_enabled) return { error: jsonResponse({ error: 'ai_disabled', message: 'AI 기능이 현재 일시 중지되어 있습니다.' }, 503) };
  if (!OPENAI_API_KEY) return { error: jsonResponse({ error: 'openai_key_not_configured' }, 500) };
  const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
  if (!limits) return { error: jsonResponse({ error: 'rate_limits_not_provisioned' }, 500) };

  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from('ai_daily_usage').select('estimated_cost_usd, conversation_turns_count').eq('user_id', userId).eq('usage_date', today).maybeSingle();
  if ((usage?.estimated_cost_usd ?? 0) >= config.daily_budget_usd) return { error: jsonResponse({ error: 'daily_budget_exceeded' }, 429) };
  const month = `${today.slice(0, 7)}-01`;
  const { data: monthly } = await admin.from('ai_monthly_usage').select('estimated_cost_usd').eq('user_id', userId).eq('usage_month', month).maybeSingle();
  if ((monthly?.estimated_cost_usd ?? 0) >= config.monthly_budget_usd) return { error: jsonResponse({ error: 'monthly_budget_exceeded' }, 429) };
  // roleplay calls are booked as conversation turns (shared counter with other conversation features)
  if ((usage?.conversation_turns_count ?? 0) >= (limits.daily_roleplay_calls ?? 150)) return { error: jsonResponse({ error: 'daily_limit_exceeded' }, 429) };

  await admin.rpc('sweep_stale_ai_locks', { p_max_age_seconds: 180 });
  const { error: lockError } = await admin.from('ai_active_requests').insert({ user_id: userId });
  if (lockError) return { error: jsonResponse({ error: 'concurrent_request_limit', message: '이전 요청이 아직 처리중입니다.' }, 429) };
  return {
    model: limits.allowed_models?.[0] ?? ROLEPLAY_MODEL_DEFAULT,
    release: async () => {
      await admin.from('ai_active_requests').delete().eq('user_id', userId);
    },
  };
}

async function book(
  admin: Admin,
  userId: string,
  model: string,
  tokens: { inputTokens: number; outputTokens: number; calls?: number; costUsd?: number },
  extra: { action?: string; durationMs?: number } = {}
) {
  // several models in one request (generation / review / profile): the summed cost is passed in
  const cost = tokens.costUsd ?? costUsd(model, tokens.inputTokens, tokens.outputTokens);
  await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_conversation_turns: 1 });
  // per-call record (model + tokens) like the other functions, so real usage can
  // be measured; 'conversation' is the ai_usage_log feature this role-play
  // belongs to. Logging must never fail the learner's request.
  try {
    await admin.from('ai_usage_log').insert({
      user_id: userId,
      feature: 'conversation',
      model,
      status: 'completed',
      input_tokens: tokens.inputTokens,
      output_tokens: tokens.outputTokens,
      estimated_cost_usd: cost,
      // 0027: per-request call count / time / action (null on older rows)
      call_count: tokens.calls ?? 1,
      duration_ms: extra.durationMs ?? null,
      action: extra.action ?? null,
    });
  } catch {
    /* usage log is informational */
  }
}

async function callOpenAI(opts: {
  model: string;
  system: string;
  user: string | Json[];
  schema: unknown;
  name: string;
  maxTokens: number;
  effort?: ReasoningEffort;
}): Promise<{ result: Json; inputTokens: number; outputTokens: number; model: string }> {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    // max_tokens vs max_completion_tokens + reasoning_effort depends on the model
    body: JSON.stringify(chatBody(opts)),
  });
  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw new Error(`openai_http_${response.status}: ${errorBody.slice(0, 400)}`);
  }
  const payload = await response.json();
  const choice = payload.choices?.[0];
  const content = choice?.message?.content;
  if (!content) throw new Error('openai_empty_response');
  if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new OutputTruncatedError(choice.finish_reason);
  return { result: JSON.parse(content), inputTokens: payload.usage?.prompt_tokens ?? 0, outputTokens: payload.usage?.completion_tokens ?? 0, model: opts.model };
}

/** acquire -> run -> book -> release, with uniform error responses. */
async function withAi(
  admin: Admin,
  userId: string,
  run: (model: string) => Promise<{ response: Json; tokens: { inputTokens: number; outputTokens: number; calls?: number; costUsd?: number }; model?: string; action?: string }>
) {
  const gate = await acquire(admin, userId);
  if ('error' in gate) return gate.error;
  const started = Date.now();
  try {
    const out = await run(gate.model);
    await book(admin, userId, out.model ?? gate.model, out.tokens, { action: out.action, durationMs: Date.now() - started });
    return jsonResponse({ ok: true, ...out.response });
  } catch (err) {
    const message = String(err);
    console.error('[roleplay] ai_call_failed', err instanceof Error ? err.stack ?? err.message : err);
    try {
      await admin.from('ai_usage_log').insert({ user_id: userId, feature: 'conversation', model: gate.model, status: 'failed', rejection_reason: message.slice(0, 200) });
    } catch {
      /* usage log is informational */
    }
    return jsonResponse({ error: message.includes('output_truncated') ? 'output_truncated' : 'openai_call_failed', message: message.slice(0, 300) }, 502);
  } finally {
    await gate.release();
  }
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');

async function ownedDialogue(admin: Admin, userId: string, dialogueId: string) {
  const { data } = await admin.from('dialogues').select('id, title, topic, category, roles').eq('id', dialogueId).eq('user_id', userId).maybeSingle();
  return data;
}

// ---------------------------------------------------------------------------
// analyze
// ---------------------------------------------------------------------------
async function handleAnalyze(admin: Admin, userId: string, body: Record<string, Json>) {
  const text = str(body.text, MAX_SOURCE_CHARS + 1);
  if (text.length > MAX_SOURCE_CHARS) return jsonResponse({ error: 'input_too_long' }, 400);
  const attachments: { kind: 'image' | 'pdf'; dataUrl: string; name: string }[] = Array.isArray(body.attachments) ? body.attachments : [];
  if (attachments.length > MAX_ATTACHMENTS) return jsonResponse({ error: 'too_many_attachments' }, 400);
  for (const a of attachments) {
    if (typeof a?.dataUrl !== 'string' || !/^data:(image\/(png|jpeg|webp|gif)|application\/pdf);base64,/.test(a.dataUrl)) return jsonResponse({ error: 'unsupported_attachment' }, 400);
    if (base64ByteLength(a.dataUrl.slice(a.dataUrl.indexOf(',') + 1)) > MAX_ATTACHMENT_BYTES) return jsonResponse({ error: 'attachment_too_large' }, 413);
  }
  if (!text.trim() && attachments.length === 0) return jsonResponse({ error: 'missing_source' }, 400);

  const hasImages = attachments.some((a) => a.kind === 'image');
  const hasPdf = attachments.some((a) => a.kind === 'pdf');
  const content: Json[] = [];
  if (text.trim()) content.push({ type: 'text', text: `SOURCE TEXT (pasted by the learner):\n${text}` });
  for (const a of attachments) {
    if (a.kind === 'pdf') content.push({ type: 'file', file: { filename: str(a.name, 120) || 'source.pdf', file_data: a.dataUrl } });
    else content.push({ type: 'image_url', image_url: { url: a.dataUrl, detail: 'high' } });
  }
  content.push({ type: 'text', text: 'Analyze this dialogue now.' });

  return withAi(admin, userId, async (model) => {
    const useModel = attachments.length && VISION_MODEL ? VISION_MODEL : model;
    const out = await callOpenAI({
      model: useModel,
      system: buildAnalyzeSystemPrompt({ hasImages, hasPdf }),
      user: content,
      schema: ANALYZE_SCHEMA,
      name: 'dialogue_analysis',
      maxTokens: 14000,
    });
    // Pasted text can be checked mechanically: a line not found in the source is flagged.
    const flags = text.trim() && attachments.length === 0 ? verbatimCheck(text, out.result.turns ?? []) : (out.result.turns ?? []).map((t: Json) => !!t.illegible || t.original_text === null);
    return { response: { analysis: out.result, needsVerification: flags, model: useModel }, tokens: out, model: useModel };
  });
}

// ---------------------------------------------------------------------------
// examples (stored, source_type='ai')
// ---------------------------------------------------------------------------
const EXAMPLE_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const EXAMPLE_TIME_BUDGET_MS = 100_000;

export interface AiMetrics {
  inputTokens: number;
  outputTokens: number;
  /** AI calls made for this request */
  calls: number;
  /** summed over the models used */
  costUsd: number;
}
const newMetrics = (): AiMetrics => ({ inputTokens: 0, outputTokens: 0, calls: 0, costUsd: 0 });
function addCall(metrics: AiMetrics, o: { inputTokens: number; outputTokens: number; model: string }) {
  metrics.inputTokens += o.inputTokens;
  metrics.outputTokens += o.outputTokens;
  metrics.calls += 1;
  metrics.costUsd += costUsd(o.model, o.inputTokens, o.outputTokens);
}

interface LoadedProfile {
  profile: UsageProfile;
  provenance: Pick<ProfileProvenance, 'profile_version' | 'verification_status' | 'model' | 'check_model'>;
  built: boolean;
}

/**
 * The shared usage profile of the expression (expression_usage_profiles,
 * 0028): read it, or build + cross-check it once for every learner. Built
 * from the expression text only. null = could not be built (the examples
 * are then generated and reviewed without it, never skipped).
 */
async function loadUsageProfile(admin: Admin, expressionFr: string, metrics: AiMetrics): Promise<LoadedProfile | null> {
  const key = usageCacheKey(expressionFr);
  const { data: row } = await admin
    .from('expression_usage_profiles')
    .select('profile, profile_version, verification_status, model, check_model')
    .eq('cache_key', key)
    .eq('profile_version', USAGE_PROFILE_VERSION)
    .is('invalidated_at', null)
    .maybeSingle();
  if (row?.profile) return { profile: row.profile, provenance: row, built: false };
  try {
    const out = await buildVerifiedUsageProfile({
      expressionFr,
      model: PROFILE_MODEL,
      checkModel: PROFILE_CHECK_MODEL,
      build: async (system, user) => {
        const r = await callOpenAI({ model: PROFILE_MODEL, system, user, schema: USAGE_PROFILE_SCHEMA, name: 'usage_profile', maxTokens: 5000 });
        addCall(metrics, r);
        return r.result;
      },
      check: async (system, user) => {
        const r = await callOpenAI({ model: PROFILE_CHECK_MODEL, system, user, schema: USAGE_PROFILE_CHECK_SCHEMA, name: 'usage_profile_check', maxTokens: 6000 });
        addCall(metrics, r);
        return r.result;
      },
    });
    if (!out) return null;
    const p = out.provenance;
    // a concurrent request may have stored it first: keep that one
    await admin.from('expression_usage_profiles').upsert(
      {
        cache_key: p.cache_key,
        profile_version: p.profile_version,
        expression_fr: expressionFr.trim().slice(0, 200),
        profile: out.profile,
        verification_status: p.verification_status,
        sources: p.sources,
        model: p.model,
        check_model: p.check_model,
        prompt_version: p.prompt_version,
        check_issues: p.check_issues,
        check_confidence: p.check_confidence,
      },
      { onConflict: 'cache_key,profile_version', ignoreDuplicates: true }
    );
    return { profile: out.profile, provenance: p, built: true };
  } catch (err) {
    console.error('[roleplay] usage_profile_failed', String(err).slice(0, 300));
    return null;
  }
}

const patternKindsOf = (p: UsageProfile | null): PatternKinds => Object.fromEntries((p?.error_patterns ?? []).map((e) => [e.pattern_id, e.kind]));
const profileMeta = (lp: LoadedProfile | null) =>
  lp ? { version: lp.provenance.profile_version, verification_status: lp.provenance.verification_status, built_now: lp.built } : { version: null, verification_status: 'unavailable', built_now: false };

/**
 * Generate -> independent Validate -> Regenerate (max 3) -> Final validate,
 * shared by examples / replaceExample. Generation and review follow the SAME
 * usage profile. Typical request = 2 calls: one batch generation of target + 2
 * candidates and one batch review (which also covers the comparison card).
 * Only rejected slots are regenerated; a wrong Korean alone is fixed, not
 * regenerated.
 */
function examplePipeline(model: string, metrics: AiMetrics, ke: Json, lp: LoadedProfile | null, opts: { level: string; topics: string[]; avoid: string[]; withContrast: boolean }) {
  let firstResult: Json | null = null;
  let contrastRaw: Json | null = null;
  const genModel = EXAMPLES_MODEL ?? model;
  const reviewModel = REVIEW_MODEL ?? model;
  const kinds = patternKindsOf(lp?.profile ?? null);
  const started = Date.now();
  const contrastItems = (): Json[] => (opts.withContrast && Array.isArray(firstResult?.contrast?.items) ? firstResult.contrast.items : []);
  const run = (target: number) =>
    runValidatedExamples({
      target,
      // Edge Functions stop at ~150 s: no new regeneration round after 100 s
      canContinue: () => Date.now() - started < EXAMPLE_TIME_BUDGET_MS,
      expression: ke.expression_fr,
      avoidTexts: opts.avoid,
      model: reviewModel,
      patternKinds: kinds,
      reviewExtra: { profile_version: lp?.provenance.profile_version ?? null, profile_status: lp?.provenance.verification_status ?? null },
      generate: async (need, kept, rejected) => {
        const first = firstResult === null;
        const out = await callOpenAI({
          model: genModel,
          system: EXAMPLES_SYSTEM_PROMPT,
          user: buildExamplesPrompt({
            expressionFr: ke.expression_fr,
            structure: ke.structure,
            sourceSentence: ke.source_sentence_fr,
            meaningKo: ke.expression_ko,
            level: opts.level,
            topics: opts.topics,
            avoid: [...opts.avoid, ...kept.map((k) => k.text_fr)],
            count: need,
            withContrast: first && opts.withContrast,
            profileText: lp ? profileBrief(lp.profile) : null,
            rejected: rejected.filter((r) => r.status !== 'filtered'),
          }),
          schema: EXAMPLES_SCHEMA,
          name: 'roleplay_examples',
          maxTokens: 4500,
        });
        addCall(metrics, out);
        if (first) firstResult = out.result;
        return (Array.isArray(out.result.examples) ? out.result.examples : []).filter((e: Json) => typeof e?.text_fr === 'string');
      },
      review: async (candidates, kept) => {
        // the comparison card's sentences ride along in the FIRST review call
        const extra = contrastRaw === null ? contrastItems() : [];
        const all = [...candidates, ...extra.map((c) => ({ text_fr: c.example_fr, text_ko: c.example_ko, expression: c.expression_fr, structure_fr: c.structure_fr }))];
        const out = await callOpenAI({
          model: reviewModel,
          system: REVIEW_SYSTEM_PROMPT,
          user: buildReviewUserMessage({
            meaningKo: ke.expression_ko,
            construction: ke.structure,
            profileText: lp ? profileBrief(lp.profile, { forReview: true }) : null,
            candidates: all,
            existing: [...opts.avoid, ...kept.map((k) => k.text_fr)],
          }),
          schema: REVIEW_SCHEMA,
          name: 'example_review',
          maxTokens: 5000,
        });
        addCall(metrics, out);
        if (contrastRaw === null) {
          const n = candidates.length;
          const items: Json[] = Array.isArray(out.result?.items) ? out.result.items : [];
          contrastRaw = { items: items.filter((x) => x.index > n && x.index <= n + extra.length).map((x) => ({ ...x, index: x.index - n })) };
        }
        return out.result;
      },
    });
  return {
    run,
    reviewModel,
    kinds,
    first: () => firstResult,
    /** verdicts for the comparison card (null when no review call happened) */
    contrastVerdicts: (count: number) => (contrastRaw ? normalizeVerdicts(contrastRaw, count) : null),
  };
}

const KE_COLUMNS = 'id, expression_fr, expression_ko, structure, source_sentence_fr';

// ---------------------------------------------------------------------------
// examples (stored, source_type='ai'): only sentences that passed the review
// ---------------------------------------------------------------------------
async function handleExamples(admin: Admin, userId: string, body: Record<string, Json>) {
  const keyId = str(body.keyExpressionId, 64);
  const { data: ke } = await admin.from('key_expressions').select(KE_COLUMNS).eq('id', keyId).eq('user_id', userId).maybeSingle();
  if (!ke) return jsonResponse({ error: 'key_expression_not_found' }, 404);
  const level = EXAMPLE_LEVELS.includes(body.level) ? body.level : 'B1';
  const topics: string[] = Array.isArray(body.topics) ? body.topics.map((t: unknown) => str(t, 40)).filter(Boolean).slice(0, 6) : [];
  const count = Math.max(1, Math.min(6, Number(body.count) || 5));
  const { data: existing } = await admin.from('roleplay_examples').select('text_fr').eq('key_expression_id', keyId).eq('user_id', userId).limit(80);
  const avoid = (existing ?? []).map((r: Json) => r.text_fr);

  return withAi(admin, userId, async (model) => {
    const started = Date.now();
    const metrics = newMetrics();
    const lp = await loadUsageProfile(admin, ke.expression_fr, metrics);
    const pipe = examplePipeline(model, metrics, ke, lp, { level, topics, avoid, withContrast: body.withContrast === true });
    const result = await pipe.run(count);
    const first = pipe.first() as Json | null;
    const now = new Date().toISOString();
    const rows: Json[] = result.examples.map((e) => ({
      user_id: userId,
      key_expression_id: keyId,
      kind: 'application',
      text_fr: String(e.text_fr).trim(),
      text_ko: (e.text_ko ?? '').trim(),
      structure: (e.structure_fr ?? '').trim().slice(0, 160) || null,
      level: EXAMPLE_LEVELS.includes(e.cefr_level) ? e.cefr_level : level,
      topic: (e.topic ?? '').trim().slice(0, 60) || null,
      is_quebec: e.is_quebec === true,
      source_type: 'ai',
      review_status: e.review.status,
      review: e.review,
      reviewed_at: now,
      details: { expression_span: (e.expression_span ?? '').slice(0, 120), sense_id: e.review.sense_id || e.sense_id || null },
    }));

    // comparison card: reviewed in the same review call; failed sentences are not saved
    let contrastDropped = 0;
    const items: Json[] = body.withContrast === true && Array.isArray(first?.contrast?.items) ? first.contrast.items : [];
    if (items.length) {
      const verdicts = pipe.contrastVerdicts(items.length) ?? normalizeVerdicts({ items: [] }, items.length);
      items.forEach((c, i) => {
        const a = acceptance(verdicts[i], pipe.kinds);
        if (!a.accepted) return void contrastDropped++;
        rows.push({
          user_id: userId,
          key_expression_id: keyId,
          kind: 'contrast',
          text_fr: c.example_fr,
          text_ko: a.fixedKo ?? c.example_ko,
          structure: c.structure_fr || null,
          usage_ko: c.usage_ko || null,
          register_ko: c.register_ko || null,
          difference_ko: c.difference_ko || null,
          level,
          topic: first.contrast.title_ko,
          is_quebec: c.variety === 'quebec',
          source_type: 'ai',
          review_status: 'pass',
          review: toStoredReview(verdicts[i], pipe.reviewModel, a.fixedKo ? { ko_fixed: true } : {}, pipe.kinds),
          reviewed_at: now,
          details: { expression_fr: c.expression_fr, meaning_ko: c.meaning_ko, common_error_ko: c.common_error_ko, variety: c.variety },
        });
      });
    }

    const { data: inserted, error } = rows.length ? await admin.from('roleplay_examples').insert(rows).select('*') : { data: [], error: null };
    if (error) throw new Error(`examples_insert_failed: ${error.message}`);
    return {
      response: {
        examples: inserted,
        meta: {
          requested: count,
          kept: result.examples.length,
          shortfall: result.shortfall,
          regenerations: result.regenerations,
          rejected: result.rejected.length,
          rejected_summary: summarizeRejections(result.rejected),
          contrast_dropped: contrastDropped,
          topic_fit: first?.topic_fit ?? null,
          profile: profileMeta(lp),
          truncation_retries: result.truncationRetries,
          ai_calls: metrics.calls,
          duration_ms: Date.now() - started,
        },
      },
      tokens: metrics,
      action: 'examples',
    };
  });
}

async function handleReviewExamples(admin: Admin, userId: string, body: Record<string, Json>) {
  const keyId = str(body.keyExpressionId, 64);
  const { data: ke } = await admin.from('key_expressions').select('id, expression_fr, expression_ko, structure').eq('id', keyId).eq('user_id', userId).maybeSingle();
  if (!ke) return jsonResponse({ error: 'key_expression_not_found' }, 404);
  const ids: string[] = Array.isArray(body.exampleIds) ? body.exampleIds.map((x: unknown) => str(x, 64)).filter(Boolean).slice(0, 20) : [];
  let q = admin.from('roleplay_examples').select('*').eq('key_expression_id', keyId).eq('user_id', userId).eq('source_type', 'ai');
  if (ids.length) q = q.in('id', ids);
  const { data: rows } = await q.order('created_at').limit(20);
  const list: Json[] = rows ?? [];
  if (!list.length) return jsonResponse({ ok: true, examples: [], skipped: 'no_ai_examples' });

  return withAi(admin, userId, async (model) => {
    const metrics = newMetrics();
    const lp = await loadUsageProfile(admin, ke.expression_fr, metrics);
    const kinds = patternKindsOf(lp?.profile ?? null);
    const reviewModel = REVIEW_MODEL ?? model;
    const out = await callOpenAI({
      model: reviewModel,
      system: REVIEW_SYSTEM_PROMPT,
      user: buildReviewUserMessage({
        meaningKo: ke.expression_ko,
        construction: ke.structure,
        profileText: lp ? profileBrief(lp.profile, { forReview: true }) : null,
        candidates: list.map((r) => ({ text_fr: r.text_fr, text_ko: r.text_ko ?? '', expression: r.kind === 'contrast' ? r.details?.expression_fr ?? ke.expression_fr : ke.expression_fr, structure_fr: r.structure ?? '', cefr_level: r.level ?? '' })),
      }),
      schema: REVIEW_SCHEMA,
      name: 'example_review',
      maxTokens: 6000,
    });
    addCall(metrics, out);
    const verdicts = normalizeVerdicts(out.result, list.length);
    const reviewExtra = { profile_version: lp?.provenance.profile_version ?? null, profile_status: lp?.provenance.verification_status ?? null };
    const now = new Date().toISOString();
    const updated: Json[] = [];
    for (const [i, r] of list.entries()) {
      // keep the record of an earlier replacement
      // keep the record of an earlier replacement and any proposal waiting for the learner
      // the French is reviewed, never changed here; a Korean fix is only proposed (corrected_ko), not applied
      const review = { ...toStoredReview(verdicts[i], reviewModel, { ...reviewExtra, ...(r.review?.previous ? { previous: r.review.previous } : {}) }, kinds), ...(r.review?.proposal ? { proposal: r.review.proposal } : {}) };
      if (review.status === 'pass' && verdicts[i].checks.ko_match !== 'ok') {
        review.status = 'revise'; // French fine, Korean differs: shown as 수정 권장 with the fix, not silently changed
        review.corrected_ko = verdicts[i].ko_fixed || verdicts[i].ko_independent;
        review.reason_ko = review.reason_ko || '프랑스어는 맞지만 한국어 번역이 프랑스어 의미와 다릅니다.';
      }
      const { data } = await admin.from('roleplay_examples').update({ review_status: review.status, review, reviewed_at: now }).eq('id', r.id).eq('user_id', userId).select('*').maybeSingle();
      if (data) updated.push(data);
    }
    return { response: { examples: updated, meta: { ai_calls: metrics.calls, profile: profileMeta(lp) } }, tokens: metrics, action: 'reviewExamples' };
  });
}

// ---------------------------------------------------------------------------
// replaceExample: "잘못된 예문 다시 생성" -- makes a PROPOSAL only (stored in
// review.proposal, server side). The sentence changes only when the learner
// has seen the comparison and confirms (applyExampleProposal). Same row: id,
// listening count, everything else kept.
// ---------------------------------------------------------------------------
async function handleReplaceExample(admin: Admin, userId: string, body: Record<string, Json>) {
  const exampleId = str(body.exampleId, 64);
  const { data: row } = await admin.from('roleplay_examples').select('*').eq('id', exampleId).eq('user_id', userId).maybeSingle();
  if (!row) return jsonResponse({ error: 'example_not_found' }, 404);
  if (row.source_type !== 'ai' || row.kind !== 'application') return jsonResponse({ error: 'not_replaceable' }, 400);
  const { data: ke } = await admin.from('key_expressions').select(KE_COLUMNS).eq('id', row.key_expression_id).eq('user_id', userId).maybeSingle();
  if (!ke) return jsonResponse({ error: 'key_expression_not_found' }, 404);
  const { data: siblings } = await admin.from('roleplay_examples').select('text_fr').eq('key_expression_id', ke.id).eq('user_id', userId).neq('id', row.id).limit(80);
  const avoid = (siblings ?? []).map((r: Json) => r.text_fr);
  const level = EXAMPLE_LEVELS.includes(body.level) ? body.level : EXAMPLE_LEVELS.includes(row.level) ? row.level : 'B1';

  return withAi(admin, userId, async (model) => {
    const started = Date.now();
    const metrics = newMetrics();
    const lp = await loadUsageProfile(admin, ke.expression_fr, metrics);
    const kinds = patternKindsOf(lp?.profile ?? null);
    const reviewModel = REVIEW_MODEL ?? model;
    const reviewExtra = { profile_version: lp?.provenance.profile_version ?? null, profile_status: lp?.provenance.verification_status ?? null };
    let proposal: Json | null = null;

    // 1. the reviewer's own correction, if it passes a fresh review
    const corrected = row.review?.corrected_fr?.trim();
    if (corrected && corrected !== row.text_fr) {
      const out = await callOpenAI({
        model: reviewModel,
        system: REVIEW_SYSTEM_PROMPT,
        user: buildReviewUserMessage({
          meaningKo: ke.expression_ko,
          construction: ke.structure,
          profileText: lp ? profileBrief(lp.profile, { forReview: true }) : null,
          candidates: [{ text_fr: corrected, text_ko: row.review.corrected_ko ?? '', expression: ke.expression_fr, structure_fr: row.structure ?? '' }],
          existing: avoid,
        }),
        schema: REVIEW_SCHEMA,
        name: 'example_review',
        maxTokens: 2000,
      });
      addCall(metrics, out);
      const v = normalizeVerdicts(out.result, 1)[0];
      const a = acceptance(v, kinds);
      if (a.accepted) {
        proposal = { text_fr: corrected, text_ko: a.fixedKo ?? row.review.corrected_ko ?? '', structure_fr: row.structure ?? '', cefr_level: v.cefr_estimate || row.level || level, topic: row.topic ?? '', expression_span: '', is_quebec: row.is_quebec, review: toStoredReview(v, reviewModel, { ...reviewExtra, ...(a.fixedKo ? { ko_fixed: true } : {}) }, kinds), source: 'reviewer_correction' };
      }
    }
    // 2. otherwise a new sentence through the full pipeline
    let meta: Json = null;
    if (!proposal) {
      const pipe = examplePipeline(model, metrics, ke, lp, { level, topics: row.topic ? [row.topic] : [], avoid: [...avoid, row.text_fr], withContrast: false });
      const result = await pipe.run(1);
      meta = { regenerations: result.regenerations, rejected_summary: summarizeRejections(result.rejected) };
      const e = result.examples[0];
      if (e) proposal = { text_fr: e.text_fr, text_ko: e.text_ko, structure_fr: e.structure_fr, cefr_level: e.cefr_level, topic: e.topic, expression_span: e.expression_span, is_quebec: e.is_quebec, review: e.review, source: 'regenerated' };
    }
    meta = { ...(meta ?? {}), ai_calls: metrics.calls, duration_ms: Date.now() - started };
    if (!proposal) {
      return { response: { proposed: false, example: row, meta, message: '검수 기준을 통과한 새 문장을 만들지 못해 기존 문장을 그대로 두었습니다.' }, tokens: metrics, action: 'replaceExample' };
    }
    const { data: updated, error } = await admin
      .from('roleplay_examples')
      .update({ review: { ...(row.review ?? {}), proposal: { ...proposal, created_at: new Date().toISOString() } } })
      .eq('id', row.id)
      .eq('user_id', userId)
      .select('*')
      .single();
    if (error) throw new Error(`example_update_failed: ${error.message}`);
    return { response: { proposed: true, example: updated, meta }, tokens: metrics, action: 'replaceExample' };
  });
}

// ---------------------------------------------------------------------------
// applyExampleProposal / discardExampleProposal: no AI call
// ---------------------------------------------------------------------------
async function handleApplyExampleProposal(admin: Admin, userId: string, body: Record<string, Json>) {
  const exampleId = str(body.exampleId, 64);
  const { data: row } = await admin.from('roleplay_examples').select('*').eq('id', exampleId).eq('user_id', userId).maybeSingle();
  if (!row) return jsonResponse({ error: 'example_not_found' }, 404);
  const p = row.review?.proposal;
  if (!p?.text_fr) return jsonResponse({ error: 'no_proposal' }, 409);
  const { proposal: _drop, ...oldReview } = row.review ?? {};
  const { data: updated, error } = await admin
    .from('roleplay_examples')
    .update({
      text_fr: String(p.text_fr).trim(),
      text_ko: String(p.text_ko ?? '').trim(),
      structure: String(p.structure_fr ?? '').trim().slice(0, 160) || null,
      level: EXAMPLE_LEVELS.includes(p.cefr_level) ? p.cefr_level : row.level,
      topic: String(p.topic ?? '').trim().slice(0, 60) || row.topic,
      is_quebec: p.is_quebec === true,
      review_status: 'pass',
      review: { ...p.review, previous: { text_fr: row.text_fr, text_ko: row.text_ko, reason_ko: oldReview.reason_ko ?? '', status: row.review_status } },
      reviewed_at: new Date().toISOString(),
      details: { ...(row.details ?? {}), expression_span: String(p.expression_span ?? '').slice(0, 120) },
    })
    .eq('id', row.id)
    .eq('user_id', userId)
    .select('*')
    .single();
  if (error) return jsonResponse({ error: 'example_update_failed', message: error.message }, 500);
  return jsonResponse({ ok: true, example: updated });
}

async function handleDiscardExampleProposal(admin: Admin, userId: string, body: Record<string, Json>) {
  const exampleId = str(body.exampleId, 64);
  const { data: row } = await admin.from('roleplay_examples').select('id, review').eq('id', exampleId).eq('user_id', userId).maybeSingle();
  if (!row) return jsonResponse({ error: 'example_not_found' }, 404);
  const { proposal: _drop, ...rest } = row.review ?? {};
  const { data: updated } = await admin.from('roleplay_examples').update({ review: row.review ? rest : null }).eq('id', row.id).eq('user_id', userId).select('*').single();
  return jsonResponse({ ok: true, example: updated });
}

// ---------------------------------------------------------------------------
// variants (stored, source_type='ai')
// ---------------------------------------------------------------------------
async function handleVariants(admin: Admin, userId: string, body: Record<string, Json>) {
  const turnId = str(body.turnId, 64);
  const { data: turn } = await admin.from('dialogue_turns').select('id, dialogue_id, sequence, original_text, corrected_text').eq('id', turnId).eq('user_id', userId).maybeSingle();
  if (!turn) return jsonResponse({ error: 'turn_not_found' }, 404);
  const lineFr = turn.corrected_text || turn.original_text;
  if (!lineFr) return jsonResponse({ error: 'turn_has_no_text' }, 400);
  const { data: prev } = await admin
    .from('dialogue_turns')
    .select('original_text, corrected_text, is_question')
    .eq('dialogue_id', turn.dialogue_id)
    .lt('sequence', turn.sequence)
    .order('sequence', { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: existing } = await admin.from('roleplay_examples').select('text_fr').eq('turn_id', turnId).eq('user_id', userId).limit(60);
  const count = Math.max(2, Math.min(6, Number(body.count) || 4));

  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({
      model,
      system: 'You teach natural spoken French. Output JSON only.',
      user: buildVariantsPrompt({ questionFr: prev ? prev.corrected_text || prev.original_text : null, lineFr, count, avoid: (existing ?? []).map((r: Json) => r.text_fr) }),
      schema: VARIANTS_SCHEMA,
      name: 'line_variants',
      maxTokens: 2500,
    });
    const rows = (out.result.variants as Json[]).map((v) => ({
      user_id: userId,
      turn_id: turnId,
      kind: 'variant',
      text_fr: v.text_fr,
      text_ko: v.text_ko,
      structure: v.structure,
      usage_ko: v.usage_ko,
      register_ko: v.register_ko,
      difference_ko: v.difference_ko,
      level: v.level,
      is_quebec: !!v.is_quebec,
      source_type: 'ai',
    }));
    const { data: inserted, error } = await admin.from('roleplay_examples').insert(rows).select('*');
    if (error) throw new Error(`variants_insert_failed: ${error.message}`);
    return { response: { variants: inserted }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// feedback: one role-play answer (not stored here; the client stores the answer row with it)
// ---------------------------------------------------------------------------
async function handleFeedback(admin: Admin, userId: string, body: Record<string, Json>) {
  const answer = str(body.answer, 2000).trim();
  if (!answer) return jsonResponse({ error: 'missing_answer' }, 400);
  const mode: CorrectionMode = CORRECTION_MODES.includes(body.correctionMode) ? body.correctionMode : 'important';
  const payload = {
    situation: str(body.situation, 600),
    learner_role: str(body.userRole, 80),
    other_person_said: str(body.promptFr, 1000),
    textbook_line_for_this_turn: str(body.expectedFr, 1000) || null,
    key_expressions: Array.isArray(body.keyExpressions) ? body.keyExpressions.map((k: unknown) => str(k, 120)).slice(0, 30) : [],
    learner_answer: answer,
  };
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({ model, system: buildFeedbackSystemPrompt(mode), user: JSON.stringify(payload), schema: FEEDBACK_SCHEMA, name: 'roleplay_feedback', maxTokens: 1500 });
    return { response: { feedback: out.result }, tokens: out };
  });
}

async function handleCheck(admin: Admin, userId: string, body: Record<string, Json>) {
  const sentence = str(body.sentence, 1500).trim();
  if (!sentence) return jsonResponse({ error: 'missing_sentence' }, 400);
  const payload = { target_expression: str(body.target, 200), task_ko: str(body.taskKo, 600), learner_sentence: sentence };
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({ model, system: CHECK_SYSTEM_PROMPT, user: JSON.stringify(payload), schema: CHECK_SCHEMA, name: 'sentence_check', maxTokens: 900 });
    return { response: { check: out.result }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// adapt (Mode 5)
// ---------------------------------------------------------------------------
async function handleAdapt(admin: Admin, userId: string, body: Record<string, Json>) {
  const dialogueId = str(body.dialogueId, 64);
  const d = await ownedDialogue(admin, userId, dialogueId);
  if (!d) return jsonResponse({ error: 'dialogue_not_found' }, 404);
  const aiRole = str(body.aiRole, 8);
  const { data: turns } = await admin.from('dialogue_turns').select('id, speaker_key, original_text, corrected_text, sequence').eq('dialogue_id', dialogueId).order('sequence');
  const { data: kes } = await admin.from('key_expressions').select('expression_fr').eq('dialogue_id', dialogueId).limit(40);
  const roles = (d.roles ?? []) as Json[];
  const label = (k: string) => roles.find((r) => r.key === k)?.role_label ?? k;
  const userRole = roles.find((r) => r.key !== aiRole)?.key ?? 'B';
  const extra = Math.max(0, Math.min(6, Number(body.extraCount) || 0));
  const payload = {
    topic: d.topic,
    key_expressions: (kes ?? []).map((k: Json) => k.expression_fr),
    dialogue: (turns ?? []).map((t: Json) => ({ turn_id: t.id, speaker: label(t.speaker_key), is_ai_line: t.speaker_key === aiRole, text: t.corrected_text || t.original_text })),
    adapt_turn_ids: (turns ?? []).filter((t: Json) => t.speaker_key === aiRole).map((t: Json) => t.id),
  };
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({
      model,
      system: buildAdaptPrompt({ aiRoleLabel: label(aiRole), userRoleLabel: label(userRole), extraCount: extra }),
      user: JSON.stringify(payload),
      schema: ADAPT_SCHEMA,
      name: 'adapted_dialogue',
      maxTokens: 4000,
    });
    // keep only turn ids that really are AI-role turns of this dialogue
    const allowed = new Set(payload.adapt_turn_ids);
    out.result.turns = (out.result.turns as Json[]).filter((t) => allowed.has(t.turn_id));
    return { response: { adaptation: out.result }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// evaluate
// ---------------------------------------------------------------------------
async function handleEvaluate(admin: Admin, userId: string, body: Record<string, Json>) {
  const sessionId = str(body.sessionId, 64);
  const { data: session } = await admin.from('roleplay_sessions').select('id, dialogue_id, user_role, ai_role, mode, state, status').eq('id', sessionId).eq('user_id', userId).maybeSingle();
  if (!session) return jsonResponse({ error: 'session_not_found' }, 404);
  const d = await ownedDialogue(admin, userId, session.dialogue_id);
  const { data: turns } = await admin.from('dialogue_turns').select('id, speaker_key, original_text, corrected_text, sequence').eq('dialogue_id', session.dialogue_id).order('sequence');
  const { data: answers } = await admin
    .from('roleplay_answers')
    .select('prompt_fr, answer_text, hint_level, turn_id, context_kind, self_corrected, memorization_score')
    .eq('session_id', sessionId)
    .eq('user_id', userId)
    .order('created_at')
    .limit(80);
  const { data: kes } = await admin.from('key_expressions').select('expression_fr').eq('dialogue_id', session.dialogue_id).limit(40);
  if (!answers?.length) return jsonResponse({ error: 'no_answers_to_evaluate' }, 400);
  const st = (session.state ?? {}) as Json;
  const reqQ: string[] = st.requiredQuestionIds ?? [];
  const reqT: string[] = st.requiredTurnIds ?? [];
  const doneQ = new Set<string>(st.completedQuestionIds ?? []);
  const doneT = new Set<string>(st.completedTurnIds ?? []);
  // "new situation" evidence: answers to adapted / AI-added questions, or clearly not a recitation of the line
  const novelAnswers = answers.filter((a: Json) => (a.context_kind && a.context_kind !== 'original') || (typeof a.memorization_score === 'number' && a.memorization_score < 0.5)).length;
  const payload = {
    acoustic_analysis: false,
    topic: d?.topic,
    learner_role: session.user_role,
    mode: session.mode,
    end_reason: session.status,
    required_items_total: reqQ.length,
    required_items_completed: reqQ.filter((id) => doneQ.has(id)).length,
    required_lines_total: reqT.length,
    required_lines_completed: reqT.filter((id) => doneT.has(id)).length,
    novel_answers_count: novelAnswers,
    textbook_dialogue: (turns ?? []).map((t: Json) => `${t.speaker_key}: ${t.corrected_text || t.original_text || '[확인 필요]'}`),
    key_expressions: (kes ?? []).map((k: Json) => k.expression_fr),
    learner_answers: answers.map((a: Json) => ({ other_person_said: a.prompt_fr, learner: a.answer_text, hint_level: a.hint_level, context: a.context_kind ?? 'original', self_corrected: !!a.self_corrected })),
  };
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({ model, system: EVALUATE_SYSTEM_PROMPT, user: JSON.stringify(payload), schema: EVALUATE_SCHEMA, name: 'roleplay_evaluation', maxTokens: 4000 });
    const evaluation = sanitizeEvaluation(out.result, { acousticAnalysis: false, novelAnswers });
    await admin.from('roleplay_sessions').update({ evaluation }).eq('id', sessionId).eq('user_id', userId);
    return { response: { evaluation }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// pronunciation (stored on the dialogue as AI reference data)
// ---------------------------------------------------------------------------
async function handlePronunciation(admin: Admin, userId: string, body: Record<string, Json>) {
  const dialogueId = str(body.dialogueId, 64);
  const d = await ownedDialogue(admin, userId, dialogueId);
  if (!d) return jsonResponse({ error: 'dialogue_not_found' }, 404);
  const words: string[] = Array.isArray(body.words) ? body.words.map((w: unknown) => str(w, 80)).filter(Boolean).slice(0, 20) : [];
  if (!words.length) return jsonResponse({ error: 'missing_words' }, 400);
  const { data: turns } = await admin.from('dialogue_turns').select('original_text, corrected_text').eq('dialogue_id', dialogueId).order('sequence');
  const lines = (turns ?? []).map((t: Json) => t.corrected_text || t.original_text).filter(Boolean);
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({
      model,
      system: PRONUNCIATION_SYSTEM_PROMPT,
      user: JSON.stringify({ words, dialogue_lines: lines }),
      schema: PRONUNCIATION_SCHEMA,
      name: 'pronunciation_notes',
      maxTokens: 3000,
    });
    const linesSet = new Set(lines);
    // example_fr must be a real dialogue line; anything else is dropped rather than shown as "from the dialogue"
    const notes = (out.result.words as Json[]).map((w) => ({ ...w, example_fr: w.example_fr && linesSet.has(w.example_fr) ? w.example_fr : null, source_type: 'ai' }));
    const { data: cur } = await admin.from('dialogues').select('pronunciation').eq('id', dialogueId).single();
    const merged = [...((cur?.pronunciation ?? []) as Json[]).filter((p) => !notes.some((n) => n.word === p.word)), ...notes];
    await admin.from('dialogues').update({ pronunciation: merged }).eq('id', dialogueId).eq('user_id', userId);
    return { response: { pronunciation: merged }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// vocab (stored, source_type='ai')
// ---------------------------------------------------------------------------
async function handleVocab(admin: Admin, userId: string, body: Record<string, Json>) {
  const topic = str(body.topic, 120).trim();
  const categoryKey = str(body.categoryKey, 60).trim();
  if (!topic || !categoryKey) return jsonResponse({ error: 'missing_topic' }, 400);
  const existing: string[] = Array.isArray(body.existing) ? body.existing.map((e: unknown) => str(e, 80)).slice(0, 80) : [];
  // service-role writes bypass RLS: only link a dialogue the caller owns
  const requested = typeof body.dialogueId === 'string' ? str(body.dialogueId, 64) : null;
  const dialogueId = requested && (await ownedDialogue(admin, userId, requested)) ? requested : null;
  if (requested && !dialogueId) return jsonResponse({ error: 'dialogue_not_found' }, 404);
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({ model, system: 'You build thematic French vocabulary lists. Output JSON only.', user: buildVocabPrompt(topic, existing), schema: VOCAB_SCHEMA, name: 'thematic_vocab', maxTokens: 5000 });
    const rows = (out.result.items as Json[]).map((i) => ({
      user_id: userId,
      category_key: categoryKey,
      category_label: out.result.category_label || topic,
      section: i.section,
      text_fr: i.text_fr,
      text_ko: i.text_ko,
      example_fr: i.example_fr,
      example_ko: i.example_ko,
      source_type: 'ai',
      dialogue_id: dialogueId,
    }));
    const { data: inserted, error } = await admin.from('thematic_vocabulary').insert(rows).select('*');
    if (error) throw new Error(`vocab_insert_failed: ${error.message}`);
    return { response: { items: inserted, categoryLabel: out.result.category_label }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// explain (Korean question during a role-play; nothing stored)
// ---------------------------------------------------------------------------
async function handleExplain(admin: Admin, userId: string, body: Record<string, Json>) {
  const question = str(body.question, 1000).trim();
  if (!question) return jsonResponse({ error: 'missing_question' }, 400);
  const payload = { learner_question_ko: question, other_person_said: str(body.promptFr, 600) || null, textbook_line: str(body.expectedFr, 600) || null, topic: str(body.topic, 120) || null };
  return withAi(admin, userId, async (model) => {
    const out = await callOpenAI({ model, system: EXPLAIN_SYSTEM_PROMPT, user: JSON.stringify(payload), schema: EXPLAIN_SCHEMA, name: 'roleplay_explain', maxTokens: 900 });
    return { response: { explanation: out.result }, tokens: out };
  });
}

// ---------------------------------------------------------------------------
// word (only when the learner asks for a tapped word's meaning; nothing stored --
// the client caches the answer and saves to the 단어장 only on request)
// ---------------------------------------------------------------------------
async function handleWord(admin: Admin, userId: string, body: Record<string, Json>) {
  const word = str(body.word, 120).trim();
  const sentence = str(body.sentence, 600).trim();
  if (!word) return jsonResponse({ error: 'missing_word' }, 400);
  const cacheKey = wordCacheKey(word, sentence);

  // same word in the same sentence: answered from the cache, no AI call, not counted
  const { data: hit } = await admin.from('word_lookup_cache').select('result').eq('user_id', userId).eq('cache_key', cacheKey).maybeSingle();
  if (hit?.result) return jsonResponse({ ok: true, word: hit.result, cached: true });

  // its OWN daily cap (ai_rate_limits.daily_word_lookups) -- never the role-play's calls;
  // the money budget stays shared. No per-user lock: a lookup must not block a role-play turn.
  const { data: config } = await admin.from('ai_system_config').select('*').eq('id', true).single();
  if (!config?.ai_enabled) return jsonResponse({ error: 'ai_disabled', message: 'AI 기능이 현재 일시 중지되어 있습니다.' }, 503);
  if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
  const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
  if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);
  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from('ai_daily_usage').select('estimated_cost_usd, word_lookups_count').eq('user_id', userId).eq('usage_date', today).maybeSingle();
  if ((usage?.estimated_cost_usd ?? 0) >= config.daily_budget_usd) return jsonResponse({ error: 'daily_budget_exceeded' }, 429);
  const { data: monthly } = await admin.from('ai_monthly_usage').select('estimated_cost_usd').eq('user_id', userId).eq('usage_month', `${today.slice(0, 7)}-01`).maybeSingle();
  if ((monthly?.estimated_cost_usd ?? 0) >= config.monthly_budget_usd) return jsonResponse({ error: 'monthly_budget_exceeded' }, 429);
  if ((usage?.word_lookups_count ?? 0) >= (limits.daily_word_lookups ?? 300)) return jsonResponse({ error: 'word_daily_limit_exceeded' }, 429);

  const model = limits.allowed_models?.[0] ?? ROLEPLAY_MODEL_DEFAULT;
  try {
    const out = await callOpenAI({ model, system: WORD_SYSTEM_PROMPT, user: JSON.stringify({ selected: word, sentence: sentence || null }), schema: WORD_SCHEMA, name: 'word_in_context', maxTokens: 400 });
    const info = sanitizeWordInfo(out.result, word);
    const cost = costUsd(model, out.inputTokens, out.outputTokens);
    await admin.rpc('increment_word_lookup', { p_user_id: userId, p_cost_usd: cost });
    try {
      await admin.from('ai_usage_log').insert({ user_id: userId, feature: 'word_lookup', model, status: 'completed', input_tokens: out.inputTokens, output_tokens: out.outputTokens, estimated_cost_usd: cost });
      await admin.from('word_lookup_cache').upsert({ user_id: userId, cache_key: cacheKey, word, sentence, result: info, model }, { onConflict: 'user_id,cache_key' });
    } catch {
      /* log / cache are best effort */
    }
    return jsonResponse({ ok: true, word: info, cached: false });
  } catch (err) {
    const message = String(err);
    console.error('[roleplay] word_lookup_failed', err instanceof Error ? err.stack ?? err.message : err);
    try {
      await admin.from('ai_usage_log').insert({ user_id: userId, feature: 'word_lookup', model, status: 'failed', rejection_reason: message.slice(0, 200) });
    } catch {
      /* informational */
    }
    return jsonResponse({ error: 'openai_call_failed', message: message.slice(0, 300) }, 502);
  }
}
