import type { ReactNode } from 'react';
import { GAP_CHOICES_MS, PLAY_RATES, ROUND_CHOICES } from '../core/ttsPlaylist';
import type { Tts } from './useTts';

export function SourceBadge({ source }: { source: 'original' | 'ai' | 'builtin' | 'user' }) {
  const map = {
    original: ['교재 원문', 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'],
    ai: ['AI 생성', 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300'],
    builtin: ['앱 기본 제공', 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'],
    user: ['직접 추가', 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'],
  } as const;
  const [label, cls] = map[source];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${cls}`}>{label}</span>;
}

export function Card({ children, className = '', testId }: { children: ReactNode; className?: string; testId?: string }) {
  return <div data-testid={testId} className={`rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900 ${className}`}>{children}</div>;
}

export function Btn({
  children,
  onClick,
  disabled,
  variant = 'ghost',
  className = '',
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'ghost' | 'danger' | 'soft';
  className?: string;
  title?: string;
}) {
  const v = {
    primary: 'bg-indigo-600 text-white',
    ghost: 'border border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-200',
    danger: 'border border-red-300 text-red-600 dark:border-red-900',
    soft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  }[variant];
  return (
    <button type="button" title={title} onClick={onClick} disabled={disabled} className={`rounded-full px-3 py-1.5 text-sm font-medium disabled:opacity-40 ${v} ${className}`}>
      {children}
    </button>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-slate-500" role="status">
      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
      {label}
    </span>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300" role="alert">
      {children}
    </p>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Select<T extends string | number>({ value, onChange, options, label, testId }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label?: string; testId?: string }) {
  return (
    <label className="inline-flex items-center gap-1 text-xs text-slate-500">
      {label}
      <select
        data-testid={testId}
        value={String(value)}
        onChange={(e) => {
          const raw = e.target.value;
          const hit = options.find((o) => String(o.value) === raw);
          if (hit) onChange(hit.value);
        }}
        className="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SpeakBtn({ tts, text, role, label = '🔊', onPlayed }: { tts: Tts; text: string; role?: string; label?: string; onPlayed?: () => void }) {
  return (
    <button
      type="button"
      aria-label="듣기"
      onClick={() => {
        void tts.play([{ key: `say:${text}`, text, role }], { rounds: 1 });
        onPlayed?.();
      }}
      className="shrink-0 rounded-full px-1.5 text-base leading-none"
    >
      {label}
    </button>
  );
}

/** Speed / gap / repeat / accent controls (spec 10.3). */
export function TtsControls({ tts, compact }: { tts: Tts; compact?: boolean }) {
  if (!tts.supported) return <p className="text-xs text-red-500">이 브라우저는 음성 합성(TTS)을 지원하지 않아요.</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {tts.voices && tts.voices.length === 0 && (
        <p className="w-full text-xs text-red-600">이 기기에서 프랑스어 음성을 찾지 못해 재생하지 않아요 (영어 음성으로 잘못 읽히지 않도록). 기기 설정에서 프랑스어 음성을 설치하세요.</p>
      )}
      <Select label="속도" value={tts.prefs.rate} onChange={(rate) => tts.setPrefs({ rate })} options={PLAY_RATES.map((r) => ({ value: r, label: `${r}x` }))} />
      {!compact && (
        <>
          <Select label="간격" value={tts.prefs.gapMs} onChange={(gapMs) => tts.setPrefs({ gapMs })} options={GAP_CHOICES_MS.map((g) => ({ value: g, label: `${g / 1000}초` }))} />
          <Select label="반복" value={tts.prefs.rounds} onChange={(rounds) => tts.setPrefs({ rounds })} options={ROUND_CHOICES.map((r) => ({ value: r, label: r === 0 ? '무제한' : `${r}회` }))} />
        </>
      )}
      <Select
        label="억양"
        value={tts.prefs.accent}
        onChange={(accent) => tts.setPrefs({ accent })}
        options={[
          { value: 'fr-CA', label: 'fr-CA 우선' },
          { value: 'fr-FR', label: 'fr-FR 우선' },
        ]}
      />
      {tts.playing && (
        <button type="button" onClick={tts.stop} className="rounded-full bg-red-500 px-3 py-1 text-xs font-semibold text-white">
          ⏹ 정지
        </button>
      )}
    </div>
  );
}

/** Per-role voice choice. Lists ONLY voices this device really has. */
export function VoicePicker({ tts, roles }: { tts: Tts; roles: { key: string; label: string }[] }) {
  if (!tts.voices) return <Spinner label="음성 목록 확인 중" />;
  if (!tts.voices.length)
    return <p className="text-xs text-amber-600">이 기기에는 프랑스어 음성이 설치되어 있지 않아요. 기기 설정에서 프랑스어(캐나다) 음성을 추가하면 역할별 음성을 고를 수 있어요.</p>;
  const hasCa = tts.voices.some((v) => v.region === 'fr-CA');
  return (
    <div className="flex flex-col gap-1">
      {!hasCa && <p className="text-[11px] text-amber-600">이 기기에는 캐나다 프랑스어(fr-CA) 음성이 없어 다른 프랑스어 음성을 사용해요.</p>}
      <div className="flex flex-wrap gap-2">
        {roles.map((r) => (
          <label key={r.key} className="flex items-center gap-1 text-xs text-slate-500">
            {r.label}
            <select
              value={tts.roleVoices[r.key] ?? ''}
              onChange={(e) => tts.setRoleVoice(r.key, e.target.value || null)}
              className="max-w-[11rem] rounded-lg border border-slate-300 bg-white px-1 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              {tts.voices!.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fallback for browsers without async clipboard permission
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function download(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function roleLabelOf(roles: { key: string; name: string; role_label: string }[], key: string): string {
  const r = roles.find((x) => x.key === key);
  return r ? r.name || r.role_label || key : key;
}

export const SPEAKER_COLORS = [
  'border-l-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30',
  'border-l-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30',
  'border-l-amber-500 bg-amber-50/60 dark:bg-amber-950/30',
  'border-l-rose-500 bg-rose-50/60 dark:bg-rose-950/30',
];
export function speakerColor(roles: { key: string }[], key: string): string {
  const i = Math.max(0, roles.findIndex((r) => r.key === key));
  return SPEAKER_COLORS[i % SPEAKER_COLORS.length];
}
