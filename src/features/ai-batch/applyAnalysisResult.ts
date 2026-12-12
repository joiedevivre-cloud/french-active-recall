import { supabase } from '@/lib/supabase';
import type { BatchItemResult, DetailedBatchItemResult } from '@/features/ai-batch/aiBatchClient';
import { guardDetailedResult } from '@/features/ai-batch/detailedAnalysisGuard';
import type { AnalysisPart } from '@/features/ai-batch/aiBatchClient';
import { mergePartialAnalysis } from '../../../supabase/functions/_shared/prompts/partialAnalysis';

// v2: added core_pattern (multi-word idiomatic/semi-auxiliary pattern
// recognition, e.g. "se mettre à + infinitif") as the primary field --
// v1's sentence_structure only fit subordinate-clause sentences, so a
// sentence like "Je me suis mise à chercher..." got nothing but a
// word-by-word vocabulary breakdown. See README "AI 분석 품질".
// v3: Construction grammaticale cards (required_complement/mood/preposition
// + alternatives), structure_components, sentence_error vs learning_point,
// French grammar terminology. Must match DETAILED_PROMPT_VERSION in
// supabase/functions/_shared/prompts/detailedAnalysis.ts.
// v4: per-card category/definition/nuance/CECRL/pronoun transformation,
// 5-6 example sentences with structure + level, key_word_uses. All stored
// inside the existing detailed_analysis jsonb -- no migration; v1-v3 rows
// keep rendering because every v4 field is optional in the UI.
export const DETAILED_ANALYSIS_VERSION = 'detailed-v4';

/**
 * Fallback when the caller doesn't know the version: v4-only fields
 * (grammar_points[].category_fr, example_sentences[].structure_fr) are
 * required by the v4 schema, so their absence means a v3 result.
 */
export function inferDetailedVersion(result: DetailedBatchItemResult): string {
  const v4 =
    (result.grammar_points ?? []).some((gp) => gp.category_fr !== undefined) ||
    (result.example_sentences ?? []).some((ex) => ex.structure_fr !== undefined);
  return v4 ? DETAILED_ANALYSIS_VERSION : 'detailed-v3';
}

function isDetailedResult(result: BatchItemResult | DetailedBatchItemResult): result is DetailedBatchItemResult {
  return 'sentence_structure' in result;
}

/**
 * Stamps every given expression as "a request is actually in flight right
 * now", BEFORE calling analyze-batch. Without this, a row sits at
 * 'pending' (or stays 'failed') while genuinely being retried, which is
 * exactly what made a stuck request indistinguishable from one nobody had
 * asked to analyze yet. See src/features/ai-batch/staleAnalysis.ts for how
 * a request that never comes back gets detected later.
 */
export async function markAnalyzing(expressionIds: string[]): Promise<void> {
  if (expressionIds.length === 0) return;
  await supabase
    .from('expressions')
    .update({ ai_analysis_status: 'analyzing', analysis_requested_at: new Date().toISOString() })
    .in('id', expressionIds);
}

/**
 * Writes one AI analysis result back onto its expression row (used by the
 * auto-trigger-after-save path, the library's individual/batch retry, and
 * the detail screen's "AI 다시 분석"). Passing `result: null` means the
 * analysis failed -- this ONLY flips ai_analysis_status to 'failed' and
 * touches nothing else, so the original expression_fr/meaning_ko/detailed
 * analysis the user already has is never lost or altered.
 *
 * If the user has manually edited meaning_ko (meaning_ko_user_edited），
 * re-analysis NEVER overwrites it -- every other field still updates
 * normally, since the user only asked to protect the meaning they typed,
 * not to freeze the whole row.
 */
