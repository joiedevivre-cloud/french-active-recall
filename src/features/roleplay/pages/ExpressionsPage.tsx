import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useRoleplay } from '../RoleplayContext';
import { NeedDialogue } from '../RoleplayLayout';
import { addErrors, linkKeyExpression, pushToMainReview, recordMastery, setExpressionFlags, useDialogueBundle, useErrors, useExamples, useInvalidate, uuid } from '../data';
import { supabase } from '@/lib/supabase';
import { useTts, type Tts } from '../components/useTts';
import { Btn, Card, Select, SourceBadge, SpeakBtn, Spinner, Toggle, TtsControls } from '../components/ui';
import { ExamplesBlock } from '../components/ExamplesBlock';
import { StagePanel } from '../components/StagePanel';
import { QuizRunner } from '../components/QuizRunner';
import { MASTERY_LABELS, isDue, todayIso } from '../core/mastery';
import { QUIZ_LABELS, type QuizKind } from '../core/quiz';
import { turnText, type ExampleRow, type KeyExpressionRow, type TurnRow } from '../types';
import { expressionOccursIn } from '../core/draft';

export default function ExpressionsPage() {
  const { dialogueId } = useRoleplay();
  const { data: bundle, isLoading } = useDialogueBundle(dialogueId);
  const exprs = bundle?.expressions ?? [];
  const { data: examples = [] } = useExamples(exprs.map((e) => e.id), []);
  const { data: errors = [] } = useErrors();
  const tts = useTts({ dialogueId });
  const [tab, setTab] = useState<'cards' | 'quiz'>('cards');
  const [limit, setLimit] = useState<number>(10);
  const [filter, setFilter] = useState<'all' | 'original' | 'ai' | 'difficult' | 'due'>('all');
  const [showKo, setShowKo] = useState(true);
  const [showFr, setShowFr] = useState(true);
  const [quizKind, setQuizKind] = useState<QuizKind>('fr_ko');
  const [quizKey, setQuizKey] = useState(0);

  if (!dialogueId) return <NeedDialogue />;
  if (isLoading || !bundle) return <Spinner label="불러오는 중" />;

  const today = todayIso();
  const filtered = exprs
    .filter((e) => (filter === 'all' ? true : filter === 'difficult' ? e.difficult : filter === 'due' ? isDue(e.next_review_date, today) : e.source_type === filter))
    .sort((a, b) => b.priority - a.priority || (a.source_type === 'original' ? -1 : 1));
  const shown = limit ? filtered.slice(0, limit) : filtered;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1">
        <Btn variant={tab === 'cards' ? 'primary' : 'soft'} className="text-xs" onClick={() => setTab('cards')}>
          📇 학습 카드
        </Btn>
        <Btn variant={tab === 'quiz' ? 'primary' : 'soft'} className="text-xs" onClick={() => (tts.stop(), setTab('quiz'))}>
          📝 암기 시험
        </Btn>
      </div>
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Select label="범위" value={limit} onChange={setLimit} options={[{ value: 10, label: '10개' }, { value: 20, label: '20개' }, { value: 0, label: '전체' }]} />
          <Select
            label="보기"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '전체' },
              { value: 'original', label: '교재 원문' },
              { value: 'ai', label: 'AI 추천' },
              { value: 'difficult', label: '어려운 표현' },
              { value: 'due', label: '오늘 복습' },
            ]}
          />
          <Toggle checked={showFr} onChange={setShowFr} label="프랑스어" />
          <Toggle checked={showKo} onChange={setShowKo} label="한국어" />
        </div>
        <TtsControls tts={tts} />
        {tab === 'cards' && shown.length > 0 && (
          <Btn variant="soft" className="self-start text-xs" onClick={() => void tts.play(shown.map((e) => ({ key: e.id, text: e.expression_fr.split('+')[0].trim() })))}>
            ▶ 핵심 표현만 연속 듣기 ({shown.length})
          </Btn>
        )}
      </Card>

      {tab === 'quiz' ? (
        <>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(QUIZ_LABELS) as QuizKind[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => (setQuizKind(k), setQuizKey((x) => x + 1))}
                className={`rounded-full px-2 py-1 text-[11px] ${quizKind === k ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}
              >
                {QUIZ_LABELS[k]}
              </button>
            ))}
          </div>
          <QuizRunner key={`${quizKind}-${quizKey}`} kind={quizKind} expressions={filtered.length ? filtered : exprs} examples={examples} tts={tts} myErrors={errors} dialogueId={bundle.dialogue.id} />
        </>
      ) : (
        <>
          {shown.map((e) => (
            <ExpressionCard allKo={exprs.map((x) => x.expression_ko ?? '').filter(Boolean)} key={e.id} e={e} examples={examples.filter((x) => x.key_expression_id === e.id)} tts={tts} showKo={showKo} showFr={showFr} dialogueTitle={bundle.dialogue.title} />
          ))}
          {!shown.length && <p className="text-sm text-slate-500">표현이 없어요.</p>}
          <AddExpression dialogueId={bundle.dialogue.id} turns={bundle.turns} />
        </>
      )}
    </div>
  );
}

function ExpressionCard({
  e,
  examples,
  tts,
  showKo,
  showFr,
  dialogueTitle,
  allKo = [],
}: {
  e: KeyExpressionRow;
  examples: ExampleRow[];
  tts: Tts;
  showKo: boolean;
  showFr: boolean;
  dialogueTitle: string;
  allKo?: string[];
}) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const listen = () => void recordMastery(e, { type: 'listen' }).then(() => invalidate('rp-bundle'));
  return (
    <Card className="flex flex-col gap-1">
      <div className="flex items-start gap-2">
        <SpeakBtn tts={tts} text={e.expression_fr.split('+')[0].trim()} onPlayed={listen} />
        {/* tapping the card opens it; tapping a word plays that word (ClickableSentence stops the click) */}
        <div className="flex-1 cursor-pointer text-left" onClick={() => setOpen((o) => !o)}>
          <span className="block font-bold">{showFr ? <ClickableSentence text={e.expression_fr} tts={tts} selKey={`kexpr:${e.id}`} /> : '• • •'}</span>
          {showKo && <span className="block text-sm text-slate-600">{e.expression_ko}</span>}
          <button type="button" className="text-[11px] text-slate-400" aria-expanded={open}>
            {open ? '접기 ▴' : '자세히 ▾'}
          </button>
        </div>
        <SourceBadge source={e.source_type} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
        <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{MASTERY_LABELS[e.mastery_level]}</span>
        <span>듣기 {e.listen_count} · 말하기 {e.speak_attempts} · 정답 {e.correct_count} · 힌트 {e.hint_count} · 응용 성공 {e.applied_success_count}</span>
        {e.next_review_date && <span>다음 복습 {e.next_review_date}</span>}
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
          {e.structure && <p className="text-sm">문법 패턴: <span className="font-mono">{e.structure}</span></p>}
          {e.source_sentence_fr && (
            <p className="text-sm">
              <SpeakBtn tts={tts} text={e.source_sentence_fr} onPlayed={listen} /> 교재 문장: {showFr ? <ClickableSentence text={e.source_sentence_fr} tts={tts} selKey={`ksrc:${e.id}`} /> : '• • •'}
            </p>
          )}
          {e.grammar_note && <p className="text-xs text-slate-600">{e.grammar_note}</p>}
          {e.contrast_note_ko && <p className="rounded bg-amber-50 p-1.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">비교: {e.contrast_note_ko}</p>}
          {e.collocations.length > 0 && <p className="text-xs">자주 쓰는 결합: {e.collocations.join(' · ')}</p>}
          <StagePanel e={e} examples={examples} allKo={allKo} tts={tts} />
          <ExamplesBlock expr={e} examples={examples} tts={tts} showKo={showKo} showFr={showFr} />
          <div className="flex flex-wrap gap-2">
            <Btn className="text-xs" onClick={() => void setExpressionFlags(e.id, { difficult: !e.difficult }).then(() => invalidate('rp-bundle'))}>
              {e.difficult ? '★ 어려운 표현 해제' : '☆ 어려운 표현 등록'}
            </Btn>
            <Btn className="text-xs" onClick={() => void setExpressionFlags(e.id, { mastery_level: Math.max(e.mastery_level, 2) }).then(() => invalidate('rp-bundle'))} title="뜻을 기억한다고 직접 체크 (Niveau 2까지만 — 그 이상은 시험으로)">
              ✓ 암기함 체크
            </Btn>
            <Btn
              className="text-xs"
              disabled={!!e.linked_expression_id || !user}
              onClick={async () => {
                const id = await pushToMainReview(user!.id, { expressionFr: e.expression_fr, meaningKo: e.expression_ko, context: `Simulation orale · ${dialogueTitle}` });
                await linkKeyExpression(e.id, id);
                setMsg('복습함(표현장 · FSRS 복습)에 추가했어요.');
                void invalidate('rp-bundle');
              }}
            >
              {e.linked_expression_id ? '복습함에 있음' : '🔁 복습함에 추가'}
            </Btn>
            <Btn
              className="text-xs"
              onClick={async () => {
                if (!user) return;
                await addErrors(user.id, [
                  {
                    dialogue_id: e.dialogue_id,
                    session_id: null,
                    key_expression_id: e.id,
                    origin: 'manual',
                    question_fr: e.expression_ko,
                    user_answer: '(직접 등록)',
                    transcript_raw: null,
                    corrected_fr: e.source_sentence_fr ?? e.expression_fr,
                    original_fr: e.source_sentence_fr,
                    natural_alternatives: [],
                    meaning_ko: e.expression_ko,
                    explanation_ko: e.grammar_note,
                    expression_fr: e.expression_fr,
                    examples: examples.slice(0, 3).map((x) => x.text_fr),
                    error_type: 'expression naturelle',
                  },
                ]);
                setMsg('오답 노트에 저장했어요.');
                void invalidate('rp-errors');
              }}
            >
              📒 오답 노트 저장
            </Btn>
          </div>
          {msg && <p className="text-xs text-emerald-600">{msg}</p>}
        </div>
      )}
    </Card>
  );
}

function AddExpression({ dialogueId, turns }: { dialogueId: string; turns: TurnRow[] }) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const [fr, setFr] = useState('');
  const [ko, setKo] = useState('');
  return (
    <Card className="flex flex-col gap-1">
      <span className="text-xs font-semibold text-slate-500">표현 직접 추가 — 교재 대사에 실제로 있으면 “교재 원문”으로 연결되고, 없으면 “직접 추가”로 저장돼요</span>
      <div className="flex gap-2">
        <input value={fr} onChange={(e) => setFr(e.target.value)} placeholder="avoir du mal à + infinitif" className="flex-1 rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
        <input value={ko} onChange={(e) => setKo(e.target.value)} placeholder="뜻" className="w-28 rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
        <Btn
          variant="primary"
          className="text-xs"
          disabled={!fr.trim() || !user}
          onClick={async () => {
            // original only when the chunk really occurs in a textbook line
            const line = turns.find((t) => t.source_type === 'original' && turnText(t) && expressionOccursIn(turnText(t), fr.trim()));
            await supabase.from('key_expressions').insert({
              id: uuid(),
              user_id: user!.id,
              dialogue_id: dialogueId,
              expression_fr: fr.trim(),
              expression_ko: ko.trim() || null,
              source_type: line ? 'original' : 'user',
              source_turn_id: line?.id ?? null,
              source_sentence_fr: line ? turnText(line) : null,
              priority: 2,
            });
            setFr('');
            setKo('');
            void invalidate('rp-bundle');
          }}
        >
          추가
        </Btn>
      </div>
    </Card>
  );
}
