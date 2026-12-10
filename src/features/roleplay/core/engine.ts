// State-managed role-play engine (spec §13). NOT a free AI chat: the script
// decides what the AI says next, and completion is tracked per line and per
// required question. Pure functions over a serializable state, so the state
// can be stored in roleplay_sessions.state and resumed after a refresh.
//
// Invariants (tested in engine.test.ts):
//   * an AI question is completed only when the learner actually answers it
//     (asking it is not enough);
//   * hesitation-only input ("euh", "hum") and "attendez, je recommence"
//     never count as an answer and never advance;
//   * the dialogue can only finish as 'completed' when no required item is
//     left -- an "end" request from anyone (incl. an AI) is refused otherwise;
//   * stopping early or running out of time is allowed but recorded as
//     'stopped' / 'time_up' with the unfinished items listed;
//   * required lines that are NOT questions (exam instructions, results,
//     treatment explanations, closing) are tracked too: an AI line counts
//     only once it was fully spoken, a learner line only once answered --
//     finishing the question list alone never ends the dialogue;
//   * while the learner repeats a corrected sentence (practice hold) nothing
//     moves on and no new question starts.

import { classifyUtterance, memorizationScore, splitSelfCorrection, compareAnswer, type AnswerMatch } from './textMatch';
import type { RoleplayMode } from '../types';

export interface EngineTurn {
  id: string;
  sequence: number;
  speakerKey: string;
  text: string;
  translationKo: string | null;
  isQuestion: boolean;
  required: boolean;
  importance: number;
  learned: boolean;
  /** AI-added lines are practice material, never required script lines */
  sourceType?: 'original' | 'ai';
}

export interface EngineQuestion {
  id: string;
  sequence: number;
  turnId: string | null;
  askerKey: string | null;
  purposeKo: string;
  questionFr: string | null;
  required: boolean;
  sourceType: 'original' | 'ai';
}

/** One stop in the run order: a script line, or an AI-added question + the learner's free answer slot. */
export type Slot =
  | { kind: 'turn'; turnId: string }
  | { kind: 'extra_ai'; questionId: string }
  | { kind: 'extra_user'; questionId: string };

export type Scope = { type: 'all' } | { type: 'from'; turnId: string } | { type: 'difficult' } | { type: 'unfinished' };

export interface AnswerRecord {
  slotIndex: number;
  turnId: string | null;
  questionIds: string[];
  text: string;
  hintLevel: number;
  at: number;
  memorization: number | null;
  /** the learner repaired the sentence mid-way ("…, pardon, …"); text = the repaired sentence */
  selfCorrected?: boolean;
  /** answer to an original line, an adapted AI line, or an AI-added question (= a new situation) */
  contextKind?: 'original' | 'adapted' | 'extra';
}

export interface RoleplayState {
  version: 1;
  dialogueId: string;
  userRole: string;
  aiRole: string;
  mode: RoleplayMode;
  slots: Slot[];
  cursor: number;
  currentTurnId: string | null;
  currentQuestionId: string | null;
  completedTurnIds: string[];
  completedQuestionIds: string[];
  requiredQuestionIds: string[];
  /** required script lines (questions or not) in this run; optional for states saved before it existed */
  requiredTurnIds?: string[];
  skippedQuestionIds: string[];
  /** asked by the AI, waiting for the learner's answer */
  pendingQuestionIds: string[];
  attemptedExpressionIds: string[];
  masteredExpressionIds: string[];
  hintUsage: Record<string, number>;
  answers: AnswerRecord[];
  status: 'active' | 'completed' | 'stopped' | 'time_up';
  /** past the last line, jumping between unfinished required items */
  revisiting?: boolean;
  /** after a correction: the learner is repeating `target`; the run does not move on until released */
  practiceHold?: { slotIndex: number; target: string; attempts: number; lastMatch: AnswerMatch | null } | null;
  /** adaptive mode: replacement AI lines, keyed by turn id */
  adapted: Record<string, { fr: string; ko: string }>;
  extras: Record<string, { fr: string; ko: string; purposeKo: string }>;
  startedAt: number;
  elapsedMs: number;
}

