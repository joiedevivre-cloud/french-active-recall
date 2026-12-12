import { ClickableSentence } from '@/components/clickable/ClickableSentence';
// 6-stage mastery of one key expression (spec §6). Reciting the textbook
// sentence (③④) is tracked apart from using the expression in other contexts
// (⑤ AI-checked, ⑥ recorded from role-plays without hints).
import { useMemo, useState } from 'react';
import { recordExpressionStage, useInvalidate } from '../data';
import { describeRoleplayError, roleplayApi } from '../client';
import { STAGES, STAGE_LABELS, stagePassed, type Stage } from '../core/mastery';
import { compareAnswer, memorizationScore } from '../core/textMatch';
import { expressionOccursIn } from '../core/draft';
import { multipleChoice } from '../core/quiz';
import { expressionCoreOf } from '../core/speakingDrill';
import type { ExampleRow, KeyExpressionRow } from '../types';
import { AnswerInput, loadAnswerPrefs } from './AnswerInput';
import { Btn, ErrorNote, SpeakBtn, Spinner } from './ui';
import type { Tts } from './useTts';

/** Extra contexts for ⑤ when no AI example exists yet (Korean situations, the learner writes the French). */
const GENERIC_SITUATIONS = ['약속·일정에 관한 습관', '일이나 공부에 관한 습관', '말하는 방식에 관한 습관', '걱정·감정에 관한 습관', '건강 습관'];

