// One place for "which parameters does this model take" and "what does it
// cost", shared by the Edge Functions and scripts/eval-*.ts (pure, no Deno).
//
// gpt-5.x / gpt-6.x / o-series are reasoning models: they reject `max_tokens`
// and need `max_completion_tokens` (which also covers their hidden reasoning
// tokens) plus a `reasoning_effort`. Older chat models reject
// `reasoning_effort`. Checked against the live API on 2026-12-12.

/** USD per 1M tokens, standard tier (developers.openai.com/api/docs/pricing, read 2026-12-12). */
export const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5 },
  'gpt-5.4': { input: 2.5, output: 15 },
  'gpt-5.6-luna': { input: 0.2, output: 1.2 },
  'gpt-5.6-terra': { input: 2, output: 12 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-sol': { input: 2, output: 10 },
  'gpt-6.1-sol': { input: 2, output: 10 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.3-astra': { input: 8, output: 40 },
};

export function isReasoningModel(model: string): boolean {
  return /^(gpt-5|gpt-6|o\d)/.test(model);
}

/** Cost in USD; unknown models are priced like the most expensive known one (never under-booked). */
export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICING[model] ?? { input: 10, output: 50 };
  return (inputTokens * p.input + outputTokens * p.output) / 1e6;
}

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

/**
 * Token-limit and effort fields for a chat.completions body. For reasoning
 * models the limit is raised so the hidden reasoning cannot eat the JSON
 * answer; effort defaults to 'low' (supported by every reasoning model we
 * call; 'none' is not accepted by all of them).
 */
export function limitParams(model: string, maxOutputTokens: number, effort: ReasoningEffort = 'low'): Record<string, unknown> {
  if (!isReasoningModel(model)) return { max_tokens: maxOutputTokens };
  const extra = effort === 'none' ? 0 : effort === 'low' ? 2000 : effort === 'medium' ? 6000 : 12000;
  return { max_completion_tokens: maxOutputTokens + extra, reasoning_effort: effort };
}

export function chatBody(opts: {
  model: string;
  system: string;
  user: unknown;
  schema: unknown;
  name: string;
  maxTokens: number;
  effort?: ReasoningEffort;
}): Record<string, unknown> {
  return {
    model: opts.model,
    ...limitParams(opts.model, opts.maxTokens, opts.effort),
    response_format: { type: 'json_schema', json_schema: { name: opts.name, strict: true, schema: opts.schema } },
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.user },
    ],
  };
}

/** Raised when the model hit its output limit: the JSON is cut and unusable. */
export class OutputTruncatedError extends Error {
  constructor(public finishReason: string) {
    super(`output_truncated: finish_reason=${finishReason}`);
  }
}
export const isTruncation = (err: unknown) => err instanceof OutputTruncatedError || /output_truncated/.test(String(err));