export interface DialogueForEngine {
  id: string;
  turns: EngineTurn[];
  questions: EngineQuestion[];
}

function isUserTurn(t: EngineTurn, userRole: string) {
  return t.speakerKey === userRole;
}

/** Which script lines to run for a scope. Partial scopes keep the AI line right before each selected learner line for context. */
export function buildSlots(d: DialogueForEngine, userRole: string, scope: Scope): Slot[] {
  const turns = [...d.turns].sort((a, b) => a.sequence - b.sequence);
  let keep: Set<string>;
  if (scope.type === 'all') keep = new Set(turns.map((t) => t.id));
  else if (scope.type === 'from') {
    const i = Math.max(0, turns.findIndex((t) => t.id === scope.turnId));
    keep = new Set(turns.slice(i).map((t) => t.id));
  } else {
    const pick = turns.filter((t) => isUserTurn(t, userRole) && (scope.type === 'difficult' ? t.importance >= 3 : !t.learned));
    keep = new Set();
    for (const p of pick) {
      const idx = turns.indexOf(p);
      const prev = turns[idx - 1];
      if (prev && !isUserTurn(prev, userRole)) keep.add(prev.id);
      keep.add(p.id);
    }
  }
  return turns.filter((t) => keep.has(t.id)).map((t) => ({ kind: 'turn', turnId: t.id }) as Slot);
}

export function createState(
  d: DialogueForEngine,
  opts: { userRole: string; aiRole: string; mode: RoleplayMode; scope?: Scope; includeAiQuestions?: boolean; now?: number }
): RoleplayState {
  const slots = buildSlots(d, opts.userRole, opts.scope ?? { type: 'all' });
  const inRun = new Set(slots.map((s) => (s.kind === 'turn' ? s.turnId : '')));
  const required = d.questions.filter((q) => q.required && q.sourceType === 'original' && q.turnId && inRun.has(q.turnId)).map((q) => q.id);
  const requiredTurns = d.turns.filter((t) => t.required && (t.sourceType ?? 'original') === 'original' && inRun.has(t.id) && t.text.trim()).map((t) => t.id);
  const state: RoleplayState = {
    version: 1,
    dialogueId: d.id,
    userRole: opts.userRole,
    aiRole: opts.aiRole,
    mode: opts.mode,
    slots,
    cursor: 0,
    currentTurnId: null,
    currentQuestionId: null,
    completedTurnIds: [],
    completedQuestionIds: [],
    requiredQuestionIds: required,
    requiredTurnIds: requiredTurns,
    skippedQuestionIds: [],
    pendingQuestionIds: [],
    attemptedExpressionIds: [],
    masteredExpressionIds: [],
    hintUsage: {},
    answers: [],
    status: 'active',
    adapted: {},
    extras: {},
    startedAt: opts.now ?? Date.now(),
    elapsedMs: 0,
  };
  // AI-added practice items run AFTER all original lines (spec: originals first)
  if (opts.includeAiQuestions) {
    const extras = d.questions.filter((q) => q.sourceType === 'ai' && q.questionFr);
    return addExtraQuestions(
      state,
      extras.map((q) => ({ id: q.id, fr: q.questionFr!, ko: '', purposeKo: q.purposeKo, required: q.required })),
      d
    );
  }
  return sync(state, d);
}

/** Appends AI-asked follow-up questions (adaptive mode / AI-added items) after the original script. */
export function addExtraQuestions(
  state: RoleplayState,
  extras: { id: string; fr: string; ko: string; purposeKo: string; required?: boolean }[],
  d?: DialogueForEngine
): RoleplayState {
  const s = clone(state);
  for (const e of extras) {
    if (s.extras[e.id]) continue;
    s.extras[e.id] = { fr: e.fr, ko: e.ko, purposeKo: e.purposeKo };
    s.slots.push({ kind: 'extra_ai', questionId: e.id }, { kind: 'extra_user', questionId: e.id });
    if (e.required !== false) s.requiredQuestionIds.push(e.id);
  }
  return d ? sync(s, d) : s;
}