export function StagePanel({ e, examples, allKo, tts }: { e: KeyExpressionRow; examples: ExampleRow[]; allKo: string[]; tts: Tts }) {
  const invalidate = useInvalidate();
  const [stage, setStage] = useState<Stage | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [situation, setSituation] = useState(0);
  const prefs = loadAnswerPrefs();
  const sp = e.stage_progress ?? {};
  const target = e.source_sentence_fr ?? expressionCoreOf(e.expression_fr);
  const situations = useMemo(() => {
    const fromExamples = examples.filter((x) => x.kind === 'application' && x.text_ko && x.text_fr !== e.source_sentence_fr).map((x) => x.text_ko!);
    return fromExamples.length ? fromExamples : GENERIC_SITUATIONS;
  }, [examples, e.source_sentence_fr]);
  const options = useMemo(() => (e.expression_ko ? multipleChoice(e.expression_ko, allKo) : []), [e.expression_ko, allKo]);

  async function record(s: Stage, ok: boolean, text: string, opts: { newContext?: boolean } = {}) {
    setMsg({ ok, text });
    await recordExpressionStage(e, s, ok, opts).catch((x) => setErr(String(x)));
    void invalidate('rp-bundle', 'rp-all-keys');
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-2 dark:border-slate-700" data-testid="stage-panel">
      <p className="text-xs font-semibold">6단계 숙련도 — 원문 암기(③④)와 다른 문맥 활용(⑤⑥)을 따로 봐요</p>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
        {STAGES.map((s) => {
          const st = sp[s];
          return (
            <button
              key={s}
              type="button"
              disabled={s === 'spontaneous'}
              onClick={() => (setStage(s), setMsg(null), setErr(null))}
              className={`rounded-lg border px-2 py-1 text-left text-[11px] dark:border-slate-700 ${stagePassed(sp, s) ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/40' : ''} ${stage === s ? 'ring-2 ring-indigo-400' : ''}`}
            >
              {stagePassed(sp, s) ? '✅' : st ? '🔸' : '⬜'} {STAGE_LABELS[s]}
              {st && <span className="block text-[10px] text-slate-500">성공 {st.ok} · 실패 {st.fail}</span>}
              {s === 'spontaneous' && <span className="block text-[10px] text-slate-500">Dialogue IA에서 힌트 없이 쓰면 자동 기록</span>}
            </button>
          );
        })}
      </div>

      {stage === 'listen' && (
        <div className="flex flex-col gap-1">
          <Btn className="self-start text-xs" onClick={() => void tts.say(target)}>
            🔊 듣기
          </Btn>
          <p className="text-xs text-slate-500">들은 표현의 뜻을 고르세요.</p>
          {options.map((o) => (
            <button key={o} type="button" className="rounded-lg border p-1.5 text-left text-sm dark:border-slate-700" onClick={() => void record('listen', o === e.expression_ko, o === e.expression_ko ? '정답!' : `오답 — ${e.expression_ko}`)}>
              {o}
            </button>
          ))}
          {!options.length && <p className="text-xs text-slate-400">한국어 뜻이 없어 이 단계는 건너뛰어요.</p>}
        </div>
      )}
      {stage === 'meaning' && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold"><ClickableSentence text={e.expression_fr} tts={tts} allowLookup={false} /></p>
          <p className="text-xs text-slate-500">한국어로 뜻을 소리 내어 설명한 뒤 확인하세요 (자가 확인).</p>
          <details className="text-sm">
            <summary className="cursor-pointer text-xs text-indigo-600">뜻 확인</summary>
            {e.expression_ko} {e.grammar_note && <span className="block text-xs text-slate-500">{e.grammar_note}</span>}
          </details>
          <div className="flex gap-2">
            <Btn className="text-xs" onClick={() => void record('meaning', true, '기록했어요.')}>
              맞게 설명했어요
            </Btn>
            <Btn className="text-xs" onClick={() => void record('meaning', false, '다음에 다시 해요.')}>
              못 했어요
            </Btn>
          </div>
        </div>
      )}
      {stage === 'repeat' && (
        <div className="flex flex-col gap-1">
          <p className="text-sm">
            {target} <SpeakBtn tts={tts} text={target} />
          </p>
          <p className="text-xs text-slate-500">듣고 그대로 따라 말하세요.</p>
          <AnswerInput prefs={prefs} contextExpr={e.expression_fr} onSubmit={(t) => void record('repeat', compareAnswer(t, target) !== 'wrong', compareAnswer(t, target) !== 'wrong' ? '잘 따라 했어요.' : `원문과 달라요: ${target}`)} />
        </div>
      )}
      {stage === 'ko_fr' && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold">{e.expression_ko ?? '(한국어 뜻 없음)'}</p>
          <p className="text-xs text-slate-500">원문 문장을 보지 않고 프랑스어로 말하세요. 핵심 표현이 들어가야 해요.</p>
          <AnswerInput
            prefs={prefs}
            contextExpr={e.expression_fr}
            onSubmit={(t) => {
              const ok = expressionOccursIn(t, e.expression_fr) && memorizationScore(t, target) >= 0.6;
              void record('ko_fr', ok, ok ? '좋아요!' : `원문: ${target}`);
            }}
          />
        </div>
      )}
      {stage === 'apply' && (
        <div className="flex flex-col gap-1">
          <p className="text-sm">
            새 상황: <b>{situations[situation % situations.length]}</b>
          </p>
          <p className="text-xs text-slate-500">“{expressionCoreOf(e.expression_fr)}”을(를) 써서 이 상황의 문장을 만들어 말하세요. 교재 문장을 그대로 말하면 인정되지 않아요.</p>
          <Btn className="self-start text-[11px]" onClick={() => setSituation((x) => x + 1)}>
            다른 상황
          </Btn>
          <AnswerInput
            prefs={prefs}
            contextExpr={e.expression_fr}
            disabled={busy}
            onSubmit={async (t) => {
              if (e.source_sentence_fr && memorizationScore(t, e.source_sentence_fr) >= 0.85) {
                setMsg({ ok: false, text: '교재 문장과 거의 같아요 — 다른 상황의 새 문장을 만들어 보세요. (기록하지 않았어요)' });
                return;
              }
              setBusy(true);
              setErr(null);
              const r = await roleplayApi.check({ sentence: t, target: e.expression_fr, taskKo: `상황: ${situations[situation % situations.length]}` });
              setBusy(false);
              if (!r.ok) return setErr(describeRoleplayError(r.error));
              const c = r.data.check;
              const ok = c.uses_target && c.is_correct_french && c.meaning_fits_task;
              void record('apply', ok, `${ok ? '다른 문맥에서 성공!' : '아직이에요.'} ${c.corrected_fr ? `교정: ${c.corrected_fr}. ` : ''}${c.explanation_ko}`, { newContext: true });
            }}
          />
          {busy && <Spinner label="AI 확인 중" />}
        </div>
      )}
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
      {err && <ErrorNote>{err}</ErrorNote>}
    </div>
  );
}
