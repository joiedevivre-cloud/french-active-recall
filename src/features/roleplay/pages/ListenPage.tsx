import { useEffect, useMemo, useState } from 'react';
import { useRoleplay } from '../RoleplayContext';
import { NeedDialogue } from '../RoleplayLayout';
import { updateTurn, useDialogueBundle, useInvalidate } from '../data';
import { useTts, type Tts } from '../components/useTts';
import { Btn, Card, ErrorNote, Select, Spinner, Toggle, TtsControls, VoicePicker, roleLabelOf, speakerColor } from '../components/ui';
import { buildUpLadder } from '../core/textMatch';
import { blankExpression } from '../core/quiz';
import { describeRoleplayError, roleplayApi } from '../client';
import { turnText, type PronunciationNote } from '../types';
import { useAudioRecorder } from '@/features/practice/useAudioRecorder';
import { RecordingPlayer } from '@/features/practice/RecordingPlayer';
import { SpeakingDrill } from '../components/SpeakingDrill';
import { ForvoButton } from '@/components/ForvoButton';
import { ClickableSentence } from '@/components/clickable/ClickableSentence';

export default function ListenPage() {
  const { dialogueId } = useRoleplay();
  const { data: bundle, isLoading } = useDialogueBundle(dialogueId);
  const roleKeys = bundle?.dialogue.roles.map((r) => r.key) ?? [];
  const tts = useTts({ dialogueId, roleKeys });
  const [tab, setTab] = useState<'script' | 'pron' | 'shadow' | 'drill'>('script');
  if (!dialogueId) return <NeedDialogue />;
  if (isLoading || !bundle) return <Spinner label="불러오는 중" />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1">
        {(
          [
            ['script', '📜 전체 스크립트 듣기'],
            ['pron', '🗣 발음 집중'],
            ['shadow', '🔁 Shadowing'],
            ['drill', '🧱 말하기 집중 훈련'],
          ] as const
        ).map(([k, l]) => (
          <Btn key={k} variant={tab === k ? 'primary' : 'soft'} className="text-xs" onClick={() => (tts.stop(), setTab(k))}>
            {l}
          </Btn>
        ))}
      </div>
      <Card className="flex flex-col gap-2">
        <TtsControls tts={tts} />
        <VoicePicker tts={tts} roles={bundle.dialogue.roles.map((r) => ({ key: r.key, label: roleLabelOf(bundle.dialogue.roles, r.key) }))} />
      </Card>
      {tab === 'script' && <ScriptPlayer bundle={bundle} tts={tts} />}
      {tab === 'pron' && <Pronunciation bundle={bundle} tts={tts} />}
      {tab === 'shadow' && <Shadowing bundle={bundle} tts={tts} />}
      {tab === 'drill' && <SpeakingDrill bundle={bundle} tts={tts} />}
    </div>
  );
}

type Bundle = NonNullable<ReturnType<typeof useDialogueBundle>['data']>;

