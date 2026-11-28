import { supabase } from '@/lib/supabase';
import type { FollowupAnswer } from '../../../../supabase/functions/_shared/reviewFollowup';
import type { CorrectionResult, WritingMode } from '@/features/today/writingPracticeClient';

export interface FollowupMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  payload: FollowupAnswer | null;
  created_at: string;
}

export interface FollowupThread {
  id: string;
  expression_id: string;
  exercise_id: string | null;
  mode: string | null;
  context: { prompt_ko?: string | null; target_grammar?: string | null; user_answer_fr?: string | null; correction?: CorrectionResult | null };
  created_at: string;
  review_followup_messages: FollowupMessage[];
}

export interface AskOutcome {
  status: 'success' | 'failed';
  answer?: FollowupAnswer;
  messageId?: string | null;
  error?: string;
}

const ERROR_KO: Record<string, string> = {
  daily_limit_exceeded: '오늘 질문 횟수를 다 썼어요. 내일 다시 질문해 주세요.',
  daily_budget_exceeded: '오늘 AI 사용 예산을 다 썼어요.',
  monthly_budget_exceeded: '이번 달 AI 사용 예산을 다 썼어요.',
  concurrent_request_limit: '이전 요청이 아직 처리 중이에요. 잠시 후 다시 보내 주세요.',
  ai_disabled: 'AI 기능이 일시 중지되어 있어요.',
  input_too_long: '질문이 너무 길어요.',
  output_truncated: '답변이 너무 길어 잘렸어요. 질문을 조금 좁혀서 다시 보내 주세요.',
  openai_call_failed: 'AI 호출에 실패했어요. 다시 시도해 주세요.',
};

export function describeFollowupError(code: string): string {
  const key = Object.keys(ERROR_KO).find((k) => code.includes(k));
  return key ? ERROR_KO[key] : code;
}

async function readInvokeError(response: Response | undefined): Promise<string> {
  if (!response) return 'network_error';
  try {
    const body = await response.clone().json();
    return String(body?.error ?? `HTTP ${response.status}`);
  } catch {
    return `HTTP ${response.status}`;
  }
}

export async function askFollowup(input: {
  threadId: string;
  expressionId: string;
  exerciseId: string | null;
  mode: WritingMode;
  question: string;
  context: { userAnswerFr: string; correction: CorrectionResult | null; targetGrammar: string | null };
}): Promise<AskOutcome> {
  try {
    const { data, error, response } = await supabase.functions.invoke('writing-practice', { body: { action: 'followup', ...input } });
    if (error) return { status: 'failed', error: await readInvokeError(response) };
    if (!data?.ok) return { status: 'failed', error: data?.error ?? 'invalid_response' };
    return { status: 'success', answer: data.answer, messageId: data.messageId };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

const THREAD_SELECT = 'id, expression_id, exercise_id, mode, context, created_at, review_followup_messages(id, role, content, payload, created_at)';

function sortMessages(t: FollowupThread): FollowupThread {
  return { ...t, review_followup_messages: [...(t.review_followup_messages ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)) };
}

/** The saved thread for THIS card attempt (same exercise + same answer), if the learner already asked something. */
export async function fetchThreadForCard(userId: string, expressionId: string, exerciseId: string | null, userAnswerFr: string) {
  let q = supabase
    .from('review_followup_threads')
    .select(THREAD_SELECT)
    .eq('user_id', userId)
    .eq('expression_id', expressionId)
    .eq('context->>user_answer_fr', userAnswerFr)
    .order('created_at', { ascending: false })
    .limit(1);
  q = exerciseId ? q.eq('exercise_id', exerciseId) : q.is('exercise_id', null);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  return data ? sortMessages(data as unknown as FollowupThread) : null;
}

/** Every follow-up thread asked on this expression's cards, newest first (expression detail screen). */
export async function fetchThreadsForExpression(userId: string, expressionId: string) {
  const { data, error } = await supabase
    .from('review_followup_threads')
    .select(THREAD_SELECT)
    .eq('user_id', userId)
    .eq('expression_id', expressionId)
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) throw error;
  return ((data ?? []) as unknown as FollowupThread[]).map(sortMessages).filter((t) => t.review_followup_messages.length > 0);
}