function clone(s: RoleplayState): RoleplayState {
  return JSON.parse(JSON.stringify(s)) as RoleplayState;
}

/** Recompute current_turn_id / current_question_id from the cursor. */
function sync(s: RoleplayState, d: DialogueForEngine): RoleplayState {
  const slot = s.slots[s.cursor];
  s.currentTurnId = slot?.kind === 'turn' ? slot.turnId : null;
  if (!slot) s.currentQuestionId = null;
  else if (slot.kind === 'turn') s.currentQuestionId = d.questions.find((q) => q.turnId === slot.turnId)?.id ?? s.pendingQuestionIds[s.pendingQuestionIds.length - 1] ?? null;
  else s.currentQuestionId = slot.questionId;
  return s;
}

export function remainingRequired(s: RoleplayState): string[] {
  const done = new Set(s.completedQuestionIds);
  return s.requiredQuestionIds.filter((id) => !done.has(id));
}

/** Required script lines (statements included) not delivered yet. */
export function remainingRequiredLines(s: RoleplayState): string[] {
  const done = new Set(s.completedTurnIds);
  return (s.requiredTurnIds ?? []).filter((id) => !done.has(id));
}

export type Step =
  | { kind: 'ai'; slotIndex: number; turnId: string | null; questionId: string | null; text: string; textKo: string | null; speakerKey: string; adapted: boolean }
  | { kind: 'user'; slotIndex: number; turnId: string | null; questionIds: string[]; expected: string | null; expectedKo: string | null; free: boolean }
  | { kind: 'end' };

/** What happens now. Past the last slot, unfinished required items are revisited before the end is reached. */
export function currentStep(s: RoleplayState, d: DialogueForEngine): Step {
  if (s.status !== 'active') return { kind: 'end' };
  const slot = s.slots[s.cursor];
  if (!slot) return { kind: 'end' };
  if (slot.kind === 'extra_ai') {
    const e = s.extras[slot.questionId];
    return { kind: 'ai', slotIndex: s.cursor, turnId: null, questionId: slot.questionId, text: e.fr, textKo: e.ko || null, speakerKey: s.aiRole, adapted: true };
  }
  if (slot.kind === 'extra_user') {
    return { kind: 'user', slotIndex: s.cursor, turnId: null, questionIds: [slot.questionId], expected: null, expectedKo: null, free: true };
  }
  const t = d.turns.find((x) => x.id === slot.turnId);
  if (!t) return { kind: 'end' };
  if (isUserTurn(t, s.userRole)) {
    const own = d.questions.filter((q) => q.turnId === t.id).map((q) => q.id);
    return { kind: 'user', slotIndex: s.cursor, turnId: t.id, questionIds: [...new Set([...s.pendingQuestionIds, ...own])], expected: t.text, expectedKo: t.translationKo, free: false };
  }
  const ad = s.adapted[t.id];
  return {
    kind: 'ai',
    slotIndex: s.cursor,
    turnId: t.id,
    questionId: d.questions.find((q) => q.turnId === t.id)?.id ?? null,
    text: ad?.fr ?? t.text,
    textKo: ad?.ko ?? t.translationKo,
    speakerKey: t.speakerKey,
    adapted: !!ad,
  };
}

function isUserSlotOf(s: RoleplayState, d: DialogueForEngine, slot: Slot | undefined) {
  return !!slot && (slot.kind === 'extra_user' || (slot.kind === 'turn' && d.turns.find((x) => x.id === slot.turnId)?.speakerKey === s.userRole));
}

/**
 * The next slot index to visit after `from`: the next slot, or (past the end)
 * the first slot that still has an unfinished required question or line. A
 * learner line is revisited from the AI line just before it, so it is asked
 * again in context.
 */
