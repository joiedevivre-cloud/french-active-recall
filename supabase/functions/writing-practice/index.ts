// Supabase Edge Function: writing-practice
//
// Two actions of ONE feature ("make a problem from a saved expression,
// then correct the learner's written answer"), sharing 100% of the
// security/budget scaffold -- unlike analyze-batch vs analyze-lemma
// (genuinely different AI capabilities), generate/correct are two steps
// of the same flow, so one file with an action dispatch is clearer than
// duplicating the scaffold into two files for no isolation benefit.
//
// Same security requirements as analyze-batch/analyze-lemma: server-side
// JWT verification, global kill switch, 1 concurrent request per user,
// per-user daily rate limits + budget caps, OpenAI key never leaves this
// function's environment. Deliberately NOT sharing business logic with
// those two functions beyond _shared/cors.ts, so a bug here can never
// regress either of them (see supabase/functions/_shared/writingPractice.ts
// for the pure logic this function uses, dual-imported by Vitest).
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { pickCachedExercise, shouldSkipGeneration, sanitizeGrammarTags, suggestRatingFromCorrection } from '../_shared/writingPractice.ts';
import {
  FOLLOWUP_MAX_OUTPUT_TOKENS,
  FOLLOWUP_RESULT_SCHEMA,
  FOLLOWUP_SYSTEM_PROMPT,
  MAX_HISTORY_TURNS,
  answerToHistoryText,
  buildFollowupUserPayload,
  sanitizeFollowupAnswer,
  type FollowupContext,
  type FollowupTurn,
} from '../_shared/reviewFollowup.ts';
import {
  CORRECTION_EXTRA_PROPERTIES,
  GENERATE_V2_PROMPT_VERSION,
  GENERATE_V2_SCHEMA,
  VALIDATE_SCHEMA,
  VALIDATE_SYSTEM_PROMPT,
  buildGenerateV2Prompt,
  correctionExtraPrompt,
  validationPassed,
  type ExerciseValidation,
} from '../_shared/practiceExercise.ts';
import {
  DAILY_SPEECH_SECONDS_LIMIT,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  TRANSCRIBE_MODEL,
  audioExtension,
  base64ByteLength,
  buildTranscribePrompt,
  cleanTranscript,
  transcribeCostUsd,
} from '../_shared/transcribe.ts';

// No generated Database types in this repo: `ReturnType<typeof createClient>`
// gives every table the type `never` (deno check errors). Untyped alias,
// type-only -- runtime behaviour is unchanged. Same as roleplay/index.ts.
// deno-lint-ignore no-explicit-any
type Admin = SupabaseClient<any, 'public', any>;

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY');

const PROMPT_VERSION = 'writing-practice-v1';
const MODEL_PRICING_PER_1M_TOKENS: Record<string, { input: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
};
const GENERATE_MAX_OUTPUT_TOKENS = 700;
const CORRECT_MAX_OUTPUT_TOKENS = 2200;

const GENERATE_RESULT_SCHEMA = {
  type: 'object',
  properties: {
    prompt_ko: { type: 'string' },
    prompt_fr_pattern: { type: ['string', 'null'] },
    scenario_context: {
      type: ['object', 'null'],
      properties: { situation: { type: 'string' }, role_ko: { type: 'string' }, constraints_ko: { type: 'string' } },
      required: ['situation', 'role_ko', 'constraints_ko'],
      additionalProperties: false,
    },
  },
  required: ['prompt_ko', 'prompt_fr_pattern', 'scenario_context'],
  additionalProperties: false,
};

const CORRECTION_ITEM_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' }, note_ko: { type: 'string' } },
  required: ['text', 'note_ko'],
  additionalProperties: false,
};

const CORRECT_RESULT_SCHEMA = {
  type: 'object',
  properties: {
    meaning_ok: { type: 'boolean' },
    grammar_errors: { type: 'array', items: CORRECTION_ITEM_SCHEMA },
    vocab_preposition_errors: { type: 'array', items: CORRECTION_ITEM_SCHEMA },
    tense_conjugation_errors: { type: 'array', items: CORRECTION_ITEM_SCHEMA },
    naturalness_notes_ko: { type: ['string', 'null'] },
    target_grammar_used: { type: ['boolean', 'null'] },
    corrected_fr: { type: ['string', 'null'] },
    explanation_ko: { type: 'string' },
    grammar_error_tags: { type: 'array', items: { type: 'string' } },
    ...CORRECTION_EXTRA_PROPERTIES,
  },
  required: [
    'meaning_ok', 'grammar_errors', 'vocab_preposition_errors', 'tense_conjugation_errors',
    'naturalness_notes_ko', 'target_grammar_used', 'corrected_fr', 'explanation_ko', 'grammar_error_tags',
    ...Object.keys(CORRECTION_EXTRA_PROPERTIES),
  ],
  additionalProperties: false,
};

