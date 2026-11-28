import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import type { CorrectionResult, WritingMode } from '@/features/today/writingPracticeClient';
import { askFollowup, describeFollowupError, fetchThreadForCard, type FollowupMessage } from './followupClient';
import { FollowupAnswerView } from './FollowupAnswerView';

/**
 * "AI에게 질문하기" -- sits between the correction and the rating buttons on
 * a graded writing card. Purely additive to the card: it never grades,
 * never completes the card, and never touches the correction shown above.
 * One thread per card attempt (exercise + answer), stored server-side, so
 * reopening the same card restores the conversation and other cards'
 * conversations never mix in.
 */
export function FollowupPanel({
  expressionId,
  exerciseId,
  mode,
  userAnswerFr,
  correction,
  targetGrammar,
}: {
  expressionId: string;
  exerciseId: string | null;
  mode: WritingMode;
  userAnswerFr: string;
  correction: CorrectionResult | null;
  targetGrammar: string | null;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(true);
  const [threadId, setThreadId] = useState<string>(() => crypto.randomUUID());
  const [messages, setMessages] = useState<FollowupMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restored = useRef(false);

  const { data: savedThread, isLoading } = useQuery({
    queryKey: ['followup-thread', expressionId, exerciseId, userAnswerFr],
    enabled: !!user,
    queryFn: () => fetchThreadForCard(user!.id, expressionId, exerciseId, userAnswerFr),
  });

  useEffect(() => {
    // Restore only into an untouched panel -- never overwrite a conversation
    // the learner already started in this session.
    if (restored.current || !savedThread || messages.length > 0) return;
    restored.current = true;
    setThreadId(savedThread.id);
    setMessages(savedThread.review_followup_messages);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedThread]);

  async function send() {
    const q = question.trim();
    if (!q || sending || isLoading) return;
    restored.current = true;
    setSending(true);
    setError(null);
    const outcome = await askFollowup({
      threadId,
      expressionId,
      exerciseId,
      mode,
      question: q,
      context: { userAnswerFr, correction, targetGrammar },
    });
    setSending(false);
    if (outcome.status === 'failed' || !outcome.answer) {
      setError(describeFollowupError(outcome.error ?? 'unknown_error')); // question stays in the box for retry
      return;
    }
    const now = new Date().toISOString();
    setMessages((prev) => [
      ...prev,
      { id: `local-q-${now}`, role: 'user', content: q, payload: null, created_at: now },
      { id: outcome.messageId ?? `local-a-${now}`, role: 'assistant', content: outcome.answer!.answer_ko, payload: outcome.answer!, created_at: now },
    ]);
    setQuestion('');
  }

  const turns = messages.filter((m) => m.role === 'user').length;

  return (
    <section className="rounded-2xl border border-indigo-200 dark:border-indigo-900">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between p-4 text-left">
        <span className="text-sm font-semibold">💬 AI에게 질문하기{turns > 0 && <span className="ml-1 text-xs font-normal text-slate-400">({turns})</span>}</span>
        <span className="text-xs text-slate-400">{open ? '접기 ▴' : '펼치기 ▾'}</span>
      </button>

      {open && (
        <div className="flex flex-col gap-4 px-4 pb-4">
          {isLoading && <p className="text-xs text-slate-400">이전 질문 불러오는 중...</p>}
          {messages.length === 0 && !isLoading && (
            <p className="text-xs text-slate-400">
              모범 답안이나 문법에 대해 자유롭게 물어보세요. 이 카드의 문제·내 답변·채점 결과는 자동으로 전달돼요. 질문은 복습 등급에 영향을 주지 않아요.
            </p>
          )}

          {messages.map((m, i) =>
            m.role === 'user' ? (
              <p key={m.id + i} className="self-end rounded-2xl bg-indigo-50 px-3 py-2 text-sm dark:bg-indigo-950/40">
                {m.content}
              </p>
            ) : m.payload && user ? (
              <FollowupAnswerView
                key={m.id + i}
                answer={m.payload}
                question={messages[i - 1]?.role === 'user' ? messages[i - 1].content : null}
                threadId={threadId}
                originExpressionId={expressionId}
                userId={user.id}
              />
            ) : (
              <p key={m.id + i} className="whitespace-pre-line text-sm">
                {m.content}
              </p>
            )
          )}

          {sending && <p className="text-xs text-slate-400">AI 선생님이 답변을 작성 중...</p>}
          {error && (
            <div className="flex items-center justify-between gap-2 text-sm text-red-500">
              <span>{error}</span>
              <button onClick={send} className="shrink-0 rounded-full border border-red-300 px-3 py-1 text-xs">
                다시 시도
              </button>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={turns > 0 ? '이어서 질문하기' : '예: 내 비밀을 친구에게 이야기했다고 하려면 목적어를 어떻게 넣어야 해?'}
              rows={2}
              className="w-full rounded-xl border border-slate-300 p-3 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
            <button
              onClick={send}
              disabled={sending || isLoading || !question.trim()}
              className="self-end rounded-full bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              {sending ? '보내는 중...' : '질문 보내기'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
