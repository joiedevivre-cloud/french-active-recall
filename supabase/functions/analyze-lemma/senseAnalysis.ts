// analyze-lemma, action 'sense_analysis' (단어장 v3, migration 0022).
//
// Three requests from the client, so no single Edge Function invocation runs
// both AI calls back to back (wall-clock limit):
//   mode 'research' -> AI call 1 (or the cached research for this lemma +
//                      prompt version) -> lemma_analysis_runs row
//   mode 'verify'   -> AI call 2 + code rules + merge decisions -> preview
//                      (cached per existing-entry fingerprint)
//   mode 'apply'    -> no AI: the learner's choices -> planApply -> DB,
//                      with a compensating rollback if a write fails
// Same total AI calls as the old seed_dictionary (generate + verify).
import { jsonResponse } from '../_shared/cors.ts';
import { callOpenAIJsonSchema } from '../_shared/openaiJson.ts';
import {
  RESEARCH_MAX_OUTPUT_TOKENS,
  RESEARCH_PROMPT_VERSION,
  RESEARCH_RESPONSE_SCHEMA,
  RESEARCH_SYSTEM_PROMPT,
  VERIFY_MAX_OUTPUT_TOKENS,
  VERIFY_PROMPT_VERSION,
  VERIFY_RESPONSE_SCHEMA,
  VERIFY_SYSTEM_PROMPT,
  buildResearchUserPrompt,
  buildVerifyUserPrompt,
} from '../_shared/prompts/senseAnalysis.ts';
import { sanitizeResearch, str, type ResearchResult } from '../_shared/vocab/senseTypes.ts';
import { sanitizeClientSense, type PreviewSense, type VerifyPayload } from '../_shared/vocab/senseRules.ts';
import { buildSensePreview, existingFingerprint, type SensePreview } from '../_shared/vocab/sensePipeline.ts';
import type { ExistingEntry } from '../_shared/vocab/senseMerge.ts';
import { planApply, type ApplyExistingFix, type ApplySenseRow, type ApplyUsageRow, type SenseRef, type UsageRef } from '../_shared/vocab/senseApply.ts';

// untyped service-role client (no generated DB types in this project)
// deno-lint-ignore no-explicit-any
type Admin = any;

export interface SenseDeps {
  openaiKey: string | undefined;
  verifyModel: string;
  pricing: Record<string, { input: number; output: number }>;
  checkBudget: (requestedCount: number, config: Record<string, unknown>, limits: Record<string, unknown>) => Promise<Response | null>;
  settleUsageLog: (model: string, inputTokens: number, outputTokens: number, cost: number) => Promise<void>;
}

const RESEARCH_CACHE_DAYS = 30;
const MAX_ATTEMPTS = 2;

