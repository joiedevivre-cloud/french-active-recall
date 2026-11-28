import { supabase } from '@/lib/supabase';
import { normalizeFr } from '@/lib/normalizeFr';
import { enqueueForReview } from '@/features/capture/addExpression';
import { triggerAutoAnalysis, type AnalyzableRow } from '@/features/ai-batch/autoAnalyze';
import type { AnalyzedSentence, FollowupAnswer } from '../../../../supabase/functions/_shared/reviewFollowup';

/** One selectable "save to 표현장" item from an AI follow-up answer. */
export interface SaveCandidate {
  key: string;
  expressionFr: string;
  meaningKo: string | null;
  construction: string | null;
  usageKo: string | null;
  register: string | null;
  sentence: AnalyzedSentence;
}

/**
 * Every sentence in an answer the learner might want to keep: each
 * construction's example first (with its construction/usage), then the
 * analyzed sentence and the rule examples. Same sentence twice -> one item.
 */
export function buildSaveCandidates(answer: FollowupAnswer): SaveCandidate[] {
  const out: SaveCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: Omit<SaveCandidate, 'key'>) => {
    const norm = normalizeFr(c.expressionFr);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push({ ...c, key: norm });
  };
  for (const c of answer.constructions) {
    add({
      expressionFr: c.sentence.sentence_fr,
      meaningKo: c.sentence.translation_ko || null,
      construction: c.construction || null,
      usageKo: c.usage_ko || null,
      register: c.register || null,
      sentence: c.sentence,
    });
  }
  if (answer.sentence_analysis) {
    add({ expressionFr: answer.sentence_analysis.sentence_fr, meaningKo: answer.sentence_analysis.translation_ko || null, construction: null, usageKo: null, register: null, sentence: answer.sentence_analysis });
  }
  for (const r of answer.rules_and_exceptions) {
    for (const ex of r.examples) {
      add({ expressionFr: ex.sentence_fr, meaningKo: ex.translation_ko || null, construction: r.title_ko || null, usageKo: r.explanation_ko || null, register: null, sentence: ex });
    }
  }
  return out;
}

export interface StudyMeta {
  source: 'review_followup';
  thread_id: string;
  origin_expression_id: string;
  core_expression: string | null;
  construction: string | null;
  grammar_tags: string[];
  similar_expressions: FollowupAnswer['similar_expressions'];
  usage_ko: string | null;
  register: string | null;
  segments: AnalyzedSentence['segments'];
  question: string | null;
}

export function buildStudyMeta(c: SaveCandidate, answer: FollowupAnswer, ctx: { threadId: string; originExpressionId: string; question: string | null }): StudyMeta {
  return {
    source: 'review_followup',
    thread_id: ctx.threadId,
    origin_expression_id: ctx.originExpressionId,
    core_expression: answer.core_expression || null,
    construction: c.construction,
    grammar_tags: answer.grammar_tags,
    similar_expressions: answer.similar_expressions,
    usage_ko: c.usageKo,
    register: c.register,
    segments: c.sentence.segments,
    question: ctx.question,
  };
}

export type SaveAction =
  | { kind: 'insert'; candidate: SaveCandidate }
  | { kind: 'link_existing'; candidate: SaveCandidate; existingId: string }
  | { kind: 'already_saved'; candidate: SaveCandidate; existingId: string };

/**
 * Decides per selected item: a sentence already in the 표현장 (same
 * normalized text) is never created again. If that existing row has no
 * follow-up metadata yet it gets linked (construction/usage/origin card
 * attached = "new usage" of it); otherwise it's reported as already saved.
 */
export function planSave(
  selected: SaveCandidate[],
  existing: Map<string, { id: string; hasStudyMeta: boolean }>
): SaveAction[] {
  return selected.map((candidate) => {
    const hit = existing.get(candidate.key);
    if (!hit) return { kind: 'insert', candidate };
    return hit.hasStudyMeta ? { kind: 'already_saved', candidate, existingId: hit.id } : { kind: 'link_existing', candidate, existingId: hit.id };
  });
}

export interface SaveItemResult {
  key: string;
  status: 'saved' | 'linked' | 'duplicate' | 'failed';
  expressionId: string | null;
  error?: string;
}

/**
 * Saves the selected items as 표현장 expressions linked to the card they
 * came from. New rows go straight into the FSRS review queue
 * (enqueueForReview, same as every save path) and through the usual
 * auto-analysis, which links each sentence to its 단어장 lemma/usage.
 */
export async function saveFollowupItems(input: {
  userId: string;
  originExpressionId: string;
  threadId: string;
  question: string | null;
  answer: FollowupAnswer;
  selected: SaveCandidate[];
}): Promise<SaveItemResult[]> {
  const { userId, originExpressionId, threadId, question, answer, selected } = input;
  if (selected.length === 0) return [];

  const { data: rows, error } = await supabase
    .from('expressions')
    .select('id, expression_fr_normalized, study_meta')
    .eq('user_id', userId)
    .is('deleted_at', null)
    .in('expression_fr_normalized', selected.map((s) => s.key));
  if (error) return selected.map((s) => ({ key: s.key, status: 'failed', expressionId: null, error: error.message }));

  const existing = new Map<string, { id: string; hasStudyMeta: boolean }>();
  for (const r of rows ?? []) existing.set(r.expression_fr_normalized as string, { id: r.id, hasStudyMeta: r.study_meta != null });

  const results: SaveItemResult[] = [];
  const toAnalyze: AnalyzableRow[] = [];
  for (const action of planSave(selected, existing)) {
    const c = action.candidate;
    const meta = buildStudyMeta(c, answer, { threadId, originExpressionId, question });
    if (action.kind === 'already_saved') {
      results.push({ key: c.key, status: 'duplicate', expressionId: action.existingId });
      continue;
    }
    if (action.kind === 'link_existing') {
      const patch: Record<string, unknown> = { study_meta: meta };
      if (action.existingId !== originExpressionId) patch.origin_expression_id = originExpressionId;
      const { error: upErr } = await supabase.from('expressions').update(patch).eq('id', action.existingId).eq('user_id', userId);
      await enqueueForReview(userId, action.existingId);
      results.push(upErr ? { key: c.key, status: 'failed', expressionId: action.existingId, error: upErr.message } : { key: c.key, status: 'linked', expressionId: action.existingId });
      continue;
    }
    const { data: ins, error: insErr } = await supabase
      .from('expressions')
      .upsert(
        {
          user_id: userId,
          client_id: crypto.randomUUID(),
          expression_fr: c.expressionFr,
          meaning_ko: c.meaningKo,
          tags: answer.grammar_tags.slice(0, 8),
          source_type: 'ai_followup',
          source_label: 'AI 질문',
          original_context: question ? `복습 카드 질문: ${question}`.slice(0, 500) : null,
          origin_expression_id: originExpressionId,
          study_meta: meta,
        },
        { onConflict: 'user_id,client_id' }
      )
      .select('id')
      .single();
    if (insErr || !ins) {
      results.push({ key: c.key, status: 'failed', expressionId: null, error: insErr?.message ?? 'insert_failed' });
      continue;
    }
    await enqueueForReview(userId, ins.id);
    toAnalyze.push({ expressionId: ins.id, expressionFr: c.expressionFr, needsMeaning: !c.meaningKo });
    results.push({ key: c.key, status: 'saved', expressionId: ins.id });
  }
  void triggerAutoAnalysis(toAnalyze).catch(() => {});
  return results;
}
