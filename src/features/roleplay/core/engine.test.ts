import { describe, expect, it } from 'vitest';
import {
  advance,
  aiSpoke,
  createState,
  currentStep,
  goBack,
  parseState,
  progress,
  remainingRequired,
  requestFinish,
  skip,
  submitAnswer,
  swapRoles,
  takeHint,
  type DialogueForEngine,
  type RoleplayState,
} from './engine';

// A = optométriste (asks), B = patient (answers). Last line is the AI's closing statement.
const D: DialogueForEngine = {
  id: 'd1',
  turns: [
    { id: 't1', sequence: 1, speakerKey: 'A', text: "Qu'est-ce qui vous amène aujourd'hui ?", translationKo: '무슨 일로 오셨나요?', isQuestion: true, required: true, importance: 2, learned: false },
    { id: 't2', sequence: 2, speakerKey: 'B', text: "J'ai tendance à plisser les yeux pour lire.", translationKo: '읽을 때 눈을 찡그려요.', isQuestion: false, required: true, importance: 3, learned: false },
    { id: 't3', sequence: 3, speakerKey: 'A', text: 'Depuis combien de temps ?', translationKo: '언제부터요?', isQuestion: true, required: true, importance: 2, learned: false },
    { id: 't4', sequence: 4, speakerKey: 'B', text: 'Depuis deux semaines.', translationKo: '2주 전부터요.', isQuestion: false, required: true, importance: 2, learned: true },
    { id: 't5', sequence: 5, speakerKey: 'B', text: "Est-ce que c'est grave ?", translationKo: '심각한가요?', isQuestion: true, required: true, importance: 2, learned: false },
    { id: 't6', sequence: 6, speakerKey: 'A', text: "Non, ce n'est pas grave. Au revoir.", translationKo: '아니요. 안녕히 가세요.', isQuestion: false, required: true, importance: 1, learned: false },
  ],
  questions: [
    { id: 'q1', sequence: 1, turnId: 't1', askerKey: 'A', purposeKo: '방문 이유', questionFr: null, required: true, sourceType: 'original' },
    { id: 'q2', sequence: 2, turnId: 't3', askerKey: 'A', purposeKo: '기간', questionFr: null, required: true, sourceType: 'original' },
    { id: 'q3', sequence: 3, turnId: 't5', askerKey: 'B', purposeKo: '환자 질문', questionFr: null, required: true, sourceType: 'original' },
    { id: 'q4', sequence: 4, turnId: 't6', askerKey: 'A', purposeKo: '마무리', questionFr: null, required: true, sourceType: 'original' },
    { id: 'qx', sequence: 5, turnId: null, askerKey: 'A', purposeKo: '가족력 (AI 추가)', questionFr: 'Y a-t-il des problèmes de vue dans votre famille ?', required: true, sourceType: 'ai' },
  ],
};

function start(extra = false): RoleplayState {
  return createState(D, { userRole: 'B', aiRole: 'A', mode: 'guided', includeAiQuestions: extra, now: 0 });
}

function answer(s: RoleplayState, text: string): RoleplayState {
  const r = submitAnswer(s, D, { text, now: 1 });
  if (r.kind !== 'accepted') throw new Error(`not accepted: ${r.kind}`);
  return advance(r.state, D);
}

function runAll(s: RoleplayState): RoleplayState {
  for (let guard = 0; guard < 50; guard++) {
    const step = currentStep(s, D);
    if (step.kind === 'end') return s;
    s = step.kind === 'ai' ? aiSpoke(s, D) : answer(s, 'Oui, je réponds à la question.');
  }
  throw new Error('loop');
}