export async function handleSenseAnalysis(admin: Admin, userId: string, body: Record<string, unknown>, deps: SenseDeps): Promise<Response> {
  const lemmaId = typeof body.lemmaId === 'string' ? body.lemmaId : '';
  if (!lemmaId) return jsonResponse({ error: 'missing_lemma_id' }, 400);
  const { data: lemma } = await admin
    .from('lemmas')
    .select('id, lemma, part_of_speech, pronunciation_ipa, core_meaning_ko, core_meaning_fr')
    .eq('id', lemmaId)
    .eq('user_id', userId)
    .maybeSingle();
  if (!lemma) return jsonResponse({ error: 'lemma_not_found', message: '단어를 찾을 수 없어요. (마이그레이션 0022가 적용됐는지도 확인해 주세요.)' }, 404);

  const mode = body.mode;
  if (mode === 'apply') return await applyMode(admin, userId, lemma, body);
  if (mode !== 'research' && mode !== 'verify') return jsonResponse({ error: 'invalid_mode' }, 400);

  const { data: config } = await admin.from('ai_system_config').select('*').eq('id', true).single();
  if (!config?.ai_enabled) return jsonResponse({ error: 'ai_disabled', message: 'AI 기능이 현재 일시 중지되어 있습니다.' }, 503);
  await admin.rpc('sweep_stale_ai_locks', { p_max_age_seconds: 180 });
  const { error: lockError } = await admin.from('ai_active_requests').insert({ user_id: userId });
  if (lockError) return jsonResponse({ error: 'concurrent_request_limit', message: '이전 요청이 아직 처리중입니다.' }, 429);
  try {
    const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
    if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);
    return mode === 'research'
      ? await researchMode(admin, userId, lemma, body, deps, config, limits)
      : await verifyMode(admin, userId, lemma, body, deps, config, limits);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

// ---------------------------------------------------------------------------

async function researchMode(admin: Admin, userId: string, lemma: LemmaRow, body: Record<string, unknown>, deps: SenseDeps, config: Record<string, unknown>, limits: Record<string, unknown>) {
  const force = body.force === true;
  const model = (limits.allowed_models as string[] | undefined)?.[0] ?? 'gpt-4o-mini';

  let research: ResearchResult | null = null;
  let cachedFrom: string | null = null;
  if (!force) {
    const since = new Date(Date.now() - RESEARCH_CACHE_DAYS * 86400_000).toISOString();
    const { data: cached } = await admin
      .from('lemma_analysis_runs')
      .select('id, research_result, research_model')
      .eq('user_id', userId)
      .eq('lemma_id', lemma.id)
      .eq('research_prompt_version', RESEARCH_PROMPT_VERSION)
      .not('research_result', 'is', null)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (cached?.research_result) {
      research = sanitizeResearch(cached.research_result);
      cachedFrom = cached.id;
    }
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let ms = 0;
  if (!research) {
    const budget = await deps.checkBudget(1, config, limits);
    if (budget) return budget;
    if (!deps.openaiKey) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
    const started = Date.now();
    let lastError = '';
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !research; attempt++) {
      try {
        const payload = await callOpenAIJsonSchema({
          apiKey: deps.openaiKey,
          systemPrompt: RESEARCH_SYSTEM_PROMPT,
          userPrompt: buildResearchUserPrompt(lemma.lemma),
          model,
          schema: RESEARCH_RESPONSE_SCHEMA,
          schemaName: 'sense_research',
          maxOutputTokens: RESEARCH_MAX_OUTPUT_TOKENS,
        });
        inputTokens += payload.inputTokens;
        outputTokens += payload.outputTokens;
        research = sanitizeResearch(payload.parsed);
        research.lemma = lemma.lemma; // the stored lemma is authoritative
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        console.error('[analyze-lemma] sense research failed', lastError);
      }
    }
    ms = Date.now() - started;
    const p = deps.pricing[model] ?? deps.pricing['gpt-4.1'];
    cost = (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output;
    if (inputTokens || outputTokens) await deps.settleUsageLog(model, inputTokens, outputTokens, cost);
    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_expression_analyses: 1 });
    if (!research) return jsonResponse({ error: 'openai_call_failed', message: `조사 단계 실패: ${lastError}` }, 502);
    if (research.senses.length === 0) return jsonResponse({ error: 'empty_research', message: '조사 결과에 의미가 없어요. 다시 시도해 주세요.' }, 502);
  }

  const { data: run, error } = await admin
    .from('lemma_analysis_runs')
    .insert({
      user_id: userId,
      lemma_id: lemma.id,
      lemma: lemma.lemma,
      research_prompt_version: RESEARCH_PROMPT_VERSION,
      verify_prompt_version: VERIFY_PROMPT_VERSION,
      research_model: cachedFrom ? null : model,
      existing_fingerprint: '',
      research_result: research,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      estimated_cost_usd: cost,
      research_ms: cachedFrom ? 0 : ms,
      ai_calls: cachedFrom ? 0 : 1,
    })
    .select('id')
    .single();
  if (error || !run) return jsonResponse({ error: 'run_insert_failed', message: error?.message }, 500);

  return jsonResponse({
    ok: true,
    run_id: run.id,
    cached: !!cachedFrom,
    research: { senses: research.senses.length, constructions: research.senses.reduce((n, s) => n + s.constructions.length, 0), excluded: research.excluded.length },
    metrics: { ai_calls: cachedFrom ? 0 : 1, input_tokens: inputTokens, output_tokens: outputTokens, cost_usd: cost, ms },
  });
}

// ---------------------------------------------------------------------------

