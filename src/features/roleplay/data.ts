// Supabase reads/writes for Simulation orale (RLS: owner-only on every table).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { enqueueForReview } from '@/features/capture/addExpression';
import type {
  AnswerRow,
  DialogueRow,
  ErrorRow,
  ExampleRow,
  KeyExpressionRow,
  QuestionRow,
  RoleplaySessionRow,
  StudyProgressRow,
  ThematicVocabRow,
  TurnRow,
} from './types';
import { draftToRows, type Draft } from './core/draft';
import { applyMasteryEvent, isResolved, nextReview, recordStage, stageToMasteryEvent, todayIso, type MasteryEvent, type Stage } from './core/mastery';
import { normalizeErrorType } from '../../../supabase/functions/_shared/roleplay';
import { classifyError, type GrammarTag } from './core/errorAnalysis';
import { normalizeFr } from '@/lib/normalizeFr';
import type { TurnRevisionRow } from './types';

export const uuid = () => crypto.randomUUID();

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

// ---- dialogues ------------------------------------------------------------

export function useDialogues() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-dialogues', user?.id],
    enabled: !!user,
    queryFn: async () =>
      must(
        await supabase
          .from('dialogues')
          .select('id, title, topic, category, cefr_level, roles, input_kind, status, created_at, updated_at, copied_from')
          .is('deleted_at', null)
          .order('updated_at', { ascending: false })
      ) as Pick<DialogueRow, 'id' | 'title' | 'topic' | 'category' | 'cefr_level' | 'roles' | 'input_kind' | 'status' | 'created_at' | 'updated_at' | 'copied_from'>[],
  });
}

export interface DialogueBundle {
  dialogue: DialogueRow;
  turns: TurnRow[];
  questions: QuestionRow[];
  expressions: KeyExpressionRow[];
}

export function useDialogueBundle(id: string | null) {
  return useQuery({
    queryKey: ['rp-bundle', id],
    enabled: !!id,
    queryFn: async (): Promise<DialogueBundle | null> => {
      const [d, t, q, e] = await Promise.all([
        supabase.from('dialogues').select('*').eq('id', id!).is('deleted_at', null).maybeSingle(),
        supabase.from('dialogue_turns').select('*').eq('dialogue_id', id!).order('sequence'),
        supabase.from('dialogue_questions').select('*').eq('dialogue_id', id!).order('sequence'),
        supabase.from('key_expressions').select('*').eq('dialogue_id', id!).order('priority', { ascending: false }).order('created_at'),
      ]);
      const dialogue = must(d) as DialogueRow | null;
      if (!dialogue) return null;
      return { dialogue, turns: must(t) as TurnRow[], questions: must(q) as QuestionRow[], expressions: must(e) as KeyExpressionRow[] };
    },
  });
}

