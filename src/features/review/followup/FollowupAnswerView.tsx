import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { FollowupAnswer } from '../../../../supabase/functions/_shared/reviewFollowup';
import { SegmentedSentence } from './SegmentedSentence';
import { buildSaveCandidates, saveFollowupItems, type SaveItemResult } from './saveFollowupItems';

const REGISTER_KO: Record<string, string> = { courant: '일상', familier: '구어·친근', soutenu: '격식', québécois: '퀘벡' };

/**
 * One AI follow-up answer rendered like a teacher's explanation, plus a
 * "save selected sentences to 표현장" picker. Saving is per-sentence and
 * opt-in -- nothing is saved unless the learner ticks it.
 */
export function FollowupAnswerView({
  answer,
  question,
  threadId,
  originExpressionId,
  userId,
}: {
  answer: FollowupAnswer;
  question: string | null;
  threadId: string;
  originExpressionId: string;
  userId: string;
}) {
  const queryClient = useQueryClient();
  const candidates = useMemo(() => buildSaveCandidates(answer), [answer]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [results, setResults] = useState<Record<string, SaveItemResult>>({});

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSave() {
    const picked = candidates.filter((c) => selected.has(c.key) && results[c.key]?.status !== 'saved' && results[c.key]?.status !== 'linked');
    if (picked.length === 0 || saving) return;
    setSaving(true);
    const out = await saveFollowupItems({ userId, originExpressionId, threadId, question, answer, selected: picked });
    setSaving(false);
    setResults((prev) => ({ ...prev, ...Object.fromEntries(out.map((r) => [r.key, r])) }));
    setSelected(new Set(out.filter((r) => r.status === 'failed').map((r) => r.key)));
    queryClient.invalidateQueries({ queryKey: ['expressions'] });
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {answer.answer_ko && <p className="whitespace-pre-line leading-relaxed">{answer.answer_ko}</p>}

      {answer.sentence_analysis && (
        <section className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
          <p className="mb-1 text-xs font-semibold text-slate-400">문장 구성 분석</p>
          <SegmentedSentence sentence={answer.sentence_analysis} />
        </section>
      )}

      {answer.verb_structure_ko && (
        <section>
          <p className="text-xs font-semibold text-slate-400">동사의 기본 문법 구조</p>
          <p className="mt-0.5 whitespace-pre-line">{answer.verb_structure_ko}</p>
        </section>
      )}

      {answer.constructions.map((c, i) => (
        <section key={i} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <p className="text-xs text-slate-400">Construction {i + 1}</p>
          <p className="font-semibold italic">
            {c.construction}
            {REGISTER_KO[c.register] && <span className="ml-1 text-xs font-normal not-italic text-slate-400">· {REGISTER_KO[c.register]}</span>}
          </p>
          <div className="mt-2">
            <SegmentedSentence sentence={c.sentence} />
          </div>
          {c.explanation_ko && <p className="mt-2 whitespace-pre-line text-slate-600 dark:text-slate-300">{c.explanation_ko}</p>}
          {c.usage_ko && <p className="mt-1 text-xs text-slate-500">사용 상황: {c.usage_ko}</p>}
        </section>
      ))}

      {answer.comparison_ko && (
        <section>
          <p className="text-xs font-semibold text-slate-400">구조 비교</p>
          <p className="mt-0.5 whitespace-pre-line">{answer.comparison_ko}</p>
        </section>
      )}

      {answer.similar_expressions.length > 0 && (
        <section>
          <p className="text-xs font-semibold text-slate-400">비슷한 표현</p>
          <ul className="mt-1 flex flex-col gap-1">
            {answer.similar_expressions.map((s, i) => (
              <li key={i}>
                <span className="font-medium italic">{s.expression}</span>
                {s.meaning_ko && <span className="text-slate-500"> — {s.meaning_ko}</span>}
                {s.difference_ko && <span className="block text-xs text-slate-500">{s.difference_ko}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {answer.rules_and_exceptions.length > 0 && (
        <section className="rounded-xl bg-amber-50 p-3 dark:bg-amber-950/30">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">일반 문법 규칙 및 주의사항</p>
          <ul className="mt-1 flex flex-col gap-3">
            {answer.rules_and_exceptions.map((r, i) => (
              <li key={i} className="flex flex-col gap-1">
                {r.title_ko && <p className="font-medium">{r.title_ko}</p>}
                {r.explanation_ko && <p className="whitespace-pre-line text-slate-600 dark:text-slate-300">{r.explanation_ko}</p>}
                {r.examples.map((ex, j) => (
                  <SegmentedSentence key={j} sentence={ex} />
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-[11px] text-slate-400">예문은 AI가 생성한 것으로, 사전·코퍼스로 사용 빈도를 확인하지 않았습니다.</p>

      {candidates.length > 0 && (
        <details className="rounded-xl border border-blue-200 p-3 dark:border-blue-900">
          <summary className="cursor-pointer text-sm font-medium text-blue-600 dark:text-blue-400">📚 표현장에 저장할 문장 선택</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {candidates.map((c) => {
              const r = results[c.key];
              const done = r?.status === 'saved' || r?.status === 'linked' || r?.status === 'duplicate';
              return (
                <li key={c.key}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={selected.has(c.key)} disabled={done} onChange={() => toggle(c.key)} />
                    <span>
                      <span className="block italic">{c.expressionFr}</span>
                      {c.construction && <span className="block text-xs text-slate-400">{c.construction}</span>}
                      {r && (
                        <span className={`block text-xs ${r.status === 'failed' ? 'text-red-500' : 'text-green-600'}`}>
                          {r.status === 'saved' && '✓ 저장됨 · 복습 일정에 추가'}
                          {r.status === 'linked' && '✓ 이미 있던 표현에 이 쓰임을 연결했어요'}
                          {r.status === 'duplicate' && '이미 표현장에 있어요 (새로 만들지 않음)'}
                          {r.status === 'failed' && `저장 실패: ${r.error ?? ''} — 다시 시도해 주세요`}
                          {r.expressionId && r.status !== 'failed' && (
                            <Link to={`/expression/${r.expressionId}`} className="ml-1 underline">
                              보기
                            </Link>
                          )}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <button
            onClick={handleSave}
            disabled={saving || selected.size === 0}
            className="mt-3 w-full rounded-full bg-blue-600 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {saving ? '저장 중...' : `선택한 ${selected.size}개 표현장에 저장`}
          </button>
        </details>
      )}
    </div>
  );
}