function nextCursor(s: RoleplayState, d: DialogueForEngine, from: number): number {
  if (!s.revisiting && from + 1 < s.slots.length) return from + 1;
  const leftQ = new Set(remainingRequired(s));
  const leftT = new Set(remainingRequiredLines(s));
  const open = (slot: Slot | undefined) => {
    if (!slot) return false;
    if (slot.kind !== 'turn') return leftQ.has(slot.questionId);
    return leftT.has(slot.turnId) || d.questions.some((q) => q.turnId === slot.turnId && leftQ.has(q.id));
  };
  // revisiting: right after re-asking, go to the learner's answer line
  const nx = s.slots[from + 1];
  if (s.revisiting && isUserSlotOf(s, d, nx) && (s.pendingQuestionIds.length > 0 || open(nx))) return from + 1;
  if (!leftQ.size && !leftT.size) {
    s.revisiting = false;
    return s.slots.length;
  }
  s.revisiting = true;
  for (let i = 0; i < s.slots.length; i++) {
    if (!open(s.slots[i])) continue;
    const prev = s.slots[i - 1];
    if (isUserSlotOf(s, d, s.slots[i]) && prev && !isUserSlotOf(s, d, prev)) return i - 1;
    return i;
  }
  return s.slots.length;
}

/** The AI finished speaking the current AI line. AI questions become pending; AI statements are done. */
export function aiSpoke(state: RoleplayState, d: DialogueForEngine): RoleplayState {
  const step = currentStep(state, d);
  if (step.kind !== 'ai') return state;
  const s = clone(state);
  if (step.turnId && !s.completedTurnIds.includes(step.turnId)) s.completedTurnIds.push(step.turnId);
  const t = step.turnId ? d.turns.find((x) => x.id === step.turnId) : null;
  const qids = step.turnId ? d.questions.filter((q) => q.turnId === step.turnId).map((q) => q.id) : step.questionId ? [step.questionId] : [];
  // A line that expects a reply: a question, or anything followed by a learner line in this run.
  const nextSlot = s.slots[s.cursor + 1];
  const isUserSlot = (slot: Slot | undefined) => isUserSlotOf(s, d, slot);
  const nextIsUser = isUserSlot(nextSlot);
  const userLater = s.slots.slice(s.cursor + 1).some(isUserSlot);
  for (const id of qids) {
    if (s.completedQuestionIds.includes(id)) continue;
    const isQuestion = t ? t.isQuestion : true;
    if (nextIsUser || (isQuestion && userLater)) {
      // asked: completed only once the learner answers (spec 13.2)
      if (!s.pendingQuestionIds.includes(id)) s.pendingQuestionIds.push(id);
    } else {
      // a statement with no reply slot (e.g. the closing line), or a question nobody can answer in this run
      s.completedQuestionIds.push(id);
    }
  }
  s.cursor = nextCursor(s, d, s.cursor);
  return sync(s, d);
}

export type SubmitResult =
  | { kind: 'ignored_filler' }
  | { kind: 'retry' }
  | { kind: 'meta_question' }
  | { kind: 'ask_original' }
  | { kind: 'ask_alternative' }
  /** practice hold: the learner repeated the corrected sentence -- compared, nothing recorded as an answer, no move */
  | { kind: 'practice'; state: RoleplayState; match: AnswerMatch }
  | { kind: 'accepted'; state: RoleplayState; record: AnswerRecord; attemptNo: number };

/**
 * The learner's answer for the current learner slot. Records it and marks
 * the line + the questions it answers as completed, but does NOT move on --
 * advance() does, so the UI can hold the question for a retry after a
 * correction.
 */
