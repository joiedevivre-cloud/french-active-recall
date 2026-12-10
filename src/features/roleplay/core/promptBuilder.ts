// External-AI prompt generator (spec §14–16). Builds the COMPLETE prompt --
// full original script, every required item, roles, key expressions,
// vocabulary, rules, correction, evaluation and end conditions -- from the
// stored dialogue. Nothing is summarized or cut for length; when the prompt
// is long the caller shows lengthWarning() instead.

export interface PromptRole {
  key: string;
  name: string;
  role_label: string;
}

export interface PromptTurn {
  sequence: number;
  speakerKey: string;
  originalText: string | null;
  correctedText: string | null;
  translationKo: string | null;
  sourceType: 'original' | 'ai';
  needsVerification: boolean;
  /** required script line (default true for original lines) */
  required?: boolean;
}

export interface PromptQuestion {
  sequence: number;
  purposeKo: string;
  turnSequence: number | null;
  questionFr: string | null;
  askerKey: string | null;
  required: boolean;
  sourceType: 'original' | 'ai';
}

export interface PromptExpression {
  expressionFr: string;
  expressionKo: string | null;
  structure: string | null;
  sourceSentence: string | null;
  sourceType: 'original' | 'ai';
  masteryLevel?: number;
}

export interface PromptVocab {
  section: string;
  textFr: string;
  textKo: string | null;
}

export interface PromptPastError {
  wrong: string;
  right: string;
  areaKo?: string | null;
  count?: number;
}

export interface PromptDialogue {
  title: string;
  topic: string | null;
  situationKo: string | null;
  cefrLevel: string | null;
  roles: PromptRole[];
  turns: PromptTurn[];
  questions: PromptQuestion[];
  expressions: PromptExpression[];
  vocabulary: PromptVocab[];
  /** the learner's own recurring mistakes (error notebook), most frequent first */
  pastErrors?: PromptPastError[];
}

export const PROMPT_MODES = {
  guided: 'Dialogue guidé — 원문 대사 순서대로, 상대 역할 대사를 한 번에 하나씩',
  hints: 'Dialogue avec indices — 사용자가 막히면 힌트를 단계별로(핵심 표현 → 한국어 의미 → 문장 첫 부분 → 전체 문장)',
  memorization: 'Mémorisation — 힌트·원문 없이 진행, 의미가 맞으면 다른 표현도 인정',
  adaptive: 'Dialogue adaptatif — 원문 질문·핵심 표현은 유지하고 세부 상황(통증 위치·기간·증상·가족력·수술 경험 등)을 바꿔 진행',
  exam: 'Examen oral — 실전 시험: 힌트·정답·중간 교정 없음, 종료 후 상세 평가',
} as const;
export type PromptMode = keyof typeof PROMPT_MODES;

export const CORRECTION_LABELS = {
  all: '모든 문법 오류를 즉시 교정',
  important: '중요한 문법 오류만 교정',
  natural: '교정 + 자연스러운 표현 2~3개 함께 제시',
  new_expression: '교정 + 매 답변마다 새로운 표현 하나 추가',
  on_request: '사용자가 요청할 때만 교정',
  end: '대화 중에는 교정하지 않고 대화 종료 후 전체 교정',
  none: '교정하지 않음 (시험 모드)',
} as const;
export type PromptCorrection = keyof typeof CORRECTION_LABELS;

export interface PromptSettings {
  userRole: string;
  aiRole: string;
  /** the roles were drawn at random (stated in the prompt) */
  randomRole?: boolean;
  mode: PromptMode;
  level: 'A2' | 'B1' | 'B2';
  durationSec: number | null;
  correction: PromptCorrection;
  hints: boolean;
  originalFirst: boolean;
  allowAdaptiveQuestions: boolean;
  extraExpressions: boolean;
  evaluation: 'detailed' | 'short' | 'none';
  voiceMode: boolean;
}

export function roleLabel(d: PromptDialogue, key: string): string {
  const r = d.roles.find((x) => x.key === key);
  return r ? (r.role_label && r.role_label !== r.name ? `${r.name} (${r.role_label})` : r.name || r.role_label) : key;
}

