import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import type { Segment } from '../../../../supabase/functions/_shared/reviewFollowup';
import { fetchThreadsForExpression } from './followupClient';
import { FollowupAnswerView } from './FollowupAnswerView';
import { SegmentedSentence } from './SegmentedSentence';

/** Expression detail: every "AI에게 질문하기" conversation held on this expression's review cards. */
export function FollowupHistory({ expressionId }: { expressionId: string }) {
  const { user } = useAuth();
  const { data: threads } = useQuery({
    queryKey: ['followup-threads', expressionId],
    enabled: !!user,
    queryFn: () => fetchThreadsForExpression(user!.id, expressionId),
  });
  if (!threads || threads.length === 0 || !user) return null;

  return (
    <details className="rounded-2xl border border-indigo-200 p-4 dark:border-indigo-900">
      <summary className="text-sm font-bold">💬 AI 질문 기록 ({threads.length})</summary>
      <ul className="mt-3 flex flex-col gap-5">
        {threads.map((t) => (
          <li key={t.id} className="flex flex-col gap-3">
            <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-900">
              <p>{new Date(t.created_at).toLocaleString('ko-KR')}</p>
              {t.context.prompt_ko && <p className="mt-1">문제: {t.context.prompt_ko}</p>}
              {t.context.user_answer_fr && <p>내 답변: {t.context.user_answer_fr}</p>}
              {t.context.correction?.corrected_fr && <p>모범 답안: <ClickableSentence text={t.context.correction.corrected_fr} /></p>}
            </div>
            {t.review_followup_messages.map((m, i) =>
              m.role === 'user' ? (
                <p key={m.id} className="self-end rounded-2xl bg-indigo-50 px-3 py-2 text-sm dark:bg-indigo-950/40">
                  {m.content}
                </p>
              ) : m.payload ? (
                <FollowupAnswerView
                  key={m.id}
                  answer={m.payload}
                  question={t.review_followup_messages[i - 1]?.role === 'user' ? t.review_followup_messages[i - 1].content : null}
                  threadId={t.id}
                  originExpressionId={expressionId}
                  userId={user.id}
                />
              ) : (
                <p key={m.id} className="whitespace-pre-line text-sm">
                  {m.content}
                </p>
              )
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export interface StudyMetaView {
  construction?: string | null;
  core_expression?: string | null;
  grammar_tags?: string[];
  similar_expressions?: { expression: string; meaning_ko: string; difference_ko: string }[];
  usage_ko?: string | null;
  segments?: Segment[];
  question?: string | null;
}

/** Expression detail: the construction/usage info saved along with a sentence picked from an AI answer. */
export function StudyMetaCard({ sentenceFr, meaningKo, meta, originExpressionId }: { sentenceFr: string; meaningKo: string | null; meta: StudyMetaView; originExpressionId: string | null }) {
  return (
    <section className="rounded-2xl border border-indigo-200 p-4 text-sm dark:border-indigo-900">
      <p className="text-xs text-slate-400">AI 질문에서 저장한 쓰임</p>
      {meta.construction && <p className="mt-1 font-semibold italic">{meta.construction}</p>}
      {meta.core_expression && <p className="text-xs text-slate-500">핵심 표현: {meta.core_expression}</p>}
      {meta.segments && meta.segments.length > 0 && (
        <div className="mt-2">
          <SegmentedSentence sentence={{ sentence_fr: sentenceFr, translation_ko: meaningKo ?? '', segments: meta.segments }} />
        </div>
      )}
      {meta.usage_ko && <p className="mt-2 text-slate-600 dark:text-slate-300">사용 상황: {meta.usage_ko}</p>}
      {(meta.similar_expressions ?? []).length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {meta.similar_expressions!.map((s, i) => (
            <li key={i} className="text-xs">
              <span className="font-medium italic">{s.expression}</span>
              <span className="text-slate-500"> — {s.difference_ko || s.meaning_ko}</span>
            </li>
          ))}
        </ul>
      )}
      {(meta.grammar_tags ?? []).length > 0 && (
        <p className="mt-2 flex flex-wrap gap-1">
          {meta.grammar_tags!.map((t) => (
            <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800">
              {t}
            </span>
          ))}
        </p>
      )}
      {meta.question && <p className="mt-2 text-xs text-slate-400">질문: {meta.question}</p>}
      {originExpressionId && (
        <Link to={`/expression/${originExpressionId}`} className="mt-2 inline-block text-xs text-blue-600 underline dark:text-blue-400">
          원본 학습 카드 보기
        </Link>
      )}
    </section>
  );
}
