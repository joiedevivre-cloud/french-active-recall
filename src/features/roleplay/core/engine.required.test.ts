// Spec §8/§9: a full optometry role-play must reach every required question
// AND every required non-question line before it can finish; utterances that
// are not answers keep the current question; a correction holds the run.
import { describe, expect, it } from 'vitest';
import {
  advance,
  aiSpoke,
  createState,
  currentStep,
  holdForPractice,
  progress,
  releaseHold,
  remainingRequired,
  remainingRequiredLines,
  requestFinish,
  skip,
  submitAnswer,
  type RoleplayState,
} from './engine';
import { OPTOMETRY_LINES, optometryEngineDialogue, turnId } from './fixtures/optometry';
import { classifyUtterance, splitSelfCorrection } from './textMatch';

const d = optometryEngineDialogue();
const start = () => createState(d, { userRole: 'B', aiRole: 'A', mode: 'guided', now: 0 });

/** Plays the dialogue: AI lines are spoken in full, the learner says the textbook line. Returns the AI lines heard. */
function playToEnd(s: RoleplayState, opts: { skipAiTurn?: string } = {}) {
  const heard: string[] = [];
  for (let guard = 0; guard < 200; guard++) {
    const step = currentStep(s, d);
    if (step.kind === 'end') break;
    if (step.kind === 'ai') {
      if (opts.skipAiTurn && step.turnId === opts.skipAiTurn && !heard.includes(step.text)) {
        s = skip(s, d); // learner pressed "next" while the AI line was cut off
        opts = {};
        continue;
      }
      heard.push(step.text);
      s = aiSpoke(s, d);
    } else {
      const r = submitAnswer(s, d, { text: step.expected ?? 'Oui.' });
      if (r.kind !== 'accepted') throw new Error(`unexpected ${r.kind}`);
      s = advance(r.state, d);
    }
  }
  return { s, heard };
}

describe('full optometry role-play (patient = learner)', () => {
  it('covers all 17 checklist items and every required line, then finishes', () => {
    const s0 = start();
    expect(s0.requiredQuestionIds).toHaveLength(OPTOMETRY_LINES.filter((l) => l.purpose).length);
    expect(s0.requiredTurnIds).toHaveLength(OPTOMETRY_LINES.length);
    const { s, heard } = playToEnd(s0);
    expect(remainingRequired(s)).toEqual([]);
    expect(remainingRequiredLines(s)).toEqual([]);
    expect(heard).toEqual(OPTOMETRY_LINES.filter((l) => l.speaker === 'A').map((l) => l.fr));
    const p = progress(s);
    expect(p.rate).toBe(1);
    expect(p.lines.rate).toBe(1);
    expect(requestFinish(s, 'complete').ok).toBe(true);
  });

  it('an explanation line that was cut off is NOT done: finish is refused, then the line is replayed', () => {
    const treatment = turnId(OPTOMETRY_LINES.findIndex((l) => l.purpose === '치료 방법'));
    const first = playToEnd(start(), { skipAiTurn: treatment });
    // the replay happened inside playToEnd (revisit); check the refusal on a state stopped right after the skip
    let s = start();
    for (let guard = 0; guard < 200; guard++) {
      const step = currentStep(s, d);
      if (step.kind === 'ai' && step.turnId === treatment) {
        s = skip(s, d);
        break;
      }
      if (step.kind === 'ai') s = aiSpoke(s, d);
      else if (step.kind === 'user') {
        const r = submitAnswer(s, d, { text: step.expected! });
        if (r.kind === 'accepted') s = advance(r.state, d);
      }
    }
    expect(remainingRequiredLines(s)).toContain(treatment);
    // an AI (or anyone) asking to end is refused while a required line is left -- even with all questions done later
    const r = requestFinish(s, 'ai_requested');
    expect(r.ok).toBe(false);
    expect(r.remainingLines).toContain(treatment);
    // full run with the skip: the skipped line is heard at the end and the run completes
    expect(first.heard[first.heard.length - 1]).toBe(OPTOMETRY_LINES.find((l) => l.purpose === '치료 방법')!.fr);
    expect(remainingRequiredLines(first.s)).toEqual([]);
    expect(requestFinish(first.s, 'complete').ok).toBe(true);
  });

  it('a skipped learner line is asked again in context (AI line first) before the end', () => {
    let s = start();
    s = aiSpoke(s, d); // "qu'est-ce qui vous amène"
    s = skip(s, d); // learner skips their answer
    let guard = 0;
    while (currentStep(s, d).kind !== 'end' && guard++ < 200) {
      const step = currentStep(s, d);
      if (step.kind === 'ai') s = aiSpoke(s, d);
      else if (step.kind === 'user') {
        const r = submitAnswer(s, d, { text: step.expected! });
        if (r.kind === 'accepted') s = advance(r.state, d);
      }
      if (guard === 60) break;
    }
    expect(remainingRequired(s)).toEqual([]);
    expect(remainingRequiredLines(s)).toEqual([]);
    expect(s.answers.some((a) => a.turnId === turnId(1))).toBe(true);
  });
});

