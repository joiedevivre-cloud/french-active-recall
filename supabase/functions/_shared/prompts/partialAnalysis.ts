// 표현장 re-analysis of ONE part of a saved expression's detailed analysis
// ("응용 예문만 재생성", "문법 설명만 재분석", "핵심 단어의 다양한 쓰임만
// 재분석") and the example top-up used by the full analysis.
//
// The model gets the SAME detailed-v4 system prompt as a full analysis (one
// set of rules), plus a FOCUS paragraph naming the only fields to return,
// and a strict sub-schema of DETAILED_RESULT_ITEM_SCHEMA. The client merges
// the part into the stored detailed_analysis (mergePartialAnalysis) only on
// success, so a failed call never changes what the learner already has.
//
// Pure / no Deno APIs: used by analyze-batch, the web client, Vitest and
// scripts/eval-detailed-analysis.ts.
import { buildSystemPrompt } from './detailedAnalysis.ts';
import {
  CORE_PATTERN_SCHEMA,
  SENTENCE_STRUCTURE_SCHEMA,
  STRUCTURE_COMPONENT_SCHEMA,
  GRAMMAR_POINT_SCHEMA,
  SIMILAR_EXPRESSION_SCHEMA,
  KEY_WORD_USES_SCHEMA,
  CEFR_ENUM,
} from '../detailedAnalysisSchema.ts';
import { EXAMPLE_MAX, collectExamples, pickVariedExamples, type CollectedExamples, type ExampleAccessors } from '../exampleQuality.ts';

export type AnalysisPart = 'examples' | 'grammar' | 'key_word_uses';
export const ANALYSIS_PARTS: readonly AnalysisPart[] = ['examples', 'grammar', 'key_word_uses'];

/** detailed_analysis keys each part replaces (nothing else is touched). */
export const PART_FIELDS: Record<AnalysisPart, readonly string[]> = {
  examples: ['example_sentences'],
  grammar: ['core_pattern', 'sentence_structure', 'structure_components', 'grammar_points', 'common_mistakes', 'similar_expressions'],
  key_word_uses: ['key_word_uses'],
};

export const PART_MAX_OUTPUT_TOKENS: Record<AnalysisPart, number> = {
  examples: 2500,
  grammar: 6000,
  key_word_uses: 2000,
};

// An example with the model's own check (dropped when any flag is false).
export const CHECKED_EXAMPLE_SCHEMA = {
  type: 'object',
  properties: {
    fr: { type: 'string' },
    ko: { type: 'string' },
    structure_fr: { type: 'string' },
    cefr_level: { type: 'string', enum: CEFR_ENUM },
    self_check: {
      type: 'object',
      properties: {
        grammar_ok: { type: 'boolean' },
        expression_used_correctly: { type: 'boolean' },
        natural_ok: { type: 'boolean' },
        translation_ok: { type: 'boolean' },
        structure_unique: { type: 'boolean' },
      },
      required: ['grammar_ok', 'expression_used_correctly', 'natural_ok', 'translation_ok', 'structure_unique'],
      additionalProperties: false,
    },
  },
  required: ['fr', 'ko', 'structure_fr', 'cefr_level', 'self_check'],
  additionalProperties: false,
};

export function partSchema(part: AnalysisPart) {
  const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  if (part === 'examples') return obj({ example_sentences: { type: 'array', items: CHECKED_EXAMPLE_SCHEMA } });
  if (part === 'key_word_uses') return obj({ key_word_uses: KEY_WORD_USES_SCHEMA });
  return obj({
    grammar_note: { type: 'string' },
    core_pattern: CORE_PATTERN_SCHEMA,
    sentence_structure: SENTENCE_STRUCTURE_SCHEMA,
    structure_components: { type: 'array', items: STRUCTURE_COMPONENT_SCHEMA },
    grammar_points: { type: 'array', items: GRAMMAR_POINT_SCHEMA },
    common_mistakes: { type: 'array', items: { type: 'string' } },
    similar_expressions: { type: 'array', items: SIMILAR_EXPRESSION_SCHEMA },
  });
}

export interface PartContext {
  /** the core construction already found (e.g. "prendre la peine de + infinitif") */
  corePattern?: string | null;
  /** examples to keep / not repeat */
  keepExamples?: { fr: string; structure_fr?: string }[];
  /** how many examples are still needed (examples part only) */
  need?: number;
}

const FOCUS: Record<AnalysisPart, string> = {
  examples: `FOCUS: return ONLY "example_sentences" (the other fields are already saved). Follow every example_sentences rule above, and before answering CHECK each sentence and fill self_check honestly:
- grammar_ok: no grammar, agreement or spelling error;
- expression_used_correctly: the core construction is used with its required préposition / mood / complement, pronouns in the right position (before the verb they depend on, before the infinitif if they complete it);
- natural_ok: a native Quebec or France speaker would really say it -- not a textbook calque;
- translation_ok: "ko" is a faithful, natural Korean translation (no added or lost meaning, no grammar terms);
- structure_unique: its structure_fr is different from every other sentence's (only swapping the subject, a noun or an adjective is NOT a different structure).
Rewrite a sentence that fails a check; if it still fails, mark it false (it will be dropped). Give fewer sentences rather than an unnatural one.`,
  grammar: `FOCUS: return ONLY grammar_note, core_pattern, sentence_structure, structure_components, grammar_points, common_mistakes and similar_expressions (the meaning, vocabulary, examples and key_word_uses are already saved). Follow every rule above for these fields.`,
  key_word_uses: `FOCUS: return ONLY "key_word_uses" (everything else is already saved). Follow the key_word_uses rule above; check every example_fr for grammar and naturalness and every example_ko for a faithful translation.`,
};