async function verifyMode(admin: Admin, userId: string, lemma: LemmaRow, body: Record<string, unknown>, deps: SenseDeps, config: Record<string, unknown>, limits: Record<string, unknown>) {
  const runId = typeof body.runId === 'string' ? body.runId : '';
  const { data: run } = await admin.from('lemma_analysis_runs').select('*').eq('id', runId).eq('user_id', userId).eq('lemma_id', lemma.id).maybeSingle();
  if (!run?.research_result) return jsonResponse({ error: 'run_not_found' }, 404);
  const research = sanitizeResearch(run.research_result);
  research.lemma = lemma.lemma;
  const loaded = await loadExisting(admin, lemma.id);
  const fingerprint = existingFingerprint(loaded.entry);

  // cache: same research, same verify prompt, same existing entry -> same preview
  if (run.preview && run.existing_fingerprint === fingerprint && run.verify_prompt_version === VERIFY_PROMPT_VERSION) {
    return jsonResponse({ ok: true, run_id: run.id, preview: run.preview, cached: true, metrics: metricsOf(run) });
  }
  if (run.research_model === null) {
    const { data: twin } = await admin
      .from('lemma_analysis_runs')
      .select('preview')
      .eq('user_id', userId)
      .eq('lemma_id', lemma.id)
      .eq('research_prompt_version', RESEARCH_PROMPT_VERSION)
      .eq('verify_prompt_version', VERIFY_PROMPT_VERSION)
      .eq('existing_fingerprint', fingerprint)
      .not('preview', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (twin?.preview) {
      await admin.from('lemma_analysis_runs').update({ preview: twin.preview, existing_fingerprint: fingerprint }).eq('id', run.id);
      return jsonResponse({ ok: true, run_id: run.id, preview: twin.preview, cached: true, metrics: metricsOf(run) });
    }
  }

  const budget = await deps.checkBudget(0, config, limits);
  if (budget) return budget;
  if (!deps.openaiKey) return jsonResponse({ error: 'openai_key_not_configured' }, 500);

  let verify: VerifyPayload | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let lastError = '';
  const started = Date.now();
  for (let attempt = 0; attempt < MAX_ATTEMPTS && !verify; attempt++) {
    try {
      const payload = await callOpenAIJsonSchema({
        apiKey: deps.openaiKey,
        systemPrompt: VERIFY_SYSTEM_PROMPT,
        userPrompt: buildVerifyUserPrompt(research, {
          senses: loaded.entry.senses,
          usages: loaded.entry.usages,
        }),
        model: deps.verifyModel,
        schema: VERIFY_RESPONSE_SCHEMA,
        schemaName: 'sense_verify',
        maxOutputTokens: VERIFY_MAX_OUTPUT_TOKENS,
        temperature: 0,
      });
      inputTokens += payload.inputTokens;
      outputTokens += payload.outputTokens;
      verify = payload.parsed as VerifyPayload;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error('[analyze-lemma] sense verify failed', lastError);
    }
  }
  const ms = Date.now() - started;
  const p = deps.pricing[deps.verifyModel] ?? deps.pricing['gpt-4.1'];
  const cost = (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output;
  if (inputTokens || outputTokens) await deps.settleUsageLog(deps.verifyModel, inputTokens, outputTokens, cost);
  await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_expression_analyses: 0 });

  // Verification failure is NOT fail-closed into "nothing": the research is
  // shown with every item UNCERTAIN and unselected, clearly marked.
  const preview: SensePreview & { verification_error?: string } = buildSensePreview(research, verify, loaded.entry, lemma.lemma);
  if (!verify) preview.verification_error = lastError || 'unknown_error';

  await admin
    .from('lemma_analysis_runs')
    .update({
      preview,
      existing_fingerprint: fingerprint,
      verify_model: deps.verifyModel,
      verify_ms: ms,
      input_tokens: (run.input_tokens ?? 0) + inputTokens,
      output_tokens: (run.output_tokens ?? 0) + outputTokens,
      estimated_cost_usd: Number(run.estimated_cost_usd ?? 0) + cost,
      ai_calls: (run.ai_calls ?? 0) + 1,
      error: verify ? null : `verify: ${lastError}`.slice(0, 500),
    })
    .eq('id', run.id);

  await logAnalysis(admin, userId, lemma.id, run.id, preview);

  return jsonResponse({
    ok: true,
    run_id: run.id,
    preview,
    cached: false,
    metrics: {
      ai_calls: (run.ai_calls ?? 0) + 1,
      input_tokens: (run.input_tokens ?? 0) + inputTokens,
      output_tokens: (run.output_tokens ?? 0) + outputTokens,
      cost_usd: Number(run.estimated_cost_usd ?? 0) + cost,
      research_ms: run.research_ms ?? 0,
      verify_ms: ms,
    },
  });
}

