import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import {
  buildCatalog,
  computeTargetStats,
  type AttemptRow,
  type CatalogExpression,
  type ItemMode,
  type Niveau,
  type PracticeSource,
  type PracticeTargetDef,
  type ReviewStateLite,
  type SessionItem,
  type SessionMode,
  type SessionOrder,
  type TargetStats,
} from './practiceCore';

export interface PracticeCatalog {
  catalog: PracticeTargetDef[];
  stats: Map<string, TargetStats>;
}

/** Library targets + per-construction stats, shared by setup / stats / detail screens. */
export function usePracticeCatalog() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['practice-catalog', user?.id],
    enabled: !!user,
    staleTime: 60_000,
    queryFn: async (): Promise<PracticeCatalog> => {
      const [exprRes, attemptsRes, statesRes] = await Promise.all([
        supabase
          .from('expressions')
          .select(
            'id, expression_fr, meaning_ko, is_favorite, created_at, grammar_points:detailed_analysis->grammar_points, core_pattern:detailed_analysis->core_pattern, expression_analysis(lemmas(lemma))'
          )
          .eq('user_id', user!.id)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('review_attempts')
          .select('expression_id, construction_key, attempt_type, self_rating, hint_used, exercise_id, created_at, practice_meta')
          .eq('user_id', user!.id)
          .not('expression_id', 'is', null)
          .order('created_at', { ascending: false })
          .limit(4000),
        supabase.from('review_states').select('expression_id, due_at, last_reviewed_at').eq('user_id', user!.id).not('expression_id', 'is', null),
      ]);
      if (exprRes.error) throw exprRes.error;
      if (attemptsRes.error) throw attemptsRes.error;
      if (statesRes.error) throw statesRes.error;
      // deno-lint-ignore no-explicit-any
      const expressions: CatalogExpression[] = ((exprRes.data ?? []) as any[]).map((e) => {
        const ea = Array.isArray(e.expression_analysis) ? e.expression_analysis[0] : e.expression_analysis;
        const lem = ea?.lemmas;
        return {
          id: e.id,
          expression_fr: e.expression_fr,
          meaning_ko: e.meaning_ko,
          is_favorite: e.is_favorite,
          created_at: e.created_at,
          grammar_points: e.grammar_points,
          core_pattern: e.core_pattern,
          lemma: (Array.isArray(lem) ? lem[0]?.lemma : lem?.lemma) ?? null,
        };
      });
      const catalog = buildCatalog(expressions);
      const stats = computeTargetStats(catalog, (attemptsRes.data ?? []) as AttemptRow[], (statesRes.data ?? []) as ReviewStateLite[]);
      return { catalog, stats };
    },
  });
}

// ---- practice_sessions ------------------------------------------------------------

export interface SessionTarget {
  expressionId: string;
  pattern: string | null;
  constructionKey: string;
  expressionFr: string;
  meaningKo: string | null;
}

export interface SessionConfig {
  source: PracticeSource | 'history' | 'retry_wrong';
  mode: SessionMode | 'conversation';
  perTarget: number;
  order: SessionOrder;
  niveau: Niveau;
  timerSec: number | null;
}

export interface PracticeSessionRow {
  id: string;
  title: string | null;
  config: SessionConfig;
  targets: SessionTarget[];
  items: SessionItem[];
  cursor: number;
  status: 'active' | 'completed' | 'abandoned';
  conversation_logs: { at: string; raw: string; expressionIds: string[] }[];
  created_at: string;
  updated_at: string;
}

export function toSessionTarget(t: PracticeTargetDef): SessionTarget {
  return { expressionId: t.expressionId, pattern: t.pattern, constructionKey: t.constructionKey, expressionFr: t.expressionFr, meaningKo: t.meaningKo };
}

export async function createSession(userId: string, input: { title: string; config: SessionConfig; targets: SessionTarget[]; items: SessionItem[] }) {
  const id = crypto.randomUUID();
  const { error } = await supabase.from('practice_sessions').insert({
    id,
    user_id: userId,
    title: input.title,
    config: input.config,
    targets: input.targets,
    items: input.items,
    cursor: 0,
    status: 'active',
  });
  if (error) throw error;
  return id;
}

export async function loadSession(id: string): Promise<PracticeSessionRow> {
  const { data, error } = await supabase.from('practice_sessions').select('*').eq('id', id).single();
  if (error) throw error;
  return data as PracticeSessionRow;
}

/** Saved after every step (exercise generated, answer corrected, item graded) so a refresh/close loses nothing. */
export async function saveSessionProgress(id: string, patch: Partial<Pick<PracticeSessionRow, 'items' | 'cursor' | 'status'>> & { completed_at?: string | null }) {
  const { error } = await supabase.from('practice_sessions').update(patch).eq('id', id);
  if (error) throw error;
}

export async function listRecentSessions(userId: string, limit = 10): Promise<PracticeSessionRow[]> {
  const { data, error } = await supabase
    .from('practice_sessions')
    .select('id, title, config, targets, items, cursor, status, conversation_logs, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as PracticeSessionRow[];
}

/** 붙여넣기 저장 → 실전 회화 결과: append the pasted result to its session (never overwrites earlier logs). */
export async function appendConversationLog(sessionId: string, entry: { raw: string; expressionIds: string[] }) {
  const { data, error } = await supabase.from('practice_sessions').select('conversation_logs').eq('id', sessionId).single();
  if (error) throw error;
  const logs = [...((data?.conversation_logs as PracticeSessionRow['conversation_logs']) ?? []), { at: new Date().toISOString(), ...entry }];
  const { error: upErr } = await supabase.from('practice_sessions').update({ conversation_logs: logs }).eq('id', sessionId);
  if (upErr) throw upErr;
}

export function modeLabel(m: ItemMode | SessionMode | 'conversation'): string {
  if (m === 'conversation') return '실전 회화 (ChatGPT)';
  return m === 'writing' ? '작문 (Production écrite)' : m === 'speaking' ? '말하기 (Production orale)' : '집중 훈련 (작문 → 말하기)';
}

/**
 * A ChatGPT conversation result pasted through 붙여넣기 저장 with ?session=:
 * the raw text is appended to the session's conversation_logs (with the
 * session's target expression ids + the saved/duplicate ids), and newly
 * saved rows get study_meta pointing at the session. Never overwrites
 * existing study_meta or earlier logs.
 */
export async function linkConversationResult(sessionId: string, input: { raw: string; savedExpressionIds: string[]; matchedExpressionIds: string[] }) {
  const s = await loadSession(sessionId);
  const targetIds = [...new Set(s.targets.map((t) => t.expressionId))];
  await appendConversationLog(sessionId, {
    raw: input.raw,
    expressionIds: [...new Set([...targetIds, ...input.savedExpressionIds, ...input.matchedExpressionIds])],
  });
  if (input.savedExpressionIds.length > 0) {
    await supabase
      .from('expressions')
      .update({ study_meta: { source: 'chatgpt_conversation', session_id: sessionId, target_expression_ids: targetIds } })
      .in('id', input.savedExpressionIds)
      .is('study_meta', null);
  }
  return { targetCount: targetIds.length };
}