const MODE_GUIDANCE: Record<string, string> = {
  transform: `Mode: SENTENCE TRANSFORMATION. Base the exercise on the given expression's grammar pattern, but change the subject/tense/object/situation so it is NOT a copy of the original. prompt_ko: a Korean sentence/situation the learner must translate into French using that same pattern. prompt_fr_pattern: the canonical pattern (e.g. "il faut que + subjonctif"). scenario_context: null.`,
  korean_prompt: `Mode: KOREAN -> FRENCH FREE WRITING. prompt_ko: a natural Korean situation/sentence (not a literal translation target, a situation to express) that would naturally use the given expression's key grammar. prompt_fr_pattern: the target pattern to watch for. scenario_context: null.`,
  situational: `Mode: REALISTIC QUEBEC-LIFE SITUATIONAL WRITING (e.g. asking a landlord for a repair, booking a doctor's appointment, inquiring about a job). Never invent specific personal facts about the learner -- keep the scenario generic. prompt_ko: the Korean task description. prompt_fr_pattern: null. scenario_context: {situation, role_ko (who the learner is addressing), constraints_ko (what must be included)}.`,
  speaking: `Mode: SPOKEN PRACTICE (the learner will answer out loud, speech-to-text). Generate the same shape as KOREAN_PROMPT -- a natural Korean situation to express in French. prompt_fr_pattern: the target pattern. scenario_context: null.`,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  if (!jwt) return jsonResponse({ error: 'missing_authorization' }, 401);

  const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: userData, error: authError } = await authClient.auth.getUser(jwt);
  if (authError || !userData?.user) return jsonResponse({ error: 'invalid_or_expired_token' }, 401);
  const userId = userData.user.id;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'invalid_json_body' }, 400);
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) as unknown as Admin;

  try {
    if (body.action === 'generate') return await handleGenerate(admin, userId, body);
    if (body.action === 'correct') return await handleCorrect(admin, userId, body);
    if (body.action === 'followup') return await handleFollowup(admin, userId, body);
    if (body.action === 'transcribe') return await handleTranscribe(admin, userId, body);
    return jsonResponse({ error: 'unknown_action' }, 400);
  } catch (err) {
    console.error('[writing-practice] unhandled error', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: 'internal_error', message: '예상치 못한 서버 오류가 발생했습니다.' }, 500);
  }
});