function metricsOf(run: Record<string, unknown>) {
  return {
    ai_calls: run.ai_calls ?? 0,
    input_tokens: run.input_tokens ?? 0,
    output_tokens: run.output_tokens ?? 0,
    cost_usd: Number(run.estimated_cost_usd ?? 0),
    research_ms: run.research_ms ?? 0,
    verify_ms: run.verify_ms ?? 0,
  };
}

/** validation history (§9): every item that is not plain VALID, with before/after/reason */
async function logAnalysis(admin: Admin, userId: string, lemmaId: string, runId: string, preview: SensePreview) {
  const rows: Record<string, unknown>[] = [];
  const push = (status: string, ref: string, before: unknown, after: unknown, reason: string) =>
    rows.push({ user_id: userId, lemma_id: lemmaId, run_id: runId, stage: 'analysis', status, item_ref: ref, before_value: before, after_value: after, reason_ko: reason.slice(0, 500) });
  for (const s of preview.senses) {
    if (s.validation.status !== 'VALID') push(s.validation.status, s.ref, null, { meaning_ko: s.meaning_ko }, s.validation.reason_ko);
    for (const ch of s.validation.changes) push('CORRECTED', s.ref, { [ch.field]: ch.before }, { [ch.field]: ch.after }, ch.reason_ko);
    for (const c of s.constructions) {
      if (c.validation.status !== 'VALID' || c.validation.flags.length) push(c.validation.status, c.ref, null, { pattern: c.canonical_pattern, flags: c.validation.flags }, c.validation.reason_ko);
      for (const ch of c.validation.changes) push(ch.by === 'rules' ? 'RECLASSIFIED' : 'CORRECTED', c.ref, { [ch.field]: ch.before }, { [ch.field]: ch.after }, ch.reason_ko);
    }
  }
  for (const r of preview.rejected) push('INVALID', r.ref, null, { expression: r.expression, stage: r.stage }, r.reason_ko);
  if (rows.length) {
    const { error } = await admin.from('lemma_validation_log').insert(rows.slice(0, 300));
    if (error) console.warn('[analyze-lemma] validation log insert failed', error.message);
  }
}

// ---------------------------------------------------------------------------

interface LemmaRow {
  id: string;
  lemma: string;
  part_of_speech: string | null;
  pronunciation_ipa: string | null;
  core_meaning_ko: string | null;
  core_meaning_fr: string | null;
}

