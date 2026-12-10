import type { Evaluation } from '../types';
import { Card } from './ui';

const LABEL: Record<string, string> = {
  grammar: '문법 정확성',
  vocabulary: '어휘 및 표현 활용',
  comprehension: '질문 이해 및 답변 적절성',
  fluency: '유창성',
  interaction: '대화 연결 및 상호작용',
  pronunciation: '발음 및 전달력',
};

export function EvaluationView({ ev }: { ev: Evaluation }) {
  return (
    <Card className="flex flex-col gap-2 text-sm">
      <h3 className="font-bold">
        평가 결과 {ev.total.max > 0 && `· ${ev.total.score}/${ev.total.max}`}
      </h3>
      <p className="text-[11px] text-amber-700">{ev.disclaimer_ko}</p>
      <table className="text-xs">
        <tbody>
          {Object.entries(ev.criteria).map(([k, c]) => (
            <tr key={k} className="border-t border-slate-100 dark:border-slate-800">
              <td className="py-1 pr-2 font-semibold">{LABEL[k] ?? k}</td>
              <td className="whitespace-nowrap pr-2">{c.score === null ? '평가 안 함' : `${c.score}/${c.max}`}</td>
              <td className="text-slate-600">{c.comment_ko}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        예상 CEFR: <b>{ev.cefr_estimate ?? '근거 부족 — 추정하지 않음'}</b> · 퀘벡 12단계: <b>{ev.quebec_scale_estimate ?? '근거 부족'}</b>
      </p>
      {ev.rationale_ko && <p className="text-xs text-slate-600">근거: {ev.rationale_ko}</p>}
      {ev.well_used_expressions.length > 0 && <p className="text-xs">👍 잘 사용한 표현: {ev.well_used_expressions.join(' · ')}</p>}
      {ev.recurring_errors.length > 0 && (
        <div className="text-xs">
          <p className="font-semibold">반복되는 오류</p>
          {ev.recurring_errors.map((e, i) => (
            <p key={i}>
              [{e.type}] {e.example} → {e.fix}
            </p>
          ))}
        </div>
      )}
      {ev.corrections.length > 0 && (
        <div className="text-xs">
          <p className="font-semibold">전체 교정</p>
          {ev.corrections.map((c, i) => (
            <p key={i}>
              {c.learner} → <b>{c.corrected}</b> <span className="text-slate-500">{c.explanation_ko}</span>
            </p>
          ))}
        </div>
      )}
      {ev.more_natural.length > 0 && (
        <div className="text-xs">
          <p className="font-semibold">더 자연스러운 표현</p>
          {ev.more_natural.map((m, i) => (
            <p key={i}>
              {m.learner} → {m.better}
            </p>
          ))}
        </div>
      )}
      {ev.next_review_ko.length > 0 && <p className="text-xs">다음 복습: {ev.next_review_ko.join(' · ')}</p>}
    </Card>
  );
}
