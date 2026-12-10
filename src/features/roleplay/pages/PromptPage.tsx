import { useMemo, useState } from 'react';
import { useRoleplay } from '../RoleplayContext';
import { NeedDialogue } from '../RoleplayLayout';
import { useDialogueBundle, useErrors, useThematicVocab, type DialogueBundle } from '../data';
import { GRAMMAR_TAG_LABELS, weaknessProfile, type GrammarTag } from '../core/errorAnalysis';
import type { ErrorRow } from '../types';
import {
  CORRECTION_LABELS,
  PROMPT_KINDS,
  PROMPT_MODES,
  buildPromptByKind,
  buildExpressionsOnly,
  buildJsonExport,
  buildMemorizationPrompt,
  buildRoleplayPrompt,
  buildScriptOnly,
  buildVocabularyOnly,
  drawRoles,
  lengthWarning,
  roleLabel,
  type PromptCorrection,
  type PromptDialogue,
  type PromptKind,
  type PromptPastError,
  type PromptMode,
  type PromptSettings,
  type PromptVocab,
} from '../core/promptBuilder';
import { Btn, Card, Select, Spinner, Toggle, copyText, download } from '../components/ui';
import { flattenSeed, suggestCategory } from '../thematicSeed';
import type { ThematicVocabRow } from '../types';

/** The learner's recurring real errors (speech-recognition suspects excluded), weakest areas first. */
export function pastErrorsForPrompt(errors: ErrorRow[], max = 15): PromptPastError[] {
  // personal errors from every dialogue: the same grammar weakness shows up in any topic
  const order = new Map(weaknessProfile(errors).map((w, i) => [w.tag, i]));
  return errors
    .filter((e) => !e.asr_suspect && !!e.corrected_fr)
    .sort((a, b) => (order.get(a.grammar_tag as GrammarTag) ?? 99) - (order.get(b.grammar_tag as GrammarTag) ?? 99) || (b.occurrence_count ?? 1) - (a.occurrence_count ?? 1))
    .slice(0, max)
    .map((e) => ({ wrong: e.user_answer, right: e.corrected_fr!, areaKo: e.grammar_tag ? GRAMMAR_TAG_LABELS[e.grammar_tag as GrammarTag] ?? null : null, count: e.occurrence_count ?? 1 }));
}

export function toPromptDialogue(b: DialogueBundle, vocab: PromptVocab[], pastErrors: PromptPastError[] = []): PromptDialogue {
  const seqOf = new Map(b.turns.map((t) => [t.id, t.sequence]));
  return {
    title: b.dialogue.title,
    topic: b.dialogue.topic,
    situationKo: b.dialogue.situation_ko,
    cefrLevel: b.dialogue.cefr_level,
    roles: b.dialogue.roles,
    turns: b.turns.map((t) => ({
      sequence: t.sequence,
      speakerKey: t.speaker_key,
      originalText: t.original_text,
      correctedText: t.corrected_text,
      translationKo: t.translation_ko,
      sourceType: t.source_type,
      needsVerification: t.needs_verification,
      required: t.required,
    })),
    questions: b.questions.map((q) => ({
      sequence: q.sequence,
      purposeKo: q.purpose_ko,
      turnSequence: q.turn_id ? seqOf.get(q.turn_id) ?? null : null,
      questionFr: q.question_fr,
      askerKey: q.asker_key,
      required: q.required,
      sourceType: q.source_type,
    })),
    expressions: b.expressions.map((e) => ({
      expressionFr: e.expression_fr,
      expressionKo: e.expression_ko,
      structure: e.structure,
      sourceSentence: e.source_sentence_fr,
      sourceType: e.source_type === 'original' ? 'original' : 'ai',
      masteryLevel: e.mastery_level,
    })),
    vocabulary: vocab,
    pastErrors,
  };
}

export function vocabForDialogue(b: DialogueBundle, rows: ThematicVocabRow[]): PromptVocab[] {
  const d = b.dialogue;
  const key = d.category && (rows.some((r) => r.category_key === d.category) || flattenSeed().some((v) => v.categoryKey === d.category)) ? d.category : suggestCategory(`${d.title} ${d.topic ?? ''} ${d.category ?? ''}`)?.key;
  if (!key) return [];
  return [
    ...flattenSeed().filter((v) => v.categoryKey === key).map((v) => ({ section: v.section, textFr: v.fr, textKo: v.ko })),
    ...rows.filter((r) => r.category_key === key).map((r) => ({ section: r.section, textFr: r.text_fr, textKo: r.text_ko })),
  ];
}

/** A "patient-like" role (patient / parent) vs the professional, for the one-tap role prompts. */
function patientRole(b: DialogueBundle): string | null {
  return b.dialogue.roles.find((r) => /patient|parent|client|mère|père|mere|pere/i.test(`${r.name} ${r.role_label}`))?.key ?? null;
}

