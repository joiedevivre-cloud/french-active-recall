import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { addExpression } from '@/features/capture/addExpression';
import { Btn, ErrorNote, Select, Spinner } from '@/features/roleplay/components/ui';
import { useAudioRecorder } from '@/features/practice/useAudioRecorder';
import { GAP_CHOICES, REPEAT_CHOICES, STUDY_MODES, gapLabel, repeatLabel, type Gap, type StudyMode } from '../core/playPlan';
import { compareDictation, type DictationResult } from '../core/dictation';
import { peaks } from '../core/audioPrep';
import { formatTime } from '../core/scriptParse';
import { deleteRecording, recordingsOf, saveRecording, type StoredRecording } from '../mediaStore';
import { SUBTITLE_MODES, type MaterialRow, type SegmentRow, type SubtitleMode } from '../types';
import { formatStudy } from '../ShadowingHomePage';

// ---- study settings ---------------------------------------------------------

const gapKey = (g: Gap) => (g.kind === 'fixed' ? `f:${g.sec}` : `r:${g.ratio}`);
const GAP_OPTIONS: { value: string; label: string }[] = [...GAP_CHOICES.map((s) => ({ value: `f:${s}`, label: `${s}초` })), { value: 'r:1', label: '문장 길이만큼' }, { value: 'r:1.5', label: '문장 길이 × 1.5' }, { value: 'custom', label: '사용자 지정…' }];
const SPEAK_OPTIONS: { value: string; label: string }[] = [
  { value: 'r:1', label: '문장 길이만큼' },
  { value: 'r:1.5', label: '문장 길이 × 1.5' },
  { value: 'r:2', label: '문장 길이 × 2' },
  { value: 'f:2', label: '2초' },
  { value: 'f:3', label: '3초' },
  { value: 'f:5', label: '5초' },
];
const parseGap = (v: string): Gap => (v.startsWith('r:') ? { kind: 'ratio', ratio: Number(v.slice(2)) } : { kind: 'fixed', sec: Number(v.slice(2)) });

