import { useEffect, useRef, useState } from 'react';
import { isSpeechInputSupported, startContinuousSpeech, describeSpeechError, type ContinuousSpeechHandle } from '@/lib/speechInput';
import { SpeechAnswerInput, type SpeechCapture } from '@/features/practice/SpeechAnswerInput';
import { isFillerOnly, shouldAutoSubmit } from '../core/textMatch';
import { Btn, Select } from './ui';

export type InputMode = 'record' | 'live' | 'text';
export interface AnswerPrefs {
  mode: InputMode;
  /** live mode: 0 = manual "답변 완료" only */
  silenceMs: number;
}
const KEY = 'roleplay:answer-prefs';
export function loadAnswerPrefs(): AnswerPrefs {
  try {
    return { mode: 'record', silenceMs: 0, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<AnswerPrefs>) };
  } catch {
    return { mode: 'record', silenceMs: 0 };
  }
}
export function saveAnswerPrefs(p: AnswerPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

export function AnswerPrefsBar({ prefs, onChange }: { prefs: AnswerPrefs; onChange: (p: AnswerPrefs) => void }) {
  const set = (p: Partial<AnswerPrefs>) => {
    const next = { ...prefs, ...p };
    saveAnswerPrefs(next);
    onChange(next);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Select
        label="답변 방식"
        value={prefs.mode}
        onChange={(mode) => set({ mode })}
        options={[
          { value: 'record', label: '녹음 → AI 전사 (수동 종료)' },
          ...(isSpeechInputSupported() ? [{ value: 'live' as InputMode, label: '실시간 음성 인식' }] : []),
          { value: 'text', label: '직접 입력' },
        ]}
      />
      {prefs.mode === 'live' && (
        <Select
          label="자동 종료"
          value={prefs.silenceMs}
          onChange={(silenceMs) => set({ silenceMs })}
          options={[
            { value: 0, label: '수동 답변 완료 모드 (버튼을 누를 때만 제출 · 기본)' },
            { value: 2000, label: '2초 침묵' },
            { value: 3000, label: '3초 침묵' },
            { value: 5000, label: '5초 침묵' },
            { value: 8000, label: '8초 침묵' },
          ]}
        />
      )}
    </div>
  );
}

/**
 * One learner answer. Never submits by itself on a short pause: record mode
 * ends only on the learner's button, live mode either waits for the button
 * or (if enabled) for the chosen silence -- doubled when the sentence is
 * visibly unfinished -- and never fires on hesitation sounds.
 */
export function AnswerInput({
  prefs,
  onSubmit,
  disabled,
  contextExpr,
  submitLabel = '답변 완료',
}: {
  prefs: AnswerPrefs;
  onSubmit: (text: string, transcriptRaw: string | null) => void;
  disabled?: boolean;
  contextExpr?: string | null;
  submitLabel?: string;
}) {
  const [text, setText] = useState('');
  const [capture, setCapture] = useState<SpeechCapture | null>(null);
  const [resetKey, setResetKey] = useState(0);

  function submit(value: string, raw: string | null) {
    if (!value.trim()) return;
    onSubmit(value.trim(), raw);
    setText('');
    setCapture(null);
    setResetKey((k) => k + 1);
  }

  if (prefs.mode === 'live') return <LiveAnswer key={resetKey} silenceMs={prefs.silenceMs} disabled={disabled} onSubmit={submit} submitLabel={submitLabel} />;

  return (
    <div className="flex flex-col gap-2">
      {prefs.mode === 'record' ? (
        <SpeechAnswerInput key={resetKey} value={text} onChange={setText} onStart={() => {}} onCapture={setCapture} context={{ expressionFr: contextExpr ?? null }} />
      ) : (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          placeholder="프랑스어로 답변을 입력하세요"
          className="rounded-xl border border-slate-300 p-3 text-base dark:border-slate-700 dark:bg-slate-900"
        />
      )}
      <Btn variant="primary" className="py-2.5" disabled={disabled || !text.trim()} onClick={() => submit(text, capture?.transcriptRaw || null)}>
        ✅ {submitLabel}
      </Btn>
    </div>
  );
}

function LiveAnswer({ silenceMs, disabled, onSubmit, submitLabel }: { silenceMs: number; disabled?: boolean; onSubmit: (t: string, raw: string | null) => void; submitLabel: string }) {
  const [listening, setListening] = useState(false);
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const handleRef = useRef<ContinuousSpeechHandle | null>(null);
  const lastRef = useRef(0);
  const textRef = useRef('');
  const submittedRef = useRef(false);

  useEffect(() => () => handleRef.current?.stop(), []);

  useEffect(() => {
    if (!listening || !silenceMs) return;
    const t = window.setInterval(() => {
      if (shouldAutoSubmit({ text: textRef.current, lastSpeechAt: lastRef.current, now: Date.now(), silenceMs })) finish();
    }, 250);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, silenceMs]);

  function start() {
    setNote(null);
    submittedRef.current = false;
    lastRef.current = Date.now();
    handleRef.current = startContinuousSpeech({
      onInterim: (t) => {
        if (t !== textRef.current) lastRef.current = Date.now();
        textRef.current = t;
        setText(t);
      },
      onFinal: (t) => {
        setListening(false);
        if (t) {
          textRef.current = t;
          setText(t);
        }
      },
      onError: (code) => {
        setListening(false);
        if (!/no-speech|aborted/.test(code)) setNote(describeSpeechError(code));
      },
    });
    setListening(!!handleRef.current);
  }

  function finish() {
    handleRef.current?.stop();
    handleRef.current = null;
    setListening(false);
    const t = textRef.current.trim();
    if (!t || isFillerOnly(t)) {
      setNote('추임새만 들렸어요 — 답변으로 처리하지 않았어요. 다시 말해 보세요.');
      return;
    }
    if (submittedRef.current) return;
    submittedRef.current = true;
    onSubmit(t, t);
    textRef.current = '';
    setText('');
  }

  return (
    <div className="flex flex-col gap-2">
      {listening ? (
        <Btn variant="primary" className="bg-red-500 py-3" onClick={finish}>
          ⏹ {submitLabel} {silenceMs ? `(또는 ${silenceMs / 1000}초 침묵)` : ''}
        </Btn>
      ) : (
        <Btn variant="primary" className="py-3" onClick={start} disabled={disabled}>
          🎙️ 말하기 시작
        </Btn>
      )}
      <textarea
        value={text}
        onChange={(e) => {
          textRef.current = e.target.value;
          setText(e.target.value);
        }}
        rows={2}
        placeholder="인식된 문장이 여기에 나와요 (직접 고칠 수 있어요)"
        className="rounded-xl border border-slate-300 p-3 text-base dark:border-slate-700 dark:bg-slate-900"
      />
      {!listening && text.trim() && (
        <Btn variant="primary" onClick={finish} disabled={disabled}>
          ✅ 이 문장으로 제출
        </Btn>
      )}
      {note && <p className="text-xs text-amber-600">{note}</p>}
      <p className="text-[11px] text-slate-400">음성 인식 결과는 텍스트일 뿐 발음 점수가 아니에요.</p>
    </div>
  );
}
