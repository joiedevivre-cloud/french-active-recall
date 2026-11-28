import { useMemo, useState } from 'react';
import { grammarTagFromPattern } from '@/lib/grammarTerms';
import { normalizeFr } from '@/lib/normalizeFr';
import { isDue, MASTERY_LABEL, masteryLevel, overallMastery, type MasteryLevel, type PracticeTargetDef, type TargetStats } from './practiceCore';

export interface PickerFilters {
  q: string;
  verb: string;
  construction: string;
  mastery: MasteryLevel | 'all';
}

export function filterTargets(catalog: PracticeTargetDef[], stats: Map<string, TargetStats>, f: PickerFilters): PracticeTargetDef[] {
  const q = normalizeFr(f.q);
  const verb = normalizeFr(f.verb);
  return catalog.filter((t) => {
    if (q && !(normalizeFr(t.expressionFr).includes(q) || normalizeFr(t.meaningKo ?? '').includes(q) || normalizeFr(t.pattern ?? '').includes(q))) return false;
    if (verb && !(normalizeFr(t.lemma ?? '').includes(verb) || normalizeFr(t.pattern ?? '').includes(verb))) return false;
    if (f.construction && grammarTagFromPattern(t.pattern ?? '') !== f.construction) return false;
    if (f.mastery !== 'all' && masteryLevel(overallMastery(stats.get(t.key)!)) !== f.mastery) return false;
    return true;
  });
}

const LEVEL_CLS: Record<MasteryLevel, string> = {
  new: 'bg-slate-100 text-slate-500 dark:bg-slate-800',
  weak: 'bg-red-50 text-red-600 dark:bg-red-950/40',
  medium: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40',
  strong: 'bg-green-50 text-green-700 dark:bg-green-950/40',
};

export function MasteryBadge({ label, value }: { label: string; value: number | null }) {
  const lv = masteryLevel(value);
  return (
    <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${LEVEL_CLS[lv]}`}>
      {label} {value === null ? MASTERY_LABEL.new : `${value}`}
    </span>
  );
}

/**
 * Checkbox list of every target (expression × construction). Search by
 * French / Korean meaning, by verb (lemma), filter by construction and by
 * mastery; select-all applies to what's currently filtered.
 */
export function TargetPicker({
  catalog,
  stats,
  selected,
  onChange,
}: {
  catalog: PracticeTargetDef[];
  stats: Map<string, TargetStats>;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [f, setF] = useState<PickerFilters>({ q: '', verb: '', construction: '', mastery: 'all' });
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const constructionOptions = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const t of catalog) {
      if (!t.pattern) continue;
      const tag = grammarTagFromPattern(t.pattern);
      const cur = m.get(tag);
      m.set(tag, { label: cur?.label ?? t.pattern, n: (cur?.n ?? 0) + 1 });
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 80);
  }, [catalog]);

  const filtered = useMemo(() => {
    const list = filterTargets(catalog, stats, f);
    return showSelectedOnly ? list.filter((t) => selected.has(t.key)) : list;
  }, [catalog, stats, f, showSelectedOnly, selected]);
  const now = new Date();

  function toggle(key: string) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        value={f.q}
        onChange={(e) => setF({ ...f, q: e.target.value })}
        placeholder="프랑스어 표현 / 한국어 뜻 검색"
        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
      />
      <div className="grid grid-cols-2 gap-2">
        <input
          value={f.verb}
          onChange={(e) => setF({ ...f, verb: e.target.value })}
          placeholder="동사 (예: confier)"
          className="min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
        />
        <select
          value={f.mastery}
          onChange={(e) => setF({ ...f, mastery: e.target.value as PickerFilters['mastery'] })}
          className="min-w-0 rounded-xl border border-slate-300 px-2 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="all">숙련도: 전체</option>
          <option value="new">새로움</option>
          <option value="weak">약함</option>
          <option value="medium">보통</option>
          <option value="strong">숙련</option>
        </select>
      </div>
      <select
        value={f.construction}
        onChange={(e) => setF({ ...f, construction: e.target.value })}
        className="w-full rounded-xl border border-slate-300 px-2 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
      >
        <option value="">문법 구조: 전체</option>
        {constructionOptions.map(([tag, o]) => (
          <option key={tag} value={tag}>
            {o.label} ({o.n})
          </option>
        ))}
      </select>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-blue-600 dark:text-blue-400">{selected.size}개 선택</span>
        <button onClick={() => onChange(new Set([...selected, ...filtered.map((t) => t.key)]))} className="rounded-full border border-slate-300 px-2 py-1 dark:border-slate-700">
          보이는 것 전체 선택
        </button>
        <button onClick={() => onChange(new Set())} className="rounded-full border border-slate-300 px-2 py-1 dark:border-slate-700">
          선택 해제
        </button>
        <label className="ml-auto flex items-center gap-1 text-slate-500">
          <input type="checkbox" checked={showSelectedOnly} onChange={(e) => setShowSelectedOnly(e.target.checked)} /> 선택만 보기
        </label>
      </div>

      <ul className="flex max-h-[55vh] flex-col divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
        {filtered.length === 0 && <li className="p-3 text-sm text-slate-400">조건에 맞는 표현이 없어요.</li>}
        {filtered.slice(0, 300).map((t) => {
          const s = stats.get(t.key)!;
          return (
            <li key={t.key}>
              <label className="flex items-start gap-2 p-3">
                <input type="checkbox" className="mt-1" checked={selected.has(t.key)} onChange={() => toggle(t.key)} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium italic">{t.pattern ?? t.expressionFr}</span>
                  {t.pattern && <span className="block truncate text-xs text-slate-500">{t.expressionFr}</span>}
                  {t.meaningKo && <span className="block truncate text-xs text-slate-400">{t.meaningKo}</span>}
                  <span className="mt-1 flex flex-wrap gap-1">
                    <MasteryBadge label="작문" value={s.writing.mastery} />
                    <MasteryBadge label="말하기" value={s.speaking.mastery} />
                    {isDue(s, now) && <span className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600 dark:bg-blue-950/40">복습 예정</span>}
                    {t.isFavorite && <span className="text-[10px]">⭐</span>}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {filtered.length > 300 && <p className="text-xs text-slate-400">처음 300개만 보여요 — 검색으로 좁혀 주세요.</p>}
    </div>
  );
}