export function StudySettings(o: {
  mode: StudyMode;
  setMode: (m: StudyMode) => void;
  repeat: number;
  setRepeat: (n: number) => void;
  gap: Gap;
  setGap: (g: Gap) => void;
  speak: Gap;
  setSpeak: (g: Gap) => void;
  subtitles: SubtitleMode;
  setSubtitles: (m: SubtitleMode) => void;
  loopList: boolean;
  setLoopList: (v: boolean) => void;
  selectedCount: number;
  onPlaySelected: () => void;
  onPlayAllSentences: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  expandAvailable: boolean;
}) {
  const known = GAP_OPTIONS.some((g) => g.value === gapKey(o.gap));
  const [custom, setCustom] = useState(!known);
  const hint = STUDY_MODES.find((m) => m.value === o.mode)?.hint;
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="sh-settings">
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="학습 모드">
        {STUDY_MODES.map((m) => (
          <Btn key={m.value} variant={o.mode === m.value ? 'primary' : 'soft'} onClick={() => o.setMode(m.value)} disabled={m.value === 'expand' && !o.expandAvailable} title={m.hint}>
            {m.label}
          </Btn>
        ))}
      </div>
      {hint && <p className="text-slate-500">{hint}</p>}
      {o.mode === 'expand' && !o.expandAvailable && <p className="text-amber-600">문장 확장 듣기는 음성 인식 단어 시간이나 시간이 지정된 Chunk가 있는 문장에서만 쓸 수 있어요.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Select label="반복" testId="sh-repeat" value={Number.isFinite(o.repeat) ? o.repeat : -1} onChange={(v) => o.setRepeat(v === -1 ? Infinity : v)} options={REPEAT_CHOICES.map((n) => ({ value: Number.isFinite(n) ? n : -1, label: repeatLabel(n) }))} />
        <label className="inline-flex items-center gap-1 text-slate-500">
          반복 사이
          <select
            value={custom ? 'custom' : gapKey(o.gap)}
            onChange={(e) => {
              if (e.target.value === 'custom') return setCustom(true);
              setCustom(false);
              o.setGap(parseGap(e.target.value));
            }}
            className="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            data-testid="sh-gap"
          >
            {GAP_OPTIONS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
          {custom && (
            <input
              type="number"
              min={0}
              max={60}
              step={0.5}
              value={o.gap.kind === 'fixed' ? o.gap.sec : 1}
              onChange={(e) => o.setGap({ kind: 'fixed', sec: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
              className="w-14 rounded border border-slate-300 bg-white px-1 py-0.5 dark:border-slate-700 dark:bg-slate-900"
              aria-label="반복 사이 대기 (초)"
            />
          )}
          {custom && '초'}
        </label>
        {o.mode === 'repeat' && (
          <label className="inline-flex items-center gap-1 text-slate-500">
            따라 말하기 시간
            <select value={gapKey(o.speak)} onChange={(e) => o.setSpeak(parseGap(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900">
              {SPEAK_OPTIONS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <Select label="자막" value={o.subtitles} onChange={o.setSubtitles} options={SUBTITLE_MODES} />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Btn variant="primary" onClick={o.onPlaySelected} disabled={!o.selectedCount}>
          ▶ 선택한 {o.selectedCount}개 재생
        </Btn>
        <Btn onClick={o.onPlayAllSentences}>▶ 전체 문장 순서대로</Btn>
        <Btn onClick={o.onSelectAll}>전체 선택</Btn>
        <Btn onClick={o.onClearSelection} disabled={!o.selectedCount}>
          선택 초기화
        </Btn>
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={o.loopList} onChange={(e) => o.setLoopList(e.target.checked)} />
          끝나면 처음부터 무한 반복
        </label>
      </div>
      <p className="text-slate-400">
        설정: {repeatLabel(o.repeat)} · 반복 사이 {gapLabel(o.gap)}
        {o.mode === 'repeat' ? ` · 따라 말하기 ${gapLabel(o.speak)}` : ''}
      </p>
    </div>
  );
}

// ---- dictation --------------------------------------------------------------

export function DictationPanel({ target, onReplay }: { target: SegmentRow | null; onReplay: () => void }) {
  const [typed, setTyped] = useState('');
  const [result, setResult] = useState<DictationResult | null>(null);
  useEffect(() => {
    setTyped('');
    setResult(null);
  }, [target?.id]);
  if (!target) return <p className="text-xs text-slate-500">문장의 ▶를 누르면 프랑스어 자막 없이 재생돼요. 들은 문장을 입력하고 확인을 누르세요.</p>;
  const color: Record<string, string> = { ok: 'text-emerald-700 dark:text-emerald-400', accent: 'text-amber-600 underline decoration-dotted', wrong: 'text-red-600 line-through', missing: 'text-red-600 underline', extra: 'text-slate-400 line-through' };
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="sh-dictation">
      <textarea value={typed} onChange={(e) => setTyped(e.target.value)} rows={3} placeholder="들리는 대로 프랑스어로 입력하세요" className="rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900" data-testid="sh-dictation-input" />
      <div className="flex gap-1">
        <Btn onClick={onReplay}>다시 듣기</Btn>
        <Btn variant="primary" onClick={() => setResult(compareDictation(typed, target.text_fr))} disabled={!typed.trim()}>
          확인
        </Btn>
      </div>
      {result && (
        <div className="flex flex-col gap-1 rounded-xl bg-slate-50 p-2 dark:bg-slate-800/50" data-testid="sh-dictation-result">
          <div className="text-xs text-slate-500">
            맞은 단어 {result.correct}/{result.total}
            {result.accentOnly ? ` · 악센트만 다름 ${result.accentOnly}` : ''} (철자 비교이며 발음 평가가 아니에요)
          </div>
          <p className="leading-relaxed">
            {result.tokens.map((t, i) => (
              <span key={i} className={`${color[t.mark]} mr-1`} title={t.mark === 'wrong' || t.mark === 'accent' ? `입력: ${t.typed}` : t.mark === 'extra' ? '원문에 없는 단어' : t.mark === 'missing' ? '빠진 단어' : ''}>
                {t.mark === 'extra' ? t.typed : t.original}
              </span>
            ))}
          </p>
          <p className="text-xs text-slate-500">원문: {target.text_fr}</p>
          {target.text_ko && <p className="text-xs text-slate-500">{target.text_ko}</p>}
        </div>
      )}
    </div>
  );
}

// ---- waveform ---------------------------------------------------------------

export function Waveform({ data, color, label }: { data: number[] | null; color: string; label: string }) {
  if (!data) return null;
  const max = Math.max(0.01, ...data);
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10px] text-slate-500">{label}</span>
      <svg viewBox={`0 0 ${data.length} 40`} preserveAspectRatio="none" className="h-10 w-full rounded bg-slate-50 dark:bg-slate-800" role="img" aria-label={`${label} 파형`}>
        {data.map((v, i) => {
          const h = Math.max(1, (v / max) * 38);
          return <rect key={i} x={i} y={20 - h / 2} width={0.8} height={h} fill={color} />;
        })}
      </svg>
    </div>
  );
}

async function blobPeaks(blob: Blob, buckets = 160): Promise<number[] | null> {
  try {
    const Ctx = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Ctx) return null;
    const audio = await new Ctx(1, 1, 16000).decodeAudioData(await blob.arrayBuffer());
    return peaks(audio.getChannelData(0), buckets);
  } catch {
    return null;
  }
}

// ---- recording + comparison ---------------------------------------------------

export function RecorderPanel({
  materialId,
  target,
  originalPeaks,
  onLoadOriginalPeaks,
  onPlayOriginal,
  onSaved,
}: {
  materialId: string;
  target: { id: string | null; label: string; start: number; end: number } | null;
  originalPeaks: number[] | null;
  onLoadOriginalPeaks: (() => void) | null;
  onPlayOriginal: (then?: () => void) => void;
  onSaved: (segmentId: string | null) => void;
}) {
  const rec = useAudioRecorder({ maxMs: 90_000 });
  const [saved, setSaved] = useState<StoredRecording[]>([]);
  const [myPeaks, setMyPeaks] = useState<number[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const audio = useMemo(() => (typeof Audio !== 'undefined' ? new Audio() : null), []);

  const reload = () => void recordingsOf(materialId).then(setSaved);
  useEffect(reload, [materialId]);
  useEffect(() => {
    setMyPeaks(null);
    if (rec.take) void blobPeaks(rec.take.blob).then(setMyPeaks);
  }, [rec.take]);
  useEffect(() => () => audio?.pause(), [audio]);

  function playUrl(url: string) {
    if (!audio) return;
    audio.pause();
    audio.src = url;
    void audio.play().catch(() => setMsg('녹음을 재생하지 못했어요.'));
  }

  async function save() {
    if (!rec.take || !target) return;
    await saveRecording({ id: crypto.randomUUID(), materialId, segmentId: target.id, start: target.start, end: target.end, blob: rec.take.blob, mime: rec.take.blob.type, durationMs: rec.take.durationMs, createdAt: new Date().toISOString() });
    onSaved(target.id);
    setMsg('이 기기에 저장했어요.');
    reload();
  }

  if (!rec.supported) return <p className="text-xs text-slate-500">이 브라우저에서는 마이크 녹음을 쓸 수 없어요.</p>;
  const mine = saved.filter((r) => (target ? r.segmentId === target.id : true));
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="sh-recorder">
      {!target ? (
        <p className="text-slate-500">문장의 &quot;녹음&quot;을 누르거나 A-B 구간을 정하면 그 부분과 비교할 수 있어요.</p>
      ) : (
        <p>
          대상: <b>{target.label}</b> <span className="font-mono text-slate-500">({formatTime(target.start)}–{formatTime(target.end)})</span>
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {rec.recording ? (
          <Btn variant="danger" onClick={rec.stop}>
            ■ 녹음 정지 ({Math.round(rec.elapsedMs / 1000)}초)
          </Btn>
        ) : (
          <Btn variant="primary" onClick={() => void rec.start()} disabled={!target} title="누르는 순간 마이크 권한을 요청해요">
            ● 녹음 시작
          </Btn>
        )}
        <Btn onClick={() => onPlayOriginal()} disabled={!target}>
          원본 듣기
        </Btn>
        <Btn onClick={() => rec.take && playUrl(rec.take.url)} disabled={!rec.take}>
          내 음성 듣기
        </Btn>
        <Btn onClick={() => rec.take && onPlayOriginal(() => playUrl(rec.take!.url))} disabled={!rec.take || !target}>
          원본 → 내 음성
        </Btn>
        <Btn onClick={() => void rec.start()} disabled={!rec.take || rec.recording}>
          다시 녹음
        </Btn>
        <Btn onClick={rec.discard} disabled={!rec.take}>
          녹음 삭제
        </Btn>
        <Btn onClick={() => void save()} disabled={!rec.take || !target}>
          녹음 저장
        </Btn>
      </div>
      {rec.error && <ErrorNote>{rec.error}</ErrorNote>}
      {msg && <p className="text-slate-500">{msg}</p>}
      {(rec.take || originalPeaks) && (
        <div className="flex flex-col gap-1">
          {originalPeaks ? <Waveform data={originalPeaks} color="#6366f1" label="원본" /> : onLoadOriginalPeaks && <Btn onClick={onLoadOriginalPeaks}>원본 파형 보기</Btn>}
          <Waveform data={myPeaks} color="#f59e0b" label="내 녹음" />
          <p className="text-slate-400">파형은 소리의 크기와 길이를 눈으로 비교하는 용도예요. 발음 정확도 점수는 검증된 평가 기술이 없어 만들지 않아요.</p>
        </div>
      )}
      {mine.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-slate-500">저장한 녹음 (이 기기에만 보관)</span>
          <ul className="flex flex-col gap-1">
            {mine.slice(0, 10).map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <button type="button" className="text-indigo-600 underline" onClick={() => playUrl(URL.createObjectURL(r.blob))}>
                  ▶ {new Date(r.createdAt).toLocaleString('ko-KR')} · {(r.durationMs / 1000).toFixed(1)}초
                </button>
                <button type="button" className="text-red-500" onClick={() => void deleteRecording(r.id).then(reload)} aria-label="녹음 삭제">
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---- save to 표현장 ---------------------------------------------------------------

export function ExpressionSaver({ initial, context, onClose }: { initial: string; context: string; onClose: () => void }) {
  const { user } = useAuth();
  const [text, setText] = useState(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setText(initial);
    setState('idle');
    setNote(null);
  }, [initial]);
  async function save() {
    if (!user || !text.trim()) return;
    setState('saving');
    try {
      const r = await addExpression({ userId: user.id, expressionFr: text.trim(), sourceType: 'video', originalContext: context.slice(0, 500) });
      setState('saved');
      setNote(r.possibleDuplicate ? `표현장에 비슷한 표현이 이미 있어요: ${r.possibleDuplicate.expression_fr}` : r.stored === 'offline' ? '오프라인이라 기기에 저장했어요. 연결되면 동기화돼요.' : '표현장에 저장했어요.');
    } catch (err) {
      setState('error');
      setNote(err instanceof Error ? err.message : String(err));
    }
  }
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-indigo-200 p-2 text-xs dark:border-indigo-900" data-testid="sh-expr-saver">
      <span className="text-slate-500">표현장에 저장할 표현 (필요한 부분만 남기세요)</span>
      <input value={text} onChange={(e) => setText(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" />
      <div className="flex gap-1">
        <Btn variant="primary" onClick={() => void save()} disabled={state === 'saving' || state === 'saved' || !text.trim()}>
          {state === 'saved' ? '저장됨' : '저장'}
        </Btn>
        <Btn onClick={onClose}>닫기</Btn>
      </div>
      {note && <p className={state === 'error' ? 'text-red-600' : 'text-slate-500'}>{note}</p>}
    </div>
  );
}

// ---- analysis ---------------------------------------------------------------

const KIND_LABEL = { quebec: '퀘벡 구어', colloquial: '구어체', grammar: '문법', vocab: '어휘', normative: '규범상 권장 아님' } as const;

export function AnalysisPanel({ s, loading, error, onAnalyze, onSave }: { s: SegmentRow | null; loading: boolean; error: string | null; onAnalyze: () => void; onSave: (text: string) => void }) {
  if (!s) return <p className="text-xs text-slate-500">문장의 &quot;문장 분석&quot;을 누르세요. 분석은 누를 때만 AI를 호출하고, 결과는 저장해서 다시 호출하지 않아요.</p>;
  const a = s.analysis;
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="sh-analysis">
      <div>
        <span className="text-xs text-slate-500">원본 (들린 그대로)</span>
        <p className="font-medium">{s.text_fr}</p>
      </div>
      {!a && (
        <div className="flex flex-col gap-1">
          <Btn variant="primary" onClick={onAnalyze} disabled={loading}>
            {loading ? '분석 중…' : 'AI 문장 분석'}
          </Btn>
          {loading && <Spinner label="분석 중…" />}
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {a && (
        <>
          {a.standard_fr && (
            <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/50">
              <span className="text-xs text-slate-500">표준 프랑스어로 쓰면 (원본을 바꾸지 않아요)</span>
              <p>{a.standard_fr}</p>
              {a.standard_note_ko && <p className="text-xs text-slate-500">{a.standard_note_ko}</p>}
            </div>
          )}
          <p className="text-sm">
            <span className="text-xs text-slate-500">의미 </span>
            {a.meaning_ko}
          </p>
          {a.structure_ko && (
            <p className="text-sm">
              <span className="text-xs text-slate-500">핵심 구조 </span>
              {a.structure_ko}
            </p>
          )}
          <ul className="flex flex-col gap-1">
            {a.items.map((it, i) => (
              <li key={i} className="rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-700">
                <span className="mr-1 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] text-violet-800 dark:bg-violet-950 dark:text-violet-300">{KIND_LABEL[it.kind]}</span>
                <b>{it.fr}</b>
                {it.standard_fr && <span className="text-slate-500"> → 표준: {it.standard_fr}</span>}
                <p className="mt-0.5">{it.explanation_ko}</p>
                <button type="button" className="text-indigo-600 underline" onClick={() => onSave(it.fr)}>
                  표현장에 저장
                </button>
              </li>
            ))}
          </ul>
          {(a.sound_notes.length > 0 || a.hard_to_hear_ko) && (
            <div className="rounded-lg bg-amber-50 p-2 text-xs dark:bg-amber-950/40">
              <b>일반적인 발음 특징</b> <span className="text-slate-500">(AI가 이 음성을 직접 들은 결과가 아니에요. 원본에서 직접 확인하세요.)</span>
              <ul className="mt-1 list-disc pl-4">
                {a.sound_notes.map((n, i) => (
                  <li key={i}>
                    <b>{n.fr}</b>: {n.note_ko}
                  </li>
                ))}
              </ul>
              {a.hard_to_hear_ko && <p className="mt-1">{a.hard_to_hear_ko}</p>}
            </div>
          )}
          <p className="text-[11px] text-slate-400">
            AI({s.analysis_model ?? 'AI'}) 분석 · {s.analyzed_at ? new Date(s.analyzed_at).toLocaleString('ko-KR') : ''} · 원어민 검증을 거친 설명이 아니에요.
          </p>
        </>
      )}
    </div>
  );
}

// ---- learning record ------------------------------------------------------------

export function StatsPanel({ material, sentences, studySec, onPlay, onToggleCompleted }: { material: MaterialRow; sentences: SegmentRow[]; studySec: number; onPlay: (s: SegmentRow) => void; onToggleCompleted: () => void }) {
  const listens = sentences.reduce((a, s) => a + s.listen_count, 0);
  const shadows = sentences.reduce((a, s) => a + s.shadow_count, 0);
  const done = sentences.filter((s) => s.done).length;
  const hard = sentences.filter((s) => s.hard);
  const fav = sentences.filter((s) => s.favorite);
  const top = [...sentences].sort((a, b) => b.listen_count - a.listen_count).slice(0, 3).filter((s) => s.listen_count > 0);
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="sh-stats">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
        <div>
          <dt className="text-slate-500">누적 학습 시간</dt>
          <dd data-testid="sh-study-time">{formatStudy(studySec)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">완료한 문장</dt>
          <dd>
            {done}/{sentences.length}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">듣기 / 따라 말하기</dt>
          <dd data-testid="sh-counts">
            {listens}회 / {shadows}회
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">마지막 위치</dt>
          <dd>{formatTime(material.last_position_sec)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">즐겨찾기</dt>
          <dd>{fav.length}문장</dd>
        </div>
        <div>
          <dt className="text-slate-500">듣기 어려운 문장</dt>
          <dd>{hard.length}문장</dd>
        </div>
      </dl>
      {hard.length > 0 && (
        <div>
          <span className="text-slate-500">듣기 어려운 문장</span>
          <ul className="list-disc pl-4">
            {hard.map((s) => (
              <li key={s.id}>
                <button type="button" className="text-left text-indigo-600 underline" onClick={() => onPlay(s)}>
                  {s.text_fr}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {top.length > 0 && (
        <div>
          <span className="text-slate-500">가장 많이 들은 문장</span>
          <ul className="list-disc pl-4">
            {top.map((s) => (
              <li key={s.id}>
                {s.text_fr} ({s.listen_count}회)
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="inline-flex items-center gap-1">
        <input type="checkbox" checked={material.completed} onChange={onToggleCompleted} />이 자료 학습 완료
      </label>
    </div>
  );
}