async function handleGenerate(admin: Admin, userId: string, body: Record<string, unknown>) {
  const expressionId = body.expressionId as string | undefined;
  const mode = body.mode as string | undefined;
  const grammarTags = Array.isArray(body.grammarTags) ? (body.grammarTags as string[]) : [];
  const forceNew = body.forceNew === true;
  // "이 문법으로 문장 만들기" (expression detail screen): practice ONE specific
  // construction of the expression (e.g. its 2nd grammar point), not just
  // the expression's main pattern. Cached separately per construction.
  const targetPattern =
    typeof body.targetPattern === 'string' && body.targetPattern.trim() ? body.targetPattern.trim().slice(0, 200) : null;

  if (!expressionId || !mode || !MODE_GUIDANCE[mode]) return jsonResponse({ error: 'missing_or_invalid_fields' }, 400);

  const { data: expr } = await admin.from('expressions').select('id, expression_fr').eq('id', expressionId).eq('user_id', userId).maybeSingle();
  if (!expr) return jsonResponse({ error: 'expression_not_found' }, 404);

  // Practice sessions (/practice): analyzed + validated exercise with model answer.
  if (body.v2 === true) {
    return await handleGenerateV2(admin, userId, body, expr as { id: string; expression_fr: string }, mode, targetPattern, grammarTags, forceNew);
  }

  let existingQuery = admin
    .from('writing_exercises')
    .select('id, times_used, prompt_ko, prompt_fr_pattern, scenario_context')
    .eq('user_id', userId)
    .eq('expression_id', expressionId)
    .eq('mode', mode);
  if (targetPattern) existingQuery = existingQuery.eq('prompt_fr_pattern', targetPattern);
  const { data: existing } = await existingQuery;

  const cached = pickCachedExercise((existing ?? []).map((r) => ({ id: r.id, timesUsed: r.times_used })), forceNew);

  if (shouldSkipGeneration(cached)) {
    const row = (existing ?? []).find((r) => r.id === cached!.id)!;
    await admin.from('writing_exercises').update({ times_used: row.times_used + 1 }).eq('id', row.id);
    return jsonResponse({
      ok: true,
      cached: true,
      exercise: { id: row.id, mode, promptKo: row.prompt_ko, promptFrPattern: row.prompt_fr_pattern, scenarioContext: row.scenario_context, grammarTags },
    });
  }

  const gate = await checkBudgetAndLock(admin, userId);
  if (gate.error) return gate.error;

  try {
    const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
    if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);

    const today = new Date().toISOString().slice(0, 10);
    const { data: usage } = await admin.from('ai_daily_usage').select('writing_generations_count').eq('user_id', userId).eq('usage_date', today).maybeSingle();
    if ((usage?.writing_generations_count ?? 0) >= limits.daily_writing_generations) {
      return jsonResponse({ error: 'daily_limit_exceeded' }, 429);
    }

    if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
    const model = limits.allowed_models?.[0] ?? 'gpt-4o-mini';

    const systemPrompt = `You generate French-learning writing exercises for a Korean-speaking learner (B1~B2, living in Montreal). The learner already saved this expression: "${expr.expression_fr}". ${MODE_GUIDANCE[mode]}${
      targetPattern
        ? ` TARGET CONSTRUCTION (required): the situation must make the learner naturally use exactly "${targetPattern}" -- not the expression's other grammar. Set prompt_fr_pattern to exactly "${targetPattern}". Use a NEW situation (different subject/context from the saved expression).`
        : ''
    } Write prompt_fr_pattern with standard French grammar terms (e.g. "bien que + proposition au subjonctif", "se mettre à + infinitif"). Never fabricate facts about a specific real person.`;
    const completion = await callOpenAI(systemPrompt, 'Generate one exercise now.', model, GENERATE_RESULT_SCHEMA, 'exercise_generation', GENERATE_MAX_OUTPUT_TOKENS);

    const contentHash = await sha256Hex(JSON.stringify(completion.result));
    const { data: inserted, error: insertError } = await admin
      .from('writing_exercises')
      .upsert(
        {
          user_id: userId,
          expression_id: expressionId,
          mode,
          grammar_tags: grammarTags,
          prompt_ko: completion.result.prompt_ko,
          prompt_fr_pattern: targetPattern ?? completion.result.prompt_fr_pattern,
          scenario_context: completion.result.scenario_context,
          model,
          prompt_version: PROMPT_VERSION,
          content_hash: contentHash,
          times_used: 1,
        },
        { onConflict: 'user_id,expression_id,mode,content_hash' }
      )
      .select('id')
      .single();
    if (insertError || !inserted) throw new Error(`writing_exercise_insert_failed: ${insertError?.message}`);

    const pricing = MODEL_PRICING_PER_1M_TOKENS[model] ?? MODEL_PRICING_PER_1M_TOKENS['gpt-4o-mini'];
    const cost = (completion.inputTokens / 1_000_000) * pricing.input + (completion.outputTokens / 1_000_000) * pricing.output;
    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_writing_generations: 1 });

    return jsonResponse({
      ok: true,
      cached: false,
      exercise: {
        id: inserted.id,
        mode,
        promptKo: completion.result.prompt_ko,
        promptFrPattern: targetPattern ?? completion.result.prompt_fr_pattern,
        scenarioContext: completion.result.scenario_context,
        grammarTags,
      },
    });
  } catch (err) {
    const message = String(err);
    const isTruncation = message.includes('output_truncated');
    console.error('[writing-practice] generate_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: isTruncation ? 'output_truncated' : 'openai_call_failed', message }, 502);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

// v2 generation for practice sessions: (1) the model analyzes the target
// construction before writing the exercise, (2) a separate checker call
// verifies the Korean prompt really needs the target and the model answer
// uses it and matches the meaning, (3) on failure ONE regeneration with the
// checker's feedback, (4) the validation result is stored with the row.
// Cached rows are reused only if they are v2, same mode, AND passed validation.
async function handleGenerateV2(
  admin: Admin,
  userId: string,
  body: Record<string, unknown>,
  expr: { id: string; expression_fr: string },
  mode: string,
  targetPattern: string | null,
  grammarTags: string[],
  forceNew: boolean
) {
  const variation = typeof body.variation === 'string' ? body.variation.slice(0, 200) : null;
  const COLS = 'id, mode, times_used, prompt_ko, prompt_fr_pattern, scenario_context, model_answer_fr, question_fr, situation_ko, validation, prompt_version';

  let poolQuery = admin
    .from('writing_exercises')
    .select(COLS)
    .eq('user_id', userId)
    .eq('expression_id', expr.id)
    .order('created_at', { ascending: false })
    .limit(40);
  if (targetPattern) poolQuery = poolQuery.eq('prompt_fr_pattern', targetPattern);
  const { data: pool } = await poolQuery;
  // deno-lint-ignore no-explicit-any
  const rows = (pool ?? []) as Array<Record<string, any>>;
  const reusable = rows.filter(
    (r) => r.mode === mode && r.prompt_version === GENERATE_V2_PROMPT_VERSION && validationPassed(r.validation as ExerciseValidation)
  );
  // deno-lint-ignore no-explicit-any
  const toExercise = (r: Record<string, any>, cachedFlag: boolean) => ({
    ok: true,
    cached: cachedFlag,
    exercise: {
      id: r.id,
      mode,
      promptKo: r.prompt_ko,
      promptFrPattern: r.prompt_fr_pattern,
      scenarioContext: r.scenario_context ?? null,
      grammarTags,
      modelAnswerFr: r.model_answer_fr ?? null,
      questionFr: r.question_fr ?? null,
      situationKo: r.situation_ko ?? null,
      validation: r.validation ?? null,
    },
  });
  const cached = pickCachedExercise(reusable.map((r) => ({ id: r.id, timesUsed: r.times_used })), forceNew);
  if (cached) {
    const row = reusable.find((r) => r.id === cached.id)!;
    await admin.from('writing_exercises').update({ times_used: row.times_used + 1 }).eq('id', row.id);
    return jsonResponse(toExercise(row, true));
  }

  const gate = await checkBudgetAndLock(admin, userId);
  if (gate.error) return gate.error;

  try {
    const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
    if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);
    const today = new Date().toISOString().slice(0, 10);
    const { data: usage } = await admin.from('ai_daily_usage').select('writing_generations_count').eq('user_id', userId).eq('usage_date', today).maybeSingle();
    if ((usage?.writing_generations_count ?? 0) >= limits.daily_writing_generations) return jsonResponse({ error: 'daily_limit_exceeded' }, 429);
    if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
    const model = limits.allowed_models?.[0] ?? 'gpt-4o-mini';
    const pricing = MODEL_PRICING_PER_1M_TOKENS[model] ?? MODEL_PRICING_PER_1M_TOKENS['gpt-4o-mini'];
    let cost = 0;
    const addCost = (c: { inputTokens: number; outputTokens: number }) => {
      cost += (c.inputTokens / 1_000_000) * pricing.input + (c.outputTokens / 1_000_000) * pricing.output;
    };

    const avoidPrompts = rows.map((r) => r.prompt_ko).filter((p): p is string => typeof p === 'string').slice(0, 10);
    // deno-lint-ignore no-explicit-any
    let generated: any = null;
    let validation: ExerciseValidation | null = null;
    let retryFeedback: string | null = null;
    let attempts = 0;
    while (attempts < 2) {
      attempts++;
      const gen = await callOpenAI(
        buildGenerateV2Prompt({ expressionFr: expr.expression_fr, mode, targetPattern, variation, avoidPrompts, retryFeedback }),
        'Generate one exercise now.',
        model,
        GENERATE_V2_SCHEMA,
        'exercise_generation_v2',
        1100
      );
      addCost(gen);
      generated = gen.result;
      const check = await callOpenAI(
        VALIDATE_SYSTEM_PROMPT,
        JSON.stringify({
          target_construction: targetPattern ?? generated.target_analysis?.construction ?? null,
          saved_expression: expr.expression_fr,
          prompt_ko: generated.prompt_ko,
          question_fr: generated.question_fr,
          model_answer_fr: generated.model_answer_fr,
        }),
        model,
        VALIDATE_SCHEMA,
        'exercise_validation',
        300
      );
      addCost(check);
      validation = check.result as ExerciseValidation;
      if (validationPassed(validation)) break;
      retryFeedback = validation.issue_ko ?? 'target construction not required or not used';
    }

    const pattern = targetPattern ?? generated.prompt_fr_pattern ?? generated.target_analysis?.construction ?? null;
    const contentHash = await sha256Hex(JSON.stringify(generated));
    const { data: inserted, error: insertError } = await admin
      .from('writing_exercises')
      .upsert(
        {
          user_id: userId,
          expression_id: expr.id,
          mode,
          grammar_tags: grammarTags,
          prompt_ko: generated.prompt_ko,
          prompt_fr_pattern: pattern,
          scenario_context: null,
          model,
          prompt_version: GENERATE_V2_PROMPT_VERSION,
          content_hash: contentHash,
          times_used: 1,
          model_answer_fr: generated.model_answer_fr,
          question_fr: generated.question_fr,
          situation_ko: generated.situation_ko,
          validation: { ...validation, passed: validationPassed(validation), attempts, target_analysis: generated.target_analysis },
        },
        { onConflict: 'user_id,expression_id,mode,content_hash' }
      )
      .select(COLS)
      .single();
    if (insertError || !inserted) throw new Error(`writing_exercise_insert_failed: ${insertError?.message}`);

    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_writing_generations: 1 });
    // deno-lint-ignore no-explicit-any
    return jsonResponse(toExercise(inserted as Record<string, any>, false));
  } catch (err) {
    const message = String(err);
    const isTruncation = message.includes('output_truncated');
    console.error('[writing-practice] generate_v2_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: isTruncation ? 'output_truncated' : 'openai_call_failed', message }, 502);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

async function handleCorrect(admin: Admin, userId: string, body: Record<string, unknown>) {
  const expressionId = body.expressionId as string | undefined;
  const mode = body.mode as string | undefined;
  const userAnswerFr = body.userAnswerFr as string | undefined;
  const grammarTags = Array.isArray(body.grammarTags) ? (body.grammarTags as string[]) : [];
  const exerciseId = (body.exerciseId as string | undefined) ?? null;
  const targetGrammar = (body.targetGrammar as string | undefined) ?? null;

  if (!expressionId || !mode || !userAnswerFr) return jsonResponse({ error: 'missing_or_invalid_fields' }, 400);

  const gate = await checkBudgetAndLock(admin, userId);
  if (gate.error) return gate.error;

  try {
    const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
    if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);
    if (userAnswerFr.length > limits.max_input_chars) return jsonResponse({ error: 'input_too_long' }, 400);

    const today = new Date().toISOString().slice(0, 10);
    const { data: usage } = await admin.from('ai_daily_usage').select('writing_corrections_count').eq('user_id', userId).eq('usage_date', today).maybeSingle();
    if ((usage?.writing_corrections_count ?? 0) >= limits.daily_writing_corrections) {
      return jsonResponse({ error: 'daily_limit_exceeded' }, 429);
    }

    if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
    const model = limits.allowed_models?.[0] ?? 'gpt-4o-mini';

    // Give the grader the actual exercise (saved expression + Korean prompt),
    // not just the bare answer -- without it, role explanations (subject vs
    // COI...) were guessed and often wrong.
    const { data: exprRow } = await admin.from('expressions').select('expression_fr').eq('id', expressionId).eq('user_id', userId).maybeSingle();
    let exercisePromptKo: string | null = null;
    let exerciseModelAnswer: string | null = null;
    let exerciseQuestionFr: string | null = null;
    if (exerciseId) {
      const { data: ex } = await admin
        .from('writing_exercises')
        .select('prompt_ko, model_answer_fr, question_fr')
        .eq('id', exerciseId)
        .eq('user_id', userId)
        .maybeSingle();
      exercisePromptKo = ex?.prompt_ko ?? null;
      exerciseModelAnswer = ex?.model_answer_fr ?? null;
      exerciseQuestionFr = ex?.question_fr ?? null;
    }
    // Speaking: the raw speech-recognition transcript + whether the learner edited it.
    const speechIn = (body.speech && typeof body.speech === 'object' ? body.speech : null) as Record<string, unknown> | null;
    const speech = speechIn
      ? {
          transcript_raw: typeof speechIn.transcriptRaw === 'string' ? speechIn.transcriptRaw.slice(0, 2000) : null,
          learner_edited: speechIn.edited === true,
        }
      : null;

    const systemPrompt = `You correct a Korean-speaking French learner's (B1~B2) written answer to a practice exercise. Evaluate ONLY what is given -- never fabricate facts about the learner. Multiple different phrasings can be equally correct; NEVER grade by exact string match against any single "expected" sentence. If the answer already conveys the meaning correctly and naturally, set corrected_fr to null -- do not force an unnecessary correction. explanation_ko is a short Korean explanation of the most important issue (or why it's already good); name grammar concepts with standard French terms (subjonctif, infinitif, groupe nominal (GN), proposition subordonnée, accord du participe passé...), explain in Korean. Identify syntactic roles precisely (Sujet, Verbe, COD, COI, complément prépositionnel, complément circonstanciel): e.g. in "se confier à quelqu'un", "à quelqu'un" is a COI, never the subject. When a slot requires a person, say that any noun phrase or pronoun denoting a person works (mon amie, ma sœur, lui...) -- never say a specific person's name is required. grammar_error_tags: short snake_case-ish tags for grammar points that need more practice (e.g. "subjonctif", "penser_a_de"), empty array if none.${targetGrammar ? ` Target grammar for this exercise: ${targetGrammar} -- set target_grammar_used accordingly.` : ' There is no specific target grammar for this exercise -- set target_grammar_used to null.'} ${correctionExtraPrompt({ isSpeech: !!speech, modelAnswerFr: exerciseModelAnswer })}`;
    const userPrompt = JSON.stringify({
      saved_expression_fr: exprRow?.expression_fr ?? null,
      exercise_prompt_ko: exercisePromptKo,
      exercise_question_fr: exerciseQuestionFr,
      target_grammar: targetGrammar,
      learner_answer_fr: userAnswerFr,
      ...(speech ? { speech } : {}),
    });

    const completion = await callOpenAI(systemPrompt, userPrompt, model, CORRECT_RESULT_SCHEMA, 'writing_correction', CORRECT_MAX_OUTPUT_TOKENS);
    const result = completion.result;

    const suggestedRating = suggestRatingFromCorrection({
      meaningOk: result.meaning_ok,
      hasGrammarErrors: result.grammar_errors.length > 0,
      hasVocabOrPrepositionErrors: result.vocab_preposition_errors.length > 0,
      hasTenseOrConjugationErrors: result.tense_conjugation_errors.length > 0,
    });

    const cleanTags = sanitizeGrammarTags(result.grammar_error_tags);
    const allTags = [...new Set([...grammarTags, ...cleanTags])];
    // Not using the target construction at all counts as a miss for it,
    // even if the sentence is otherwise fine -- that is what puts a weak
    // construction back in front of the learner (grammar_skills feeds
    // buildTodayQueue's weak-tag priority).
    const attemptCorrect = result.meaning_ok && result.grammar_errors.length === 0 && result.target_grammar_used !== false;
    for (const tag of allTags) {
      await admin.rpc('record_grammar_attempt', { p_tag: tag, p_correct: attemptCorrect });
    }

    const pricing = MODEL_PRICING_PER_1M_TOKENS[model] ?? MODEL_PRICING_PER_1M_TOKENS['gpt-4o-mini'];
    const cost = (completion.inputTokens / 1_000_000) * pricing.input + (completion.outputTokens / 1_000_000) * pricing.output;
    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_writing_corrections: 1 });

    return jsonResponse({ ok: true, correction: result, aiSuggestedRating: suggestedRating, exerciseId });
  } catch (err) {
    const message = String(err);
    const isTruncation = message.includes('output_truncated');
    console.error('[writing-practice] correct_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: isTruncation ? 'output_truncated' : 'openai_call_failed', message }, 502);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

// "AI에게 질문하기" on a graded writing card. Never touches review_states /
// review_attempts / grammar_skills: asking a question can't change the
// grade or complete the card. One thread per card attempt (client-generated
// id); the server rebuilds the context from the DB wherever it can
// (expression, exercise prompt, earlier turns) and stores both turns only
// after the AI call succeeds, so a failed call leaves nothing half-saved.
async function handleFollowup(admin: Admin, userId: string, body: Record<string, unknown>) {
  const threadId = typeof body.threadId === 'string' ? body.threadId : '';
  const expressionId = typeof body.expressionId === 'string' ? body.expressionId : '';
  const exerciseId = typeof body.exerciseId === 'string' && body.exerciseId ? body.exerciseId : null;
  const mode = typeof body.mode === 'string' ? body.mode : null;
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const clientCtx = (body.context && typeof body.context === 'object' ? body.context : {}) as Record<string, unknown>;

  if (!/^[0-9a-f-]{36}$/i.test(threadId) || !expressionId || !question) return jsonResponse({ error: 'missing_or_invalid_fields' }, 400);

  const { data: limits } = await admin.from('ai_rate_limits').select('*').eq('user_id', userId).single();
  if (!limits) return jsonResponse({ error: 'rate_limits_not_provisioned' }, 500);
  if (question.length > limits.max_input_chars) return jsonResponse({ error: 'input_too_long' }, 400);

  const { data: expr } = await admin
    .from('expressions')
    .select('id, expression_fr, meaning_ko, original_context, detailed_analysis')
    .eq('id', expressionId)
    .eq('user_id', userId)
    .maybeSingle();
  if (!expr) return jsonResponse({ error: 'expression_not_found' }, 404);

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const { count: todayCount } = await admin
    .from('review_followup_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('role', 'user')
    .gte('created_at', startOfDay.toISOString());
  if ((todayCount ?? 0) >= (limits.daily_followup_questions ?? 60)) return jsonResponse({ error: 'daily_limit_exceeded' }, 429);

  // Create the thread on the first question (idempotent on the client id),
  // then re-read it scoped to this user + expression: a thread id that
  // belongs to someone else or to another card is rejected, never appended to.
  const { data: existing } = await admin.from('review_followup_threads').select('id').eq('id', threadId).maybeSingle();
  if (!existing) {
    let promptKo: string | null = null;
    let targetGrammar: string | null = typeof clientCtx.targetGrammar === 'string' ? clientCtx.targetGrammar : null;
    if (exerciseId) {
      const { data: ex } = await admin.from('writing_exercises').select('prompt_ko, prompt_fr_pattern').eq('id', exerciseId).eq('user_id', userId).maybeSingle();
      promptKo = ex?.prompt_ko ?? null;
      targetGrammar = targetGrammar ?? ex?.prompt_fr_pattern ?? null;
    }
    const context = {
      prompt_ko: promptKo,
      target_grammar: targetGrammar,
      user_answer_fr: typeof clientCtx.userAnswerFr === 'string' ? clientCtx.userAnswerFr.slice(0, 2000) : null,
      correction: clientCtx.correction && typeof clientCtx.correction === 'object' ? clientCtx.correction : null,
    };
    const { error: createError } = await admin
      .from('review_followup_threads')
      .upsert({ id: threadId, user_id: userId, expression_id: expressionId, exercise_id: exerciseId, mode, context }, { onConflict: 'id', ignoreDuplicates: true });
    if (createError) return jsonResponse({ error: 'thread_create_failed', message: createError.message }, 500);
  }
  const { data: thread } = await admin
    .from('review_followup_threads')
    .select('id, context')
    .eq('id', threadId)
    .eq('user_id', userId)
    .eq('expression_id', expressionId)
    .maybeSingle();
  if (!thread) return jsonResponse({ error: 'thread_mismatch' }, 409);

  const { data: priorRows } = await admin
    .from('review_followup_messages')
    .select('role, content')
    .eq('thread_id', threadId)
    .order('created_at', { ascending: true });
  const history: FollowupTurn[] = ((priorRows ?? []) as FollowupTurn[]).slice(-MAX_HISTORY_TURNS * 2);

  // deno-lint-ignore no-explicit-any
  const tctx = (thread.context ?? {}) as Record<string, any>;
  // deno-lint-ignore no-explicit-any
  const analysis = (expr.detailed_analysis ?? {}) as Record<string, any>;
  const correction = tctx.correction ?? null;
  const ctx: FollowupContext = {
    expression_fr: expr.expression_fr,
    expression_meaning_ko: expr.meaning_ko,
    core_pattern: analysis.core_pattern?.pattern ?? null,
    original_context: expr.original_context,
    target_grammar: tctx.target_grammar ?? null,
    prompt_ko: tctx.prompt_ko ?? null,
    user_answer_fr: tctx.user_answer_fr ?? null,
    model_answer_fr: correction?.corrected_fr ?? null,
    correction_summary: correction
      ? {
          meaning_ok: correction.meaning_ok,
          explanation_ko: correction.explanation_ko,
          errors: [...(correction.grammar_errors ?? []), ...(correction.vocab_preposition_errors ?? []), ...(correction.tense_conjugation_errors ?? [])],
          naturalness_notes_ko: correction.naturalness_notes_ko ?? null,
        }
      : null,
  };

  const gate = await checkBudgetAndLock(admin, userId);
  if (gate.error) return gate.error;

  try {
    if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);
    const model = limits.allowed_models?.[0] ?? 'gpt-4o-mini';
    const completion = await callOpenAI(
      FOLLOWUP_SYSTEM_PROMPT,
      buildFollowupUserPayload(ctx, history, question),
      model,
      FOLLOWUP_RESULT_SCHEMA,
      'review_followup_answer',
      FOLLOWUP_MAX_OUTPUT_TOKENS
    );
    const answer = sanitizeFollowupAnswer(completion.result);

    const now = Date.now();
    const { data: inserted, error: msgError } = await admin
      .from('review_followup_messages')
      .insert([
        { thread_id: threadId, user_id: userId, role: 'user', content: question, created_at: new Date(now).toISOString() },
        {
          thread_id: threadId,
          user_id: userId,
          role: 'assistant',
          content: answerToHistoryText(answer),
          payload: answer,
          model,
          created_at: new Date(now + 1).toISOString(),
        },
      ])
      .select('id, role');
    if (msgError) throw new Error(`followup_message_insert_failed: ${msgError.message}`);
    await admin.from('review_followup_threads').update({ mode }).eq('id', threadId);

    const pricing = MODEL_PRICING_PER_1M_TOKENS[model] ?? MODEL_PRICING_PER_1M_TOKENS['gpt-4o-mini'];
    const cost = (completion.inputTokens / 1_000_000) * pricing.input + (completion.outputTokens / 1_000_000) * pricing.output;
    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: cost, p_conversation_turns: 1 });

    const assistantRow = ((inserted ?? []) as { id: string; role: string }[]).find((r) => r.role === 'assistant');
    return jsonResponse({ ok: true, threadId, messageId: assistantRow?.id ?? null, answer });
  } catch (err) {
    const message = String(err);
    const isTruncation = message.includes('output_truncated');
    console.error('[writing-practice] followup_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: isTruncation ? 'output_truncated' : 'openai_call_failed', message }, 502);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

/**
 * French speech-to-text of a finished recording (base64 in JSON). Returns
 * the words as spoken -- never corrected, the grader needs the real answer.
 */
async function handleTranscribe(admin: Admin, userId: string, body: Record<string, unknown>) {
  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
  const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
  const ext = audioExtension(mimeType);
  const durationSec = Math.min(MAX_AUDIO_SECONDS, Math.max(1, Math.ceil(Number(body.durationMs ?? 0) / 1000) || 1));
  if (!audioBase64) return jsonResponse({ error: 'missing_audio' }, 400);
  if (!ext) return jsonResponse({ error: 'unsupported_audio_format' }, 400);
  if (base64ByteLength(audioBase64) > MAX_AUDIO_BYTES) return jsonResponse({ error: 'audio_too_large' }, 413);

  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from('ai_daily_usage').select('speech_seconds').eq('user_id', userId).eq('usage_date', today).maybeSingle();
  if ((usage?.speech_seconds ?? 0) + durationSec > DAILY_SPEECH_SECONDS_LIMIT) return jsonResponse({ error: 'daily_limit_exceeded' }, 429);
  if (!OPENAI_API_KEY) return jsonResponse({ error: 'openai_key_not_configured' }, 500);

  const lock = await checkBudgetAndLock(admin, userId);
  if (lock.error) return lock.error;
  try {
    let bytes: Uint8Array;
    try {
      const bin = atob(audioBase64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      return jsonResponse({ error: 'invalid_audio_encoding' }, 400);
    }
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mimeType.split(';')[0] }), `answer.${ext}`);
    form.append('model', TRANSCRIBE_MODEL);
    form.append('language', 'fr');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('prompt', buildTranscribePrompt({ expressionFr: typeof body.expressionFr === 'string' ? body.expressionFr : null }));
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: form,
    });
    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      console.error('[writing-practice] transcribe_failed', response.status, errorBody.slice(0, 500));
      return jsonResponse({ error: 'transcription_failed', message: `openai_http_${response.status}` }, 502);
    }
    const payload = await response.json();
    const text = cleanTranscript(payload?.text);
    await admin.rpc('increment_ai_usage', { p_user_id: userId, p_cost_usd: transcribeCostUsd(durationSec), p_speech_seconds: durationSec });
    if (!text) return jsonResponse({ ok: false, error: 'no_speech' });
    return jsonResponse({ ok: true, text });
  } catch (err) {
    console.error('[writing-practice] transcribe_failed', err instanceof Error ? err.stack ?? err.message : err);
    return jsonResponse({ error: 'transcription_failed', message: String(err) }, 502);
  } finally {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
  }
}