async function loadExisting(admin: Admin, lemmaId: string): Promise<{ entry: ExistingEntry; senses: ApplySenseRow[]; usages: ApplyUsageRow[] }> {
  const [senses, usages, links] = await Promise.all([
    admin.from('lemma_senses').select('id, meaning_ko, meaning_fr, nuance_ko, cefr_level, register, related_expressions, reformulations, user_edited_fields').eq('lemma_id', lemmaId).order('sort_order'),
    admin
      .from('lemma_usages')
      .select('id, sense_id, label, meaning_ko, pattern, grammar_explanation_ko, ai_example_sentences, user_edited_fields, label_user_edited, sort_order')
      .eq('lemma_id', lemmaId)
      .order('sort_order'),
    admin.from('expression_analysis').select('usage_id, expressions(expression_fr)').eq('lemma_id', lemmaId),
  ]);
  if (senses.error) throw new Error(`lemma_senses: ${senses.error.message} (migration 0022 적용 필요)`);
  if (usages.error) throw new Error(`lemma_usages: ${usages.error.message}`);
  const linked = new Map<string, string[]>();
  for (const l of (links.data ?? []) as { usage_id: string | null; expressions: { expression_fr: string } | { expression_fr: string }[] | null }[]) {
    if (!l.usage_id) continue;
    const e = Array.isArray(l.expressions) ? l.expressions[0] : l.expressions;
    if (!e?.expression_fr) continue;
    linked.set(l.usage_id, [...(linked.get(l.usage_id) ?? []), e.expression_fr]);
  }
  const usageRows: ApplyUsageRow[] = (usages.data ?? []).map((u: Record<string, unknown>) => ({
    id: u.id as string,
    sense_id: (u.sense_id as string | null) ?? null,
    label: u.label as string,
    meaning_ko: (u.meaning_ko as string | null) ?? null,
    pattern: (u.pattern as string | null) ?? null,
    grammar_explanation_ko: (u.grammar_explanation_ko as string | null) ?? null,
    ai_example_sentences: u.ai_example_sentences,
    linked_sentences: linked.get(u.id as string) ?? [],
    user_edited_fields: (u.user_edited_fields as string[] | null) ?? [],
    label_user_edited: (u.label_user_edited as boolean | null) ?? false,
    sort_order: (u.sort_order as number) ?? 0,
  }));
  const senseRows = (senses.data ?? []) as ApplySenseRow[];
  return {
    senses: senseRows,
    usages: usageRows,
    entry: {
      senses: senseRows.map((s) => ({ id: s.id, meaning_ko: s.meaning_ko, meaning_fr: s.meaning_fr, user_edited_fields: s.user_edited_fields })),
      usages: usageRows.map((u) => ({
        id: u.id,
        sense_id: u.sense_id,
        label: u.label,
        meaning_ko: u.meaning_ko,
        pattern: u.pattern,
        grammar_explanation_ko: u.grammar_explanation_ko,
        examples: [...(Array.isArray(u.ai_example_sentences) ? (u.ai_example_sentences as { fr?: string }[]).map((e) => e?.fr ?? '').filter(Boolean) : []), ...u.linked_sentences],
        user_edited_fields: u.user_edited_fields,
        label_user_edited: u.label_user_edited,
      })),
    },
  };
}