export function useInvalidate() {
  const qc = useQueryClient();
  return (...keys: string[]) => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export async function saveDraft(userId: string, draft: Draft, opts: { copiedFrom?: string | null } = {}): Promise<string> {
  const rows = draftToRows(draft, userId, uuid, opts);
  must(await supabase.from('dialogues').insert(rows.dialogue).select('id').single());
  try {
    // turns first without the self-reference, then the answer links
    const plain = rows.turns.map((t) => ({ ...t, answer_turn_id: null }));
    if (plain.length) must(await supabase.from('dialogue_turns').insert(plain).select('id'));
    for (const t of rows.turns.filter((x) => x.answer_turn_id)) {
      must(await supabase.from('dialogue_turns').update({ answer_turn_id: t.answer_turn_id }).eq('id', t.id).select('id'));
    }
    if (rows.questions.length) must(await supabase.from('dialogue_questions').insert(rows.questions).select('id'));
    if (rows.expressions.length) must(await supabase.from('key_expressions').insert(rows.expressions).select('id'));
  } catch (err) {
    // keep the source text: leave the dialogue as a draft rather than deleting what the learner typed
    await supabase.from('dialogues').update({ status: 'draft' }).eq('id', rows.dialogue.id as string);
    throw err;
  }
  return rows.dialogue.id as string;
}

/** Re-builds a confirmed dialogue as a draft (for 복제 / 수정 후 새로 저장). */
export function bundleToDraft(b: DialogueBundle): Draft {
  const idx = new Map(b.turns.map((t, i) => [t.id, i]));
  return {
    title: b.dialogue.title,
    topic: b.dialogue.topic ?? '',
    category: b.dialogue.category ?? '',
    situationKo: b.dialogue.situation_ko ?? '',
    cefr: b.dialogue.cefr_level ?? 'B1',
    goals: b.dialogue.communicative_goals ?? [],
    roles: b.dialogue.roles.map((r) => ({ ...r, description_ko: r.description_ko ?? '' })),
    inputKind: b.dialogue.input_kind,
    sourceText: b.dialogue.original_text,
    wasReordered: b.dialogue.was_reordered,
    reorderNote: b.dialogue.reorder_note_ko,
    turns: b.turns
      .filter((t) => t.source_type === 'original')
      .map((t) => ({
        speakerKey: t.speaker_key,
        sourcePosition: t.source_position,
        originalText: t.original_text,
        correctedText: t.corrected_text,
        translationKo: t.translation_ko ?? '',
        isQuestion: t.is_question,
        answerIndex: t.answer_turn_id ? idx.get(t.answer_turn_id) ?? null : null,
        importance: t.importance,
        needsVerification: t.needs_verification,
      })),
    required: b.questions.map((q) => ({ turnIndex: q.turn_id ? idx.get(q.turn_id) ?? null : null, purposeKo: q.purpose_ko, fromSource: q.source_type === 'original', questionFr: q.question_fr })),
    expressions: b.expressions.map((e) => ({
      expressionFr: e.expression_fr,
      expressionKo: e.expression_ko ?? '',
      structure: e.structure ?? '',
      turnIndex: e.source_turn_id ? idx.get(e.source_turn_id) ?? null : null,
      grammarNote: e.grammar_note ?? '',
      collocations: e.collocations ?? [],
      contrastNote: e.contrast_note_ko,
      cefr: e.cefr_level ?? '',
      priority: e.priority,
      category: e.category ?? '',
      include: true,
    })),
    vocabulary: [],
    grammar: b.dialogue.grammar_structures ?? [],
    pronunciationFocus: (b.dialogue.pronunciation ?? []).map((p) => p.word),
  };
}

export async function updateDialogueMeta(id: string, patch: Partial<Pick<DialogueRow, 'title' | 'topic' | 'category' | 'situation_ko' | 'cefr_level' | 'roles'>>) {
  must(await supabase.from('dialogues').update(patch).eq('id', id).select('id'));
}

export async function softDeleteDialogue(id: string) {
  must(await supabase.from('dialogues').update({ deleted_at: new Date().toISOString() }).eq('id', id).select('id'));
}

/** Edits a turn. The original_text column is the textbook line: only the corrected text / translation / flags change here. */
export async function updateTurn(id: string, patch: Partial<Pick<TurnRow, 'corrected_text' | 'translation_ko' | 'is_question' | 'importance' | 'learned' | 'needs_verification' | 'speaker_key'>>) {
  must(await supabase.from('dialogue_turns').update(patch).eq('id', id).select('id'));
}

/** Revision history of one line (logged by a DB trigger on every change of the reviewed copy). */
export function useTurnRevisions(turnId: string | null) {
  return useQuery({
    queryKey: ['rp-revisions', turnId],
    enabled: !!turnId,
    queryFn: async () => must(await supabase.from('dialogue_turn_revisions').select('*').eq('turn_id', turnId!).order('created_at', { ascending: false }).limit(50)) as TurnRevisionRow[],
  });
}

/** Saves the learner's reviewed copy of an extracted line (the extraction itself is never changed). null = back to the extraction. */
export async function saveReviewedText(id: string, text: string | null, original: string | null) {
  const v = text?.trim() || null;
  must(
    await supabase
      .from('dialogue_turns')
      .update({ corrected_text: v && v !== (original ?? '').trim() ? v : null, reviewed_at: new Date().toISOString(), needs_verification: false })
      .eq('id', id)
      .select('id')
  );
}

/** A line the learner could not read at registration and has now typed from the book. */
export async function fillIllegibleTurn(id: string, text: string) {
  must(await supabase.from('dialogue_turns').update({ original_text: text, needs_verification: false }).eq('id', id).is('original_text', null).select('id'));
}

// ---- key expressions --------------------------------------------------------

export async function recordMastery(e: KeyExpressionRow, ev: MasteryEvent): Promise<KeyExpressionRow> {
  const next = applyMasteryEvent(e, ev);
  const patch = {
    mastery_level: next.mastery_level,
    listen_count: next.listen_count,
    loop_count: next.loop_count,
    speak_attempts: next.speak_attempts,
    correct_count: next.correct_count,
    hint_count: next.hint_count,
    grammar_error_count: next.grammar_error_count,
    applied_success_count: next.applied_success_count,
    applied_attempt_count: next.applied_attempt_count,
    review_count: next.review_count,
    review_step: next.review_step,
    next_review_date: next.next_review_date,
    last_studied_at: next.last_studied_at,
  };
  must(await supabase.from('key_expressions').update(patch).eq('id', e.id).select('id'));
  return next;
}

/** One stage of the 6-stage evidence (+ the matching mastery event, so mastery_level stays consistent). */
export async function recordExpressionStage(e: KeyExpressionRow, stage: Stage, ok: boolean, opts: { newContext?: boolean } = {}): Promise<KeyExpressionRow> {
  let next: KeyExpressionRow = { ...e, stage_progress: recordStage(e.stage_progress, stage, ok) };
  for (const ev of stageToMasteryEvent(stage, ok, opts)) next = applyMasteryEvent(next, ev);
  must(
    await supabase
      .from('key_expressions')
      .update({
        stage_progress: next.stage_progress,
        mastery_level: next.mastery_level,
        speak_attempts: next.speak_attempts,
        correct_count: next.correct_count,
        hint_count: next.hint_count,
        applied_success_count: next.applied_success_count,
        applied_attempt_count: next.applied_attempt_count,
        review_count: next.review_count,
        review_step: next.review_step,
        next_review_date: next.next_review_date,
        last_studied_at: next.last_studied_at,
      })
      .eq('id', e.id)
      .select('id')
  );
  return next;
}

export async function setExpressionFlags(id: string, patch: Partial<Pick<KeyExpressionRow, 'difficult' | 'mastery_level'>>) {
  must(await supabase.from('key_expressions').update(patch).eq('id', id).select('id'));
}

export function useExamples(keyIds: string[], turnIds: string[]) {
  return useQuery({
    queryKey: ['rp-examples', keyIds.join(','), turnIds.join(',')],
    enabled: keyIds.length + turnIds.length > 0,
    queryFn: async () => {
      const out: ExampleRow[] = [];
      if (keyIds.length) out.push(...(must(await supabase.from('roleplay_examples').select('*').in('key_expression_id', keyIds).order('created_at')) as ExampleRow[]));
      if (turnIds.length) out.push(...(must(await supabase.from('roleplay_examples').select('*').in('turn_id', turnIds).order('created_at')) as ExampleRow[]));
      return out;
    },
  });
}

export async function deleteExample(id: string) {
  must(await supabase.from('roleplay_examples').delete().eq('id', id).select('id'));
}

/**
 * "복습함에 추가": puts the expression into the app's main FSRS review
 * (expressions + review_states), source_type 'roleplay'. Idempotent per key expression.
 */
export async function pushToMainReview(userId: string, input: { expressionFr: string; meaningKo: string | null; context: string | null }): Promise<string> {
  // the same expression is never queued twice: reuse the existing card (any source) and its FSRS history
  const existing = must(
    await supabase
      .from('expressions')
      .select('id')
      .eq('user_id', userId)
      .eq('expression_fr_normalized', normalizeFr(input.expressionFr))
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle()
  ) as { id: string } | null;
  if (existing) {
    await enqueueForReview(userId, existing.id);
    return existing.id;
  }
  const row = must(
    await supabase
      .from('expressions')
      .insert({ user_id: userId, client_id: uuid(), expression_fr: input.expressionFr, meaning_ko: input.meaningKo, source_type: 'roleplay', original_context: input.context })
      .select('id')
      .single()
  ) as { id: string };
  await enqueueForReview(userId, row.id);
  return row.id;
}

export async function linkKeyExpression(id: string, expressionId: string) {
  must(await supabase.from('key_expressions').update({ linked_expression_id: expressionId }).eq('id', id).select('id'));
}

// ---- thematic vocabulary / progress ------------------------------------------

export function useThematicVocab() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-vocab', user?.id],
    enabled: !!user,
    queryFn: async () => must(await supabase.from('thematic_vocabulary').select('*').order('created_at')) as ThematicVocabRow[],
  });
}

