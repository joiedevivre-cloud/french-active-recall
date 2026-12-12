// Speaking drill (spec §7): a hard sentence learned in meaning units, from
// one word to the full sentence. Per step: play, loop selected steps
// (unlimited), record / re-record, Korean hint, hide text, mark done, go
// back. Sentences the learner keeps getting wrong are added automatically.
// No pronunciation score: there is no acoustic analysis in this app.
import { useMemo, useState } from 'react';
import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useAuth } from '@/contexts/AuthContext';
import { addDrillSentence, saveDrillSteps, useErrors, useInvalidate, useProgress, type DialogueBundle } from '../data';
import { chunkLadder, expressionCoreOf } from '../core/speakingDrill';
import { turnText } from '../types';
import { useAudioRecorder } from '@/features/practice/useAudioRecorder';
import { RecordingPlayer } from '@/features/practice/RecordingPlayer';
import { Btn, Card, Toggle } from './ui';
import type { Tts } from './useTts';

interface Candidate {
  sentence: string;
  ko: string | null;
  why: string;
  expression: string | null;
}

export function SpeakingDrill({ bundle, tts }: { bundle: DialogueBundle | null; tts: Tts }) {
  const { user } = useAuth();
  const invalidate = useInvalidate();
  const { data: errors = [] } = useErrors();
  const { data: drills = [] } = useProgress('drill');
  const candidates = useMemo(() => {
    const out: Candidate[] = [];
    const add = (c: Candidate) => {
      if (c.sentence.trim() && !out.some((o) => o.sentence === c.sentence.trim())) out.push({ ...c, sentence: c.sentence.trim() });
    };
    for (const d of drills) add({ sentence: d.item_key, ko: null, why: '내가 추가함', expression: null });
    // automatically: corrections of mistakes made more than once (incl. possible mishearings -- exactly what to say clearly)
    for (const e of errors.filter((x) => (x.occurrence_count ?? 1) >= 2 && x.corrected_fr && !x.resolved)) add({ sentence: e.corrected_fr!, ko: e.meaning_ko, why: `자주 틀림 (${e.occurrence_count}회)`, expression: e.expression_fr });
    if (bundle) {
      for (const k of bundle.expressions.filter((x) => x.difficult && x.source_sentence_fr)) add({ sentence: k.source_sentence_fr!, ko: k.expression_ko, why: '어려운 표현', expression: k.expression_fr });
      for (const t of bundle.turns.filter((x) => turnText(x).split(/\s+/).length >= 8)) {
        const k = bundle.expressions.find((x) => x.source_turn_id === t.id);
        add({ sentence: turnText(t), ko: t.translation_ko, why: `긴 대사 ${t.sequence}`, expression: k?.expression_fr ?? null });
      }
    }
    return out;
  }, [drills, errors, bundle]);
  const [pick, setPick] = useState(0);
  const [custom, setCustom] = useState('');
  const [focus, setFocus] = useState('');
  const c = candidates[pick] ?? null;
  const sentence = custom.trim() || c?.sentence || '';
  const steps = useMemo(() => (sentence ? chunkLadder(sentence, { focus: focus || null, expression: custom.trim() ? null : c?.expression ?? null }) : []), [sentence, focus, c, custom]);
  const saved = drills.find((d) => d.item_key === sentence);
  const [cur, setCur] = useState(0);
  const [done, setDone] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [hide, setHide] = useState(false);
  const [showKo, setShowKo] = useState(false);
  const rec = useAudioRecorder({ maxMs: 30_000 });
  const reset = () => (setCur(0), setDone(new Set()), setSelected(new Set()));
  const step = steps[Math.min(cur, steps.length - 1)];

  const markDone = async (i: number, v: boolean) => {
    const next = new Set(done);
    if (v) next.add(i);
    else next.delete(i);
    setDone(next);
    if (user && sentence) {
      await saveDrillSteps(user.id, sentence, next.size, steps.length).catch(() => {});
      void invalidate('rp-progress');
    }
  };

  return (
    <Card className="flex flex-col gap-2" testId="speaking-drill">
      <p className="text-xs text-slate-500">긴 문장을 의미 단위로 나눠 짧은 것부터 전체 문장까지 늘려 가며 말해요. 오답 노트에서 2번 이상 틀린 문장은 자동으로 목록에 들어와요.</p>
      <select value={pick} onChange={(e) => (setPick(Number(e.target.value)), setCustom(''), reset())} className="rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
        {candidates.map((x, i) => (
          <option key={x.sentence} value={i}>
            [{x.why}] {x.sentence.slice(0, 70)}
          </option>
        ))}
        {!candidates.length && <option value={0}>(문장을 직접 입력하세요)</option>}
      </select>
      <div className="flex flex-wrap gap-2">
        <input value={custom} onChange={(e) => (setCustom(e.target.value), reset())} placeholder="또는 문장 직접 입력" className="min-w-0 flex-1 rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" />
        <input value={focus} onChange={(e) => (setFocus(e.target.value), reset())} placeholder="집중 단어 (예: plisser)" className="w-40 rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" />
        {custom.trim() && user && (
          <Btn className="text-xs" onClick={() => void addDrillSentence(user.id, custom).then(() => invalidate('rp-progress'))}>
            목록에 저장
          </Btn>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Toggle checked={hide} onChange={setHide} label="전체 표현 숨기기" />
        <Toggle checked={showKo} onChange={setShowKo} label="한국어 힌트" />
        <span className="text-[11px] text-slate-500">
          완료 {done.size}/{steps.length}
          {saved ? ` · 저장된 진행 ${saved.review_step}/${steps.length}` : ''}
        </span>
      </div>
      {showKo && <p className="text-xs text-slate-600">힌트: {c?.ko && !custom ? c.ko : '(이 문장의 한국어 뜻이 저장되어 있지 않아요)'}{c?.expression && !custom ? ` · 핵심 표현: ${expressionCoreOf(c.expression)}` : ''}</p>}

      <ol className="flex flex-col gap-1">
        {steps.map((s, i) => (
          <li key={s.text} className={`flex items-center gap-2 rounded-lg border p-1.5 text-sm dark:border-slate-700 ${i === cur ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/40' : ''}`} data-testid="drill-step">
            <input type="checkbox" aria-label="반복 선택" checked={selected.has(i)} onChange={(e) => setSelected((x) => { const n = new Set(x); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
            <button type="button" className="text-left" onClick={() => setCur(i)}>
              <span className="text-[11px] text-slate-400">{i + 1}.</span> {hide && i !== cur ? '•••' : s.text}
              {s.kind === 'expression' && <span className="ml-1 rounded bg-slate-100 px-1 text-[10px] text-slate-500">사전형</span>}
            </button>
            <span className="ml-auto flex items-center gap-1">
              <button type="button" aria-label="듣기" onClick={() => void tts.say(s.text)}>
                🔊
              </button>
              <label className="flex items-center gap-0.5 text-[11px]">
                <input type="checkbox" checked={done.has(i)} onChange={(e) => void markDone(i, e.target.checked)} />
                암기
              </label>
            </span>
          </li>
        ))}
      </ol>

      {step && (
        <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-2 dark:bg-slate-800">
          <p className="text-xs font-semibold text-indigo-600">
            단계 {cur + 1}/{steps.length}
          </p>
          <p className="text-base">{hide ? '(숨김 — 기억해서 말해 보세요)' : <ClickableSentence text={step.text} tts={tts} selKey={`drill:${sentence}:${cur}`} />}</p>
          <div className="flex flex-wrap gap-1.5">
            <Btn className="text-xs" onClick={() => void tts.say(step.text)}>
              🔊 이 단계 듣기
            </Btn>
            {rec.recording ? (
              <Btn variant="danger" className="text-xs" onClick={rec.stop}>
                ⏹ 녹음 끝
              </Btn>
            ) : (
              <Btn variant="primary" className="text-xs" disabled={!rec.supported} onClick={() => void rec.start()}>
                {rec.take ? '🎙️ 다시 녹음하기' : '🎙️ 따라 말하기 녹음'}
              </Btn>
            )}
            <Btn className="text-xs" disabled={cur === 0} onClick={() => setCur((x) => Math.max(0, x - 1))}>
              ⏮ 이전 단계
            </Btn>
            <Btn className="text-xs" disabled={cur >= steps.length - 1} onClick={() => setCur((x) => Math.min(steps.length - 1, x + 1))}>
              다음 단계 ⏭
            </Btn>
          </div>
          {rec.take && !rec.recording && <RecordingPlayer src={rec.take.url} knownDurationMs={rec.take.durationMs} label="내 녹음 (TTS와 비교해 들어 보세요)" />}
          {rec.error && <p className="text-xs text-red-500">{rec.error}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Btn
          className="text-xs"
          disabled={!selected.size}
          onClick={() => void tts.play([...selected].sort((a, b) => a - b).map((i) => ({ key: `drill:${i}`, text: steps[i].text })), { rounds: 0 })}
        >
          🔁 선택한 단계 무한 반복 ({selected.size})
        </Btn>
        <Btn className="text-xs" disabled={!steps.length} onClick={() => void tts.play(steps.map((s, i) => ({ key: `drill:${i}`, text: s.text })), { rounds: 1 })}>
          ▶ 1단계부터 전체 순서대로
        </Btn>
        {tts.playing && (
          <Btn variant="danger" className="text-xs" onClick={tts.stop}>
            ⏹ 정지
          </Btn>
        )}
      </div>
      <p className="text-[11px] text-slate-400">발음 정확도는 평가하지 않아요 (실제 음성 분석 없음). 녹음은 기기 안에서만 재생돼요.</p>
    </Card>
  );
}