describe('role-play engine: question completion (Test 3)', () => {
  it('asking a question does not complete it; only the learner answer does', () => {
    let s = start();
    expect(currentStep(s, D)).toMatchObject({ kind: 'ai', turnId: 't1' });
    s = aiSpoke(s, D);
    expect(s.completedQuestionIds).not.toContain('q1');
    expect(s.pendingQuestionIds).toEqual(['q1']);
    expect(currentStep(s, D)).toMatchObject({ kind: 'user', turnId: 't2', questionIds: ['q1'] });
    s = answer(s, "J'ai du mal à lire les petits caractères.");
    expect(s.completedQuestionIds).toContain('q1');
    expect(s.pendingQuestionIds).toEqual([]);
  });

  it('refuses to complete (even when an AI asks to end) while required questions remain', () => {
    let s = start();
    s = aiSpoke(s, D);
    s = answer(s, 'Je vois mal de près.');
    const early = requestFinish(s, 'ai_requested');
    expect(early.ok).toBe(false);
    expect(early.state.status).toBe('active');
    expect(early.remaining).toEqual(['q2', 'q3', 'q4']);
    expect(requestFinish(s, 'complete').ok).toBe(false);
  });

  it('completes only after every required item, including the learner question and the closing line', () => {
    const s = runAll(start());
    expect(remainingRequired(s)).toEqual([]);
    expect(progress(s)).toMatchObject({ total: 4, done: 4 });
    const fin = requestFinish(s, 'complete');
    expect(fin.ok).toBe(true);
    expect(fin.state.status).toBe('completed');
  });

  it('user stop / time up end the session as partial and report what is left', () => {
    let s = aiSpoke(start(), D);
    const stop = requestFinish(s, 'user_stop');
    expect(stop.ok).toBe(true);
    expect(stop.state.status).toBe('stopped');
    expect(stop.remaining).toContain('q1');
    s = aiSpoke(start(), D);
    expect(requestFinish(s, 'time_up').state.status).toBe('time_up');
  });

  it('a skipped question stays open, is not answered by the next unrelated line, and is revisited before the end', () => {
    let s = aiSpoke(start(), D); // asks q1
    s = skip(s, D); // skip t2 without answering
    expect(s.skippedQuestionIds).toContain('q1');
    expect(s.pendingQuestionIds).not.toContain('q1');
    s = aiSpoke(s, D); // asks q2
    s = answer(s, 'Depuis un mois.'); // answers q2 only
    expect(s.completedQuestionIds).toContain('q2');
    expect(s.completedQuestionIds).not.toContain('q1');
    s = answer(s, "Est-ce que c'est grave ?"); // t5 (learner's question)
    s = aiSpoke(s, D); // closing line -> past the end, but q1 is still open
    const step = currentStep(s, D);
    expect(step).toMatchObject({ kind: 'ai', turnId: 't1' }); // revisit asks q1 again
    s = aiSpoke(s, D);
    s = answer(s, 'Je plisse les yeux.');
    expect(remainingRequired(s)).toEqual([]);
    expect(currentStep(s, D).kind).toBe('end');
  });

  it('AI-added questions run after the originals and also need an answer', () => {
    let s = start(true);
    expect(s.requiredQuestionIds).toContain('qx');
    // originals first
    expect(s.slots.slice(-2)).toEqual([
      { kind: 'extra_ai', questionId: 'qx' },
      { kind: 'extra_user', questionId: 'qx' },
    ]);
    for (let i = 0; i < 20; i++) {
      const step = currentStep(s, D);
      if (step.kind === 'ai' && step.questionId === 'qx') break;
      s = step.kind === 'ai' ? aiSpoke(s, D) : answer(s, 'Oui.');
    }
    expect(requestFinish(s, 'complete').ok).toBe(false);
    s = aiSpoke(s, D);
    expect(currentStep(s, D)).toMatchObject({ kind: 'user', free: true, expected: null });
    s = answer(s, 'Oui, mon père a de la myopie.');
    expect(requestFinish(s, 'complete').ok).toBe(true);
  });
});

