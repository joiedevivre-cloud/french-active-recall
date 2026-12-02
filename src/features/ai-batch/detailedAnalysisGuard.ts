import type { DetailedBatchItemResult, PronounTransformation } from '@/features/ai-batch/aiBatchClient';

/**
 * Deterministic consistency check on a detailed analysis BEFORE it is
 * saved -- the prompt asks the model not to contradict the input
 * sentence, but this makes the most visible failure impossible instead of
 * merely unlikely (README "실제 오류 vs 학습 포인트").
 *
 * - The sentence is correct (corrected_fr is null or identical to the
 *   input) -> no vocabulary item may claim a sentence_error. This is the
 *   "fatigue: gender agreement" / "apprendre: wrong verb form" false
 *   warning bug: a claimed error on a correct sentence is dropped.
 * - An incorrect_example that is just the (correct) input sentence itself
 *   is a contradiction -> dropped.
 * - An "alternative" whose rewritten_sentence is the input itself is not
 *   an alternative -> dropped.
 * - mood_requirement only makes sense for a clause complement -> forced
 *   to 'none' otherwise, so the UI never prints "infinitif au subjonctif".
 * - v4: a pronoun_transformation that doesn't change the sentence or lacks
 *   its pronoun -> null; example_sentences identical to the input or to
 *   each other -> dropped (max 6); empty key_word_uses -> null.
 *
 * Pure function: returns a new object, never mutates its input.
 */
export function guardDetailedResult(result: DetailedBatchItemResult): DetailedBatchItemResult {
  const original = normalizeSentence(result.expression_fr);
  const sentenceIsCorrect = !result.corrected_fr || normalizeSentence(result.corrected_fr) === original;

  const vocabulary = (result.vocabulary ?? []).map((v) =>
    sentenceIsCorrect && v.sentence_error ? { ...v, sentence_error: null } : v
  );

  const grammar_points = (result.grammar_points ?? []).map((gp) => {
    const next = { ...gp };
    if (next.required_complement && next.required_complement !== 'clause' && next.mood_requirement && next.mood_requirement !== 'none') {
      next.mood_requirement = 'none';
    }
    if (sentenceIsCorrect && next.incorrect_example && normalizeSentence(next.incorrect_example.fr) === original) {
      next.incorrect_example = null;
    }
    // v4: a "pronoun transformation" that leaves the sentence unchanged, or
    // whose result doesn't contain the pronoun at all, is not one.
    if (next.pronoun_transformation && !isRealPronounTransformation(next.pronoun_transformation, original)) {
      next.pronoun_transformation = null;
    }
    if (next.alternatives) {
      next.alternatives = next.alternatives
        .filter((alt) => normalizeSentence(alt.rewritten_sentence) !== original)
        .map((alt) =>
          alt.required_complement !== 'clause' && alt.mood_requirement !== 'none' ? { ...alt, mood_requirement: 'none' as const } : alt
        );
    }
    return next;
  });

  // v4: an "applied example" identical to the input isn't new; duplicates
  // and anything past the 6 the prompt asks for are dropped.
  const seen = new Set<string>([original]);
  const example_sentences = (result.example_sentences ?? [])
    .filter((ex) => {
      const key = normalizeSentence(ex.fr ?? '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_EXAMPLE_SENTENCES);

  // v4: an empty key-word section is the same as none.
  const kw = result.key_word_uses;
  const key_word_uses = kw && kw.word?.trim() && (kw.uses ?? []).length > 0 ? { ...kw, uses: kw.uses.slice(0, MAX_KEY_WORD_USES) } : null;

  return { ...result, vocabulary, grammar_points, example_sentences, key_word_uses };
}

export const MAX_EXAMPLE_SENTENCES = 6;
export const MAX_KEY_WORD_USES = 6;

function isRealPronounTransformation(t: PronounTransformation, original: string): boolean {
  const transformed = normalizeSentence(t.transformed_sentence ?? '');
  const pronoun = normalizeSentence(t.pronoun ?? '').replace(/'$/, '');
  if (!transformed || !pronoun || transformed === original) return false;
  // "d'y répondre", "l'ai", "en parler": the pronoun must appear as a word,
  // possibly elided ("l'") or after an elided word ("d'y").
  const words = transformed.split(/[\s']+/);
  return words.includes(pronoun);
}

function normalizeSentence(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s*([.!?…,;:])\s*$/u, '');
}