export function useProgress(kind: StudyProgressRow['item_kind']) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-progress', kind, user?.id],
    enabled: !!user,
    queryFn: async () => must(await supabase.from('study_progress').select('*').eq('item_kind', kind)) as StudyProgressRow[],
  });
}

export async function recordProgress(userId: string, kind: StudyProgressRow['item_kind'], key: string, ev: { learned?: boolean; correct?: boolean }, current?: StudyProgressRow) {
  const today = todayIso();
  const base: StudyProgressRow = current ?? { item_kind: kind, item_key: key, learned: false, correct_count: 0, wrong_count: 0, review_step: 0, next_review_date: null, last_studied_at: null };
  const next = { ...base, last_studied_at: new Date().toISOString() };
  if (typeof ev.learned === 'boolean') next.learned = ev.learned;
  if (typeof ev.correct === 'boolean') {
    if (ev.correct) next.correct_count += 1;
    else next.wrong_count += 1;
    const r = nextReview(base.review_step, ev.correct, today);
    next.review_step = r.step;
    next.next_review_date = r.date;
  }
  must(await supabase.from('study_progress').upsert({ user_id: userId, ...next }, { onConflict: 'user_id,item_kind,item_key' }).select('item_key'));
  return next;
}

// ---- sessions & answers --------------------------------------------------------