async function applyMode(admin: Admin, userId: string, lemma: LemmaRow, body: Record<string, unknown>) {
  const runId = typeof body.runId === 'string' ? body.runId : '';
  const { data: run } = await admin.from('lemma_analysis_runs').select('id, status').eq('id', runId).eq('user_id', userId).eq('lemma_id', lemma.id).maybeSingle();
  if (!run) return jsonResponse({ error: 'run_not_found' }, 404);

  const senses = (Array.isArray(body.senses) ? body.senses.slice(0, 20) : []).map((s, i) => sanitizeClientSense(s, i)).filter((s): s is PreviewSense => s !== null);
  const fixes: ApplyExistingFix[] = (Array.isArray(body.fixes) ? body.fixes.slice(0, 40) : [])
    .map((f) => f as Record<string, unknown>)
    .filter((f) => typeof f.existing_usage_id === 'string' && ['label', 'meaning_ko', 'pattern', 'grammar_explanation_ko'].includes(String(f.field)))
    .map((f) => ({ existing_usage_id: f.existing_usage_id as string, field: f.field as ApplyExistingFix['field'], after: str(f.after, 600), reason_ko: str(f.reason_ko, 300) }));
  const w = (body.word ?? {}) as Record<string, unknown>;
  const word = { part_of_speech: str(w.part_of_speech, 40), pronunciation_ipa: str(w.pronunciation_ipa, 80), core_meaning_ko: str(w.core_meaning_ko, 300), core_meaning_fr: str(w.core_meaning_fr, 300) };

  const existing = await loadExisting(admin, lemma.id);
  const ops = planApply({ lemma, word, senses, fixes, existingSenses: existing.senses, existingUsages: existing.usages });

  // ---- execute with a compensating rollback (supabase-js has no client transaction)
  const ids = new Map<string, string>();
  const created: { table: 'lemma_senses' | 'lemma_usages'; id: string }[] = [];
  const restore: { table: string; id: string; before: Record<string, unknown> }[] = [];
  const resolveSense = (r: SenseRef | undefined) => (!r ? undefined : 'id' in r ? r.id : ids.get(r.ref));
  const resolveUsage = (r: UsageRef | undefined) => (!r ? undefined : 'id' in r ? r.id : ids.get(r.ref));
  const logs: Record<string, unknown>[] = [];
  const counts = { senses_created: 0, usages_created: 0, usages_updated: 0, senses_updated: 0 };

  const snapshot = async (table: string, id: string, fields: string[]) => {
    const { data } = await admin.from(table).select(fields.join(', ')).eq('id', id).single();
    if (data) restore.push({ table, id, before: data as Record<string, unknown> });
  };

  try {
    for (const op of ops) {
      if (op.op === 'update_lemma') {
        await snapshot('lemmas', lemma.id, Object.keys(op.fields));
        const { error } = await admin.from('lemmas').update(op.fields).eq('id', lemma.id);
        if (error) throw new Error(`lemma update: ${error.message}`);
      } else if (op.op === 'insert_sense') {
        const { data, error } = await admin.from('lemma_senses').insert({ ...op.row, user_id: userId, lemma_id: lemma.id }).select('id').single();
        if (error || !data) throw new Error(`sense insert: ${error?.message}`);
        ids.set(op.ref, data.id);
        created.push({ table: 'lemma_senses', id: data.id });
        counts.senses_created++;
      } else if (op.op === 'update_sense') {
        await snapshot('lemma_senses', op.id, Object.keys(op.fields));
        const { error } = await admin.from('lemma_senses').update(op.fields).eq('id', op.id).eq('lemma_id', lemma.id);
        if (error) throw new Error(`sense update: ${error.message}`);
        counts.senses_updated++;
      } else if (op.op === 'insert_usage') {
        const senseId = resolveSense(op.sense);
        const { data, error } = await admin.from('lemma_usages').insert({ ...op.row, sense_id: senseId ?? null, user_id: userId, lemma_id: lemma.id }).select('id').single();
        if (error || !data) throw new Error(`usage insert: ${error?.message}`);
        ids.set(op.ref, data.id);
        created.push({ table: 'lemma_usages', id: data.id });
        counts.usages_created++;
      } else if (op.op === 'update_usage') {
        const fields: Record<string, unknown> = { ...op.fields };
        const senseId = resolveSense(op.sense);
        if (senseId) fields.sense_id = senseId;
        if (Object.keys(fields).length === 0) continue;
        await snapshot('lemma_usages', op.id, Object.keys(fields));
        const { error } = await admin.from('lemma_usages').update(fields).eq('id', op.id).eq('lemma_id', lemma.id);
        if (error) throw new Error(`usage update: ${error.message}`);
        counts.usages_updated++;
      } else if (op.op === 'log') {
        logs.push({
          user_id: userId,
          lemma_id: lemma.id,
          run_id: run.id,
          stage: 'apply',
          status: op.entry.status,
          item_ref: op.entry.item_ref,
          sense_id: resolveSense(op.entry.sense) ?? null,
          usage_id: resolveUsage(op.entry.usage) ?? null,
          before_value: op.entry.before_value,
          after_value: op.entry.after_value,
          reason_ko: (op.entry.reason_ko ?? '').slice(0, 500),
        });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[analyze-lemma] sense apply failed, rolling back', message);
    for (const r of [...restore].reverse()) await admin.from(r.table).update(r.before).eq('id', r.id);
    for (const c of [...created].reverse()) await admin.from(c.table).delete().eq('id', c.id);
    await admin.from('lemma_analysis_runs').update({ error: `apply: ${message}`.slice(0, 500) }).eq('id', run.id);
    return jsonResponse({ error: 'apply_failed', message: `저장 중 오류가 나서 이번 저장을 되돌렸어요: ${message}` }, 500);
  }

  if (logs.length) {
    const { error } = await admin.from('lemma_validation_log').insert(logs);
    if (error) console.warn('[analyze-lemma] apply log insert failed', error.message);
  }
  await admin.from('lemma_analysis_runs').update({ status: 'applied', applied_at: new Date().toISOString() }).eq('id', run.id);
  return jsonResponse({ ok: true, ...counts, logged: logs.length });
}
