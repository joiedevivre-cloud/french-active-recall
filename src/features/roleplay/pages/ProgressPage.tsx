import { useState } from 'react';
import { useRoleplay } from '../RoleplayContext';
import { useAllAnswers, useAllKeyExpressions, useDialogues, useErrors, useSessions } from '../data';
import { computeStats, fmtDuration, pct } from '../core/stats';
import { MASTERY_LABELS, memorizationVsUse } from '../core/mastery';
import { weaknessProfile } from '../core/errorAnalysis';
import { Card, Select, Spinner } from '../components/ui';
import { EvaluationView } from '../components/EvaluationView';
import { parseState, progress } from '../core/engine';

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className="text-lg font-bold">{value}</p>
      {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
    </div>
  );
}

export default function ProgressPage() {
  const { dialogueId } = useRoleplay();
  const { data: dialogues = [] } = useDialogues();
  const { data: sessions, isLoading } = useSessions();
  const { data: answers = [] } = useAllAnswers();
  const { data: expressions = [] } = useAllKeyExpressions();
  const { data: errors = [] } = useErrors();
  const [scope, setScope] = useState<'all' | 'current'>(dialogueId ? 'current' : 'all');
  const [openSession, setOpenSession] = useState<string | null>(null);
  if (isLoading || !sessions) return <Spinner label="불러오는 중" />;
  const did = scope === 'current' ? dialogueId : null;
  const st = computeStats({ sessions, answers, expressions, errors: did ? errors.filter((e) => e.dialogue_id === did) : errors, dialogueId: did });
  const title = (id: string) => dialogues.find((d) => d.id === id)?.title ?? '(삭제된 스크립트)';
  const roleName = (dId: string, key: string) => dialogues.find((d) => d.id === dId)?.roles.find((r) => r.key === key)?.name ?? key;
  const shownSessions = sessions.filter((s) => !did || s.dialogue_id === did);
  const exprs = did ? expressions.filter((e) => e.dialogue_id === did) : expressions;
  const mv = memorizationVsUse(exprs);
  const weak = weaknessProfile(did ? errors.filter((e) => e.dialogue_id === did) : errors).filter((w) => w.count > 0);

  return (
    <div className="flex flex-col gap-3">
      <Select
        label="범위"
        value={scope}
        onChange={setScope}
        options={[
          { value: 'all', label: '전체 스크립트' },
          ...(dialogueId ? [{ value: 'current' as const, label: `현재 스크립트: ${title(dialogueId)}` }] : []),
        ]}
      />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="역할극 학습 시간" value={fmtDuration(st.totalTimeMs)} hint="역할극 세션 진행 시간 합계" />
        <Stat label="역할극 연습 횟수" value={String(st.sessionCount)} />
        <Stat label="질문 완료율" value={pct(st.questions.rate)} hint={`완료 ${st.questions.done} / 전체 ${st.questions.total} · 미완료 ${st.questions.notDone}`} />
        <Stat label="원문 암기율" value={pct(st.memorizationRate)} hint="교재 대사와의 어휘 일치도 평균" />
        <Stat label="의사소통 성공률" value={pct(st.communicationRate)} hint="AI가 판단한 답변만 집계" />
        <Stat label="문법 정확도" value={pct(st.grammarAccuracy)} hint="AI 교정을 받은 답변 기준" />
        <Stat label="핵심 표현 학습률" value={pct(st.expressionLearnedRate)} hint="Niveau 2 이상" />
        <Stat label="핵심 표현 실제 활용률" value={pct(st.expressionUsedRate)} hint="역할극 답변에서 실제로 사용" />
        <Stat label="응용 성공률" value={pct(st.applicationRate)} hint="새 상황 문장 만들기 (AI 확인)" />
        <Stat label="표현 암기율 (③④단계)" value={pct(mv.memorization)} hint="원문 문장을 따라·보지 않고 말하기" />
        <Stat label="표현 독립 활용률 (⑤⑥단계)" value={pct(mv.independentUse)} hint="다른 문맥·역할극에서 스스로 사용 — 암기율과 별개" />
        <Stat label="힌트 사용률" value={pct(st.hintRate)} hint={`답변 ${st.answerCount}개 중`} />
        <Stat label="미해결 오답" value={String(st.openErrors)} />
      </div>
      <p className="text-[11px] text-slate-400">각 비율은 서로 독립적으로 계산돼요. 같은 문장을 반복한 횟수만으로 수준이 오르지 않고, 근거 데이터가 없으면 “—”로 표시해요.</p>

      <Card className="flex flex-col gap-1 text-sm">
        <h3 className="font-bold">역할별 · 모드별 연습</h3>
        <p className="text-xs">역할: {Object.entries(st.byRole).map(([k, n]) => `${k} ${n}회`).join(' · ') || '—'}</p>
        <p className="text-xs">모드: {Object.entries(st.byMode).map(([k, n]) => `${k} ${n}회`).join(' · ') || '—'}</p>
        <h3 className="mt-2 font-bold">개인 취약 영역 (반복 오류 분석)</h3>
        {weak.length ? (
          weak.slice(0, 5).map((w) => (
            <p key={w.tag} className="text-xs">
              {w.label}: {w.count}회{w.open ? ` (미해결 ${w.open})` : ''}
            </p>
          ))
        ) : (
          <p className="text-xs text-slate-400">—</p>
        )}
      </Card>

      <Card className="flex flex-col gap-1 text-sm">
        <h3 className="font-bold">예상 수준 변화 (학습용 추정치)</h3>
        {st.levels.length ? (
          st.levels.map((l) => (
            <p key={l.at} className="text-xs">
              {l.at.slice(0, 10)} · CEFR {l.cefr ?? '—'} · 퀘벡 {l.quebec ?? '—'}/12 {l.total && `· ${l.total.score}/${l.total.max}`}
            </p>
          ))
        ) : (
          <p className="text-xs text-slate-400">평가 근거가 충분한 세션이 아직 없어서 수준을 추정하지 않았어요.</p>
        )}
      </Card>

      <Card className="flex flex-col gap-1 text-sm">
        <h3 className="font-bold">핵심 표현 숙련도</h3>
        <div className="flex flex-wrap gap-2 text-xs">
          {st.masteryDistribution.map((n, l) => (
            <span key={l} className="rounded bg-slate-100 px-1.5 dark:bg-slate-800">
              {MASTERY_LABELS[l].split(' · ')[0]}: {n}
            </span>
          ))}
        </div>
        <table className="mt-1 text-[11px]">
          <thead>
            <tr className="text-left text-slate-500">
              <th>표현</th>
              <th>Niv.</th>
              <th>듣기</th>
              <th>말하기</th>
              <th>정답</th>
              <th>힌트</th>
              <th>문법 오류</th>
              <th>응용</th>
              <th>최근</th>
              <th>다음 복습</th>
            </tr>
          </thead>
          <tbody>
            {exprs.slice(0, 200).map((e) => (
              <tr key={e.id} className="border-t border-slate-100 dark:border-slate-800">
                <td className="py-0.5 pr-1">{e.expression_fr}</td>
                <td>{e.mastery_level}</td>
                <td>{e.listen_count}</td>
                <td>{e.speak_attempts}</td>
                <td>{e.correct_count}</td>
                <td>{e.hint_count}</td>
                <td>{e.grammar_error_count}</td>
                <td>
                  {e.applied_success_count}/{e.applied_attempt_count}
                </td>
                <td>{e.last_studied_at?.slice(5, 10) ?? '—'}</td>
                <td>{e.next_review_date?.slice(5) ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="flex flex-col gap-1 text-sm">
        <h3 className="font-bold">세션 기록</h3>
        {shownSessions.slice(0, 50).map((s) => {
          const state = parseState(s.state);
          const p = state ? progress(state) : null;
          return (
            <div key={s.id} className="border-t border-slate-100 py-1 dark:border-slate-800">
              <button type="button" className="w-full text-left text-xs" onClick={() => setOpenSession(openSession === s.id ? null : s.id)}>
                {s.created_at.slice(0, 16).replace('T', ' ')} · {title(s.dialogue_id)} · 나 {roleName(s.dialogue_id, s.user_role)} · {s.mode} · {s.status} {p && `· 필수 ${p.done}/${p.total}`} · {fmtDuration(s.elapsed_ms)}
                {s.evaluation?.total && ` · ${s.evaluation.total.score}/${s.evaluation.total.max}`}
              </button>
              {openSession === s.id && s.evaluation && <EvaluationView ev={s.evaluation} />}
            </div>
          );
        })}
        {!shownSessions.length && <p className="text-xs text-slate-400">아직 기록이 없어요.</p>}
      </Card>
    </div>
  );
}