export function useSessions(dialogueId?: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-sessions', user?.id, dialogueId ?? 'all'],
    enabled: !!user,
    queryFn: async () => {
      let q = supabase.from('roleplay_sessions').select('*').order('updated_at', { ascending: false }).limit(300);
      if (dialogueId) q = q.eq('dialogue_id', dialogueId);
      return must(await q) as RoleplaySessionRow[];
    },
  });
}

export async function createSessionRow(row: Pick<RoleplaySessionRow, 'id' | 'dialogue_id' | 'user_role' | 'ai_role' | 'mode' | 'settings' | 'state'> & { user_id: string }) {
  must(await supabase.from('roleplay_sessions').insert(row).select('id'));
}

export async function saveSessionState(id: string, patch: Partial<Pick<RoleplaySessionRow, 'state' | 'status' | 'elapsed_ms' | 'settings' | 'ended_at'>>) {
  must(await supabase.from('roleplay_sessions').update(patch).eq('id', id).select('id'));
}

export async function loadSession(id: string): Promise<RoleplaySessionRow | null> {
  return must(await supabase.from('roleplay_sessions').select('*').eq('id', id).maybeSingle()) as RoleplaySessionRow | null;
}

export async function insertAnswer(row: Omit<AnswerRow, 'created_at'> & { user_id: string }) {
  must(await supabase.from('roleplay_answers').insert(row).select('id'));
}

export async function updateAnswerFeedback(id: string, patch: Pick<AnswerRow, 'feedback' | 'communicative_ok' | 'used_expression_ids'>) {
  must(await supabase.from('roleplay_answers').update(patch).eq('id', id).select('id'));
}

export function useAnswers(sessionId: string | null) {
  return useQuery({
    queryKey: ['rp-answers', sessionId],
    enabled: !!sessionId,
    queryFn: async () => must(await supabase.from('roleplay_answers').select('*').eq('session_id', sessionId!).order('created_at')) as AnswerRow[],
  });
}

export function useAllAnswers() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-all-answers', user?.id],
    enabled: !!user,
    queryFn: async () =>
      must(await supabase.from('roleplay_answers').select('session_id, hint_level, memorization_score, communicative_ok, feedback, used_expression_ids').order('created_at', { ascending: false }).limit(3000)) as Pick<
        AnswerRow,
        'session_id' | 'hint_level' | 'memorization_score' | 'communicative_ok' | 'feedback' | 'used_expression_ids'
      >[],
  });
}

export function useAllKeyExpressions() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-all-keys', user?.id],
    enabled: !!user,
    queryFn: async () => must(await supabase.from('key_expressions').select('*').order('next_review_date', { ascending: true, nullsFirst: false }).limit(2000)) as KeyExpressionRow[],
  });
}

// ---- error notebook ------------------------------------------------------------

