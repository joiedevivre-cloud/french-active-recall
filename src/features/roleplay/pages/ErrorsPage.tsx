import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { addDrillSentence, deleteError, pushToMainReview, reviewError, updateError, useDialogues, useErrors, useInvalidate } from '../data';
import { GrammarQuiz } from '../components/GrammarQuiz';
import { GRAMMAR_TAG_LABELS, weaknessProfile, type GrammarTag } from '../core/errorAnalysis';
import { useTts } from '../components/useTts';
import { Btn, Card, Select, SpeakBtn, Spinner, TtsControls } from '../components/ui';
import { compareAnswer } from '../core/textMatch';
import { REVIEW_LADDER_DAYS, isDue, todayIso } from '../core/mastery';
import { ERROR_TYPES } from '../../../../supabase/functions/_shared/roleplay';
import type { ErrorRow } from '../types';

export default function ErrorsPage() {
  const { data: errors = [], isLoading } = useErrors();
  const { data: dialogues = [] } = useDialogues();
  const tts = useTts();
  const [filter, setFilter] = useState<'due' | 'open' | 'resolved' | 'all'>('due');
  const [type, setType] = useState<string>('all');
  const [mode, setMode] = useState<'list' | 'review'>('list');
  const [tab, setTab] = useState<'notebook' | 'weak' | 'quiz'>('notebook');
  const today = todayIso();
  // an item handed over to the main FSRS review is scheduled there only (no double review)
  const isDueHere = (e: ErrorRow) => !e.resolved && !e.linked_expression_id && isDue(e.next_review_date, today);
  const list = errors.filter(
    (e) => (filter === 'due' ? isDueHere(e) : filter === 'open' ? !e.resolved : filter === 'resolved' ? e.resolved : true) && (type === 'all' || e.error_type === type || e.grammar_tag === type)
  );
  const weaknesses = weaknessProfile(errors);
  const counts = new Map<string, number>();
  for (const e of errors) counts.set(e.error_type, (counts.get(e.error_type) ?? 0) + 1);
  const titleOf = (id: string | null) => dialogues.find((d) => d.id === id)?.title ?? '';
  const playable = list.filter((e) => e.corrected_fr);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1">
        {(
          [
            ['notebook', `📒 오답 노트 (${errors.filter(isDueHere).length} 복습)`],
            ['weak', '📊 나의 약점 분석'],
            ['quiz', '🧩 맞춤 문법 퀴즈'],
          ] as const
        ).map(([k, l]) => (
          <Btn key={k} variant={tab === k ? 'primary' : 'soft'} className="text-xs" onClick={() => setTab(k)}>
            {l}
          </Btn>
        ))}
      </div>
      {tab === 'quiz' && <GrammarQuiz weaknesses={weaknesses} errors={errors} tts={tts} />}
      {tab === 'weak' && (
        <Card className="flex flex-col gap-2 text-sm" testId="weakness-panel">
          <p className="text-xs text-slate-500">역할극·퀴즈에서 실제로 틀린 기록을 문법 영역별로 묶었어요. 발음이 같아 음성 인식 오류일 수 있는 항목은 따로 세고 약점 순위에 넣지 않아요.</p>
          {!weaknesses.length && <p className="text-slate-500">아직 기록이 없어요.</p>}
          {weaknesses.map((w) => (
            <div key={w.tag} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700">
              <p className="font-semibold">
                {w.label} — {w.count}회{w.open ? ` · 미해결 ${w.open}` : ''}
                {w.recent ? ` · 최근 2주 ${w.recent}` : ''}
                {w.asrOnly ? ` · 음성 인식 의심 ${w.asrOnly}` : ''}
              </p>
              {w.examples.map((x, i) => (
                <p key={i} className="text-xs">
                  <span className="text-red-600 line-through">{x.wrong}</span> → <span className="text-emerald-700">{x.right}</span>
                </p>
              ))}
              {w.count > 0 && (
                <Btn className="mt-1 text-[11px]" onClick={() => setTab('quiz')}>
                  이 영역 퀴즈 풀기
                </Btn>
              )}
            </div>
          ))}
        </Card>
      )}
      {tab === 'notebook' && (
      <>
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Select
            label="보기"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'due', label: `오늘 복습 (${errors.filter(isDueHere).length})` },
              { value: 'open', label: '미해결 전체' },
              { value: 'resolved', label: '해결됨' },
              { value: 'all', label: '전체' },
            ]}
          />
          <Select
            label="오류 유형"
            value={type}
            onChange={setType}
            options={[
              { value: 'all', label: '전체' },
              ...weaknesses.map((w) => ({ value: w.tag, label: `영역: ${w.label.split(' (')[0]} (${w.count + w.asrOnly})` })),
              ...ERROR_TYPES.filter((t) => counts.get(t)).map((t) => ({ value: t, label: `${t} (${counts.get(t) ?? 0})` })),
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Btn variant={mode === 'review' ? 'primary' : 'soft'} className="text-xs" disabled={!list.length} onClick={() => setMode(mode === 'review' ? 'list' : 'review')}>
            {mode === 'review' ? '목록 보기' : `✍️ 다시 풀기 (${list.length})`}
          </Btn>
          <Btn variant="soft" className="text-xs" disabled={!playable.length} onClick={() => void tts.play(playable.map((e) => ({ key: e.id, text: e.corrected_fr! })))}>
            🔁 틀린 표현 교정문만 반복 듣기
          </Btn>
        </div>
        <TtsControls tts={tts} />
        <p className="text-[11px] text-slate-500">복습 간격: {REVIEW_LADDER_DAYS.join(' → ')}일. 틀리면 1일로 돌아가고, 모든 간격을 통과하면 “해결됨”이 돼요. “복습함(FSRS)에 추가”를 누르면 그 뒤로는 기존 FSRS 복습에서만 일정이 잡혀요 (두 곳에서 중복 복습하지 않음). 이미 복습함에 같은 표현이 있으면 새로 만들지 않고 연결만 해요.</p>
      </Card>
      {isLoading && <Spinner />}
      {mode === 'review' ? <ReviewRunner items={list} tts={tts} onDone={() => setMode('list')} /> : list.map((e) => <ErrorCard key={e.id} e={e} tts={tts} dialogueTitle={titleOf(e.dialogue_id)} />)}
      {!isLoading && !list.length && <p className="text-sm text-slate-500">해당하는 오답이 없어요. 🎉</p>}
      </>
      )}
    </div>
  );
}