export function buildPartSystemPrompt(part: AnalysisPart, ctx: PartContext = {}): string {
  const lines = [buildSystemPrompt(1, true), '', FOCUS[part]];
  if (ctx.corePattern) lines.push(`The core construction of this sentence is "${ctx.corePattern}"${part === 'examples' ? ' -- every example uses it' : ''}.`);
  if (part === 'examples') {
    const keep = ctx.keepExamples ?? [];
    if (keep.length) {
      lines.push(
        `These sentences are already kept -- do not repeat them, and use a structure_fr different from each of theirs: ${keep
          .map((k) => `"${k.fr}"${k.structure_fr ? ` (${k.structure_fr})` : ''}`)
          .join('; ')}.`
      );
    }
    if (ctx.need) lines.push(`Return ${ctx.need} to ${ctx.need + 1} new sentences.`);
  }
  return lines.join('\n');
}

// ---- examples: keep good, varied ones, top up the rest -------------------

export interface DetailedExample {
  fr: string;
  ko: string;
  structure_fr?: string;
  cefr_level?: string;
}

// deno-lint-ignore no-explicit-any
type AnyExample = any;
const EXAMPLE_ACC: ExampleAccessors<AnyExample> = {
  text: (e) => (typeof e?.fr === 'string' ? e.fr : ''),
  frame: (e) => (typeof e?.structure_fr === 'string' ? e.structure_fr : ''),
  check: (e) => e?.self_check,
};

/** Stored shape: the self_check flags are not kept. */
export function toDetailedExample(e: AnyExample): DetailedExample {
  const out: DetailedExample = { fr: String(e.fr).trim(), ko: typeof e.ko === 'string' ? e.ko.trim() : '' };
  if (typeof e.structure_fr === 'string') out.structure_fr = e.structure_fr.trim();
  if (typeof e.cefr_level === 'string') out.cefr_level = e.cefr_level;
  return out;
}

/** Good, varied examples only (input sentence excluded). */
export function filterDetailedExamples(list: unknown, sentence: string): DetailedExample[] {
  return pickVariedExamples(Array.isArray(list) ? list : [], EXAMPLE_ACC, { avoidTexts: [sentence] }).map(toDetailedExample);
}

/**
 * Keeps the good examples of `first` and asks `more(need, kept)` for the
 * missing ones -- bounded by EXAMPLE_MAX_TOP_UP_ROUNDS (exampleQuality.ts).
 */
export async function collectDetailedExamples(
  first: unknown,
  sentence: string,
  more: (need: number, kept: DetailedExample[]) => Promise<unknown>
): Promise<CollectedExamples<DetailedExample>> {
  const toList = (x: unknown) => (Array.isArray(x) ? x : []).filter((e) => typeof e?.fr === 'string');
  const out = await collectExamples<AnyExample>(toList(first), EXAMPLE_ACC, async (need, kept) => toList(await more(need, kept.map(toDetailedExample))), {
    avoidTexts: [sentence],
    max: EXAMPLE_MAX,
  });
  return { ...out, examples: out.examples.map(toDetailedExample) };
}

// ---- merge -----------------------------------------------------------------

/**
 * The stored detailed_analysis with ONLY `part`'s fields replaced. Every
 * other key (and anything unknown to this version) is kept as it was.
 * Returns null when the part has nothing usable (the caller then keeps the
 * old analysis untouched).
 */
export function mergePartialAnalysis(
  existing: Record<string, unknown> | null | undefined,
  part: AnalysisPart,
  result: Record<string, unknown>
): Record<string, unknown> | null {
  const base: Record<string, unknown> = { ...(existing ?? {}) };
  if (part === 'examples') {
    const ex = Array.isArray(result.example_sentences) ? result.example_sentences : [];
    if (ex.length === 0) return null;
    base.example_sentences = ex.slice(0, EXAMPLE_MAX).map(toDetailedExample);
    return base;
  }
  if (part === 'key_word_uses') {
    const kw = result.key_word_uses as { word?: string; uses?: unknown[] } | null | undefined;
    base.key_word_uses = kw && kw.word?.trim() && (kw.uses ?? []).length > 0 ? kw : null;
    return base;
  }
  const gps = Array.isArray(result.grammar_points) ? result.grammar_points : [];
  if (gps.length === 0) return null;
  for (const k of PART_FIELDS.grammar) if (k in result) base[k] = result[k];
  return base;
}
