import { useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useRoleplay } from '../RoleplayContext';
import { recordProgress, useDialogueBundle, useInvalidate, useProgress, useThematicVocab } from '../data';
import { describeRoleplayError, roleplayApi } from '../client';
import { useTts, type Tts } from '../components/useTts';
import { Btn, Card, ErrorNote, SourceBadge, SpeakBtn, Spinner, Toggle, TtsControls } from '../components/ui';
import { SECTION_LABELS, SEED_CATEGORIES, flattenSeed, suggestCategory, type FlatVocab } from '../thematicSeed';
import { blankExpression, multipleChoice, shuffle } from '../core/quiz';
import { compareAnswer } from '../core/textMatch';
import { isDue, todayIso } from '../core/mastery';
import type { StudyProgressRow, VocabSection } from '../types';
import { ForvoButton } from '@/components/ForvoButton';

type Mode = 'list' | 'fr_ko' | 'ko_fr' | 'listen' | 'repeat' | 'blank' | 'describe';
const MODES: [Mode, string][] = [
  ['list', '📖 목록'],
  ['fr_ko', '프 → 한'],
  ['ko_fr', '한 → 프'],
  ['listen', '듣고 의미'],
  ['repeat', '듣고 따라 말하기'],
  ['blank', '빈칸 채우기'],
  ['describe', '증상 제시 → 문장 만들기'],
];

