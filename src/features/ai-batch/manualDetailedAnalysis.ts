// "ChatGPT로 수동 분석": the detailed-v4 analysis without an API call.
// The learner copies a prompt into ChatGPT and pastes the JSON reply back.
//
// Consistency with "AI 분석" / "AI 다시 분석" is by construction, not by copy:
// - prompt  = the SAME buildSystemPrompt(1, true) analyze-batch sends,
//             plus the SAME JSON Schema (the API enforces it via strict
//             mode; here it is spelled out because ChatGPT can't be forced);
// - parsing = checkAgainstSchema() against that same schema;
// - saving  = applyAnalysisResult(), which runs guardDetailedResult() and
//             stamps the same analysis_version as the API path.
//
// This is NOT the CSV capture prompt (src/content/chatgpt-prompt.md / paste
// save: many expressions -> "fr, ko" rows) nor the 실전 회화 prompt -- those
// collect or practise expressions; this analyses ONE saved sentence.
import { buildSystemPrompt } from '../../../supabase/functions/_shared/prompts/detailedAnalysis';
import { buildResponseSchema, DETAILED_RESULT_ITEM_SCHEMA } from '../../../supabase/functions/_shared/detailedAnalysisSchema';
import { checkAgainstSchema } from '@/lib/jsonSchemaCheck';
import type { DetailedBatchItemResult } from '@/features/ai-batch/aiBatchClient';

export function buildManualDetailedPrompt(sentence: string): string {
  return [
    buildSystemPrompt(1, true),
    '',
    'OUTPUT FORMAT: reply with ONE ```json code block and nothing else. It must validate against this JSON Schema exactly (every property required, null where the schema allows null, no extra properties):',
    JSON.stringify(buildResponseSchema(DETAILED_RESULT_ITEM_SCHEMA)),
    '',
    'Input (JSON array of sentences):',
    JSON.stringify([sentence]),
  ].join('\n');
}

export interface ManualParseResult {
  result: DetailedBatchItemResult | null;
  errors: string[];
  warnings: string[];
}

/** Pulls the JSON object out of a ChatGPT reply (code fence, or the outermost {...}). */
export function extractJson(text: string): string | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fence ? fence[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  return start >= 0 && end > start ? body.slice(start, end + 1) : null;
}

/**
 * Validates a pasted reply for `sentence`. Accepts the API envelope
 * {results:[item]} or a bare item. expression_fr is forced back to the
 * saved sentence (the API path matches results by it; ChatGPT sometimes
 * "fixes" it -- real corrections belong in corrected_fr).
 */
export function parseManualDetailedResult(text: string, sentence: string): ManualParseResult {
  const json = extractJson(text);
  if (!json) return { result: null, errors: ['JSON을 찾지 못했습니다. ChatGPT 답변의 ```json 블록 전체를 붙여넣어 주세요.'], warnings: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    return { result: null, errors: [`JSON 형식 오류: ${err instanceof Error ? err.message : String(err)} (답변이 중간에 잘렸을 수 있습니다)`], warnings: [] };
  }
  const obj = parsed as Record<string, unknown>;
  let item: unknown = parsed;
  if (obj && typeof obj === 'object' && 'results' in obj) {
    const results = obj.results;
    if (!Array.isArray(results) || results.length !== 1) {
      return { result: null, errors: ['results에는 결과가 정확히 1개 있어야 합니다.'], warnings: [] };
    }
    item = results[0];
  }
  const checked = checkAgainstSchema<DetailedBatchItemResult>(item, DETAILED_RESULT_ITEM_SCHEMA, 'result');
  if (!checked.value) return { result: null, errors: checked.errors, warnings: checked.warnings };
  const warnings = [...checked.warnings];
  if (checked.value.expression_fr.trim() !== sentence.trim()) {
    warnings.push('expression_fr가 저장된 문장과 달라 원문으로 되돌렸습니다 (수정 제안은 corrected_fr에 있어야 합니다).');
  }
  return { result: { ...checked.value, expression_fr: sentence }, errors: [], warnings };
}
