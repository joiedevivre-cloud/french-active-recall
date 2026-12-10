// Loads due usage-level review cards (review_states.lemma_usage_id, 0016).
// Before this, those states were created but never shown: both review
// queues inner-joined `expressions`, so usage cards were silently skipped.
// Tolerant of migration 0022 not being applied yet (select('*'), senses optional).
import { supabase } from '@/lib/supabase';
import type { ReviewStateRow } from '@/lib/fsrs';
import { pickExercise, type UsageExercise, type UsageForReview } from '@/features/review/usageExercises';

export interface UsageReviewCard {
  reviewStateId: string;
  lemmaUsageId: string;
  lemma: string;
  exercise: UsageExercise;
  reviewState: ReviewStateRow;
  consecutiveCorrect: number;
}

type Row = Record<string, unknown>;

function toUsage(u: Row, lemma: string, senseById: Map<string, Row>): UsageForReview {
  const sense = u.sense_id ? senseById.get(u.sense_id as string) : undefined;
  const examples = Array.isArray(u.ai_example_sentences) ? (u.ai_example_sentences as { fr?: string; ko?: string }[]).filter((e) => e?.fr).map((e) => ({ fr: e.fr!, ko: e.ko ?? '' })) : [];
  return {
    id: u.id as string,
    lemma,
    label: u.label as string,
    meaning_ko: (u.meaning_ko as string | null) ?? null,
    pattern: (u.pattern as string | null) ?? null,
    preposition: (u.preposition as string | null) ?? null,
    complement_types: (u.complement_types as string[] | null) ?? null,
    voice: (u.voice as string | null) ?? null,
    subject_role: (u.subject_role as UsageForReview['subject_role']) ?? null,
    object_role: (u.object_role as UsageForReview['object_role']) ?? null,
    examples,
    sense_meaning_ko: (sense?.meaning_ko as string | undefined) ?? null,
    reformulations: Array.isArray(sense?.reformulations) ? (sense!.reformulations as UsageForReview['reformulations']) : [],
  };
}

export async function loadDueUsageCards(userId: string, limit: number): Promise<UsageReviewCard[]> {
  const { data, error } = await supabase
    .from('review_states')
    .select(
      `id, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_reviewed_at, consecutive_correct,
       lemma_usage_id, lemma_usages!inner ( lemma_id, lemmas ( lemma ) )`
    )
    .eq('user_id', userId)
    .not('lemma_usage_id', 'is', null)
    .lte('due_at', new Date().toISOString())
    .order('due_at', { ascending: true })
    .limit(limit);
  if (error || !data || data.length === 0) return [];

  const lemmaIds = [...new Set(data.map((r) => (one(r.lemma_usages) as Row)?.lemma_id as string).filter(Boolean))];
  const [{ data: usages }, senses] = await Promise.all([
    supabase.from('lemma_usages').select('*').in('lemma_id', lemmaIds),
    supabase.from('lemma_senses').select('id, lemma_id, meaning_ko, reformulations').in('lemma_id', lemmaIds),
  ]);
  const senseById = new Map(((senses.error ? [] : senses.data) ?? []).map((s: Row) => [s.id as string, s]));
  const usageRows = (usages ?? []) as Row[];

  return data.flatMap((r) => {
    const link = one(r.lemma_usages) as Row | null;
    const lemma = ((one(link?.lemmas) as Row | null)?.lemma as string) ?? '';
    const row = usageRows.find((u) => u.id === r.lemma_usage_id);
    if (!row || !lemma) return [];
    const usage = toUsage(row, lemma, senseById);
    const siblings = usageRows.filter((u) => u.lemma_id === row.lemma_id && u.id !== row.id).map((u) => toUsage(u, lemma, senseById));
    return [
      {
        reviewStateId: r.id as string,
        lemmaUsageId: r.lemma_usage_id as string,
        lemma,
        exercise: pickExercise(usage, siblings, (r.reps as number) ?? 0),
        reviewState: {
          due_at: r.due_at,
          stability: r.stability,
          difficulty: r.difficulty,
          elapsed_days: r.elapsed_days,
          scheduled_days: r.scheduled_days,
          reps: r.reps,
          lapses: r.lapses,
          state: r.state,
          last_reviewed_at: r.last_reviewed_at,
        } as ReviewStateRow,
        consecutiveCorrect: (r.consecutive_correct as number) ?? 0,
      },
    ];
  });
}

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? v[0] ?? null : v ?? null;
}
