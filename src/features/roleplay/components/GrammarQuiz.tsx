// Personalized grammar quiz (spec §5): one question at a time, answer never
// shown before grading, weakest areas first, NEW sentences (not the ones the
// learner got wrong). A drill answer also counts as a review of one due
// error-notebook item of the same area ("can you use it in a new sentence?").
import { useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { recordProgress, reviewError, useInvalidate, useProgress } from '../data';
import { GRAMMAR_TAG_LABELS, type GrammarTag, type Weakness } from '../core/errorAnalysis';
import { buildGrammarQuiz, errorsForTransfer, gradeGrammarAnswer, type GrammarItem } from '../core/grammarDrills';
import { todayIso } from '../core/mastery';
import type { ErrorRow } from '../types';
import { Btn, Card, SpeakBtn } from './ui';
import type { Tts } from './useTts';

export function GrammarQuiz({ weaknesses, errors, tts }: { weaknesses: Weakness[]; errors: ErrorRow[]; tts: Tts }) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const { data: progress = [] } = useProgress('grammar');
  const [onlyTag, setOnlyTag] = useState<GrammarTag | null>(null);
  const [round, setRound] = useState(0);
  const weakTags = weaknesses.filter((w) => w.count > 0).map((w) => w.tag);
  const items = useMemo(
    () =>
      buildGrammarQuiz({
        weakTags,
        progress,
        onlyTag,
        count: 10,
        today: todayIso(),
        avoidSentences: errors.map((e) => e.corrected_fr ?? '').filter(Boolean),
      }),
    // a new quiz only when the learner starts one (not on every progress refetch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onlyTag, round]
  );
  const [i, setI] = useState(0);
  const [input, setInput] = useState('');
  const [res, setRes] = useState<null | { correct: boolean; model: string; full: string; transfer: string | null }>(null);
  const [score, setScore] = useState({ ok: 0, n: 0 });
  const item: GrammarItem | undefined = items[i];

  const restart = (tag: GrammarTag | null) => {
    setOnlyTag(tag);
    setRound((r) => r + 1);
    setI(0);
    setInput('');
    setRes(null);
    setScore({ ok: 0, n: 0 });
  };

  async function submit(answer: string) {
    if (!item || !user || res) return;
    const g = gradeGrammarAnswer(item, answer);
    let transfer: string | null = null;
    const target = errorsForTransfer(errors, item.tag, todayIso())[0];
    if (target) {
      await reviewError(target, g.correct).catch(() => {});
      transfer = `오답 노트 “${target.corrected_fr ?? target.user_answer}” 복습에 ${g.correct ? '성공' : '실패'}으로 반영했어요 (새 문장 적용).`;
      void invalidate('rp-errors');
    }
    setRes({ ...g, transfer });
    setScore((s) => ({ ok: s.ok + (g.correct ? 1 : 0), n: s.n + 1 }));
    await recordProgress(user.id, 'grammar', item.id, { correct: g.correct }, progress.find((p) => p.item_key === item.id)).catch(() => {});
    void invalidate('rp-progress');
  }

  return (
    <div className="flex flex-col gap-2">
      <Card className="flex flex-col gap-2">
        <p className="text-xs text-slate-500">
          약한 영역부터, 틀렸던 문장이 아닌 <b>새 문장</b>으로 같은 문법을 확인해요. {weakTags.length ? `우선 영역: ${weakTags.slice(0, 3).map((t) => GRAMMAR_TAG_LABELS[t]).join(' → ')}` : '아직 오답 기록이 없어서 모든 영역을 고르게 출제해요.'}
        </p>
        <div className="flex flex-wrap gap-1">
          <Btn variant={onlyTag === null ? 'primary' : 'soft'} className="text-[11px]" onClick={() => restart(null)}>
            맞춤 (약점 우선)
          </Btn>
          {(Object.keys(GRAMMAR_TAG_LABELS) as GrammarTag[])
            .filter((t) => t !== 'other')
            .map((t) => (
              <Btn key={t} variant={onlyTag === t ? 'primary' : 'soft'} className="text-[11px]" onClick={() => restart(t)}>
                {GRAMMAR_TAG_LABELS[t].split(' (')[0]}
              </Btn>
            ))}
        </div>
      </Card>
      {!item ? (
        <Card>
          <p>
            끝! {score.n}문제 중 {score.ok}개 정답.
          </p>
          <Btn className="mt-2" onClick={() => restart(onlyTag)}>
            새 문제로 다시
          </Btn>
        </Card>
      ) : (
        <Card className="flex flex-col gap-2" testId="grammar-quiz">
          <p className="text-xs text-slate-500">
            {i + 1}/{items.length} · {GRAMMAR_TAG_LABELS[item.tag].split(' (')[0]} · {item.focus}
          </p>
          <p className="text-lg" data-testid="grammar-prompt">
            {item.prompt}
          </p>
          <p className="text-xs text-slate-500">{item.ko}</p>
          {!res && (
            <>
              {item.choices.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {item.choices.map((c) => (
                    <button key={c} type="button" onClick={() => void submit(c)} className="rounded-lg border px-3 py-1.5 text-sm dark:border-slate-700">
                      {c}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && input.trim() && void submit(input)} className="flex-1 rounded-lg border px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900" placeholder="빈칸에 들어갈 말" />
                <Btn variant="primary" disabled={!input.trim()} onClick={() => void submit(input)}>
                  확인
                </Btn>
              </div>
            </>
          )}
          {res && (
            <div className={`rounded-xl p-2 text-sm ${res.correct ? 'bg-emerald-50 dark:bg-emerald-950' : 'bg-red-50 dark:bg-red-950'}`}>
              <p className="font-semibold">{res.correct ? '정답!' : `오답 — 정답: ${res.model}`}</p>
              <p>
                {res.full} <SpeakBtn tts={tts} text={res.full} />
              </p>
              <p className="text-xs">{item.explanationKo}</p>
              {res.transfer && <p className="text-[11px] text-indigo-600">{res.transfer}</p>}
              <Btn variant="primary" className="mt-1" onClick={() => (setI(i + 1), setInput(''), setRes(null))}>
                다음 문제
              </Btn>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