export default function PromptPage() {
  const { dialogueId } = useRoleplay();
  const { data: bundle, isLoading } = useDialogueBundle(dialogueId);
  const { data: vocabRows = [] } = useThematicVocab();
  const { data: errors = [] } = useErrors();
  const [kind, setKind] = useState<PromptKind>('script_roleplay');
  const roles = bundle?.dialogue.roles ?? [];
  const [s, setS] = useState<PromptSettings & { roleChoice: string }>({
    roleChoice: '',
    userRole: '',
    aiRole: '',
    mode: 'guided',
    level: 'B1',
    durationSec: 270,
    correction: 'important',
    hints: true,
    originalFirst: true,
    allowAdaptiveQuestions: false,
    extraExpressions: false,
    evaluation: 'detailed',
    voiceMode: true,
  });
  const [copied, setCopied] = useState<string | null>(null);
  const [randomRoles, setRandomRoles] = useState<{ userRole: string; aiRole: string } | null>(null);

  const pd = useMemo(() => (bundle ? toPromptDialogue(bundle, vocabForDialogue(bundle, vocabRows), pastErrorsForPrompt(errors)) : null), [bundle, vocabRows, errors]);
  if (!dialogueId) return <NeedDialogue />;
  if (isLoading || !bundle || !pd) return <Spinner label="불러오는 중" />;

  const keys = roles.map((r) => r.key);
  const isRandom = s.roleChoice === 'random';
  const chosenUser = isRandom ? randomRoles?.userRole ?? keys[keys.length - 1] : s.roleChoice || patientRole(bundle) || keys[keys.length - 1];
  const settings: PromptSettings = { ...s, userRole: chosenUser, aiRole: keys.find((k) => k !== chosenUser) ?? keys[0], randomRole: isRandom };
  const prompt = buildPromptByKind(kind, pd, settings);
  const warn = lengthWarning(prompt);
  const set = (p: Partial<typeof s>) => setS((x) => ({ ...x, ...p }));

  async function copy(label: string, text: string) {
    const ok = await copyText(text);
    setCopied(ok ? `“${label}” 복사됨 (${text.length.toLocaleString()}자)` : '복사 실패 — 아래 미리보기에서 직접 선택해 복사하세요');
    window.setTimeout(() => setCopied(null), 3000);
  }

  const pr = patientRole(bundle);
  const other = keys.find((k) => k !== pr) ?? null;
  const withRoles = (u: string, extra: Partial<PromptSettings> = {}) => buildRoleplayPrompt(pd, { ...settings, userRole: u, aiRole: keys.find((k) => k !== u) ?? keys[0], randomRole: false, ...extra });
  const fileBase = bundle.dialogue.title.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 40) || 'dialogue';

  const buttons: [string, () => string][] = [
    [`선택한 프롬프트 (${PROMPT_KINDS[kind]})`, () => prompt],
    ['원본 스크립트만', () => buildScriptOnly(pd)],
    ['핵심 표현만', () => buildExpressionsOnly(pd)],
    ['증상 표현만', () => buildVocabularyOnly({ ...pd, vocabulary: pd.vocabulary.filter((v) => v.section === 'symptom') })],
    ...(pr ? ([[`${roleLabel(pd, pr)} 역할 프롬프트 (내가 ${roleLabel(pd, pr)})`, () => withRoles(pr)]] as [string, () => string][]) : []),
    ...(other ? ([[`${roleLabel(pd, other)} 역할 프롬프트 (내가 ${roleLabel(pd, other)})`, () => withRoles(other)]] as [string, () => string][]) : []),
    [
      '무작위 역할 프롬프트',
      () => {
        const r = drawRoles(keys);
        return buildRoleplayPrompt(pd, { ...settings, ...r, randomRole: true });
      },
    ],
    ['실전 시험 프롬프트', () => withRoles(chosenUser, { mode: 'exam', correction: 'none', hints: false, durationSec: s.durationSec ?? 270 })],
    ['핵심 표현 암기 프롬프트', () => buildMemorizationPrompt(pd, { voiceMode: s.voiceMode })],
  ];

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2">
        <h2 className="text-sm font-bold">외부 AI 역할극 프롬프트 (ChatGPT 음성 모드 · Claude 등)</h2>
        <p className="text-[11px] text-slate-500">
          전체 원본 스크립트와 진행 규칙을 하나의 프롬프트에 담아요. 길어도 원문을 줄이거나 요약하지 않아요. 단, 외부 AI가 규칙을 실제로 지키는지는 이 앱이 제어할 수 없어요 — 질문 누락 방지가 확실히 필요하면 앱 안의 Dialogue IA를 쓰세요.
        </p>
        <div className="flex flex-wrap gap-2">
          <Select
            label="내 역할"
            value={s.roleChoice || chosenUser}
            onChange={(roleChoice) => {
              set({ roleChoice });
              if (roleChoice === 'random') setRandomRoles(drawRoles(keys));
            }}
            options={[...roles.map((r) => ({ value: r.key, label: roleLabel(pd, r.key) })), { value: 'random', label: '🎲 무작위' }]}
          />
          {isRandom && (
            <Btn className="text-[11px]" onClick={() => setRandomRoles(drawRoles(keys))}>
              다시 뽑기 (현재: 나={roleLabel(pd, chosenUser)})
            </Btn>
          )}
          <Select label="학습 모드" value={s.mode} onChange={(mode) => set({ mode })} options={(Object.keys(PROMPT_MODES) as PromptMode[]).map((m) => ({ value: m, label: PROMPT_MODES[m].split(' — ')[0] }))} />
          <Select label="난이도" value={s.level} onChange={(level) => set({ level })} options={(['A2', 'B1', 'B2'] as const).map((l) => ({ value: l, label: l }))} />
          <Select
            label="시험 시간"
            value={s.durationSec ?? 0}
            onChange={(v) => set({ durationSec: v || null })}
            options={[
              { value: 0, label: '없음' },
              { value: 180, label: '3분' },
              { value: 270, label: '4분 30초' },
              { value: 360, label: '6분' },
              { value: 600, label: '10분' },
            ]}
          />
          <Select label="교정 방식" value={s.correction} onChange={(correction) => set({ correction })} options={(Object.keys(CORRECTION_LABELS) as PromptCorrection[]).map((c) => ({ value: c, label: CORRECTION_LABELS[c] }))} />
          <Select
            label="평가"
            value={s.evaluation}
            onChange={(evaluation) => set({ evaluation })}
            options={[
              { value: 'detailed', label: '상세 평가' },
              { value: 'short', label: '간단 평가' },
              { value: 'none', label: '평가 없음' },
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <Toggle checked={s.hints} onChange={(hints) => set({ hints })} label="힌트 제공" />
          <Toggle checked={s.originalFirst} onChange={(originalFirst) => set({ originalFirst })} label="교재 원문 우선" />
          <Toggle checked={s.allowAdaptiveQuestions} onChange={(allowAdaptiveQuestions) => set({ allowAdaptiveQuestions })} label="응용 질문 허용" />
          <Toggle checked={s.extraExpressions} onChange={(extraExpressions) => set({ extraExpressions })} label="추가 표현 학습" />
          <Toggle checked={s.voiceMode} onChange={(voiceMode) => set({ voiceMode })} label="프랑스어 음성 대화 모드" />
        </div>
      </Card>

      <Card className="flex flex-col gap-2">
        <p className="text-xs font-semibold">프롬프트 유형</p>
        <div className="flex flex-wrap gap-1">
          {(Object.keys(PROMPT_KINDS) as PromptKind[]).map((k) => (
            <Btn key={k} variant={kind === k ? 'primary' : 'soft'} className="text-[11px]" onClick={() => setKind(k)}>
              {PROMPT_KINDS[k]}
            </Btn>
          ))}
        </div>
        <p className="rounded-lg bg-amber-50 p-2 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          모든 질문에 Q01·Q02…, 질문이 아닌 필수 대사에 L01…, AI 추가 질문에 X01… 번호를 붙인 체크리스트와 “남은 번호가 있으면 끝내지 말 것” 규칙을 넣었어요. 다만 외부 AI가 이 지시를 실제로 지키는지는 앱이 보장할 수 없어요 — 대화 중 “체크리스트”라고 말해 진행 상황을 확인하세요. 과거 오답 {pd.pastErrors?.length ?? 0}개가 포함돼요.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {buttons.map(([label, make], i) => (
            <Btn key={label} variant={i === 0 ? 'primary' : 'soft'} className="text-xs" onClick={() => void copy(label, make())}>
              📋 {label} 복사
            </Btn>
          ))}
          <Btn className="text-xs" onClick={() => download(`${fileBase}.json`, buildJsonExport(pd, settings), 'application/json')}>
            ⬇ JSON 내보내기
          </Btn>
          <Btn className="text-xs" onClick={() => download(`${fileBase}.txt`, prompt, 'text/plain')}>
            ⬇ TXT 내보내기
          </Btn>
        </div>
        {copied && <p className="text-xs text-emerald-600">{copied}</p>}
        <p className="text-[11px] text-slate-500">
          {warn.chars.toLocaleString()}자 · 약 {warn.approxTokens.toLocaleString()} 토큰 · 대사 {pd.turns.length}줄 · 필수 항목 {pd.questions.length}개 · 핵심 표현 {pd.expressions.length}개 전부 포함
        </p>
        {warn.message && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">{warn.message}</p>}
        {pd.turns.some((t) => t.needsVerification) && <p className="text-xs text-red-600">⚠️ “확인 필요” 대사가 있어요. 프롬프트에는 그대로 [확인 필요]로 표시돼요 (AI가 지어내지 않도록).</p>}
        <p className="text-xs font-semibold">전체 미리보기 — {PROMPT_KINDS[kind]} (복사되는 내용과 동일)</p>
        <textarea readOnly value={prompt} rows={18} data-testid="prompt-preview" className="w-full rounded-xl border border-slate-300 p-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-950" />
      </Card>
    </div>
  );
}