/** Kill switch + 1-concurrent-request lock, shared by both actions' AI-calling paths. */
async function checkBudgetAndLock(admin: Admin, userId: string): Promise<{ error: Response | null }> {
  const { data: config } = await admin.from('ai_system_config').select('*').eq('id', true).single();
  if (!config?.ai_enabled) {
    console.warn('[writing-practice] rejected: ai_disabled');
    return { error: jsonResponse({ error: 'ai_disabled', message: 'AI 기능이 현재 일시 중지되어 있습니다.' }, 503) };
  }

  await admin.rpc('sweep_stale_ai_locks', { p_max_age_seconds: 120 });
  const { error: lockError } = await admin.from('ai_active_requests').insert({ user_id: userId });
  if (lockError) {
    console.warn('[writing-practice] rejected: concurrent_request_limit', lockError.message);
    return { error: jsonResponse({ error: 'concurrent_request_limit', message: '이전 요청이 아직 처리중입니다.' }, 429) };
  }

  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from('ai_daily_usage').select('estimated_cost_usd').eq('user_id', userId).eq('usage_date', today).maybeSingle();
  if ((usage?.estimated_cost_usd ?? 0) >= config.daily_budget_usd) {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
    return { error: jsonResponse({ error: 'daily_budget_exceeded' }, 429) };
  }
  const month = `${today.slice(0, 7)}-01`;
  const { data: monthlyUsage } = await admin.from('ai_monthly_usage').select('estimated_cost_usd').eq('user_id', userId).eq('usage_month', month).maybeSingle();
  if ((monthlyUsage?.estimated_cost_usd ?? 0) >= config.monthly_budget_usd) {
    await admin.from('ai_active_requests').delete().eq('user_id', userId);
    return { error: jsonResponse({ error: 'monthly_budget_exceeded' }, 429) };
  }

  return { error: null };
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hashBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function callOpenAI(
  systemPrompt: string,
  userPrompt: string,
  model: string,
  schema: unknown,
  schemaName: string,
  maxOutputTokens: number
): Promise<{ result: any; inputTokens: number; outputTokens: number }> {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: maxOutputTokens,
      response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw new Error(`openai_http_${response.status}: ${errorBody.slice(0, 500)}`);
  }

  const payload = await response.json();
  const choice = payload.choices?.[0];
  const content = choice?.message?.content;
  if (!content) throw new Error('openai_empty_response');
  if (choice?.finish_reason && choice.finish_reason !== 'stop') {
    throw new Error(`output_truncated: finish_reason=${choice.finish_reason}, length=${content.length}`);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`output_truncated: invalid_json, length=${content.length}`);
  }

  return {
    result: parsed,
    inputTokens: payload.usage?.prompt_tokens ?? 0,
    outputTokens: payload.usage?.completion_tokens ?? 0,
  };
}