describe('role-play engine: no premature turn-taking (Test 4)', () => {
  it('hesitations and retry requests are not answers and do not advance', () => {
    let s = aiSpoke(start(), D);
    for (const t of ['euh', 'Euh... hum', 'mm', 'hmm', '  ', 'bon euh']) expect(submitAnswer(s, D, { text: t }).kind).toBe('ignored_filler');
    expect(submitAnswer(s, D, { text: 'Attendez, je recommence.' }).kind).toBe('retry');
    expect(submitAnswer(s, D, { text: '다시 말할게요' }).kind).toBe('retry');
    expect(submitAnswer(s, D, { text: '"plisser"는 어떻게 발음해요?' }).kind).toBe('meta_question');
    expect(s.completedQuestionIds).toEqual([]);
    expect(currentStep(s, D)).toMatchObject({ kind: 'user', turnId: 't2' });
    // advance() without an answer does nothing
    expect(advance(s, D)).toBe(s);
  });

  it('a submitted answer is held (no auto-advance) so the learner can retry the same question', () => {
    let s = aiSpoke(start(), D);
    const r1 = submitAnswer(s, D, { text: 'Je plie les yeux.' });
    expect(r1.kind).toBe('accepted');
    s = (r1 as Extract<typeof r1, { kind: 'accepted' }>).state;
    expect(currentStep(s, D)).toMatchObject({ kind: 'user', turnId: 't2' });
    const r2 = submitAnswer(s, D, { text: 'Je plisse les yeux.' });
    expect(r2.kind === 'accepted' && r2.attemptNo).toBe(2);
  });
});

describe('role-play engine: roles (Test 6)', () => {
  it('swapping roles makes the AI speak the other speaker’s lines', () => {
    const s = start();
    expect(currentStep(s, D)).toMatchObject({ kind: 'ai', speakerKey: 'A' });
    const swapped = swapRoles(s, D, 0);
    expect(swapped.userRole).toBe('A');
    expect(swapped.aiRole).toBe('B');
    // now the learner says t1, the AI says t2
    expect(currentStep(swapped, D)).toMatchObject({ kind: 'user', turnId: 't1' });
    let t = answer(swapped, "Qu'est-ce qui vous amène ?");
    expect(currentStep(t, D)).toMatchObject({ kind: 'ai', turnId: 't2', speakerKey: 'B', text: "J'ai tendance à plisser les yeux pour lire." });
    t = aiSpoke(t, D);
    expect(currentStep(t, D)).toMatchObject({ kind: 'user', turnId: 't3' });
  });
});

describe('role-play engine: scopes, hints, persistence', () => {
  it('unfinished scope keeps the AI line before each unlearned learner line', () => {
    const s = createState(D, { userRole: 'B', aiRole: 'A', mode: 'guided', scope: { type: 'unfinished' } });
    // t4 is learned -> t3/t4 dropped; t5 has no AI line before it (t4 is B)
    expect(s.slots.map((x) => (x.kind === 'turn' ? x.turnId : x.kind))).toEqual(['t1', 't2', 't5']);
    expect(s.requiredQuestionIds).toEqual(['q1', 'q3']);
  });

  it('counts hints per line up to level 4 and records them with the answer', () => {
    let s = aiSpoke(start(), D);
    for (let i = 0; i < 6; i++) s = takeHint(s, D);
    expect(s.hintUsage.t2).toBe(4);
    const r = submitAnswer(s, D, { text: 'Je plisse les yeux.' });
    expect(r.kind === 'accepted' && r.record.hintLevel).toBe(4);
  });

  it('records a memorization score against the textbook line (separate from communication)', () => {
    const s = aiSpoke(start(), D);
    const exact = submitAnswer(s, D, { text: "J'ai tendance à plisser les yeux pour lire." });
    const other = submitAnswer(s, D, { text: 'Je ne vois pas bien les petites lettres.' });
    expect(exact.kind === 'accepted' && exact.record.memorization).toBe(1);
    expect(other.kind === 'accepted' && other.record.memorization!).toBeLessThan(0.3);
  });

  it('state survives JSON round trip (refresh/resume) and rejects malformed state', () => {
    let s = aiSpoke(start(), D);
    s = answer(s, 'Je vois flou.');
    const restored = parseState(JSON.parse(JSON.stringify(s)));
    expect(restored).toEqual(s);
    expect(currentStep(restored!, D)).toEqual(currentStep(s, D));
    expect(parseState({ version: 2 })).toBeNull();
    expect(parseState(null)).toBeNull();
  });

  it('goBack returns to the previous line', () => {
    let s = aiSpoke(start(), D);
    s = goBack(s, D);
    expect(currentStep(s, D)).toMatchObject({ kind: 'ai', turnId: 't1' });
  });
});
