import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { describeRoleplayError, roleplayApi } from '../client';
import { deleteExample, useInvalidate } from '../data';
import type { ExampleRow, KeyExpressionRow } from '../types';
import { Btn, ErrorNote, Select, SourceBadge, Spinner, SpeakBtn } from './ui';
import type { Tts } from './useTts';

export const EXAMPLE_TOPICS = ['병원', '학교', '직장', '금융', '주거', '쇼핑', '일상생활', '여행', '가족', '건강'] as const;
const TOPIC_FR: Record<string, string> = {
  병원: 'hôpital / clinique',
  학교: 'école',
  직장: 'travail',
  금융: 'banque / finances',
  주거: 'logement',
  쇼핑: 'magasin / achats',
  일상생활: 'vie quotidienne',
  여행: 'voyage',
  가족: 'famille',
  건강: 'santé',
};

/** Application sentences of one key expression (AI-generated, labeled) + comparison card. */
export function ExamplesBlock({ expr, examples, tts, showKo, showFr, canGenerate = true }: { expr: KeyExpressionRow; examples: ExampleRow[]; tts: Tts; showKo: boolean; showFr: boolean; canGenerate?: boolean }) {
  const invalidate = useInvalidate();
  const [level, setLevel] = useState<'A2' | 'B1' | 'B2'>('B1');
  const [topics, setTopics] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const apps = examples.filter((e) => e.kind === 'application');
  const contrast = examples.filter((e) => e.kind === 'contrast');

  async function gen(withContrast: boolean) {
    setBusy(true);
    setErr(null);
    const r = await roleplayApi.examples(expr.id, { level, topics: topics.map((t) => TOPIC_FR[t] ?? t), count: 5, withContrast });
    setBusy(false);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    void invalidate('rp-examples');
  }

  const items = (list: ExampleRow[]) => list.map((e) => ({ key: e.id, text: e.text_fr }));

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-500">응용 예문 ({apps.length})</span>
        {apps.length > 0 && (
          <>
            <Btn variant="soft" className="text-[11px]" onClick={() => void tts.play(items(apps))}>
              ▶ 전체 예문 연속
            </Btn>
            <Btn variant="soft" className="text-[11px]" disabled={!sel.size} onClick={() => void tts.play(items(apps.filter((a) => sel.has(a.id))), { rounds: 0 })}>
              🔁 선택 예문 무제한 반복 ({sel.size})
            </Btn>
          </>
        )}
      </div>
      <ul className="flex flex-col gap-1">
        {apps.map((e) => (
          <li key={e.id} className={`flex items-start gap-1 rounded-lg bg-slate-50 p-1.5 text-sm dark:bg-slate-800 ${tts.current?.key === e.id ? 'ring-2 ring-indigo-400' : ''}`}>
            <input type="checkbox" className="mt-1" checked={sel.has(e.id)} onChange={() => setSel((s) => new Set(s.has(e.id) ? [...s].filter((x) => x !== e.id) : [...s, e.id]))} aria-label="반복 선택" />
            <SpeakBtn tts={tts} text={e.text_fr} />
            <span className="flex-1">
              {showFr ? <ClickableSentence text={e.text_fr} tts={tts} selKey={`example:${e.id}`} /> : '• • •'} {e.is_quebec && <span className="rounded bg-sky-100 px-1 text-[10px] text-sky-800">Québec</span>}
              {showKo && e.text_ko && <span className="block text-xs text-slate-500">{e.text_ko}</span>}
              <span className="block text-[10px] text-slate-400">
                <SourceBadge source={e.source_type} /> {e.level} {e.topic}
                {e.structure && <span className="block font-mono text-[10px] text-indigo-500">{e.structure}</span>}
              </span>
            </span>
            <button type="button" className="text-xs text-slate-400" aria-label="예문 삭제" onClick={() => void deleteExample(e.id).then(() => invalidate('rp-examples'))}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      {contrast.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
          <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">비교 학습: {contrast[0].topic}</p>
          {contrast.map((c) => (
            <p key={c.id} className="mt-1">
              <SpeakBtn tts={tts} text={c.text_fr} /> <ClickableSentence text={c.text_fr} tts={tts} selKey={`contrast:${c.id}`} />
              <span className="block pl-6 text-xs text-slate-600">
                {c.text_ko} — {c.difference_ko}
              </span>
            </p>
          ))}
        </div>
      )}
      {canGenerate && (
        <div className="flex flex-col gap-1 rounded-lg border border-dashed border-slate-300 p-2 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <Select label="난이도" value={level} onChange={setLevel} options={(['A2', 'B1', 'B2'] as const).map((l) => ({ value: l, label: l }))} />
            <Btn variant="primary" className="text-xs" disabled={busy} onClick={() => void gen(false)}>
              {apps.length ? '＋ 예문 5개 더 생성' : '🤖 응용 예문 5개 생성'}
            </Btn>
            {!contrast.length && (
              <Btn className="text-xs" disabled={busy} onClick={() => void gen(true)}>
                비교 카드 포함 생성
              </Btn>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {EXAMPLE_TOPICS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTopics((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))}
                className={`rounded-full px-2 py-0.5 text-[11px] ${topics.includes(t) ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
              >
                {t}
              </button>
            ))}
          </div>
          {busy && <Spinner label="생성 중" />}
          {err && <ErrorNote>{err}</ErrorNote>}
        </div>
      )}
    </div>
  );
}