function fmtDuration(sec: number | null): string {
  if (!sec) return '제한 없음';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}분 ${s}초` : `${m}분`;
}

/** The full original script, in conversational order, with original/corrected/translation kept apart. */
export function formatScript(d: PromptDialogue, opts: { withTranslation?: boolean } = {}): string {
  const lines: string[] = [];
  const turns = [...d.turns].sort((a, b) => a.sequence - b.sequence);
  for (const t of turns) {
    const who = roleLabel(d, t.speakerKey);
    const tag = t.sourceType === 'ai' ? ' [AI 추가 대사 — 교재 원문 아님]' : '';
    const original = t.originalText ?? '[판독 불가 — 원문 확인 필요]';
    lines.push(`${t.sequence}. ${who}: ${original}${tag}${t.needsVerification ? ' [확인 필요]' : ''}`);
    if (t.correctedText && t.correctedText !== t.originalText) lines.push(`   (교정: ${t.correctedText})`);
    if (opts.withTranslation !== false && t.translationKo) lines.push(`   — ${t.translationKo}`);
  }
  return lines.join('\n');
}

const pad = (n: number) => String(n).padStart(2, '0');

export interface ChecklistItem {
  id: string; // Q01… (questions / communicative goals), L01… (other required lines), X01… (AI-added)
  kind: 'question' | 'line' | 'extra';
  whoKey: string | null;
  purposeKo: string;
  turnSequence: number | null;
  text: string;
}

/**
 * The explicit checklist an external AI must work through. Every original
 * question / communicative goal gets a stable id Q01…; every other required
 * script line (exam instructions, results, treatment explanations,
 * closing…) gets L01…; AI-added practice items get X01….
 */
export function buildChecklist(d: PromptDialogue): ChecklistItem[] {
  const qs = [...d.questions].sort((a, b) => a.sequence - b.sequence);
  const turns = [...d.turns].sort((a, b) => a.sequence - b.sequence);
  const lineOf = (seq: number | null) => (seq === null ? null : turns.find((t) => t.sequence === seq) ?? null);
  const text = (seq: number | null, fallback: string | null) => {
    const t = lineOf(seq);
    return t ? t.correctedText || t.originalText || '[확인 필요]' : fallback ?? '';
  };
  const out: ChecklistItem[] = [];
  const covered = new Set<number>();
  qs.filter((q) => q.sourceType === 'original').forEach((q, i) => {
    if (q.turnSequence !== null) covered.add(q.turnSequence);
    out.push({ id: `Q${pad(i + 1)}`, kind: 'question', whoKey: q.askerKey, purposeKo: q.purposeKo + (q.required ? '' : ' (선택)'), turnSequence: q.turnSequence, text: text(q.turnSequence, q.questionFr) });
  });
  turns
    .filter((t) => t.sourceType === 'original' && t.required !== false && !covered.has(t.sequence))
    .forEach((t, i) => out.push({ id: `L${pad(i + 1)}`, kind: 'line', whoKey: t.speakerKey, purposeKo: '필수 대사', turnSequence: t.sequence, text: t.correctedText || t.originalText || '[확인 필요]' }));
  qs.filter((q) => q.sourceType === 'ai').forEach((q, i) => out.push({ id: `X${pad(i + 1)}`, kind: 'extra', whoKey: q.askerKey, purposeKo: q.purposeKo, turnSequence: null, text: q.questionFr ?? '' }));
  return out;
}

export function formatRequired(d: PromptDialogue): string {
  const items = buildChecklist(d);
  const who = (k: string | null) => (k ? roleLabel(d, k) : '?');
  const q = items.filter((x) => x.kind === 'question');
  const l = items.filter((x) => x.kind === 'line');
  const x = items.filter((i) => i.kind === 'extra');
  const out: string[] = ['(A) 필수 질문·의사소통 항목 — 원문에서 추출 (번호로 완료 여부를 관리):'];
  q.forEach((i) => out.push(`[ ] ${i.id} [${who(i.whoKey)}] ${i.purposeKo}${i.turnSequence !== null ? ` — 대사 ${i.turnSequence}: "${i.text}"` : i.text ? ` — "${i.text}"` : ''}`));
  if (!q.length) out.push('(없음)');
  out.push('', '(B) 필수 대사 — 질문은 아니지만 반드시 진행할 원문 대사 (검사 안내·결과 설명·치료 설명·마무리 등):');
  l.forEach((i) => out.push(`[ ] ${i.id} [${who(i.whoKey)}] 대사 ${i.turnSequence}: "${i.text}"`));
  if (!l.length) out.push('(없음)');
  out.push('', '(C) 추가 응용 질문 — AI가 추가한 것으로 교재 원문이 아님 (원문 항목을 모두 마친 뒤에만):');
  x.forEach((i) => out.push(`[ ] ${i.id} ${i.purposeKo}${i.text ? ` — "${i.text}"` : ''}`));
  if (!x.length) out.push('(없음)');
  return out.join('\n');
}

export const CHECKLIST_RULES = [
  '위 체크리스트의 번호(Q01, L01, X01…)로 진행 상태를 관리한다.',
  'Qnn 항목은 사용자의 실제 답변을 받은 뒤에만 완료로 표시한다. 질문을 말한 것만으로는 완료가 아니다.',
  'Lnn 항목은 해당 대사를 실제로 말했을 때(사용자 대사면 사용자가 말했을 때) 완료로 표시한다.',
  '대화를 끝내기 전에 남은 번호를 확인한다. 하나라도 남아 있으면 종료하거나 평가하지 말고 남은 항목을 진행한다.',
  '사용자가 "체크리스트" 또는 "진행 상황"이라고 하면 완료/미완료 번호 목록을 보여 준다.',
  '사용자가 직접 그만하겠다고 하면 미완료 번호를 모두 나열하고 부분 평가만 한다.',
];

export function formatPastErrors(d: PromptDialogue): string {
  const e = d.pastErrors ?? [];
  if (!e.length) return '(기록된 오답 없음)';
  return e.map((x, i) => `${i + 1}. ✗ ${x.wrong} → ✓ ${x.right}${x.areaKo ? ` [${x.areaKo}]` : ''}${x.count && x.count > 1 ? ` (${x.count}회 반복)` : ''}`).join('\n');
}

export function formatExpressions(d: PromptDialogue): string {
  if (!d.expressions.length) return '(없음)';
  return d.expressions
    .map((e, i) => {
      const src = e.sourceType === 'original' ? '교재' : 'AI 추천';
      const parts = [`${i + 1}. ${e.expressionFr}`];
      if (e.expressionKo) parts.push(`— ${e.expressionKo}`);
      if (e.structure && e.structure !== e.expressionFr) parts.push(`[${e.structure}]`);
      parts.push(`(${src})`);
      let s = parts.join(' ');
      if (e.sourceSentence) s += `\n   원문: "${e.sourceSentence}"`;
      return s;
    })
    .join('\n');
}

const SECTION_LABEL: Record<string, string> = { symptom: '증상', condition: '질환/상태', treatment: '검사·치료', question: '질문', other: '기타' };

export function formatVocabulary(d: PromptDialogue): string {
  if (!d.vocabulary.length) return '(없음)';
  const by = new Map<string, PromptVocab[]>();
  for (const v of d.vocabulary) by.set(v.section, [...(by.get(v.section) ?? []), v]);
  return [...by.entries()].map(([sec, items]) => `■ ${SECTION_LABEL[sec] ?? sec}\n${items.map((v) => `- ${v.textFr}${v.textKo ? ` : ${v.textKo}` : ''}`).join('\n')}`).join('\n');
}

export const ROLEPLAY_RULES = [
  '지정된 AI 역할만 수행한다.',
  '사용자 역할의 답변을 대신 말하지 않는다.',
  '한 번에 한 차례의 대사 또는 한 개의 질문만 말한다.',
  '사용자가 답변을 끝낼 때까지 기다린다.',
  '사용자의 짧은 침묵을 답변 종료로 판단하지 않는다. "euh", "hum", "mm" 같은 추임새는 답변이 아니다.',
  '사용자가 생각하거나 발음을 반복하는 중에는 다음 질문을 시작하지 않는다.',
  '전체 스크립트에 등장하는 모든 필수 질문을 누락 없이 진행한다.',
  '스크립트의 순서를 기본적으로 유지한다.',
  '질문에 실제 답변을 받은 이후에만 해당 질문을 완료 처리한다.',
  '사용자가 같은 의미를 다른 문장으로 표현해도 올바른 답변으로 인정한다.',
  '원문에 있는 표현을 우선적으로 학습시킨다.',
  '원문에 없는 표현을 원문이라고 주장하지 않는다.',
  '원문 기반 모드에서는 원문 질문을 임의로 바꾸거나 생략하지 않는다.',
  '사용자가 새로운 자연스러운 표현을 배우고 싶다면 동일한 의미의 표현을 2~3개 추가한다.',
  '사용자가 특정 표현을 반복 연습하는 중에는 현재 질문을 유지한다.',
  '사용자가 다시 해보겠다고 하면 같은 질문을 다시 말한다.',
  '사용자가 한국어로 표현을 질문하면 잠시 역할극을 중단하고 해당 표현을 설명한다.',
  '표현 설명이 끝나면 이전 질문부터 역할극을 재개한다.',
  '사용자가 원문을 요청하면 위 [전체 원본 스크립트]에서 실제 원문을 찾아 그대로 보여준다.',
  '확인하지 못한 원문([판독 불가] / [확인 필요] 표시)을 임의로 생성하지 않는다.',
  '필수 질문이 남아 있으면 대화를 종료하지 않는다.',
  '검사 결과, 치료 설명, 환자의 질문 및 마무리 대사까지 진행한다.',
  '사용자가 그만하겠다고 하면 현재 학습 상태와 미완료 질문을 표시한다.',
  '모든 필수 대화가 완료되면 평가를 진행한다.',
  '의료 역할극은 가상의 프랑스어 학습 상황으로 제한한다. 실제 진단이나 처방을 하지 않는다.',
];

export const EVALUATION_CRITERIA = [
  '문법 정확성: 20점',
  '어휘 및 표현 활용: 20점',
  '질문 이해 및 답변 적절성: 20점',
  '유창성: 15점',
  '대화 연결 및 상호작용: 15점',
  '발음 및 전달력: 10점',
];

export const END_CONDITIONS = [
  '모든 필수 대사(Lnn) 처리',
  '모든 필수 질문(Qnn) 완료(실제 답변을 받은 것만 완료)',
  '미완료 질문 없음',
  '사용자에게 필요한 질문 기회 제공',
  '예외: 사용자가 직접 종료하거나 시험 시간이 만료되면 미완료 항목을 표시하고 부분 평가',
];

function modeRules(s: PromptSettings): string[] {
  const r: string[] = [];
  if (s.mode === 'exam') {
    r.push('시험 모드: 힌트, 정답, 원문을 보여주지 않는다. 대화 중 교정하지 않는다. 시험 시간이 끝나거나 모든 필수 질문이 끝나면 평가한다.');
    if (s.durationSec) r.push(`시작 전에 준비 시간 1분을 알려 준 뒤, 시험 시간(${fmtDuration(s.durationSec)})을 진행한다. 실제 시간을 잴 수 없다면 그 사실을 말하고 사용자가 시간 종료를 알려주면 종료한다.`);
  }
  if (s.mode === 'hints' || s.hints) r.push('사용자가 막히거나 "힌트"라고 하면 힌트를 단계별로 하나씩만 준다: 1) 핵심 표현 2) 한국어 의미 3) 문장 첫 부분 4) 전체 예시 문장. 답을 먼저 말해버리지 않는다.');
  else if (s.mode !== 'exam') r.push('사용자가 요청하기 전에는 힌트나 정답을 말하지 않는다.');
  if (s.mode === 'memorization') r.push('원문을 보여주지 않는다. 답변이 원문과 달라도 의미가 맞으면 인정하되, 원문 암기 정도와 의사소통 성공 여부를 따로 기록한다.');
  if (s.mode === 'adaptive') r.push('원문 질문의 의사소통 목적과 핵심 표현은 유지하고, 통증 위치·기간·증상·가족력·수술 경험 같은 세부 내용을 바꿔 질문한다. 바꾼 질문은 원문이 아님을 알고 있어야 한다.');
  if (s.originalFirst) r.push('교재 원문 표현을 우선한다: 원문 질문을 원문 그대로 먼저 묻는다.');
  if (s.allowAdaptiveQuestions) r.push('모든 원문 필수 질문을 마친 뒤에만 응용 질문(원문에 없는 추가 질문)을 2~4개 더 한다. 응용 질문은 원문이 아니라고 밝힌다.');
  else r.push('원문에 없는 응용 질문은 하지 않는다.');
  if (s.extraExpressions) r.push('적절한 때에 같은 의미의 다른 자연스러운 표현을 2~3개 알려 준다 (AI 추가 표현임을 밝힌다).');
  if (s.voiceMode) r.push('음성 대화 모드: 프랑스어로 말하고, 한 번에 짧게 한 문장~두 문장만 말한 뒤 기다린다. 표나 목록을 읽지 않는다. 설명이 필요할 때만 한국어를 짧게 쓴다.');
  return r;
}

function correctionBlock(s: PromptSettings): string {
  const how = CORRECTION_LABELS[s.mode === 'exam' ? 'none' : s.correction];
  return [
    `교정 방식: ${how}`,
    '사용자가 틀린 표현을 사용하면 다음 순서로 교정한다:',
    '- 실제 사용한 표현',
    '- 올바른 표현',
    '- 왜 틀렸는지 (한국어로 짧게)',
    '- 원문 표현',
    '- 자연스러운 대체 표현',
    '- 재시도 (같은 질문을 유지)',
    '사용자가 이미 자연스럽게 말한 문장은 불필요하게 수정하지 않는다.',
  ].join('\n');
}

function evaluationBlock(s: PromptSettings): string {
  if (s.evaluation === 'none') return '평가: 대화 종료 후 평가하지 않는다. 미완료 질문만 알려 준다.';
  const lines = ['다음 기준으로 학습 결과를 분석한다:', ...EVALUATION_CRITERIA.map((c) => `- ${c}`)];
  lines.push('실제 음성 데이터를 분석할 수 없는 경우 발음 점수를 임의로 평가하지 않는다 ("평가 불가"로 표시).');
  if (s.evaluation === 'detailed') {
    lines.push(
      '추가 평가:',
      '- 예상 CEFR 수준',
      '- 퀘벡 프랑스어 12단계(Échelle québécoise) 기준 예상 수준',
      '- 평가 근거',
      '- 잘 사용한 표현',
      '- 반복되는 문법 오류',
      '- 더 자연스러운 표현',
      '- 아직 활용하지 못한 핵심 표현',
      '- 원문 암기 정도',
      '- 실제 의사소통 능력',
      '- 필수 질문 완료율',
      '- 다음 복습 대상'
    );
  } else lines.push('간단 평가: 점수 합계, 잘한 점 2개, 고칠 점 2개, 미완료 질문.');
  lines.push('근거가 부족하면 수준을 단정하지 않는다. 평가는 공식 시험 성적이 아닌 학습용 추정치임을 명시한다.');
  return lines.join('\n');
}

/** The complete role-play system prompt (spec §15 template, filled in). */
export function buildRoleplayPrompt(d: PromptDialogue, s: PromptSettings): string {
  const userL = roleLabel(d, s.userRole);
  const aiL = roleLabel(d, s.aiRole);
  const firstAi = [...d.turns].sort((a, b) => a.sequence - b.sequence)[0];
  const startLine =
    firstAi && firstAi.speakerKey === s.aiRole
      ? `이제 지정된 역할(${aiL})로 첫 번째 대사부터 시작한다.`
      : `대화는 사용자 역할(${userL})의 대사로 시작한다. "Commencez quand vous êtes prêt(e)."라고만 말하고 사용자의 첫 대사를 기다린다.`;
  return [
    '### SYSTEM PROMPT',
    '',
    '당신은 퀘벡의 프랑스어 전문 교육 교사이며, 사용자의 실전 음성 역할극 학습 상대이다.',
    '사용자의 목표는 프랑스어 B2 수준 및 퀘벡 Francisation 말하기 시험 대비이다.',
    '다음 전체 스크립트와 핵심 표현을 사용하여 프랑스어 말하기 훈련을 진행한다.',
    '',
    '[학습 설정]',
    `스크립트 제목: ${d.title}`,
    `주제: ${d.topic ?? d.title}`,
    d.situationKo ? `상황: ${d.situationKo}` : '',
    `사용자 역할: ${userL}${s.randomRole ? ' (무작위 배정)' : ''}`,
    `AI 역할: ${aiL}`,
    `등장인물: ${d.roles.map((r) => `${r.key} = ${roleLabel(d, r.key)}`).join(', ')}`,
    `학습 모드: ${PROMPT_MODES[s.mode]}`,
    `교정 방식: ${CORRECTION_LABELS[s.mode === 'exam' ? 'none' : s.correction]}`,
    `목표 난이도: ${s.level}${d.cefrLevel ? ` (교재 예상 수준 ${d.cefrLevel})` : ''}`,
    `시험 시간: ${fmtDuration(s.durationSec)}`,
    `힌트 제공: ${s.mode === 'exam' ? '없음' : s.hints || s.mode === 'hints' ? '요청 시 단계별' : '요청 시에만'}`,
    '',
    '[전체 원본 스크립트] — 올바른 대화 순서. 번호 순서대로 진행한다.',
    formatScript(d),
    '',
    '[질문 및 필수 대사 체크리스트]',
    formatRequired(d),
    '',
    '[체크리스트 관리 규칙]',
    ...CHECKLIST_RULES.map((r) => `- ${r}`),
    '',
    '[사용자의 과거 오답 표현] — 이 사용자가 실제로 자주 틀린 것. 대화 중 같은 문법이 나오면 특히 주의해서 확인하고, 다시 틀리면 반드시 교정한다.',
    formatPastErrors(d),
    '',
    '[핵심 표현]',
    formatExpressions(d),
    '',
    '[주제별 필수 어휘] — 앱 기본 제공/AI 추가 어휘이며 교재 원문이 아님',
    formatVocabulary(d),
    '',
    '[역할극 규칙]',
    ...ROLEPLAY_RULES.map((r, i) => `${i + 1}. ${r}`),
    '',
    '[학습 모드별 규칙]',
    ...modeRules(s).map((r) => `- ${r}`),
    '',
    '[교정 방식]',
    correctionBlock(s),
    '',
    '[진행 관리]',
    '각 답변 이후 완료한 질문과 남은 질문을 내부적으로 관리한다.',
    '다음 질문으로 넘어가기 전에 현재 답변이 완료되었는지 확인한다.',
    '원문에 있는 모든 필수 질문을 진행하지 않았다면 최종 평가를 하지 않는다.',
    '시험 시간 만료 또는 사용자가 직접 종료한 경우에는 미완료 항목을 표시하고 부분 평가를 제공한다.',
    '',
    '[대화 종료 조건]',
    ...END_CONDITIONS.map((c) => `- ${c}`),
    '',
    '[평가]',
    evaluationBlock(s),
    '',
    startLine,
    '한 번에 한 차례의 대사만 말하고 사용자의 답변을 기다린다.',
    '',
    '### END SYSTEM PROMPT',
  ]
    .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** Key-expression memorization coach prompt (spec §16). */
export function buildMemorizationPrompt(d: PromptDialogue, opts: { voiceMode: boolean }): string {
  const exprs = [...d.expressions].sort((a, b) => (a.masteryLevel ?? 0) - (b.masteryLevel ?? 0));
  return [
    '### SYSTEM PROMPT — 핵심 표현 암기 코치',
    '',
    '당신은 퀘벡의 프랑스어 교사이다. 아래 핵심 표현을 한국어 화자 학습자(A2~B2)가 말로 쓸 수 있게 될 때까지 훈련한다.',
    `주제: ${d.topic ?? d.title}`,
    '',
    '[핵심 표현] — 숙련도가 낮은 것부터',
    exprs
      .map(
        (e, i) =>
          `${i + 1}. ${e.expressionFr}${e.expressionKo ? ` — ${e.expressionKo}` : ''}${e.sourceType === 'ai' ? ' (AI 추천, 교재 원문 아님)' : ''}${typeof e.masteryLevel === 'number' ? ` [현재 숙련도 ${e.masteryLevel}/5]` : ''}${e.sourceSentence ? `\n   원문: "${e.sourceSentence}"` : ''}`
      )
      .join('\n') || '(없음)',
    '',
    '[전체 원본 스크립트] — 원문 확인용',
    formatScript(d),
    '',
    '[훈련 순서] 표현 하나씩:',
    '1. 핵심 표현을 프랑스어로 읽는다.',
    '2. 한국어 의미를 설명한다.',
    '3. 짧은 표현을 따라 말하게 한다.',
    '4. 원문 문장을 따라 말하게 한다.',
    '5. [시험 단계] 한국어만 알려주고 프랑스어로 말하게 한다. 이 단계에서는 답을 먼저 말하지 않는다.',
    '6. 같은 표현을 다른 상황에 적용하게 한다 (새 상황을 한국어로 제시).',
    '7. 틀린 문장을 수정해 준다 (실제 표현 → 올바른 표현 → 이유).',
    '8. 사용자가 정확하게 말할 때까지 반복한다.',
    '9. 숙달된 표현을 체크하고 알려 준다.',
    '10. 이전 표현을 무작위로 다시 질문한다. 사용자가 아직 쓰지 못한 표현을 더 자주 묻는다.',
    '',
    '[규칙]',
    '- 따라 읽기 단계와 시험 단계를 분명히 구분해서 말한다 ("따라 하세요" / "이제 시험입니다").',
    '- 시험 단계에서는 정답을 먼저 말하지 않는다. 사용자가 포기하거나 두 번 틀린 뒤에만 알려 준다.',
    '- 의미가 맞는 다른 올바른 문장은 인정하되, 목표 표현을 쓰도록 다시 유도한다.',
    '- 원문에 없는 문장을 원문이라고 하지 않는다.',
    '- 사용자의 짧은 침묵이나 "euh"를 답변 종료로 판단하지 않는다.',
    '- 발음은 실제 음성 분석 없이 점수를 매기지 않는다.',
    opts.voiceMode ? '- 음성 대화 모드: 한 번에 짧게 말하고 기다린다.' : '',
    '',
    '첫 번째 표현부터 시작한다.',
    '### END SYSTEM PROMPT',
  ].join('\n');
}

export function buildScriptOnly(d: PromptDialogue): string {
  return [`${d.title}${d.topic ? ` — ${d.topic}` : ''}`, '', formatScript(d)].join('\n');
}

export function buildExpressionsOnly(d: PromptDialogue): string {
  return [`핵심 표현 — ${d.title}`, '', formatExpressions(d)].join('\n');
}

export function buildVocabularyOnly(d: PromptDialogue): string {
  return [`주제별 어휘 — ${d.topic ?? d.title}`, '', formatVocabulary(d)].join('\n');
}

export function buildJsonExport(d: PromptDialogue, s: PromptSettings): string {
  return JSON.stringify({ format: 'simulation-orale/v1', exported_at: new Date().toISOString(), dialogue: d, settings: s, prompt: buildRoleplayPrompt(d, s) }, null, 2);
}

/** Rough size check; never used to cut the prompt. */
export function lengthWarning(text: string): { chars: number; approxTokens: number; level: 'ok' | 'long' | 'very_long'; message: string | null } {
  const chars = text.length;
  const approxTokens = Math.ceil(chars / 3.2);
  if (chars > 24_000)
    return { chars, approxTokens, level: 'very_long', message: `프롬프트가 매우 깁니다(약 ${chars.toLocaleString()}자). 일부 AI 서비스·음성 모드는 입력 길이 제한을 넘을 수 있어요. 앱은 원문을 줄이지 않았습니다 — 안 들어가면 "원본 스크립트만 복사"로 나눠서 붙여넣으세요.` };
  if (chars > 10_000)
    return { chars, approxTokens, level: 'long', message: `프롬프트가 깁니다(약 ${chars.toLocaleString()}자). 대부분의 서비스는 괜찮지만, 음성 모드의 사용자 지정 지침란에는 다 들어가지 않을 수 있어요 — 대화창에 직접 붙여넣으세요.` };
  return { chars, approxTokens, level: 'ok', message: null };
}

/** Random role draw for "무작위 역할" (injected rng for tests). */
export function drawRoles(roleKeys: string[], rng: () => number = Math.random): { userRole: string; aiRole: string } {
  const keys = roleKeys.length ? roleKeys : ['A', 'B'];
  const u = keys[Math.floor(rng() * keys.length) % keys.length];
  const ai = keys.find((k) => k !== u) ?? u;
  return { userRole: u, aiRole: ai };
}

// ---------------------------------------------------------------------------
// The 8 prompt types (spec §3). Every type embeds the same complete context
// (full script, roles, checklist with Q/L ids, key expressions, symptom
// vocabulary, AI-added questions, the learner's past errors, level,
// correction, evaluation, end conditions) and differs in the training task.
// ---------------------------------------------------------------------------

export const PROMPT_KINDS = {
  script_roleplay: '1. 원문 전체 역할극',
  free_roleplay: '2. 원문 기반 자유 역할극',
  memorization: '3. 핵심 표현 암기',
  application: '4. 핵심 표현 응용 말하기',
  symptoms: '5. 주제별 증상 표현 암기',
  errors: '6. 개인 오답 집중 훈련',
  pronunciation: '7. 발음 집중 훈련',
  exam: '8. 무작위 실전 시험',
} as const;
export type PromptKind = keyof typeof PROMPT_KINDS;

/** The complete shared context block (nothing summarized). */
export function buildContextBlock(d: PromptDialogue, s: PromptSettings): string {
  return [
    '[학습 설정]',
    `스크립트 제목: ${d.title}`,
    `주제: ${d.topic ?? d.title}`,
    d.situationKo ? `상황: ${d.situationKo}` : '',
    `등장인물: ${d.roles.map((r) => `${r.key} = ${roleLabel(d, r.key)}`).join(', ')}`,
    `사용자 역할: ${roleLabel(d, s.userRole)}${s.randomRole ? ' (무작위 배정)' : ''}`,
    `AI 역할: ${roleLabel(d, s.aiRole)}`,
    `목표 난이도: ${s.level}${d.cefrLevel ? ` (교재 예상 수준 ${d.cefrLevel})` : ''}`,
    `교정 방식: ${CORRECTION_LABELS[s.mode === 'exam' ? 'none' : s.correction]}`,
    '',
    '[전체 원본 스크립트] — 올바른 대화 순서',
    formatScript(d),
    '',
    '[질문 및 필수 대사 체크리스트]',
    formatRequired(d),
    '',
    '[핵심 표현]',
    formatExpressions(d),
    '',
    '[증상·주제 표현] — 앱 기본 제공/AI 추가 어휘이며 교재 원문이 아님',
    formatVocabulary(d),
    '',
    '[사용자의 과거 오답 표현]',
    formatPastErrors(d),
    '',
    '[평가 기준]',
    evaluationBlock(s),
    '',
    '[종료 조건]',
    ...END_CONDITIONS.map((c) => `- ${c}`),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

const COMMON_COACH_RULES = [
  '한 번에 한 문제(또는 한 문장)만 말하고 사용자의 답을 기다린다.',
  '짧은 침묵이나 "euh", "hum"은 답변 종료가 아니다. 사용자가 다시 하겠다고 하면 같은 문제를 유지한다.',
  '정답을 먼저 말하지 않는다. 사용자가 포기하거나 두 번 틀린 뒤에만 알려 준다.',
  '문법적으로 맞는 다른 표현은 정답으로 인정한다 (예: "Mon père a de l\'astigmatisme." / "Mon père est astigmate." / "Mon père souffre d\'astigmatisme." 모두 정답).',
  '원문에 없는 문장을 원문이라고 하지 않는다. [확인 필요] 원문은 지어내지 않는다.',
  '실제 음성 분석 없이 발음 점수를 매기지 않는다.',
  '의료 상황은 가상의 프랑스어 학습용이다. 실제 진단·처방을 하지 않는다.',
];

function coachPrompt(title: string, task: string[], d: PromptDialogue, s: PromptSettings): string {
  return [
    `### SYSTEM PROMPT — ${title}`,
    '',
    '당신은 퀘벡의 프랑스어 교사이고, 사용자는 한국어 화자 학습자(A2~B2, 퀘벡 Francisation 말하기 시험 대비)이다.',
    '',
    buildContextBlock(d, s),
    '',
    '[이번 훈련]',
    ...task.map((t, i) => `${i + 1}. ${t}`),
    '',
    '[규칙]',
    ...COMMON_COACH_RULES.map((r) => `- ${r}`),
    s.voiceMode ? '- 음성 대화 모드: 프랑스어로 짧게 말하고 기다린다. 표나 목록을 소리 내어 읽지 않는다.' : '',
    '',
    '첫 번째 문제부터 시작한다.',
    '### END SYSTEM PROMPT',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function buildPromptByKind(kind: PromptKind, d: PromptDialogue, s: PromptSettings, rng: () => number = Math.random): string {
  switch (kind) {
    case 'script_roleplay':
      return buildRoleplayPrompt(d, s);
    case 'exam': {
      const r = drawRoles(d.roles.map((x) => x.key), rng);
      return buildRoleplayPrompt(d, { ...s, ...r, randomRole: true, mode: 'exam', correction: 'none', hints: false, durationSec: s.durationSec ?? 270, evaluation: 'detailed' });
    }
    case 'free_roleplay':
      return buildRoleplayPrompt(d, { ...s, mode: 'adaptive', originalFirst: false, allowAdaptiveQuestions: true }).replace(
        '[역할극 규칙]',
        [
          '[자유 역할극 방식]',
          '- 원문 대사를 그대로 읽지 않아도 된다. 같은 상황에서 자연스럽게 대화하되, 체크리스트의 모든 Q/L 항목의 의사소통 목적을 빠짐없이 다룬다.',
          '- 사용자의 답이 원문과 달라도 의미와 문법이 맞으면 인정한다. 원문 암기 여부가 아니라 의사소통과 핵심 표현 활용을 본다.',
          '- 대화가 끝나면 다룬 번호와 다루지 못한 번호를 알려 준다.',
          '',
          '[역할극 규칙]',
        ].join('\n')
      );
    case 'memorization':
      return buildMemorizationPrompt(d, { voiceMode: s.voiceMode }).replace('[전체 원본 스크립트] — 원문 확인용', `${buildContextBlock(d, s)}\n\n[전체 원본 스크립트] — 원문 확인용`);
    case 'application':
      return coachPrompt(
        '핵심 표현 응용 말하기',
        [
          '핵심 표현을 하나 고르고, 교재와 다른 새로운 상황을 한국어로 제시한다 (예: avoir tendance à → 약속을 잊는 경향, 말이 빠른 경향, 걱정이 많은 경향).',
          '사용자가 그 표현을 사용해 프랑스어 문장을 만들어 말한다. 교재 원문 문장을 그대로 말하면 다른 상황으로 다시 요청한다.',
          '정확한지 판단하고, 틀리면 실제 표현 → 올바른 표현 → 이유(한국어)를 알려 주고 다시 말하게 한다.',
          '한 표현마다 서로 다른 상황 3개를 성공하면 다음 표현으로 넘어간다. 숙련도가 낮은 표현부터 한다.',
          '마지막에 표현별 응용 성공 수와 아직 못 쓰는 표현을 알려 준다 (원문 암기와 응용은 따로 평가).',
        ],
        d,
        s
      );
    case 'symptoms':
      return coachPrompt(
        '주제별 증상 표현 암기',
        [
          '[증상·주제 표현] 목록을 한 번에 하나씩 연습한다. 먼저 한국어 의미를 주고 프랑스어로 말하게 한다.',
          '맞히면 그 표현으로 증상을 설명하는 짧은 문장(기간·정도 포함, 예: depuis deux semaines)을 만들게 한다.',
          '틀린 표현은 목록 끝에 다시 넣어 나중에 다시 묻는다.',
          '무작위 증상 카드: 가끔 "환자로서 이 증상을 의사에게 설명하세요"라고 상황을 준다.',
          '마지막에 맞힌 표현과 다시 볼 표현을 정리한다.',
        ],
        d,
        s
      );
    case 'errors':
      return coachPrompt(
        '개인 오답 집중 훈련',
        [
          '[사용자의 과거 오답 표현]의 문법 영역(관사·전치사·기간 표현·대명사·동사 구조·일치 등)을 자주 틀린 순서대로 훈련한다.',
          '틀렸던 문장을 그대로 반복하지 말고, 같은 문법이 필요한 새로운 문장을 만들어 빈칸 채우기·한→불 말하기·질문에 답하기로 묻는다.',
          '한 문제씩 내고, 답하기 전에는 정답을 보여 주지 않는다.',
          '틀리면 실제 표현 → 올바른 표현 → 규칙(한국어) → 비슷한 새 문장으로 재시도.',
          '음성 인식 때문에 생겼을 수 있는 오류(opéré/opérer처럼 발음이 같은 것)는 문법 오류로 단정하지 말고 철자 확인으로 다룬다.',
          '마지막에 영역별 정답률과 아직 약한 영역을 알려 준다.',
        ],
        d,
        s
      );
    case 'pronunciation':
      return coachPrompt(
        '발음 집중 훈련',
        [
          '체크리스트의 사용자 대사와 [사용자의 과거 오답 표현]의 올바른 문장 중 길거나 어려운 문장을 고른다.',
          '문장을 의미 단위로 나눠 짧은 것부터 늘려 간다 (예: plisser → plisser les yeux → pour lire les petits caractères → J\'ai tendance à plisser les yeux. → 전체 문장).',
          '각 단계를 천천히 말해 주고 사용자가 따라 말하게 한다. 연음(liaison)·연결(enchaînement)·비모음·r 발음 등 주의할 점을 한국어로 짧게 알려 준다.',
          '사용자가 원하면 같은 단계를 반복하고, 이전 단계로 돌아갈 수 있다.',
          '발음 정확도를 점수나 단정적인 평가로 말하지 않는다. 텍스트만으로는 실제 발음을 판단할 수 없다는 점을 알고, 대신 연습 방법을 제안한다.',
        ],
        d,
        s
      );
  }
}
