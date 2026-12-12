import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { HINT_STAGE_COUNT, HINT_STAGE_LABEL, type HintStages } from './practiceCore';

/**
 * 단계별 힌트, shown right under the question. `level` = highest stage the
 * learner actually opened (that number, and only that, goes to the 학습
 * 기록). Folding the panel hides the content but never lowers the level, and
 * nothing here touches the exercise or the answer.
 */
export function HintPanel({
  stages,
  level,
  onReveal,
  onSpeak,
}: {
  stages: HintStages;
  level: number;
  onReveal: (nextLevel: number) => void;
  onSpeak: (fr: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const next = level + 1;
  const canReveal = level < HINT_STAGE_COUNT;

  function reveal() {
    setOpen(true);
    onReveal(next);
  }

  if (level === 0) {
    return (
      <button type="button" onClick={reveal} className="mt-3 self-start rounded-full border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:border-amber-800 dark:text-amber-300">
        💡 힌트 보기 ({HINT_STAGE_LABEL[1]})
      </button>
    );
  }

  return (
    <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
          💡 힌트 {level}/{HINT_STAGE_COUNT}단계 사용 <span className="font-normal text-slate-400">· 학습 기록에 저장돼요</span>
        </p>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-xs text-slate-500 underline">
          {open ? '접기 ▲' : '펼치기 ▼'}
        </button>
      </div>

      {open && (
        <div className="mt-2 flex flex-col gap-3">
          <section>
            <p className="text-[11px] font-semibold text-slate-500">{HINT_STAGE_LABEL[1]}</p>
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {stages.vocab.map((v) => (
                <li key={v.fr} className="rounded-full bg-white px-2.5 py-1 text-xs dark:bg-slate-900">
                  <span className="font-semibold italic">{v.fr}</span>
                  {v.ko && <span className="text-slate-500"> — {v.ko}</span>}
                </li>
              ))}
            </ul>
          </section>

          {level >= 2 && (
            <section>
              <p className="text-[11px] font-semibold text-slate-500">{HINT_STAGE_LABEL[2]}</p>
              {stages.structure.pattern ? (
                <p className="mt-1">
                  <span className="font-semibold italic">{stages.structure.pattern}</span>
                  {stages.structure.glossKo && <span className="text-xs text-slate-500"> ({stages.structure.glossKo})</span>}
                </p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">이 표현의 핵심 문법을 그대로 써 보세요.</p>
              )}
              {stages.structure.componentsKo && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{stages.structure.componentsKo}</p>}
              {stages.sentenceStart && (
                <p className="mt-1.5 text-sm">
                  문장 시작: <span className="font-semibold italic">{stages.sentenceStart}</span>
                </p>
              )}
            </section>
          )}

          {level >= 3 && (
            <section>
              <p className="text-[11px] font-semibold text-slate-500">{HINT_STAGE_LABEL[3]}</p>
              {stages.example ? (
                <>
                  <p className="mt-1 flex items-start gap-2 font-semibold italic">
                    <button type="button" onClick={() => onSpeak(stages.example!.fr)} aria-label="예시 문장 듣기" className="shrink-0 not-italic">
                      🔊
                    </button>
                    <span><ClickableSentence text={stages.example.fr} /></span>
                  </p>
                  {stages.example.ko && <p className="mt-0.5 pl-7 text-xs text-slate-500">{stages.example.ko}</p>}
                </>
              ) : (
                <p className="mt-1 text-xs text-slate-500">이 문제에는 저장된 예시 문장이 없어요. (예전에 만든 문제)</p>
              )}
            </section>
          )}

          {canReveal && (
            <button type="button" onClick={reveal} className="self-start rounded-full border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:border-amber-800 dark:text-amber-300">
              다음 힌트 ({HINT_STAGE_LABEL[next as 2 | 3]})
            </button>
          )}
        </div>
      )}
    </div>
  );
}