export function submitAnswer(state: RoleplayState, d: DialogueForEngine, input: { text: string; hintLevel?: number; now?: number }): SubmitResult {
  const step = currentStep(state, d);
  if (step.kind !== 'user') return { kind: 'ignored_filler' };
  const intent = classifyUtterance(input.text);
  if (intent === 'filler') return { kind: 'ignored_filler' };
  if (intent === 'retry') return { kind: 'retry' };
  if (intent === 'ask_original') return { kind: 'ask_original' };
  if (intent === 'ask_alternative') return { kind: 'ask_alternative' };
  if (intent === 'meta_question') return { kind: 'meta_question' };
  const repaired = splitSelfCorrection(input.text);
  if (state.practiceHold && state.practiceHold.slotIndex === step.slotIndex) {
    const s = clone(state);
    const match = compareAnswer(repaired.text, s.practiceHold!.target);
    s.practiceHold = { ...s.practiceHold!, attempts: s.practiceHold!.attempts + 1, lastMatch: match };
    return { kind: 'practice', state: s, match };
  }
  const s = clone(state);
  const prevAi = s.slots[step.slotIndex - 1];
  const contextKind: AnswerRecord['contextKind'] = step.free ? 'extra' : prevAi?.kind === 'turn' && s.adapted[prevAi.turnId] ? 'adapted' : 'original';
  const record: AnswerRecord = {
    slotIndex: step.slotIndex,
    turnId: step.turnId,
    questionIds: step.questionIds,
    text: repaired.text,
    hintLevel: input.hintLevel ?? s.hintUsage[step.turnId ?? `x:${step.questionIds[0]}`] ?? 0,
    at: input.now ?? Date.now(),
    memorization: step.expected ? memorizationScore(repaired.text, step.expected) : null,
    selfCorrected: repaired.selfCorrected,
    contextKind,
  };
  s.answers.push(record);
  if (step.turnId && !s.completedTurnIds.includes(step.turnId)) s.completedTurnIds.push(step.turnId);
  for (const id of step.questionIds) {
    if (!s.completedQuestionIds.includes(id)) s.completedQuestionIds.push(id);
    s.skippedQuestionIds = s.skippedQuestionIds.filter((x) => x !== id);
  }
  s.pendingQuestionIds = s.pendingQuestionIds.filter((id) => !step.questionIds.includes(id));
  const attemptNo = s.answers.filter((a) => a.slotIndex === step.slotIndex).length;
  return { kind: 'accepted', state: sync(s, d), record, attemptNo };
}

/** After a correction: hold the current learner line while the learner repeats `target`. */
export function holdForPractice(state: RoleplayState, d: DialogueForEngine, target: string): RoleplayState {
  const step = currentStep(state, d);
  if (step.kind !== 'user' || !target.trim()) return state;
  return { ...clone(state), practiceHold: { slotIndex: step.slotIndex, target: target.trim(), attempts: 0, lastMatch: null } };
}

/** The learner chose to move on: ends the practice hold (the answer itself was already recorded). */
export function releaseHold(state: RoleplayState): RoleplayState {
  if (!state.practiceHold) return state;
  return { ...clone(state), practiceHold: null };
}

/**
 * Move on from a learner slot that has been answered. Refused while a
 * practice hold is active -- release it explicitly (the learner's choice).
 */
export function advance(state: RoleplayState, d: DialogueForEngine): RoleplayState {
  const step = currentStep(state, d);
  if (step.kind === 'end') return state;
  if (state.practiceHold) return state;
  if (step.kind === 'user' && !state.answers.some((a) => a.slotIndex === step.slotIndex)) return state; // unanswered: use skip()
  const s = clone(state);
  s.cursor = nextCursor(s, d, s.cursor);
  return sync(s, d);
}

/** Skip the current learner line: its questions are NOT completed (listed as skipped, revisited at the end). */
export function skip(state: RoleplayState, d: DialogueForEngine): RoleplayState {
  const step = currentStep(state, d);
  if (step.kind === 'end') return state;
  const s = clone(state);
  s.practiceHold = null;
  if (step.kind === 'user') {
    for (const id of step.questionIds) if (!s.completedQuestionIds.includes(id) && !s.skippedQuestionIds.includes(id)) s.skippedQuestionIds.push(id);
    // a skipped question must not be "answered" by the learner's next, unrelated line
    s.pendingQuestionIds = s.pendingQuestionIds.filter((id) => !step.questionIds.includes(id));
  }
  // skipping does not resolve anything, so a pure "next" past the end must not loop forever on the same slot
  const next = s.cursor + 1 < s.slots.length ? s.cursor + 1 : nextCursor(s, d, s.cursor);
  s.cursor = next === s.cursor ? s.slots.length : next;
  return sync(s, d);
}

