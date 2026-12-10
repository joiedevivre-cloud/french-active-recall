import { useMemo, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { COMMON_ERRORS, QUIZ_LABELS, blankExpression, expressionCore, multipleChoice, orderQuiz, prepositionQuiz, shuffle, type QuizKind } from '../core/quiz';
import { compareAnswer } from '../core/textMatch';
import type { MasteryEvent } from '../core/mastery';
import { addErrors, recordMastery, useInvalidate } from '../data';
import { describeRoleplayError, roleplayApi } from '../client';
import type { ErrorRow, ExampleRow, KeyExpressionRow } from '../types';
import { Btn, Card, ErrorNote, SpeakBtn, Spinner } from './ui';
import type { Tts } from './useTts';
import { EXAMPLE_TOPICS } from './ExamplesBlock';

interface Q {
  kind: QuizKind;
  expr: KeyExpressionRow | null;
  prompt: string;
  promptKo?: string | null;
  audio?: string;
  options?: string[];
  answer: string;
  tokens?: string[];
  note?: string;
  hint?: string;
}

function build(kind: QuizKind, exprs: KeyExpressionRow[], examples: ExampleRow[], myErrors: ErrorRow[]): Q[] {
  const out: Q[] = [];
  const kos = exprs.map((e) => e.expression_ko ?? '').filter(Boolean);
  const sentenceOf = (e: KeyExpressionRow) => e.source_sentence_fr ?? examples.find((x) => x.key_expression_id === e.id && x.kind === 'application')?.text_fr ?? null;
  for (const e of shuffle(exprs)) {
    const core = expressionCore(e.expression_fr);
    switch (kind) {
      case 'fr_ko':
        if (e.expression_ko) out.push({ kind, expr: e, prompt: e.expression_fr, options: multipleChoice(e.expression_ko, kos), answer: e.expression_ko });
        break;
      case 'listen_ko':
        if (e.expression_ko) out.push({ kind, expr: e, prompt: '듣고 뜻을 고르세요', audio: e.expression_fr, options: multipleChoice(e.expression_ko, kos), answer: e.expression_ko });
        break;
      case 'ko_fr':
        if (e.expression_ko) out.push({ kind, expr: e, prompt: e.expression_ko, answer: core, hint: `${core.split(' ')[0]} …`, note: e.structure ?? undefined });
        break;
      case 'listen_repeat': {
        const s = sentenceOf(e) ?? e.expression_fr;
        out.push({ kind, expr: e, prompt: '듣고 따라 말하세요', audio: s, answer: s });
        break;
      }
      case 'fill_blank': {
        const s = sentenceOf(e);
        const b = s ? blankExpression(s, e.expression_fr) : null;
        if (b) out.push({ kind, expr: e, prompt: `${b.before}_____${b.after}`, promptKo: e.expression_ko, answer: b.answer.trim(), hint: e.expression_fr });
        break;
      }
      case 'preposition': {
        const p = prepositionQuiz(e.expression_fr);
        if (p) out.push({ kind, expr: e, prompt: p.prompt, promptKo: e.expression_ko, options: p.options, answer: p.answer });
        break;
      }
      case 'order': {
        const s = sentenceOf(e);
        const o = s ? orderQuiz(s) : null;
        if (o) out.push({ kind, expr: e, prompt: '단어를 순서대로 누르세요', tokens: o.tokens, answer: o.answer.join(' ') });
        break;
      }
      case 'apply': {
        const topic = EXAMPLE_TOPICS[Math.floor(Math.random() * EXAMPLE_TOPICS.length)];
        out.push({ kind, expr: e, prompt: `“${e.expression_fr}”를 사용해 ‘${topic}’ 상황의 새 문장을 만들어 말하세요.`, promptKo: e.expression_ko, answer: '' });
        break;
      }
      case 'variant': {
        const s = sentenceOf(e);
        if (s) out.push({ kind, expr: e, prompt: `같은 의미를 다른 표현으로 말해 보세요:\n“${s}”`, answer: s });
        break;
      }
    }
  }
  if (kind === 'error_fix') {
    const mine = myErrors.filter((x) => x.corrected_fr).map((x) => ({ wrong: x.user_answer, right: x.corrected_fr!, note_ko: x.explanation_ko ?? '' }));
    for (const c of shuffle([...COMMON_ERRORS, ...mine]).slice(0, 15)) out.push({ kind, expr: null, prompt: c.wrong, answer: c.right, note: c.note_ko });
  }
  return out;
}

const EVENT: Partial<Record<QuizKind, (ok: boolean, hint: boolean) => MasteryEvent>> = {
  fr_ko: (ok) => ({ type: 'recalled_meaning', correct: ok }),
  listen_ko: (ok) => ({ type: 'understood_audio', correct: ok }),
  ko_fr: (ok, hint) => ({ type: 'spoke', correct: ok, withHint: hint }),
  fill_blank: (ok) => ({ type: 'spoke', correct: ok, withHint: true }),
  preposition: (ok) => ({ type: 'spoke', correct: ok, withHint: true }),
  order: (ok) => ({ type: 'spoke', correct: ok, withHint: true }),
  apply: (ok) => ({ type: 'applied', correct: ok }),
};

export function QuizRunner({ kind, expressions, examples, tts, myErrors, dialogueId }: { kind: QuizKind; expressions: KeyExpressionRow[]; examples: ExampleRow[]; tts: Tts; myErrors: ErrorRow[]; dialogueId: string }) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const questions = useMemo(() => build(kind, expressions, examples, myErrors), [kind, expressions.length, examples.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [i, setI] = useState(0);
  const [answer, setAnswer] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [hint, setHint] = useState(false);
  const [result, setResult] = useState<null | { ok: boolean; close?: boolean; detail?: string; corrected?: string | null }>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [score, setScore] = useState({ ok: 0, total: 0 });
  const q = questions[i];
  // latest counters per expression (the question objects hold a snapshot)
  const latest = useRef(new Map<string, KeyExpressionRow>());
  const record = async (e: KeyExpressionRow, ev: MasteryEvent) => {
    const next = await recordMastery(latest.current.get(e.id) ?? e, ev);
    latest.current.set(e.id, next);
  };

  if (!questions.length) return <p className="text-sm text-slate-500">이 시험 유형에 쓸 수 있는 표현이 없어요 (예: 원문 문장·한국어 뜻이 없음). 다른 유형을 고르세요.</p>;
  if (!q) return (
    <Card>
      <p className="text-sm">끝! {score.ok}/{score.total} 정답</p>
      <Btn className="mt-2" onClick={() => (setI(0), setScore({ ok: 0, total: 0 }))}>다시 하기</Btn>
    </Card>
  );

  async function grade(ok: boolean, extra?: { close?: boolean; detail?: string; corrected?: string | null; errorType?: string; userText?: string }) {
    setResult({ ok, close: extra?.close, detail: extra?.detail, corrected: extra?.corrected });
    setScore((s) => ({ ok: s.ok + (ok ? 1 : 0), total: s.total + 1 }));
    const ev = EVENT[kind];
    if (q.expr && ev) await record(q.expr, ev(ok, hint)).catch(() => {});
    if (!ok && user && extra?.userText && ['ko_fr', 'fill_blank', 'apply', 'variant', 'error_fix', 'preposition'].includes(kind)) {
      await addErrors(user.id, [
        {
          dialogue_id: dialogueId,
          session_id: null,
          key_expression_id: q.expr?.id ?? null,
          origin: 'quiz',
          question_fr: q.prompt,
          user_answer: extra.userText,
          transcript_raw: null,
          corrected_fr: extra.corrected ?? q.answer ?? null,
          original_fr: q.expr?.source_sentence_fr ?? null,
          natural_alternatives: [],
          meaning_ko: q.expr?.expression_ko ?? null,
          explanation_ko: extra.detail ?? q.note ?? null,
          expression_fr: q.expr?.expression_fr ?? null,
          examples: [],
          error_type: extra.errorType ?? (kind === 'preposition' ? 'préposition' : 'expression naturelle'),
        },
      ]).catch(() => {});
    }
    void invalidate('rp-bundle', 'rp-errors', 'rp-all-keys');
  }

  async function aiCheck() {
    if (!answer.trim() || !q.expr) return;
    setBusy(true);
    setErr(null);
    const r = await roleplayApi.check({
      sentence: answer,
      target: kind === 'variant' ? `(same meaning as "${q.answer}", but different wording)` : q.expr.expression_fr,
      taskKo: q.prompt,
    });
    setBusy(false);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    const c = r.data.check;
    const ok = c.is_correct_french && c.meaning_fits_task && (kind === 'variant' || c.uses_target);
    await grade(ok, { detail: c.explanation_ko, corrected: c.corrected_fr, errorType: c.errors[0]?.type, userText: answer });
  }

  function next() {
    setI((x) => x + 1);
    setAnswer('');
    setPicked([]);
    setHint(false);
    setResult(null);
    setErr(null);
  }
  function retry() {
    setAnswer('');
    setPicked([]);
    setResult(null);
  }

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{QUIZ_LABELS[kind]}</span>
        <span>
          {i + 1}/{questions.length} · 정답 {score.ok}
        </span>
      </div>
      {q.audio && (
        <Btn variant="soft" onClick={() => void tts.say(q.audio!)}>
          🔊 듣기
        </Btn>
      )}
      <p className="whitespace-pre-wrap text-base font-semibold">{q.prompt}</p>
      {q.promptKo && <p className="text-xs text-slate-500">뜻: {q.promptKo}</p>}
      {q.note && kind === 'ko_fr' && <p className="text-xs text-slate-400">구조: {q.note}</p>}

      {q.options && (
        <div className="grid grid-cols-1 gap-1">
          {q.options.map((o) => (
            <button
              key={o}
              type="button"
              disabled={!!result}
              onClick={() => void grade(o === q.answer, { userText: o })}
              className={`rounded-xl border p-2 text-left text-sm ${result && o === q.answer ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950' : 'border-slate-200 dark:border-slate-700'}`}
            >
              {o}
            </button>
          ))}
        </div>
      )}

      {q.tokens && (
        <>
          <p className="min-h-[2rem] rounded-lg bg-slate-50 p-2 text-sm dark:bg-slate-800">{picked.join(' ')}</p>
          <div className="flex flex-wrap gap-1">
            {q.tokens.map((t, k) => {
              const used = picked.filter((p) => p === t).length >= q.tokens!.slice(0, k + 1).filter((x) => x === t).length;
              return (
                <button key={k} type="button" disabled={used || !!result} onClick={() => setPicked([...picked, t])} className="rounded-lg border px-2 py-1 text-sm disabled:opacity-30 dark:border-slate-700">
                  {t}
                </button>
              );
            })}
          </div>
          {!result && (
            <div className="flex gap-2">
              <Btn onClick={() => setPicked([])}>지우기</Btn>
              <Btn variant="primary" disabled={picked.length !== q.tokens.length} onClick={() => void grade(picked.join(' ') === q.answer, { userText: picked.join(' ') })}>
                확인
              </Btn>
            </div>
          )}
        </>
      )}

      {kind === 'listen_repeat' && !result && (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-slate-500">녹음해서 비교하려면 “Écoute et prononciation → Shadowing”을 쓰세요. 여기서는 스스로 판단해요 (발음 점수 없음).</p>
          <div className="flex gap-2">
            <Btn variant="primary" onClick={() => void (q.expr ? record(q.expr, { type: 'listen' }) : Promise.resolve()).then(() => grade(true))}>
              따라 말했어요
            </Btn>
            <Btn onClick={() => void tts.say(q.audio!)}>다시 듣기</Btn>
          </div>
        </div>
      )}

      {['ko_fr', 'fill_blank', 'error_fix', 'apply', 'variant'].includes(kind) && !result && (
        <>
          <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={2} placeholder="프랑스어로 입력 (말한 뒤 받아 적어도 돼요)" className="rounded-xl border p-2 text-base dark:border-slate-700 dark:bg-slate-900" />
          <div className="flex flex-wrap gap-2">
            {q.hint && !hint && <Btn onClick={() => setHint(true)}>💡 힌트</Btn>}
            {hint && q.hint && <span className="text-sm text-amber-600">힌트: {q.hint}</span>}
            {kind === 'apply' || kind === 'variant' ? (
              <Btn variant="primary" disabled={busy || !answer.trim()} onClick={() => void aiCheck()}>
                🤖 AI 확인
              </Btn>
            ) : (
              <Btn
                variant="primary"
                disabled={!answer.trim()}
                onClick={() => {
                  const m = compareAnswer(answer, q.answer);
                  void grade(m !== 'wrong', { close: m === 'close', userText: answer, detail: q.note, errorType: kind === 'error_fix' ? undefined : 'vocabulaire' });
                }}
              >
                확인
              </Btn>
            )}
          </div>
          {busy && <Spinner label="확인 중" />}
          {err && <ErrorNote>{err}</ErrorNote>}
        </>
      )}

      {result && (
        <div className={`rounded-xl p-2 text-sm ${result.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300'}`}>
          <p className="font-semibold">{result.ok ? (result.close ? '거의 맞아요 (악센트/철자 확인)' : '정답!') : '오답 — 오답 노트에 저장했어요'}</p>
          {kind !== 'apply' && q.answer && (
            <p className="mt-1">
              정답: {q.answer} <SpeakBtn tts={tts} text={q.answer} />
            </p>
          )}
          {result.corrected && <p className="mt-1">교정: {result.corrected}</p>}
          {(result.detail || q.note) && <p className="mt-1 text-xs">{result.detail ?? q.note}</p>}
          <div className="mt-2 flex gap-2">
            {!result.ok && <Btn onClick={retry}>다시 풀기</Btn>}
            <Btn variant="primary" onClick={next}>
              다음
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}
