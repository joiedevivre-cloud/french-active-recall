import { useState } from 'react';
import { Btn, Select } from '@/features/roleplay/components/ui';
import { SPEEDS } from '../core/playPlan';
import { formatTime } from '../core/scriptParse';
import { nudge, round1 } from '../core/timing';
import { pitchSupport } from '../core/media';
import type { Player } from '../usePlayer';
import type { LoopRow } from '../types';

export function Timeline({ player, spans, ab, activeId }: { player: Player; spans: { id: string; start: number | null; end: number | null }[]; ab: { a: number | null; b: number | null }; activeId: string | null }) {
  const d = player.duration ?? 0;
  const pct = (t: number) => `${d ? Math.min(100, Math.max(0, (t / d) * 100)) : 0}%`;
  return (
    <div className="relative h-9 select-none" data-testid="sh-timeline">
      <div className="absolute inset-x-0 top-3 h-3 rounded-full bg-slate-200 dark:bg-slate-800" />
      {spans.map((s) =>
        s.start !== null && s.end !== null && d ? (
          <div key={s.id} className={`absolute top-3 h-3 ${s.id === activeId ? 'bg-indigo-500' : 'bg-indigo-200 dark:bg-indigo-900'}`} style={{ left: pct(s.start), width: `calc(${pct(s.end)} - ${pct(s.start)})` }} />
        ) : null
      )}
      {ab.a !== null && d > 0 && (
        <div className="absolute top-1 h-7 rounded border-2 border-amber-500 bg-amber-300/30" data-testid="sh-ab-band" style={{ left: pct(ab.a), width: ab.b !== null && ab.b > ab.a ? `calc(${pct(ab.b)} - ${pct(ab.a)})` : '3px' }} />
      )}
      <div className="absolute top-0 h-9 w-0.5 bg-red-500" style={{ left: pct(player.time) }} />
      <input
        type="range"
        aria-label="재생 위치"
        min={0}
        max={d || 0}
        step={0.1}
        value={Math.min(player.time, d || 0)}
        onChange={(e) => player.seek(Number(e.target.value))}
        className="absolute inset-0 h-9 w-full cursor-pointer opacity-0"
        data-testid="sh-seek"
      />
    </div>
  );
}

export function TransportBar({ player, onPrev, onNext }: { player: Player; onPrev: () => void; onNext: () => void }) {
  const pitch = pitchSupport(player.el);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-center gap-1">
        <Btn onClick={onPrev} title="이전 문장 (←)">⏮ 이전</Btn>
        <Btn onClick={() => player.skip(-5)} title="5초 뒤로">-5s</Btn>
        <Btn onClick={() => player.skip(-3)} title="3초 뒤로">-3s</Btn>
        {player.playing || player.run ? (
          <Btn variant="primary" onClick={player.pause} title="일시정지 (Space)">⏸ 일시정지</Btn>
        ) : (
          <Btn variant="primary" onClick={() => void player.play()} title="재생 (Space)">▶ 재생</Btn>
        )}
        <Btn onClick={player.stop} title="정지 (처음으로)">■ 정지</Btn>
        <Btn onClick={() => player.skip(3)} title="3초 앞으로">+3s</Btn>
        <Btn onClick={() => player.skip(5)} title="5초 앞으로">+5s</Btn>
        <Btn onClick={onNext} title="다음 문장 (→)">다음 ⏭</Btn>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3 text-xs">
        <span className="font-mono tabular-nums" data-testid="sh-clock">
          {formatTime(player.time)} / {formatTime(player.duration)}
        </span>
        <Select label="속도" testId="sh-speed" value={player.rate} onChange={player.setRate} options={SPEEDS.map((s) => ({ value: s, label: `${s.toFixed(s * 100 % 10 ? 2 : 1)}x` }))} />
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={player.loopAll} onChange={(e) => player.setLoopAll(e.target.checked)} data-testid="sh-loop-all" />
          전체 무한 반복
        </label>
        <JumpTo player={player} />
      </div>
      {player.rate !== 1 && pitch === 'none' && <p className="text-center text-[11px] text-amber-600">이 브라우저는 속도를 바꿀 때 음높이 유지(preservesPitch)를 지원하지 않아 소리가 낮거나 높게 들릴 수 있어요.</p>}
      {player.error && <p className="text-center text-xs text-red-600" role="alert">{player.error}</p>}
    </div>
  );
}