function ScriptPlayer({ bundle, tts }: { bundle: Bundle; tts: Tts }) {
  const { dialogue, turns } = bundle;
  const invalidate = useInvalidate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showFr, setShowFr] = useState(true);
  const [showKo, setShowKo] = useState(false);
  const [role, setRole] = useState<string>('all');
  const playable = turns.filter((t) => turnText(t));
  const item = (t: (typeof turns)[number]) => ({ key: t.id, text: turnText(t), role: t.speaker_key });
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" className="text-xs" onClick={() => void tts.play(playable.map(item))}>
          ▶ 전체 듣기
        </Btn>
        <Btn variant="primary" className="text-xs" disabled={!selected.size} onClick={() => void tts.play(playable.filter((t) => selected.has(t.id)).map(item))}>
          ▶ 선택 문장만 ({selected.size})
        </Btn>
        <Select
          label="역할만"
          value={role}
          onChange={setRole}
          options={[{ value: 'all', label: '—' }, ...dialogue.roles.map((r) => ({ value: r.key, label: roleLabelOf(dialogue.roles, r.key) }))]}
        />
        {role !== 'all' && (
          <Btn className="text-xs" onClick={() => void tts.play(playable.filter((t) => t.speaker_key === role).map(item))}>
            ▶ {roleLabelOf(dialogue.roles, role)} 대사만
          </Btn>
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        <Toggle checked={showFr} onChange={setShowFr} label="프랑스어 표시" />
        <Toggle checked={showKo} onChange={setShowKo} label="한국어 표시" />
        <button type="button" className="text-xs text-indigo-600" onClick={() => setSelected(new Set(playable.map((t) => t.id)))}>
          전체 선택
        </button>
        <button type="button" className="text-xs text-indigo-600" onClick={() => setSelected(new Set())}>
          선택 초기화
        </button>
      </div>
      <p className="text-[11px] text-slate-400">반복을 “무제한”으로 두면 정지를 누를 때까지 선택 문장을 순서대로 반복해요. 다른 문장을 누르면 이전 재생은 멈춰요. 문장 속 단어를 누르면 그 단어만 들리고, 아래에 반복·속도·Forvo·뜻 메뉴가 열려요.</p>
      <ol className="flex flex-col gap-1">
        {turns.map((t) => (
          <li
            key={t.id}
            className={`flex items-start gap-2 rounded-xl border-l-4 p-2 text-sm ${speakerColor(dialogue.roles, t.speaker_key)} ${tts.current?.key === t.id ? 'ring-2 ring-indigo-400' : ''}`}
          >
            <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} aria-label="선택" className="mt-1" />
            {/* tapping the line plays it; tapping a word plays just that word (ClickableSentence) */}
            <div className="flex-1 cursor-pointer text-left" onClick={() => turnText(t) && void tts.play([item(t)], { rounds: 1 })}>
              <button type="button" className="text-[11px] font-semibold text-slate-500" aria-label={`${t.sequence}번 문장 듣기`}>
                ▶ {t.sequence}. {roleLabelOf(dialogue.roles, t.speaker_key)}
              </button>
              {showFr ? (
                <span className="block">{turnText(t) ? <ClickableSentence text={turnText(t)} tts={tts} role={t.speaker_key} selKey={`script:${t.id}`} /> : '[판독 불가]'}</span>
              ) : (
                <span className="block text-slate-300">• • •</span>
              )}
              {showKo && t.translation_ko && <span className="block text-xs text-slate-500">{t.translation_ko}</span>}
            </div>
            <label className="flex items-center gap-1 text-[11px]">
              <input
                type="checkbox"
                checked={t.learned}
                onChange={async (e) => {
                  await updateTurn(t.id, { learned: e.target.checked });
                  void invalidate('rp-bundle');
                }}
              />
              암기
            </label>
          </li>
        ))}
      </ol>
      {tts.current && (
        <p className="text-center text-xs text-indigo-600">
          재생 중 {tts.current.index + 1}번째 · {tts.current.round}회차
        </p>
      )}
    </Card>
  );
}