export default function VocabPage() {
  const { user } = useAuth();
  const { dialogueId } = useRoleplay();
  const { data: bundle } = useDialogueBundle(dialogueId);
  const { data: rows = [], isLoading } = useThematicVocab();
  const { data: progress = [] } = useProgress('vocab');
  const tts = useTts();
  const invalidate = useInvalidate();
  const seed = useMemo(flattenSeed, []);
  const all: FlatVocab[] = useMemo(
    () => [
      ...seed,
      ...rows.map((r) => ({ key: r.id, categoryKey: r.category_key, categoryLabel: r.category_label ?? r.category_key, section: r.section, fr: r.text_fr, ko: r.text_ko ?? '', ex: r.example_fr, exKo: r.example_ko, source: r.source_type })),
    ],
    [seed, rows]
  );
  const categories = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of all) if (!m.has(v.categoryKey)) m.set(v.categoryKey, v.categoryLabel);
    return [...m.entries()];
  }, [all]);
  const d = bundle?.dialogue;
  const suggested = d ? (d.category && categories.some(([k]) => k === d.category) ? d.category : suggestCategory(`${d.title} ${d.topic ?? ''} ${d.category ?? ''}`)?.key ?? null) : null;
  const [cat, setCat] = useState<string | null>(null);
  const category = cat ?? suggested ?? SEED_CATEGORIES[0].key;
  const [section, setSection] = useState<VocabSection | 'all' | 'review'>('all');
  const [mode, setMode] = useState<Mode>('list');
  const [showKo, setShowKo] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const progressMap = useMemo(() => new Map(progress.map((p) => [p.item_key, p])), [progress]);
  const today = todayIso();
  const items = all.filter(
    (v) => v.categoryKey === category && (section === 'all' ? true : section === 'review' ? isDue(progressMap.get(v.key)?.next_review_date ?? null, today) : v.section === section)
  );
  const sections = [...new Set(all.filter((v) => v.categoryKey === category).map((v) => v.section))];

  async function generateForDialogue() {
    if (!d) return;
    setBusy(true);
    setErr(null);
    const key = d.category && !SEED_CATEGORIES.some((c) => c.key === d.category) ? d.category : `custom_${d.id.slice(0, 8)}`;
    const r = await roleplayApi.vocab({ topic: d.topic || d.title, categoryKey: key, existing: all.filter((v) => v.categoryKey === key).map((v) => v.fr), dialogueId: d.id });
    setBusy(false);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    await invalidate('rp-vocab');
    setCat(key);
  }

  const mark = async (v: FlatVocab, ev: { learned?: boolean; correct?: boolean }) => {
    if (!user) return;
    await recordProgress(user.id, 'vocab', v.key, ev, progressMap.get(v.key));
    void invalidate('rp-progress');
  };

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1">
          {categories.map(([k, label]) => (
            <button key={k} type="button" onClick={() => setCat(k)} className={`rounded-full px-2 py-1 text-xs ${k === category ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>
              {label}
              {k === suggested && ' ⭐'}
            </button>
          ))}
        </div>
        {d && !suggested && (
          <div className="flex flex-col gap-1 rounded-lg bg-amber-50 p-2 text-xs dark:bg-amber-950/40">
            “{d.topic || d.title}”에 맞는 기본 카테고리가 없어요.
            <Btn variant="primary" className="self-start text-xs" disabled={busy} onClick={() => void generateForDialogue()}>
              🤖 이 주제의 필수 어휘 생성
            </Btn>
          </div>
        )}
        {d && suggested && !SEED_CATEGORIES.some((c) => c.key === suggested) && (
          <Btn variant="soft" className="self-start text-xs" disabled={busy} onClick={() => void generateForDialogue()}>
            ＋ 이 주제 어휘 더 생성
          </Btn>
        )}
        {busy && <Spinner label="생성 중" />}
        {err && <ErrorNote>{err}</ErrorNote>}
        <div className="flex flex-wrap gap-1">
          {(['all', ...sections, 'review'] as const).map((s) => (
            <button key={s} type="button" onClick={() => setSection(s)} className={`rounded-full px-2 py-0.5 text-[11px] ${s === section ? 'bg-slate-700 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>
              {s === 'all' ? '전체' : s === 'review' ? '🔁 오답 복습' : SECTION_LABELS[s]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          {MODES.map(([m, l]) => (
            <Btn key={m} variant={mode === m ? 'primary' : 'soft'} className="text-[11px]" onClick={() => setMode(m)}>
              {l}
            </Btn>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TtsControls tts={tts} compact />
          <Toggle checked={showKo} onChange={setShowKo} label="한국어" />
        </div>
        <p className="text-[11px] text-slate-400">언어 학습용 자료예요. 실제 진단·처방 정보가 아니에요. 기본 어휘는 “앱 기본 제공”, 생성 어휘는 “AI 생성”으로 교재 원문과 구분돼요.</p>
      </Card>

      {isLoading && <Spinner />}
      {mode === 'list' ? (
        <ul className="flex flex-col gap-1">
          {items.map((v) => {
            const p = progressMap.get(v.key);
            return (
              <li key={v.key} className="flex items-start gap-2 rounded-xl border border-slate-200 p-2 text-sm dark:border-slate-800">
                <SpeakBtn tts={tts} text={v.fr} />
                <span className="flex-1">
                  <span className="font-semibold">{v.fr}</span> {showKo && <span className="text-slate-500">— {v.ko}</span>}
                  <ForvoButton word={v.fr} className="ml-1 px-2 py-0.5 text-[11px]" />
                  {v.ex && (
                    <span className="block text-xs text-slate-600">
                      <button type="button" onClick={() => void tts.say(v.ex!)}>
                        🔉
                      </button>{' '}
                      {v.ex} {showKo && v.exKo && <span className="text-slate-400">({v.exKo})</span>}
                    </span>
                  )}
                  <span className="block text-[10px] text-slate-400">
                    <SourceBadge source={v.source === 'builtin' ? 'builtin' : v.source === 'user' ? 'user' : v.source === 'original' ? 'original' : 'ai'} /> {SECTION_LABELS[v.section]}
                    {p && ` · 정답 ${p.correct_count} · 오답 ${p.wrong_count}${p.next_review_date ? ` · 복습 ${p.next_review_date}` : ''}`}
                  </span>
                </span>
                <label className="flex items-center gap-1 text-[11px]">
                  <input type="checkbox" checked={!!p?.learned} onChange={(e) => void mark(v, { learned: e.target.checked })} />
                  완료
                </label>
              </li>
            );
          })}
          {!items.length && <p className="text-sm text-slate-500">항목이 없어요.</p>}
        </ul>
      ) : (
        <VocabQuiz key={`${mode}-${category}-${section}`} mode={mode} items={items} pool={all.filter((v) => v.categoryKey === category)} tts={tts} onResult={(v, ok) => void mark(v, { correct: ok })} progress={progressMap} />
      )}
    </div>
  );
}

function VocabQuiz({ mode, items, pool, tts, onResult }: { mode: Mode; items: FlatVocab[]; pool: FlatVocab[]; tts: Tts; onResult: (v: FlatVocab, ok: boolean) => void; progress: Map<string, StudyProgressRow> }) {
  const list = useMemo(() => {
    const base = mode === 'describe' ? items.filter((v) => v.section === 'symptom' || v.section === 'other') : mode === 'blank' ? items.filter((v) => v.ex && blankExpression(v.ex, v.fr)) : items;
    return shuffle(base).slice(0, 20);
  }, [mode, items]);
  const [i, setI] = useState(0);
  const [input, setInput] = useState('');
  const [res, setRes] = useState<null | { ok: boolean; note?: string; corrected?: string | null }>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const v = list[i];
  const options = useMemo(() => (v ? multipleChoice(v.ko, pool.map((p) => p.ko)) : []), [v, pool]);
  if (!list.length) return <p className="text-sm text-slate-500">이 연습에 쓸 수 있는 항목이 없어요.</p>;
  if (!v) return (
    <Card>
      <p>끝!</p>
      <Btn onClick={() => setI(0)}>다시</Btn>
    </Card>
  );
  const grade = (ok: boolean, extra?: { note?: string; corrected?: string | null }) => {
    setRes({ ok, ...extra });
    onResult(v, ok);
  };
  const next = () => (setI(i + 1), setInput(''), setRes(null), setErr(null));
  const blank = mode === 'blank' && v.ex ? blankExpression(v.ex, v.fr) : null;

  return (
    <Card className="flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        {i + 1}/{list.length}
      </p>
      {mode === 'fr_ko' && <p className="text-lg font-bold">{v.fr}</p>}
      {(mode === 'listen' || mode === 'repeat') && (
        <Btn variant="soft" onClick={() => void tts.say(mode === 'repeat' && v.ex ? v.ex : v.fr)}>
          🔊 듣기
        </Btn>
      )}
      {mode === 'ko_fr' && <p className="text-lg font-bold">{v.ko}</p>}
      {mode === 'blank' && blank && (
        <p className="text-base">
          {blank.before}_____{blank.after} <span className="block text-xs text-slate-500">{v.ko}</span>
        </p>
      )}
      {mode === 'describe' && (
        <p className="text-base">
          증상 카드: <b>{v.ko}</b> — 이 증상을 의사에게 설명하는 문장을 프랑스어로 말해 보세요 (기간·정도도 넣어 보세요).
        </p>
      )}

      {!res && (mode === 'fr_ko' || mode === 'listen') && (
        <div className="flex flex-col gap-1">
          {options.map((o) => (
            <button key={o} type="button" onClick={() => grade(o === v.ko)} className="rounded-xl border p-2 text-left text-sm dark:border-slate-700">
              {o}
            </button>
          ))}
        </div>
      )}
      {!res && mode === 'repeat' && (
        <Btn variant="primary" onClick={() => grade(true)}>
          따라 말했어요 (자가 확인 · 발음 점수 없음)
        </Btn>
      )}
      {!res && (mode === 'ko_fr' || mode === 'blank' || mode === 'describe') && (
        <>
          <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} className="rounded-xl border p-2 dark:border-slate-700 dark:bg-slate-900" placeholder="프랑스어로 입력" />
          <Btn
            variant="primary"
            disabled={!input.trim() || busy}
            onClick={async () => {
              if (mode === 'describe') {
                setBusy(true);
                setErr(null);
                const r = await roleplayApi.check({ sentence: input, target: v.fr, taskKo: `증상 “${v.ko}”를 의사에게 설명하기` });
                setBusy(false);
                if (!r.ok) return setErr(describeRoleplayError(r.error));
                const c = r.data.check;
                grade(c.is_correct_french && c.meaning_fits_task, { note: c.explanation_ko, corrected: c.corrected_fr });
              } else {
                const expected = mode === 'blank' ? blank!.answer.trim() : v.fr;
                grade(compareAnswer(input, expected) !== 'wrong');
              }
            }}
          >
            {mode === 'describe' ? '🤖 AI 확인' : '확인'}
          </Btn>
          {busy && <Spinner />}
          {err && <ErrorNote>{err}</ErrorNote>}
        </>
      )}
      {res && (
        <div className={`rounded-xl p-2 text-sm ${res.ok ? 'bg-emerald-50 dark:bg-emerald-950' : 'bg-red-50 dark:bg-red-950'}`}>
          <p className="font-semibold">{res.ok ? '정답!' : '오답 — 복습 목록(🔁 오답 복습)에 1일 뒤로 들어가요'}</p>
          <p>
            {v.fr} — {v.ko} <SpeakBtn tts={tts} text={v.fr} />
          </p>
          {v.ex && <p className="text-xs">{v.ex}</p>}
          {res.corrected && <p className="text-xs">교정: {res.corrected}</p>}
          {res.note && <p className="text-xs">{res.note}</p>}
          <div className="mt-1 flex gap-2">
            {!res.ok && <Btn onClick={() => (setRes(null), setInput(''))}>다시 풀기</Btn>}
            <Btn variant="primary" onClick={next}>
              다음
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}