export function goBack(state: RoleplayState, d: DialogueForEngine): RoleplayState {
  if (state.cursor <= 0) return state;
  const s = clone(state);
  s.practiceHold = null;
  s.cursor -= 1;
  // re-asking an AI question re-opens it as pending (it was not answered again yet)
  return sync(s, d);
}

export function restart(state: RoleplayState, d: DialogueForEngine, now = Date.now()): RoleplayState {
  return sync(
    {
      ...clone(state),
      cursor: 0,
      completedTurnIds: [],
      completedQuestionIds: [],
      skippedQuestionIds: [],
      pendingQuestionIds: [],
      hintUsage: {},
      answers: [],
      status: 'active',
      revisiting: false,
      practiceHold: null,
      startedAt: now,
      elapsedMs: 0,
    },
    d
  );
}

export function takeHint(state: RoleplayState, d: DialogueForEngine): RoleplayState {
  const step = currentStep(state, d);
  if (step.kind !== 'user') return state;
  const s = clone(state);
  const key = step.turnId ?? `x:${step.questionIds[0]}`;
  s.hintUsage[key] = Math.min(4, (s.hintUsage[key] ?? 0) + 1);
  return s;
}

export type FinishReason = 'complete' | 'ai_requested' | 'user_stop' | 'time_up';

/**
 * Ending the dialogue. 'complete' and 'ai_requested' succeed only when no
 * required item is left; the learner stopping or the exam timer can always
 * end it, recorded as partial with the unfinished items.
 */
export function requestFinish(
  state: RoleplayState,
  reason: FinishReason,
  now = Date.now()
): { ok: boolean; state: RoleplayState; remaining: string[]; remainingLines: string[] } {
  const remaining = remainingRequired(state);
  const remainingLines = remainingRequiredLines(state);
  if ((reason === 'complete' || reason === 'ai_requested') && (remaining.length > 0 || remainingLines.length > 0)) return { ok: false, state, remaining, remainingLines };
  const s = clone(state);
  s.practiceHold = null;
  s.status = reason === 'user_stop' ? 'stopped' : reason === 'time_up' ? 'time_up' : 'completed';
  s.elapsedMs = Math.max(s.elapsedMs, now - s.startedAt);
  return { ok: true, state: s, remaining, remainingLines };
}

/** Role swap = a fresh run of the same scope with the roles exchanged. */
export function swapRoles(state: RoleplayState, d: DialogueForEngine, now = Date.now()): RoleplayState {
  return createState(d, { userRole: state.aiRole, aiRole: state.userRole, mode: state.mode, now });
}

export function progress(s: RoleplayState) {
  const total = s.requiredQuestionIds.length;
  const done = s.requiredQuestionIds.filter((id) => s.completedQuestionIds.includes(id)).length;
  const lineIds = s.requiredTurnIds ?? [];
  const linesDone = lineIds.filter((id) => s.completedTurnIds.includes(id)).length;
  return {
    total,
    done,
    remaining: total - done,
    rate: total ? done / total : 0,
    lines: { total: lineIds.length, done: linesDone, remaining: lineIds.length - linesDone, rate: lineIds.length ? linesDone / lineIds.length : 0 },
  };
}

/** Stored state may come from an older build or be malformed: accept only a well-formed v1 state. */
export function parseState(raw: unknown): RoleplayState | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<RoleplayState>;
  if (s.version !== 1 || !Array.isArray(s.slots) || typeof s.cursor !== 'number' || !Array.isArray(s.requiredQuestionIds)) return null;
  return s as RoleplayState;
}