describe('utterances that must not end the current question (spec §8)', () => {
  const atFirstAnswer = () => aiSpoke(start(), d);

  it.each([
    ['euh', 'ignored_filler'],
    ['hum… euh', 'ignored_filler'],
    ['attendez, je recommence', 'retry'],
    ['다시 말할게요', 'retry'],
    ['교재에서는 뭐라고 해요?', 'ask_original'],
    ["c'est quoi la phrase du livre ?", 'ask_original'],
    ['다른 자연스러운 표현은 없어요?', 'ask_alternative'],
    ['comment le dire autrement ?', 'ask_alternative'],
    ['vois flou는 무슨 뜻이에요?', 'meta_question'],
  ])('%s -> %s, state unchanged', (text, kind) => {
    const s = atFirstAnswer();
    const r = submitAnswer(s, d, { text });
    expect(r.kind).toBe(kind);
    expect(currentStep(s, d).kind).toBe('user');
    expect(s.answers).toHaveLength(0);
  });

  it('a long answer with a pause is one answer (end-of-answer is decided by the input, not by the engine)', () => {
    const s = atFirstAnswer();
    const r = submitAnswer(s, d, { text: 'Bonjour. Je viens parce que… je vois flou de loin.' });
    expect(r.kind).toBe('accepted');
    if (r.kind !== 'accepted') return;
    expect(currentStep(r.state, d).kind).toBe('user'); // submit never moves on by itself
  });

  it('a mid-sentence self-correction keeps the repaired sentence and counts it', () => {
    let s = start();
    for (let i = 0; i < 18; i++) {
      const step = currentStep(s, d);
      if (step.kind === 'ai') s = aiSpoke(s, d);
      else if (step.kind === 'user') {
        if (step.turnId === turnId(9)) break; // "Mon père a de l'astigmatisme."
        const r = submitAnswer(s, d, { text: step.expected! });
        if (r.kind === 'accepted') s = advance(r.state, d);
      }
    }
    const r = submitAnswer(s, d, { text: 'Mon père a de la, pardon, de l’astigmatisme.' });
    expect(r.kind).toBe('accepted');
    if (r.kind !== 'accepted') return;
    expect(r.record.selfCorrected).toBe(true);
    expect(r.record.text).toBe('Mon père a de l’astigmatisme.');
    expect(r.record.memorization).toBeGreaterThan(0.9);
  });

  it('practice hold: repeating the corrected sentence is compared, recorded nowhere, and never moves on', () => {
    let s = atFirstAnswer();
    const r = submitAnswer(s, d, { text: 'Je viens parce que je vois flou de la loin.' });
    if (r.kind !== 'accepted') throw new Error('expected accepted');
    s = holdForPractice(r.state, d, 'Je viens parce que je vois flou de loin.');
    expect(advance(s, d)).toBe(s); // refused while holding
    const p1 = submitAnswer(s, d, { text: 'je vois flou de la loin' });
    expect(p1.kind).toBe('practice');
    if (p1.kind !== 'practice') return;
    expect(p1.match).toBe('wrong');
    const p2 = submitAnswer(p1.state, d, { text: 'Je viens parce que je vois flou de loin.' });
    if (p2.kind !== 'practice') throw new Error('expected practice');
    expect(p2.match).toBe('exact');
    expect(p2.state.answers).toHaveLength(1); // only the real answer
    expect(currentStep(p2.state, d).kind).toBe('user');
    const moved = advance(releaseHold(p2.state), d);
    expect(currentStep(moved, d).kind).toBe('ai'); // the learner chose to move on
  });

  it('classifies a plain French answer as an answer, including ones starting with "Non"', () => {
    expect(classifyUtterance("Non, je n'en porte plus.")).toBe('answer');
    expect(classifyUtterance('Oui, je porte des lunettes depuis dix ans.')).toBe('answer');
  });

  it('self-correction parsing', () => {
    expect(splitSelfCorrection("J'ai mal les yeux, pardon, j'ai mal aux yeux.")).toEqual({ text: "j'ai mal aux yeux.", selfCorrected: true });
    expect(splitSelfCorrection('Je porte des lentilles depuis de deux, je veux dire, depuis deux ans.')).toEqual({ text: 'Je porte des lentilles depuis deux ans.', selfCorrected: true });
    expect(splitSelfCorrection("Non, je n'en porte plus.")).toEqual({ text: "Non, je n'en porte plus.", selfCorrected: false });
    expect(splitSelfCorrection('Je préfère plutôt le matin.').selfCorrected).toBe(false);
    // French spacing before ? ! is the learner's own text and stays as typed
    expect(splitSelfCorrection('Est-ce que je dois revenir pour un contrôle ?')).toEqual({ text: 'Est-ce que je dois revenir pour un contrôle ?', selfCorrected: false });
    expect(splitSelfCorrection('Je porte des lunettes depuis de dix, pardon, depuis dix ans !').text).toBe('Je porte des lunettes depuis dix ans !');
  });
});