function ErrorCard({ e, tts, dialogueTitle }: { e: ErrorRow; tts: ReturnType<typeof useTts>; dialogueTitle: string }) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const [open, setOpen] = useState(false);
  return (
    <Card className="flex flex-col gap-1 text-sm">
      <button type="button" className="text-left" onClick={() => setOpen((o) => !o)}>
        <span className="rounded bg-red-100 px-1.5 text-[11px] text-red-700 dark:bg-red-950 dark:text-red-300">{e.grammar_tag ? GRAMMAR_TAG_LABELS[e.grammar_tag as GrammarTag]?.split(' (')[0] ?? e.error_type : e.error_type}</span>{' '}
        {e.asr_suspect && <span className="rounded bg-sky-100 px-1.5 text-[11px] text-sky-800">음성 인식 오류일 수 있음</span>}{' '}
        {e.occurrence_count > 1 && <span className="rounded bg-amber-100 px-1.5 text-[11px] text-amber-800">{e.occurrence_count}회 반복</span>}{' '}
        <span className="line-through decoration-red-400">{e.user_answer}</span>
        {e.corrected_fr && <span className="block font-semibold text-emerald-700 dark:text-emerald-400">→ {e.corrected_fr}</span>}
        <span className="block text-[11px] text-slate-400">
          {e.origin === 'roleplay' ? '역할극' : e.origin === 'quiz' ? '암기 시험' : '직접 등록'} · {dialogueTitle} · {e.created_at.slice(0, 10)} · {e.linked_expression_id ? 'FSRS 복습으로 통합됨' : `다음 복습 ${e.next_review_date}`} · 복습 {e.review_count}회 {e.resolved && '· ✅ 해결'}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-1 border-t border-slate-100 pt-1 text-xs dark:border-slate-800">
          {e.question_fr && <p>질문: {e.question_fr}</p>}
          {e.transcript_raw && e.transcript_raw !== e.user_answer && <p>음성 인식 원문: {e.transcript_raw}</p>}
          {e.corrected_fr && (
            <p>
              교정 문장: <ClickableSentence text={e.corrected_fr} tts={tts} /> <SpeakBtn tts={tts} text={e.corrected_fr} />
            </p>
          )}
          {e.original_fr && (
            <p>
              교재 원문: <ClickableSentence text={e.original_fr} tts={tts} /> <SpeakBtn tts={tts} text={e.original_fr} />
            </p>
          )}
          {e.natural_alternatives.map((a) => (
            <p key={a.text_fr}>
              자연스러운 대체 표현 (AI): <ClickableSentence text={a.text_fr} tts={tts} /> {a.text_ko && <span className="text-slate-500">{a.text_ko}</span>} <SpeakBtn tts={tts} text={a.text_fr} />
            </p>
          ))}
          {e.meaning_ko && <p>뜻: {e.meaning_ko}</p>}
          {e.explanation_ko && <p>문법 설명: {e.explanation_ko}</p>}
          {e.expression_fr && <p>핵심 표현: {e.expression_fr}</p>}
          {e.examples.length > 0 && (
            <p>
              예문:{' '}
              {e.examples.map((x, i) => (
                <span key={x}>
                  {i > 0 && ' / '}
                  <ClickableSentence text={x} tts={tts} />
                </span>
              ))}
            </p>
          )}
          {e.review_history.length > 0 && <p className="text-slate-400">복습 기록: {e.review_history.map((h) => `${h.at.slice(5, 10)} ${h.correct ? '○' : '✗'}`).join(' · ')}</p>}
          <div className="flex flex-wrap gap-2">
            <Btn
              className="text-xs"
              disabled={!!e.linked_expression_id || !user || !e.corrected_fr}
              onClick={async () => {
                const id = await pushToMainReview(user!.id, { expressionFr: e.corrected_fr!, meaningKo: e.meaning_ko, context: `오답 노트: ${e.user_answer}` });
                await updateError(e.id, { linked_expression_id: id });
                void invalidate('rp-errors');
              }}
            >
              {e.linked_expression_id ? '복습함에 있음' : '🔁 복습함(FSRS)에 추가'}
            </Btn>
            <Btn
              className="text-xs"
              disabled={!user || !e.corrected_fr}
              onClick={() => void addDrillSentence(user!.id, e.corrected_fr!).then(() => invalidate('rp-progress'))}
            >
              🗣 말하기 집중 훈련에 추가
            </Btn>
            <Btn className="text-xs" onClick={() => void updateError(e.id, { resolved: !e.resolved }).then(() => invalidate('rp-errors'))}>
              {e.resolved ? '미해결로' : '해결됨 표시'}
            </Btn>
            <Btn variant="danger" className="text-xs" onClick={() => confirm('삭제할까요?') && void deleteError(e.id).then(() => invalidate('rp-errors'))}>
              삭제
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}

