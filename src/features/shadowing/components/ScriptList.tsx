import { useState } from 'react';
import { Btn } from '@/features/roleplay/components/ui';
import { formatTime } from '../core/scriptParse';
import { nudge, round1 } from '../core/timing';
import { TIMING_LABEL, type SegmentRow, type SubtitleMode } from '../types';

export interface RowActions {
  play: (s: SegmentRow) => void;
  seek: (s: SegmentRow) => void;
  toggleSelect: (id: string) => void;
  update: (s: SegmentRow, patch: Partial<SegmentRow>) => Promise<void>;
  remove: (s: SegmentRow) => Promise<void>;
  setChunks: (s: SegmentRow, texts: string[]) => Promise<void>;
  aiChunks: (s: SegmentRow) => Promise<void>;
  analyze: (s: SegmentRow) => void;
  record: (s: SegmentRow) => void;
  saveExpression: (s: SegmentRow) => void;
  now: () => number;
  duration: number | null;
}

const timed = (s: SegmentRow) => s.start_sec !== null && s.end_sec !== null;

function Flag({ on, label, onClick, testId }: { on: boolean; label: string; onClick: () => void; testId?: string }) {
  return (
    <button type="button" data-testid={testId} onClick={onClick} className={`rounded-full px-2 py-0.5 text-[11px] ${on ? 'bg-amber-200 text-amber-900 dark:bg-amber-800 dark:text-amber-100' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>
      {label}
    </button>
  );
}

export function ScriptList({
  sentences,
  chunksOf,
  selected,
  activeId,
  activeChunkId,
  mode,
  actions,
  busyId,
}: {
  sentences: SegmentRow[];
  chunksOf: (id: string) => SegmentRow[];
  selected: Set<string>;
  activeId: string | null;
  activeChunkId: string | null;
  mode: SubtitleMode;
  actions: RowActions;
  busyId: string | null;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <ol className="flex flex-col gap-2" data-testid="sh-script">
      {sentences.map((s, i) => {
        const active = s.id === activeId;
        const chunks = chunksOf(s.id);
        const showFr = mode === 'fr_ko' || mode === 'fr' || mode === 'chunk' || (mode === 'current' && active);
        const showKo = mode === 'fr_ko' || mode === 'ko' || (mode === 'current' && active);
        return (
          <li key={s.id} data-testid="sh-sentence" data-active={active ? '1' : undefined} className={`rounded-xl border p-2 ${active ? 'border-indigo-400 bg-indigo-50 dark:border-indigo-600 dark:bg-indigo-950/40' : 'border-slate-200 dark:border-slate-800'}`}>
            <div className="flex items-start gap-2">
              <button
                type="button"
                onClick={() => actions.toggleSelect(s.id)}
                aria-pressed={selected.has(s.id)}
                title="문장 선택 / 해제"
                data-testid="sh-select"
                className={`mt-0.5 min-w-[2rem] rounded-full px-2 py-0.5 text-xs font-semibold ${selected.has(s.id) ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
              >
                {i + 1}
              </button>
              <button type="button" onClick={() => actions.play(s)} disabled={!timed(s)} title={timed(s) ? '이 문장 재생 (학습 모드 적용)' : '시작·끝 시간을 먼저 지정해 주세요'} className="mt-0.5 text-lg disabled:opacity-30" data-testid="sh-play-sentence">
                ▶
              </button>
              <div className="min-w-0 flex-1">
                {showFr && (
                  <p className="cursor-pointer text-[15px] leading-snug" onClick={() => timed(s) && actions.seek(s)} title="이 위치로 이동">
                    {mode === 'chunk' && chunks.length ? chunks.map((c) => <span key={c.id} className={c.id === activeChunkId ? 'rounded bg-amber-200 px-0.5 dark:bg-amber-700' : ''}>{c.text_fr} </span>) : s.text_fr}
                  </p>
                )}
                {!showFr && mode !== 'current' && <p className="text-sm italic text-slate-400">(프랑스어 자막 숨김)</p>}
                {showKo && s.text_ko && <p className="text-sm text-slate-500">{s.text_ko}{s.ko_source === 'ai' && <span className="ml-1 text-[10px] text-violet-500">AI 번역</span>}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
                  <span className="font-mono">{timed(s) ? `${formatTime(s.start_sec)}–${formatTime(s.end_sec)}` : '⏱ 시간 미지정'}</span>
                  <span>· {TIMING_LABEL[s.timing_source]}</span>
                  {s.uncertain && <span className="text-amber-600" title={s.uncertain_note ?? ''}>⚠ 인식 불확실{s.uncertain_note ? `: ${s.uncertain_note}` : ''}</span>}
                  {s.text_fr_original && s.text_fr_original !== s.text_fr && <span className="text-sky-600">✎ 수정됨</span>}
                  <span>· 👂 {s.listen_count} · 🗣 {s.shadow_count}</span>
                </div>
                {chunks.length > 0 && mode !== 'none' && mode !== 'ko' && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {chunks.map((c, k) => (
                      <span key={c.id} className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-xs ${c.id === activeChunkId ? 'border-amber-500 bg-amber-100 dark:bg-amber-900' : 'border-slate-200 dark:border-slate-700'}`}>
                        <button type="button" onClick={() => actions.toggleSelect(c.id)} className={`rounded px-1 text-[10px] ${selected.has(c.id) ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`} aria-pressed={selected.has(c.id)} data-testid="sh-select-chunk">
                          {i + 1}-{k + 1}
                        </button>
                        <button type="button" onClick={() => actions.play(c)} disabled={!timed(c)} className="disabled:opacity-40" title={timed(c) ? `${formatTime(c.start_sec)}–${formatTime(c.end_sec)}` : '시간 없음'} data-testid="sh-play-chunk">
                          ▶ {c.text_fr}
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1 pl-10">
              <Flag on={s.favorite} label="★ 즐겨찾기" onClick={() => void actions.update(s, { favorite: !s.favorite })} />
              <Flag on={s.hard} label="듣기 어려움" onClick={() => void actions.update(s, { hard: !s.hard })} testId="sh-hard" />
              <Flag on={s.done} label="완료" onClick={() => void actions.update(s, { done: !s.done })} />
              <button type="button" className="text-[11px] text-indigo-600 underline" onClick={() => setEditing(editing === s.id ? null : s.id)} data-testid="sh-edit">
                {editing === s.id ? '편집 닫기' : '편집·시간·Chunk'}
              </button>
              <button type="button" className="text-[11px] text-indigo-600 underline" onClick={() => actions.analyze(s)}>
                {s.analysis ? '분석 보기' : '문장 분석'}
              </button>
              <button type="button" className="text-[11px] text-indigo-600 underline" onClick={() => actions.record(s)}>
                녹음
              </button>
              <button type="button" className="text-[11px] text-indigo-600 underline" onClick={() => actions.saveExpression(s)}>
                표현장 저장
              </button>
            </div>
            {editing === s.id && <SegmentEditor s={s} chunks={chunks} actions={actions} busy={busyId === s.id} onClose={() => setEditing(null)} />}
          </li>
        );
      })}
    </ol>
  );
}

function TimeField({ label, value, onChange, actions, testId }: { label: string; value: number | null; onChange: (v: number | null) => void; actions: RowActions; testId: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="w-8 text-slate-500">{label}</span>
      <input
        type="number"
        step={0.1}
        min={0}
        value={value ?? ''}
        data-testid={testId}
        onChange={(e) => onChange(e.target.value === '' ? null : round1(Number(e.target.value)))}
        className="w-20 rounded border border-slate-300 bg-white px-1 py-0.5 font-mono dark:border-slate-700 dark:bg-slate-900"
      />
      <Btn onClick={() => value !== null && onChange(Math.max(0, round1(value - 0.1)))}>-0.1</Btn>
      <Btn onClick={() => value !== null && onChange(round1(value + 0.1))}>+0.1</Btn>
      <Btn onClick={() => onChange(round1(actions.now()))} title="재생 중인 현재 위치">현재 위치</Btn>
    </div>
  );
}

function SegmentEditor({ s, chunks, actions, busy, onClose }: { s: SegmentRow; chunks: SegmentRow[]; actions: RowActions; busy: boolean; onClose: () => void }) {
  const [fr, setFr] = useState(s.text_fr);
  const [ko, setKo] = useState(s.text_ko ?? '');
  const [start, setStart] = useState<number | null>(s.start_sec);
  const [end, setEnd] = useState<number | null>(s.end_sec);
  const [chunkText, setChunkText] = useState(chunks.map((c) => c.text_fr).join(' / '));
  const [err, setErr] = useState<string | null>(null);
  const timesChanged = start !== s.start_sec || end !== s.end_sec;

  async function save() {
    setErr(null);
    if ((start === null) !== (end === null)) return setErr('시작과 끝을 모두 지정하거나 둘 다 비워 주세요.');
    if (start !== null && end !== null && end <= start) return setErr('끝 시간은 시작 시간보다 뒤여야 해요.');
    if (start !== null && actions.duration && start >= actions.duration) return setErr('시작 시간이 파일 길이보다 뒤예요.');
    await actions.update(s, {
      text_fr: fr.trim(),
      // the first text is kept for comparison; a script typed by hand has none yet
      text_fr_original: s.text_fr_original ?? s.text_fr,
      text_ko: ko.trim() || null,
      ko_source: ko.trim() !== (s.text_ko ?? '') ? (ko.trim() ? 'user' : null) : s.ko_source,
      start_sec: start,
      end_sec: end,
      timing_source: timesChanged ? (start === null ? 'none' : 'manual') : s.timing_source,
    });
    onClose();
  }

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-xl bg-slate-50 p-2 text-xs dark:bg-slate-800/50" data-testid="sh-editor">
      <label className="flex flex-col gap-1">
        <span className="text-slate-500">프랑스어 (원본 음성과 똑같이)</span>
        <textarea value={fr} onChange={(e) => setFr(e.target.value)} rows={2} className="rounded border border-slate-300 bg-white p-1 text-sm dark:border-slate-700 dark:bg-slate-900" data-testid="sh-edit-fr" />
      </label>
      {s.text_fr_original && s.text_fr_original !== fr && (
        <div className="text-slate-500">
          처음 인식·입력된 문장: <span className="italic">{s.text_fr_original}</span>{' '}
          <button type="button" className="text-indigo-600 underline" onClick={() => setFr(s.text_fr_original!)}>
            되돌리기
          </button>
        </div>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-slate-500">한국어</span>
        <textarea value={ko} onChange={(e) => setKo(e.target.value)} rows={2} className="rounded border border-slate-300 bg-white p-1 text-sm dark:border-slate-700 dark:bg-slate-900" />
      </label>
      <TimeField label="시작" value={start} onChange={setStart} actions={actions} testId="sh-edit-start" />
      <TimeField label="끝" value={end} onChange={setEnd} actions={actions} testId="sh-edit-end" />
      {start !== null && end !== null && end > start && (
        <div className="flex flex-wrap gap-1">
          <Btn onClick={() => actions.play({ ...s, start_sec: start, end_sec: end })}>이 시간으로 들어보기</Btn>
          <Btn
            onClick={() => {
              const n = nudge(start, end, 'start', -0.1, actions.duration);
              setStart(n.start);
            }}
          >
            앞을 0.1초 넓히기
          </Btn>
          <Btn
            onClick={() => {
              const n = nudge(start, end, 'end', 0.1, actions.duration);
              setEnd(n.end);
            }}
          >
            뒤를 0.1초 넓히기
          </Btn>
        </div>
      )}
      <p className="text-slate-400">단어 중간에서 잘리면 시작을 앞으로, 끝을 뒤로 0.1초씩 넓혀 보세요.</p>
      {err && <p className="text-red-600">{err}</p>}
      <div className="flex flex-wrap gap-1">
        <Btn variant="primary" onClick={() => void save()}>
          저장
        </Btn>
        <Btn onClick={onClose}>취소</Btn>
        <Btn variant="danger" onClick={() => window.confirm('이 문장을 지울까요? (듣기 기록도 함께 지워져요)') && void actions.remove(s)}>
          문장 삭제
        </Btn>
      </div>

      <div className="mt-1 flex flex-col gap-1 border-t border-slate-200 pt-2 dark:border-slate-700">
        <span className="text-slate-500">Chunk (의미 단위) — &quot; / &quot;로 나누기. 원문 단어를 그대로 써야 해요.</span>
        <textarea value={chunkText} onChange={(e) => setChunkText(e.target.value)} rows={2} placeholder="On est donc pas mal mieux / de se fier sur le verre de lait / …" className="rounded border border-slate-300 bg-white p-1 dark:border-slate-700 dark:bg-slate-900" data-testid="sh-chunk-text" />
        <div className="flex flex-wrap gap-1">
          <Btn
            onClick={() =>
              void actions.setChunks(
                s,
                chunkText
                  .split('/')
                  .map((t) => t.trim())
                  .filter(Boolean)
              )
            }
            disabled={busy}
          >
            Chunk 저장
          </Btn>
          <Btn onClick={() => void actions.aiChunks(s)} disabled={busy}>
            {busy ? 'AI 처리 중…' : 'AI로 Chunk 나누기'}
          </Btn>
        </div>
        <span className="text-slate-400">Chunk 시간은 음성 인식 단어 시간에서만 자동으로 가져와요. 없으면 아래에서 직접 지정해 주세요.</span>
        {chunks.map((c, k) => (
          <ChunkTimes key={c.id} c={c} label={`${k + 1}. ${c.text_fr}`} actions={actions} />
        ))}
      </div>
    </div>
  );
}

function ChunkTimes({ c, label, actions }: { c: SegmentRow; label: string; actions: RowActions }) {
  const [start, setStart] = useState<number | null>(c.start_sec);
  const [end, setEnd] = useState<number | null>(c.end_sec);
  const changed = start !== c.start_sec || end !== c.end_sec;
  const valid = (start === null && end === null) || (start !== null && end !== null && end > start);
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-slate-200 p-1 dark:border-slate-700" data-testid="sh-chunk-times">
      <span className="truncate">{label}</span>
      <TimeField label="시작" value={start} onChange={setStart} actions={actions} testId="sh-chunk-start" />
      <TimeField label="끝" value={end} onChange={setEnd} actions={actions} testId="sh-chunk-end" />
      <div className="flex gap-1">
        {start !== null && end !== null && end > start && <Btn onClick={() => actions.play({ ...c, start_sec: start, end_sec: end })}>들어보기</Btn>}
        <Btn onClick={() => void actions.update(c, { start_sec: start, end_sec: end, timing_source: start === null ? 'none' : 'manual' })} disabled={!changed || !valid}>
          시간 저장
        </Btn>
      </div>
    </div>
  );
}