function Pronunciation({ bundle, tts }: { bundle: Bundle; tts: Tts }) {
  const { dialogue, turns, expressions } = bundle;
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [word, setWord] = useState('');
  const [showHangul, setShowHangul] = useState<Set<string>>(new Set());
  const notes: PronunciationNote[] = dialogue.pronunciation ?? [];
  // not generated yet (ipa is still filled by older generations, just no longer shown)
  const missing = notes.filter((n) => !n.ipa && !n.features_ko && !n.hangul).map((n) => n.word);
  const lines = turns.map(turnText).filter(Boolean);

  async function generate(words: string[]) {
    setBusy(true);
    setErr(null);
    const r = await roleplayApi.pronunciation(dialogue.id, words);
    setBusy(false);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    void invalidate('rp-bundle');
  }

  return (
    <div className="flex flex-col gap-2">
      <Card className="flex flex-col gap-2">
        <p className="text-xs text-slate-500">🔊 단어는 기기 TTS로 들려줘요. 원어민 실제 발음은 각 카드의 “Forvo 원어민 발음”으로 새 탭에서 확인하세요. 발음 특징 설명은 AI가 만든 참고 정보이고, 한글 발음 표기는 기본으로 숨겨져 있어요.</p>
        <div className="flex gap-2">
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="단어 추가 (astigmatisme…)" className="flex-1 rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
          <Btn variant="primary" className="text-xs" disabled={busy || !word.trim()} onClick={() => void generate([word.trim()]).then(() => setWord(''))}>
            추가
          </Btn>
        </div>
        {missing.length > 0 && (
          <Btn variant="soft" className="text-xs" disabled={busy} onClick={() => void generate(missing)}>
            🤖 발음 특징 생성 ({missing.join(', ')})
          </Btn>
        )}
        {busy && <Spinner label="생성 중" />}
        {err && <ErrorNote>{err}</ErrorNote>}
      </Card>
      {notes.map((n) => {
        const sentence = n.example_fr ?? lines.find((l) => l.toLowerCase().includes(n.word.toLowerCase())) ?? null;
        const expr = expressions.find((e) => sentence && e.source_sentence_fr === sentence)?.expression_fr ?? null;
        const ladder = sentence ? buildUpLadder(sentence, n.word, expr) : [n.word];
        return (
          <Card key={n.word} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="text-lg font-bold" onClick={() => void tts.say(n.word)}>
                🔊 {n.word}
              </button>
              <ForvoButton word={n.word} />
            </div>
            {n.features_ko && <p className="text-xs text-slate-600">{n.features_ko}</p>}
            {n.liaison_ko && <p className="text-xs text-slate-600">liaison · enchaînement: {n.liaison_ko}</p>}
            {n.hangul && (
              <button type="button" className="self-start text-[11px] text-indigo-600" onClick={() => setShowHangul((s) => new Set(s.has(n.word) ? [...s].filter((x) => x !== n.word) : [...s, n.word]))}>
                {showHangul.has(n.word) ? `한글 표기: ${n.hangul} (숨기기)` : '한글 발음 표기 보기'}
              </button>
            )}
            <div className="mt-1 flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-slate-500">짧은 표현 → 전체 문장으로 늘려 듣기</span>
              {ladder.map((step) => (
                <div key={step} className="flex items-start gap-1 rounded-lg bg-slate-50 px-2 py-1 text-left text-sm dark:bg-slate-800">
                  <button type="button" onClick={() => void tts.say(step)} aria-label={`${step} 듣기`}>
                    🔊
                  </button>
                  <span className="flex-1">
                    <ClickableSentence text={step} tts={tts} selKey={`ladder:${n.word}:${step}`} />
                  </span>
                </div>
              ))}
              {ladder.length > 1 && (
                <Btn variant="soft" className="self-start text-xs" onClick={() => void tts.play(ladder.map((s) => ({ key: s, text: s })), { rounds: 1 })}>
                  ▶ 단계별 연속 듣기
                </Btn>
              )}
            </div>
          </Card>
        );
      })}
      {!notes.length && <p className="text-sm text-slate-500">발음 집중 단어가 없어요. 위에서 추가하세요.</p>}
    </div>
  );
}