function ReviewRunner({ items, tts, onDone }: { items: ErrorRow[]; tts: ReturnType<typeof useTts>; onDone: () => void }) {
  const invalidate = useInvalidate();
  const [i, setI] = useState(0);
  const [input, setInput] = useState('');
  const [res, setRes] = useState<null | boolean>(null);
  // a retry after a wrong answer is practice only: the review result is recorded once per item
  const [recorded, setRecorded] = useState(false);
  const e = items[i];
  const record = async (ok: boolean) => {
    if (recorded) return;
    setRecorded(true);
    await reviewError(e, ok);
    void invalidate('rp-errors');
  };
  if (!e) return (
    <Card>
      <p>복습 끝!</p>
      <Btn onClick={onDone}>목록으로</Btn>
    </Card>
  );
  const expected = e.corrected_fr ?? e.original_fr ?? '';
  return (
    <Card className="flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        {i + 1}/{items.length} · {e.error_type}
      </p>
      {e.question_fr && <p className="text-sm text-slate-600">질문: {e.question_fr}</p>}
      <p className="text-base">
        틀렸던 답: <span className="text-red-600">{e.user_answer}</span>
      </p>
      {e.meaning_ko && <p className="text-xs">뜻: {e.meaning_ko}</p>}
      <p className="text-xs text-slate-500">올바른 문장을 말하거나 써 보세요.</p>
      <textarea value={input} onChange={(ev) => setInput(ev.target.value)} rows={2} className="rounded-xl border p-2 dark:border-slate-700 dark:bg-slate-900" disabled={res !== null} />
      {res === null ? (
        <div className="flex gap-2">
          <Btn
            variant="primary"
            disabled={!input.trim() || !expected}
            onClick={async () => {
              const ok = compareAnswer(input, expected) !== 'wrong';
              setRes(ok);
              await record(ok);
            }}
          >
            확인
          </Btn>
          <Btn
            onClick={async () => {
              setRes(false);
              await record(false);
            }}
          >
            모르겠어요
          </Btn>
        </div>
      ) : (
        <div className={`rounded-xl p-2 text-sm ${res ? 'bg-emerald-50 dark:bg-emerald-950' : 'bg-red-50 dark:bg-red-950'}`}>
          <p className="font-semibold">{res ? '정답! 다음 복습 간격이 늘어나요' : '다시 1일 뒤에 복습해요'}</p>
          <p>
            {expected} <SpeakBtn tts={tts} text={expected} />
          </p>
          {e.explanation_ko && <p className="text-xs">{e.explanation_ko}</p>}
          <p className="text-[11px] text-slate-500">다르게 말했지만 맞는 문장이라면, 의미가 같아도 이 연습은 교정 문장 기준으로 채점돼요.</p>
          <div className="mt-1 flex gap-2">
            {!res && <Btn onClick={() => (setRes(null), setInput(''))}>다시 풀기 (기록 1회만 반영)</Btn>}
            <Btn variant="primary" onClick={() => (setI(i + 1), setInput(''), setRes(null), setRecorded(false))}>
              다음
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}
