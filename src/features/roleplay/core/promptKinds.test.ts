import { describe, expect, it } from 'vitest';
import { PROMPT_KINDS, buildChecklist, buildPromptByKind, type PromptDialogue, type PromptKind, type PromptSettings } from './promptBuilder';
import { OPTOMETRY_LINES, OPTOMETRY_ROLES } from './fixtures/optometry';

const PD: PromptDialogue = {
  title: "Chez l'optométriste",
  topic: "Chez l'optométriste",
  situationKo: '시력 검사 예약',
  cefrLevel: 'B1',
  roles: OPTOMETRY_ROLES,
  turns: OPTOMETRY_LINES.map((l, i) => ({ sequence: i + 1, speakerKey: l.speaker, originalText: l.fr, correctedText: null, translationKo: l.ko, sourceType: 'original', needsVerification: false })),
  questions: [
    ...OPTOMETRY_LINES.flatMap((l, i) => (l.purpose && l.question ? [{ sequence: i + 1, purposeKo: l.purpose, turnSequence: i + 1, questionFr: null, askerKey: l.speaker, required: true, sourceType: 'original' as const }] : [])),
    { sequence: 99, purposeKo: '응용: 운전 습관', turnSequence: null, questionFr: 'Vous conduisez souvent la nuit ?', askerKey: 'A', required: false, sourceType: 'ai' },
  ],
  expressions: [{ expressionFr: 'avoir tendance à + infinitif', expressionKo: '~하는 경향이 있다', structure: null, sourceSentence: OPTOMETRY_LINES[3].fr, sourceType: 'original', masteryLevel: 1 }],
  vocabulary: [{ section: 'symptom', textFr: 'voir flou', textKo: '흐릿하게 보이다' }],
  pastErrors: [{ wrong: 'Je ne porte plus des lentilles.', right: 'Je ne porte plus de lentilles.', areaKo: '부정문의 de', count: 3 }],
};
const PS: PromptSettings = {
  userRole: 'B',
  aiRole: 'A',
  mode: 'guided',
  level: 'B1',
  durationSec: 270,
  correction: 'important',
  hints: true,
  originalFirst: true,
  allowAdaptiveQuestions: true,
  extraExpressions: false,
  evaluation: 'detailed',
  voiceMode: true,
};

describe('checklist ids', () => {
  const c = buildChecklist(PD);
  it('every original question gets Q01…, every other required line L01…, AI items X01…', () => {
    const q = c.filter((x) => x.kind === 'question');
    const l = c.filter((x) => x.kind === 'line');
    expect(q.map((x) => x.id)).toEqual(q.map((_, i) => `Q${String(i + 1).padStart(2, '0')}`));
    expect(q).toHaveLength(OPTOMETRY_LINES.filter((x) => x.purpose && x.question).length);
    // all 27 lines are covered: by a question or by a line item
    expect(q.length + l.length).toBe(OPTOMETRY_LINES.length);
    expect(l.some((x) => x.text.includes('examen de la vue'))).toBe(true);
    expect(l.some((x) => x.text.includes('une goutte dans chaque'))).toBe(true);
    expect(c.find((x) => x.kind === 'extra')?.id).toBe('X01');
  });
});

describe.each(Object.keys(PROMPT_KINDS) as PromptKind[])('prompt type %s', (kind) => {
  const p = buildPromptByKind(kind, PD, PS, () => 0.1);
  it('contains the full context the spec lists', () => {
    for (const l of OPTOMETRY_LINES) expect(p).toContain(l.fr); // full script, every line, no truncation
    expect(p).toContain('Optométriste'); // characters
    expect(p).toMatch(/사용자 역할: /);
    expect(p).toMatch(/AI 역할: /);
    expect(p).toContain('Q01');
    expect(p).toContain('L01');
    expect(p).toContain('avoir tendance à'); // key expressions
    expect(p).toContain('voir flou'); // symptom expressions
    expect(p).toContain('Vous conduisez souvent la nuit ?'); // AI-added applied question, labelled
    expect(p).toContain('AI가 추가한 것으로 교재 원문이 아님');
    expect(p).toContain('Je ne porte plus de lentilles.'); // past errors
    expect(p).toMatch(/난이도: (A2|B1|B2)/);
    expect(p).toContain('교정 방식');
    expect(p).toContain('문법 정확성: 20점'); // evaluation criteria
    expect(p).toContain('Lnn) 처리'); // end conditions
    expect(p).toContain('발음 점수');
  });
});

describe('type-specific content', () => {
  it('exam: random roles, no hints, no correction', () => {
    const p = buildPromptByKind('exam', PD, PS, () => 0.9);
    expect(p).toContain('(무작위 배정)');
    expect(p).toContain('힌트 제공: 없음');
    expect(p).toContain('교정하지 않음 (시험 모드)');
  });
  it('script role-play keeps the checklist rules that prevent ending early', () => {
    const p = buildPromptByKind('script_roleplay', PD, PS);
    expect(p).toContain('하나라도 남아 있으면 종료하거나 평가하지 말고');
    expect(p).toContain('질문을 말한 것만으로는 완료가 아니다');
  });
  it('the other types each carry their own task', () => {
    expect(buildPromptByKind('free_roleplay', PD, PS)).toContain('[자유 역할극 방식]');
    expect(buildPromptByKind('application', PD, PS)).toContain('교재와 다른 새로운 상황');
    expect(buildPromptByKind('symptoms', PD, PS)).toContain('무작위 증상 카드');
    expect(buildPromptByKind('errors', PD, PS)).toContain('틀렸던 문장을 그대로 반복하지 말고');
    expect(buildPromptByKind('pronunciation', PD, PS)).toContain('plisser les yeux');
    expect(buildPromptByKind('memorization', PD, PS)).toContain('[시험 단계]');
  });
});