/** AI reads -> learner repeats -> AI reads -> learner repeats -> full sentence. No pronunciation score. */
function Shadowing({ bundle, tts }: { bundle: Bundle; tts: Tts }) {
  const lines = useMemo(() => bundle.turns.filter((t) => turnText(t)), [bundle.turns]);
  // kept for the tab session: coming back from Forvo (or a reload) resumes the same line and step
  const posKey = `shadowing:${bundle.dialogue.id}`;
  const saved = useMemo(() => {
    try {
      return JSON.parse(sessionStorage.getItem(posKey) ?? 'null') as { turnId: string; step: number } | null;
    } catch {
      return null;
    }
  }, [posKey]);
  const [turnId, setTurnId] = useState(saved && lines.some((l) => l.id === saved.turnId) ? saved.turnId : lines[0]?.id ?? '');
  const [step, setStep] = useState(saved?.step ?? 0);
  useEffect(() => {
    try {
      sessionStorage.setItem(posKey, JSON.stringify({ turnId, step }));
    } catch {
      /* ignore */
    }
  }, [posKey, turnId, step]);
  const rec = useAudioRecorder({ maxMs: 30_000 });
  const turn = lines.find((t) => t.id === turnId);
  const full = turn ? turnText(turn) : '';
  const expr = bundle.expressions.find((e) => e.source_turn_id === turnId);
  const chunk = useMemo(() => {
    if (!full) return '';
    // the key expression as it really appears in the line (conjugated), else the first clause
    const hit = expr ? blankExpression(full, expr.expression_fr) : null;
    return hit?.answer.trim() || full.split(/[,;]/)[0];
  }, [full, expr]);

  const STEPS = [
    { who: 'ai', text: chunk, label: '1. 들어 보세요 (짧은 표현)' },
    { who: 'me', text: chunk, label: '2. 따라 말하세요' },
    { who: 'ai', text: chunk, label: '3. 다시 들어 보세요' },
    { who: 'me', text: chunk, label: '4. 다시 말하세요' },
    { who: 'ai', text: full, label: '5. 전체 문장 듣기' },
    { who: 'me', text: full, label: '6. 전체 문장 말하기' },
  ] as const;
  const cur = STEPS[step];

  return (
    <Card className="flex flex-col gap-2">
      <select value={turnId} onChange={(e) => (setTurnId(e.target.value), setStep(0))} className="rounded-lg border px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950">
        {lines.map((t) => (
          <option key={t.id} value={t.id}>
            {t.sequence}. {turnText(t).slice(0, 60)}
          </option>
        ))}
      </select>
      {full && (
        <div className="flex flex-col gap-1 rounded-xl border border-slate-200 p-2 text-sm dark:border-slate-700">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-500">전체 문장 — 녹음 전에 단어·구문을 눌러 먼저 연습해 보세요</span>
            <Btn variant="soft" className="ml-auto text-xs" onClick={() => void tts.say(full, turn?.speaker_key)}>
              🔊 전체 문장 듣기
            </Btn>
          </div>
          <span>
            <ClickableSentence text={full} tts={tts} role={turn?.speaker_key} selKey={`shadow-full:${turnId}`} />
          </span>
        </div>
      )}
      <p className="text-xs font-semibold text-indigo-600">{cur.label}</p>
      <p className="rounded-xl bg-slate-50 p-3 text-base dark:bg-slate-800">
        <ClickableSentence text={cur.text} tts={tts} role={turn?.speaker_key} selKey={`shadow-step:${turnId}:${step}`} />
      </p>
      {cur.who === 'ai' ? (
        <Btn variant="primary" onClick={() => void tts.say(cur.text, turn?.speaker_key).then(() => setStep((s) => Math.min(STEPS.length - 1, s + 1)))}>
          🔊 듣기
        </Btn>
      ) : rec.recording ? (
        <Btn variant="primary" className="bg-red-500" onClick={() => (rec.stop(), setStep((s) => Math.min(STEPS.length - 1, s + 1)))}>
          ⏹ 다 말했어요
        </Btn>
      ) : (
        <Btn variant="primary" onClick={() => void rec.start()} disabled={!rec.supported}>
          🎙️ 따라 말하기 녹음
        </Btn>
      )}
      {rec.take && !rec.recording && <RecordingPlayer src={rec.take.url} knownDurationMs={rec.take.durationMs} label="내 마지막 녹음" />}
      {rec.error && <p className="text-xs text-red-500">{rec.error}</p>}
      <div className="flex gap-2">
        <Btn className="text-xs" onClick={() => setStep(0)}>
          처음부터
        </Btn>
        <Btn className="text-xs" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
          다음 단계
        </Btn>
      </div>
      <p className="text-[11px] text-slate-400">발음 정확도 점수는 제공하지 않아요 — 이 앱에는 실제 음성(음향) 분석 API가 연결되어 있지 않아요. 내 녹음과 원어민 TTS를 번갈아 들으며 비교하세요. 녹음은 기기 밖으로 전송되지 않아요.</p>
    </Card>
  );
}