export async function applyAnalysisResult(
  expressionId: string,
  result: BatchItemResult | DetailedBatchItemResult | null,
  /**
   * Prompt version that actually produced a DETAILED result: the server's
   * prompt_version, or the bundled prompt version for a manual (ChatGPT)
   * analysis. Omitted -> inferred from the result's shape.
   */
  promptVersion?: string
): Promise<void> {
  if (!result) {
    await supabase.from('expressions').update({ ai_analysis_status: 'failed' }).eq('id', expressionId);
    return;
  }

  const { data: current } = await supabase
    .from('expressions')
    .select('meaning_ko_user_edited')
    .eq('id', expressionId)
    .maybeSingle();

  const update: Record<string, unknown> = {
    grammar_note: result.grammar_note,
    cefr_level: result.cefr_level,
    corrected_fr: result.corrected_fr,
    key_phrase: result.key_phrase,
    ai_analysis_status: 'completed',
  };
  if (!current?.meaning_ko_user_edited) {
    update.meaning_ko = result.meaning_ko;
  }

  // Drop self-contradicting claims (e.g. an error warning on a correct
  // sentence) before they are cached -- see detailedAnalysisGuard.ts.
  const guarded = isDetailedResult(result) ? guardDetailedResult(result) : null;
  if (guarded) {
    update.detailed_analysis = {
      core_pattern: guarded.core_pattern,
      sentence_structure: guarded.sentence_structure,
      structure_components: guarded.structure_components ?? [],
      grammar_points: guarded.grammar_points,
      vocabulary: guarded.vocabulary,
      common_mistakes: guarded.common_mistakes,
      similar_expressions: guarded.similar_expressions,
      example_sentences: guarded.example_sentences,
      key_word_uses: guarded.key_word_uses ?? null,
    };
    update.analyzed_at = new Date().toISOString();
    update.analysis_version = promptVersion ?? inferDetailedVersion(guarded);
  }

  await supabase.from('expressions').update(update).eq('id', expressionId);

  // expression_examples still gets ONE representative example (used by
  // TodayReview's fill-in-the-blank card) regardless of detailed mode --
  // detailed's example_sentences[0] doubles as that representative example.
  const exampleFr = guarded ? guarded.example_sentences[0]?.fr ?? result.example_fr : result.example_fr;
  const exampleKo = guarded ? guarded.example_sentences[0]?.ko ?? result.example_translation_ko : result.example_translation_ko;
  if (!exampleFr) return;

  await upsertRepresentativeExample(expressionId, exampleFr, exampleKo);
}

async function upsertRepresentativeExample(expressionId: string, exampleFr: string, exampleKo: string): Promise<void> {
  // No client-side idempotency key on expression_examples -- check-then-write
  // so re-running analysis for the same expression doesn't pile up examples.
  const { data: existing } = await supabase
    .from('expression_examples')
    .select('id')
    .eq('expression_id', expressionId)
    .limit(1)
    .maybeSingle();

  if (existing) {
    await supabase.from('expression_examples').update({ sentence_fr: exampleFr, translation_ko: exampleKo }).eq('id', existing.id);
  } else {
    await supabase.from('expression_examples').insert({
      expression_id: expressionId,
      sentence_fr: exampleFr,
      translation_ko: exampleKo,
      is_user_created: false,
    });
  }
}

/**
 * 표현장 re-analysis of ONE part: replaces only that part of
 * detailed_analysis (and grammar_note for the grammar part). Nothing about
 * the row's identity or learning is touched -- id, review_states, stats,
 * study_meta, is_favorite, meaning_ko, ai_analysis_status stay as they are.
 * Returns false (and writes nothing) when the result has nothing usable.
 */
export async function applyPartialAnalysis(
  expressionId: string,
  part: AnalysisPart,
  result: Record<string, unknown>,
  promptVersion?: string
): Promise<boolean> {
  const { data: current, error } = await supabase
    .from('expressions')
    .select('expression_fr, corrected_fr, detailed_analysis')
    .eq('id', expressionId)
    .maybeSingle();
  if (error || !current) return false;
  const merged = mergePartialAnalysis(current.detailed_analysis as Record<string, unknown> | null, part, result);
  if (!merged) return false;
  // same guard as a full analysis (drops self-contradicting claims, repeated examples)
  const guarded = guardDetailedResult({
    vocabulary: [],
    grammar_points: [],
    example_sentences: [],
    ...merged,
    expression_fr: current.expression_fr,
    corrected_fr: current.corrected_fr,
  } as unknown as DetailedBatchItemResult) as unknown as Record<string, unknown>;
  const detailed: Record<string, unknown> = { ...merged };
  for (const k of ['vocabulary', 'grammar_points', 'example_sentences', 'key_word_uses']) if (k in merged) detailed[k] = guarded[k];
  if (part === 'examples' && (detailed.example_sentences as unknown[]).length === 0) return false;

  const update: Record<string, unknown> = { detailed_analysis: detailed, analyzed_at: new Date().toISOString() };
  if (promptVersion) update.analysis_version = promptVersion;
  if (part === 'grammar' && typeof result.grammar_note === 'string' && result.grammar_note.trim()) update.grammar_note = result.grammar_note;
  const { error: updateError } = await supabase.from('expressions').update(update).eq('id', expressionId);
  if (updateError) return false;

  if (part === 'examples') {
    const first = (detailed.example_sentences as { fr: string; ko: string }[])[0];
    if (first?.fr) await upsertRepresentativeExample(expressionId, first.fr, first.ko ?? '');
  }
  return true;
}