export function useErrors() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['rp-errors', user?.id],
    enabled: !!user,
    queryFn: async () => must(await supabase.from('roleplay_errors').select('*').order('next_review_date').order('created_at', { ascending: false }).limit(1000)) as ErrorRow[],
  });
}

export interface NewError {
  dialogue_id: string | null;
  session_id: string | null;
  key_expression_id: string | null;
  origin: ErrorRow['origin'];
  question_fr: string | null;
  user_answer: string;
  transcript_raw: string | null;
  corrected_fr: string | null;
  original_fr: string | null;
  natural_alternatives: { text_fr: string; text_ko?: string }[];
  meaning_ko: string | null;
  explanation_ko: string | null;
  expression_fr: string | null;
  examples: string[];
  error_type: string;
  /** the exact wrong -> right span, when known (better classification than the whole sentence) */
  wrong?: string | null;
  right?: string | null;
}

/**
 * Adds errors to the notebook, classified into a grammar area (and flagged
 * when it may be a speech-recognition mishearing). The same correction seen
 * again is ONE entry with occurrence_count + 1 (and its review restarts), not
 * a duplicate.
 */
export async function addErrors(userId: string, items: NewError[]) {
  if (!items.length) return;
  const today = todayIso();
  const restart = nextReview(0, false, today).date;
  for (const e of items) {
    const { wrong, right, ...row } = e;
    const c = classifyError({ wrong: wrong || e.user_answer, right: right || e.corrected_fr || e.expression_fr || '', aiType: normalizeErrorType(e.error_type) });
    const key = (e.expression_fr || e.corrected_fr || '').trim();
    const dup = key
      ? (must(
          await supabase.from('roleplay_errors').select('id, occurrence_count').eq('user_id', userId).eq('grammar_tag', c.tag).eq('expression_fr', key).limit(1).maybeSingle()
        ) as { id: string; occurrence_count: number } | null)
      : null;
    if (dup) {
      must(
        await supabase
          .from('roleplay_errors')
          .update({ occurrence_count: dup.occurrence_count + 1, last_seen_at: new Date().toISOString(), user_answer: e.user_answer, resolved: false, review_step: 0, next_review_date: restart })
          .eq('id', dup.id)
          .select('id')
      );
      continue;
    }
    must(
      await supabase
        .from('roleplay_errors')
        .insert({ ...row, id: uuid(), user_id: userId, error_type: normalizeErrorType(e.error_type), grammar_tag: c.tag as GrammarTag, asr_suspect: c.asrSuspect, next_review_date: restart })
        .select('id')
    );
  }
}

export async function reviewError(e: ErrorRow, correct: boolean) {
  const r = nextReview(e.review_step, correct, todayIso());
  must(
    await supabase
      .from('roleplay_errors')
      .update({
        review_step: r.step,
        next_review_date: r.date,
        review_count: e.review_count + 1,
        review_history: [...(e.review_history ?? []), { at: new Date().toISOString(), correct }],
        resolved: isResolved(r.step),
      })
      .eq('id', e.id)
      .select('id')
  );
}

export async function updateError(id: string, patch: Partial<Pick<ErrorRow, 'resolved' | 'linked_expression_id' | 'error_type'>>) {
  must(await supabase.from('roleplay_errors').update(patch).eq('id', id).select('id'));
}

export async function deleteError(id: string) {
  must(await supabase.from('roleplay_errors').delete().eq('id', id).select('id'));
}

// ---- speaking drill list (study_progress kind 'drill') -------------------------
// item_key = the sentence; review_step = number of build-up steps completed;
// learned = every step completed.

export async function addDrillSentence(userId: string, sentence: string) {
  must(
    await supabase
      .from('study_progress')
      .upsert({ user_id: userId, item_kind: 'drill', item_key: sentence.trim() }, { onConflict: 'user_id,item_kind,item_key', ignoreDuplicates: true })
      .select('item_key')
  );
}

export async function saveDrillSteps(userId: string, sentence: string, doneSteps: number, totalSteps: number) {
  must(
    await supabase
      .from('study_progress')
      .upsert(
        { user_id: userId, item_kind: 'drill', item_key: sentence.trim(), review_step: doneSteps, learned: doneSteps >= totalSteps, last_studied_at: new Date().toISOString() },
        { onConflict: 'user_id,item_kind,item_key' }
      )
      .select('item_key')
  );
}