function JumpTo({ player }: { player: Player }) {
  const [v, setV] = useState('');
  return (
    <form
      className="inline-flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(v.trim());
        if (m) player.seek((m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]));
      }}
    >
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="1:23.4" aria-label="이동할 위치" className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
      <button type="submit" className="text-indigo-600 underline">이동</button>
    </form>
  );
}

export function ABPanel({
  player,
  ab,
  setAb,
  looping,
  onLoop,
  onSave,
  loops,
  onLoadLoop,
  onDeleteLoop,
}: {
  player: Player;
  ab: { a: number | null; b: number | null };
  setAb: (v: { a: number | null; b: number | null }) => void;
  looping: boolean;
  onLoop: () => void;
  onSave: () => void;
  loops: LoopRow[];
  onLoadLoop: (l: LoopRow) => void;
  onDeleteLoop: (l: LoopRow) => void;
}) {
  const valid = ab.a !== null && ab.b !== null && ab.b > ab.a;
  const step = (which: 'start' | 'end', delta: number) => {
    if (ab.a === null || ab.b === null) {
      if (which === 'start' && ab.a !== null) setAb({ ...ab, a: Math.max(0, round1(ab.a + delta)) });
      if (which === 'end' && ab.b !== null) setAb({ ...ab, b: Math.max(0, round1(ab.b + delta)) });
      return;
    }
    const n = nudge(ab.a, ab.b, which, delta, player.duration);
    setAb({ a: n.start, b: n.end });
  };
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="sh-ab">
      <div className="flex flex-wrap items-center gap-1">
        <Btn onClick={() => setAb({ a: round1(player.time), b: ab.b !== null && ab.b > player.time ? ab.b : null })} title="현재 위치를 시작점으로 (A)">A 지정</Btn>
        <span className="font-mono" data-testid="sh-ab-a">{formatTime(ab.a)}</span>
        <Btn onClick={() => step('start', -0.1)} disabled={ab.a === null}>-0.1</Btn>
        <Btn onClick={() => step('start', 0.1)} disabled={ab.a === null}>+0.1</Btn>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Btn onClick={() => ab.a !== null && player.time > ab.a + 0.1 && setAb({ ...ab, b: round1(player.time) })} disabled={ab.a === null} title="현재 위치를 종료점으로 (B)">B 지정</Btn>
        <span className="font-mono" data-testid="sh-ab-b">{formatTime(ab.b)}</span>
        <Btn onClick={() => step('end', -0.1)} disabled={ab.b === null}>-0.1</Btn>
        <Btn onClick={() => step('end', 0.1)} disabled={ab.b === null}>+0.1</Btn>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Btn variant={looping ? 'primary' : 'soft'} onClick={onLoop} disabled={!valid} title="A-B 구간 무한 반복 (R)">
          {looping ? '⏹ A-B 반복 끄기' : '🔁 A-B 무한 반복'}
        </Btn>
        <Btn onClick={() => setAb({ a: null, b: null })} disabled={ab.a === null && ab.b === null}>초기화</Btn>
        <Btn onClick={onSave} disabled={!valid}>구간 저장</Btn>
        {valid && <span className="text-slate-500">{(ab.b! - ab.a!).toFixed(1)}초</span>}
      </div>
      {loops.length > 0 && (
        <ul className="flex flex-col gap-1">
          {loops.map((l) => (
            <li key={l.id} className="flex items-center gap-2">
              <button type="button" className="text-left text-indigo-600 underline" onClick={() => onLoadLoop(l)}>
                {l.label || '저장한 구간'} {formatTime(l.start_sec)}–{formatTime(l.end_sec)}
              </button>
              <button type="button" className="text-red-500" onClick={() => onDeleteLoop(l)} aria-label="저장한 구간 삭제">
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
