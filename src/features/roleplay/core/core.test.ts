import { describe, expect, it } from 'vitest';
import { buildUpLadder, compareAnswer, isFillerOnly, isRetryIntent, memorizationScore, shouldAutoSubmit } from './textMatch';
import {
  buildExpressionsOnly,
  buildJsonExport,
  buildMemorizationPrompt,
  buildRoleplayPrompt,
  buildScriptOnly,
  drawRoles,
  lengthWarning,
  type PromptDialogue,
  type PromptSettings,
} from './promptBuilder';
import { applyMasteryEvent, isResolved, nextReview, type MasteryCounters } from './mastery';
import { runPlaylist, sortFrenchVoices, assignRoleVoices, type PlaylistItem } from './ttsPlaylist';
import { blankExpression, COMMON_ERRORS, expressionCore, multipleChoice, orderQuiz, prepositionQuiz } from './quiz';
import { computeStats } from './stats';
import { sanitizeEvaluation, verbatimCheck } from '../../../../supabase/functions/_shared/roleplay';
import { flattenSeed, suggestCategory } from '../thematicSeed';

// ---------------------------------------------------------------------------
// Test 4: live speech end-of-answer
// ---------------------------------------------------------------------------
describe('turn-taking helpers (Test 4)', () => {
  it('never auto-submits hesitations, and waits longer on an unfinished sentence', () => {
    expect(isFillerOnly('Euh... hum, mmm')).toBe(true);
    expect(isFillerOnly("J'ai mal")).toBe(false);
    expect(shouldAutoSubmit({ text: 'euh', lastSpeechAt: 0, now: 60_000, silenceMs: 2000 })).toBe(false);
    // finished sentence: submit after the silence
    expect(shouldAutoSubmit({ text: "J'ai mal aux yeux depuis deux semaines", lastSpeechAt: 0, now: 1500, silenceMs: 2000 })).toBe(false);
    expect(shouldAutoSubmit({ text: "J'ai mal aux yeux depuis deux semaines", lastSpeechAt: 0, now: 2000, silenceMs: 2000 })).toBe(true);
    // pause in the middle ("... parce que", "... euh") -> twice the silence
    expect(shouldAutoSubmit({ text: "J'ai mal aux yeux parce que", lastSpeechAt: 0, now: 3000, silenceMs: 2000 })).toBe(false);
    expect(shouldAutoSubmit({ text: "J'ai mal aux yeux parce que", lastSpeechAt: 0, now: 4000, silenceMs: 2000 })).toBe(true);
    expect(shouldAutoSubmit({ text: "J'ai l'impression de euh", lastSpeechAt: 0, now: 3500, silenceMs: 2000 })).toBe(false);
    expect(shouldAutoSubmit({ text: 'Attendez, je recommence', lastSpeechAt: 0, now: 60_000, silenceMs: 2000 })).toBe(false);
  });

  it('retry intent only for short meta phrases, not for real answers that contain the words', () => {
    expect(isRetryIntent('Attendez, je recommence')).toBe(true);
    expect(isRetryIntent('encore une fois')).toBe(true);
    expect(isRetryIntent("Attendez, j'ai oublié de dire que mon père a aussi de l'astigmatisme depuis son enfance")).toBe(false);
  });

  it('memorization score and typed answer comparison', () => {
    expect(memorizationScore('euh je porte des lentilles', 'Je porte des lentilles.')).toBe(1);
    expect(compareAnswer("j'ai tendance a plisser les yeux", "J'ai tendance à plisser les yeux.")).toBe('close');
    expect(compareAnswer("J'ai tendance à plisser les yeux", "J'ai tendance à plisser les yeux.")).toBe('exact');
    expect(compareAnswer('Je mange une pomme', "J'ai tendance à plisser les yeux.")).toBe('wrong');
  });

  it('pronunciation ladder goes from the word to the full sentence using only real text', () => {
    const s = "J'ai remarqué que j'ai tendance à plisser les yeux pour lire les petits caractères.";
    const ladder = buildUpLadder(s, 'plisser', 'avoir tendance à + infinitif');
    expect(ladder[0]).toBe('plisser');
    expect(ladder[ladder.length - 1]).toBe(s.replace(/\.$/, ''));
    for (const step of ladder) expect(s.toLowerCase()).toContain(step.toLowerCase());
    for (let i = 1; i < ladder.length; i++) expect(ladder[i].length).toBeGreaterThanOrEqual(ladder[i - 1].length);
  });
});

// ---------------------------------------------------------------------------
// Test 2: full prompt
// ---------------------------------------------------------------------------
const PD: PromptDialogue = {
  title: "L'examen de la vue",
  topic: "Chez l'optométriste",
  situationKo: '시력 검사 상황',
  cefrLevel: 'B1',
  roles: [
    { key: 'A', name: 'Optométriste', role_label: 'Optométriste' },
    { key: 'B', name: 'Patient', role_label: 'Patient' },
  ],
  turns: Array.from({ length: 40 }, (_, i) => ({
    sequence: i + 1,
    speakerKey: i % 2 ? 'B' : 'A',
    originalText: `Ligne originale numéro ${i + 1} du manuel.`,
    correctedText: i === 3 ? 'Ligne corrigée 4.' : null,
    translationKo: `번역 ${i + 1}`,
    sourceType: 'original' as const,
    needsVerification: i === 7,
  })),
  questions: [
    { sequence: 1, purposeKo: '방문 이유 확인', turnSequence: 1, questionFr: null, askerKey: 'A', required: true, sourceType: 'original' },
    { sequence: 2, purposeKo: '증상 지속 기간', turnSequence: 3, questionFr: null, askerKey: 'A', required: true, sourceType: 'original' },
    { sequence: 3, purposeKo: '가족력 (추가)', turnSequence: null, questionFr: 'Avez-vous des antécédents familiaux ?', askerKey: 'A', required: false, sourceType: 'ai' },
  ],
  expressions: [
    { expressionFr: 'avoir tendance à + infinitif', expressionKo: '~하는 경향이 있다', structure: 'avoir tendance à + inf.', sourceSentence: "J'ai tendance à plisser les yeux.", sourceType: 'original' },
    { expressionFr: 'en fin de journée', expressionKo: '하루가 끝날 무렵', structure: null, sourceSentence: null, sourceType: 'ai' },
  ],
  vocabulary: [{ section: 'symptom', textFr: 'avoir les yeux secs', textKo: '눈이 건조하다' }],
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
  allowAdaptiveQuestions: false,
  extraExpressions: true,
  evaluation: 'detailed',
  voiceMode: true,
};

describe('external AI prompt (Test 2)', () => {
  const p = buildRoleplayPrompt(PD, PS);
  it('contains the WHOLE original script, never truncated', () => {
    for (const t of PD.turns) expect(p).toContain(t.originalText!);
    expect(p).toContain('(교정: Ligne corrigée 4.)');
    expect(p).toContain('[확인 필요]');
    expect(p).toContain('번역 40');
  });
  it('contains every question, the roles, key expressions, correction rules, evaluation and end conditions', () => {
    expect(p).toContain('방문 이유 확인');
    expect(p).toContain('증상 지속 기간');
    expect(p).toContain('Avez-vous des antécédents familiaux ?');
    expect(p).toMatch(/AI가 추가한 것으로 교재 원문이 아님/);
    expect(p).toContain('사용자 역할: Patient');
    expect(p).toContain('AI 역할: Optométriste');
    expect(p).toContain('avoir tendance à + infinitif');
    expect(p).toContain('(AI 추천)');
    expect(p).toContain('[교정 방식]');
    expect(p).toContain('왜 틀렸는지');
    expect(p).toContain('문법 정확성: 20점');
    expect(p).toContain('발음 점수를 임의로 평가하지 않는다');
    expect(p).toContain('[대화 종료 조건]');
    expect(p).toContain('필수 질문이 남아 있으면 대화를 종료하지 않는다.');
    expect(p).toContain('4분 30초');
    expect(p).toContain('### END SYSTEM PROMPT');
  });
  it('exam prompt disables hints and corrections; memorization prompt separates repeat and test phases', () => {
    const exam = buildRoleplayPrompt(PD, { ...PS, mode: 'exam' });
    expect(exam).toContain('교정 방식: 교정하지 않음 (시험 모드)');
    expect(exam).toContain('힌트 제공: 없음');
    const memo = buildMemorizationPrompt(PD, { voiceMode: false });
    expect(memo).toContain('[시험 단계]');
    expect(memo).toContain('정답을 먼저 말하지 않는다');
    for (const t of PD.turns) expect(memo).toContain(t.originalText!);
  });
  it('script/expression copies and JSON export carry the full data', () => {
    expect(buildScriptOnly(PD).split('\n').filter((l) => /^\d+\./.test(l))).toHaveLength(40);
    expect(buildExpressionsOnly(PD)).toContain('en fin de journée');
    const json = JSON.parse(buildJsonExport(PD, PS));
    expect(json.dialogue.turns).toHaveLength(40);
    expect(json.prompt).toBe(p);
  });
  it('warns about length but leaves the text alone; random roles draw both sides', () => {
    expect(lengthWarning('x'.repeat(30_000)).level).toBe('very_long');
    expect(lengthWarning('short').message).toBeNull();
    expect(drawRoles(['A', 'B'], () => 0.9)).toEqual({ userRole: 'B', aiRole: 'A' });
    expect(drawRoles(['A', 'B'], () => 0.1)).toEqual({ userRole: 'A', aiRole: 'B' });
  });
});

// ---------------------------------------------------------------------------
// Test 5 (server guard part) + Test 9
// ---------------------------------------------------------------------------
describe('provenance & evaluation guards (Tests 5, 9)', () => {
  it('flags pasted-text turns that are not really in the source', () => {
    const src = "A : Bonjour, qu'est-ce qui vous amène ?\nB : J’ai tendance à plisser les yeux.";
    const flags = verbatimCheck(src, [
      { original_text: "Bonjour, qu'est-ce qui vous amène ?" },
      { original_text: "J'ai tendance à plisser les yeux." }, // curly vs straight apostrophe is the same text
      { original_text: "J'ai souvent tendance à plisser les yeux." }, // "improved" by the AI -> not original
      { original_text: null, illegible: true },
    ]);
    expect(flags).toEqual([false, false, true, true]);
  });

  it('never outputs a pronunciation score without acoustic analysis, and no level on thin evidence', () => {
    const raw = {
      evidence_sufficient: false,
      criteria: {
        grammar: { score: 15, max: 20, comment_ko: '' },
        vocabulary: { score: 25, max: 20, comment_ko: '' },
        comprehension: { score: 18, max: 20, comment_ko: '' },
        fluency: { score: 10, max: 15, comment_ko: '' },
        interaction: { score: 12, max: 15, comment_ko: '' },
        pronunciation: { score: 9, max: 10, comment_ko: '좋아요' },
      },
      cefr_estimate: 'B2',
      quebec_scale_estimate: 8,
    };
    const ev = sanitizeEvaluation(raw, { acousticAnalysis: false });
    expect(ev.criteria.pronunciation.score).toBeNull();
    expect(ev.criteria.pronunciation.comment_ko).toMatch(/평가하지 않았습니다/);
    expect(ev.criteria.vocabulary.score).toBe(20); // clamped
    expect(ev.total).toEqual({ score: 75, max: 90 }); // pronunciation excluded from the total
    expect(ev.cefr_estimate).toBeNull();
    expect(ev.quebec_scale_estimate).toBeNull();
    expect(ev.disclaimer_ko).toMatch(/공식 시험 성적이 아닙니다/);
    const sufficient = sanitizeEvaluation({ ...raw, evidence_sufficient: true, quebec_scale_estimate: 15 }, { acousticAnalysis: false });
    expect(sufficient.cefr_estimate).toBe('B2');
    expect(sufficient.quebec_scale_estimate).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// mastery & review ladder
// ---------------------------------------------------------------------------
const C0: MasteryCounters = {
  mastery_level: 0, listen_count: 0, loop_count: 0, speak_attempts: 0, correct_count: 0, hint_count: 0, grammar_error_count: 0,
  applied_success_count: 0, applied_attempt_count: 0, review_count: 0, review_step: 0, next_review_date: null, last_studied_at: null,
};
const NOW = new Date(2026, 11, 9, 12);

describe('mastery levels', () => {
  it('repetition alone cannot reach the top: level 5 needs an applied success after hint-free production', () => {
    let c = C0;
    for (let i = 0; i < 30; i++) c = applyMasteryEvent(c, { type: 'listen' }, NOW);
    expect(c.mastery_level).toBe(0);
    for (let i = 0; i < 10; i++) c = applyMasteryEvent(c, { type: 'spoke', correct: true, withHint: false }, NOW);
    expect(c.mastery_level).toBe(4);
    c = applyMasteryEvent(c, { type: 'applied', correct: true }, NOW);
    expect(c.mastery_level).toBe(5);
  });
  it('levels follow the kind of evidence and drop on failure', () => {
    let c = applyMasteryEvent(C0, { type: 'understood_audio', correct: true }, NOW);
    expect(c.mastery_level).toBe(1);
    c = applyMasteryEvent(c, { type: 'recalled_meaning', correct: true }, NOW);
    expect(c.mastery_level).toBe(2);
    c = applyMasteryEvent(c, { type: 'spoke', correct: true, withHint: true }, NOW);
    expect(c.mastery_level).toBe(3);
    expect(c.hint_count).toBe(1);
    c = applyMasteryEvent(c, { type: 'applied', correct: true }, NOW); // not yet hint-free -> 4, not 5
    expect(c.mastery_level).toBe(4);
    c = applyMasteryEvent(c, { type: 'spoke', correct: false, withHint: false }, NOW);
    expect(c.mastery_level).toBe(3);
  });
  it('review ladder 1 -> 3 -> 7 -> 14 days, wrong restarts at 1 day', () => {
    expect(nextReview(0, true, '2026-12-09')).toMatchObject({ step: 1, date: '2026-12-10' });
    expect(nextReview(1, true, '2026-12-09')).toMatchObject({ step: 2, date: '2026-12-12' });
    expect(nextReview(2, true, '2026-12-09')).toMatchObject({ step: 3, date: '2026-12-16' });
    expect(nextReview(3, true, '2026-12-09')).toMatchObject({ step: 4, date: '2026-12-23' });
    expect(nextReview(9, true, '2026-12-30')).toMatchObject({ date: '2027-01-13' });
    expect(nextReview(3, false, '2026-12-09')).toMatchObject({ step: 0, date: '2026-12-10' });
    expect(isResolved(4)).toBe(true);
    expect(isResolved(3)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Test 7: playlist
// ---------------------------------------------------------------------------
describe('TTS playlist (Test 7)', () => {
  const items: PlaylistItem[] = [
    { key: 'a', text: 'un' },
    { key: 'b', text: 'deux' },
    { key: 'c', text: 'trois' },
  ];
  const instantWait = async () => {};

  it('plays the selected lines in order for N rounds', async () => {
    const spoken: string[] = [];
    const h = runPlaylist({ items, rate: 1, gapMs: 10, rounds: 2, speak: async (i) => void spoken.push(i.key), wait: instantWait });
    expect(await h.done).toBe(true);
    expect(spoken).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  });

  it('unlimited repeat keeps going until stop(), then nothing else plays', async () => {
    const spoken: string[] = [];
    let handle: ReturnType<typeof runPlaylist> | null = null;
    handle = runPlaylist({
      items: items.slice(0, 2),
      rate: 1,
      gapMs: 0,
      rounds: 0,
      speak: async (i) => {
        spoken.push(i.key);
        if (spoken.length === 7) handle!.stop();
      },
      wait: instantWait,
    });
    expect(await handle.done).toBe(false);
    const n = spoken.length;
    await new Promise((r) => setTimeout(r, 20));
    expect(spoken.length).toBe(n);
    expect(spoken).toEqual(['a', 'b', 'a', 'b', 'a', 'b', 'a']);
  });

  it('passes rate and gap through, and a failing line does not stop the loop', async () => {
    const waits: number[] = [];
    const rates: number[] = [];
    const h = runPlaylist({
      items,
      rate: 0.75,
      gapMs: 1500,
      rounds: 1,
      speak: async (i, r) => {
        rates.push(r);
        if (i.key === 'b') throw new Error('synth error');
      },
      wait: async (ms) => void waits.push(ms),
    });
    expect(await h.done).toBe(true);
    expect(rates).toEqual([0.75, 0.75, 0.75]);
    expect(waits).toEqual([60, 1500, 1500]); // initial settle + gaps between lines, none after the last
  });

  it('voice listing shows only real French voices, fr-CA first; roles get different voices when possible', () => {
    const v = sortFrenchVoices([
      { voiceURI: 'en', name: 'English', lang: 'en-US' },
      { voiceURI: 'fr1', name: 'Thomas', lang: 'fr-FR' },
      { voiceURI: 'ca1', name: 'Amélie', lang: 'fr-CA' },
      { voiceURI: 'ca2', name: 'Google français canadien', lang: 'fr_CA' },
    ]);
    expect(v.map((x) => x.voiceURI)).toEqual(['ca1', 'ca2', 'fr1']);
    expect(assignRoleVoices(['A', 'B'], v, 'fr-CA')).toEqual({ A: 'ca1', B: 'ca2' });
    expect(assignRoleVoices(['A', 'B'], [], 'fr-CA')).toEqual({ A: null, B: null });
  });
});

// ---------------------------------------------------------------------------
// quizzes, vocabulary, stats
// ---------------------------------------------------------------------------
describe('quizzes', () => {
  const rng = () => 0.42;
  it('blanks the expression inside its sentence, including conjugated and compound forms', () => {
    expect(expressionCore('avoir tendance à + infinitif')).toBe('avoir tendance à');
    const b = blankExpression("J'ai remarqué que j'ai tendance à plisser les yeux.", 'avoir tendance à + infinitif');
    expect(b?.answer).toBe("j'ai tendance à");
    const c = blankExpression('Je me suis fait opérer des yeux au laser.', 'se faire opérer');
    expect(c?.answer).toBe('me suis fait opérer');
    expect(blankExpression('Il fait beau.', 'souffrir de')).toBeNull();
  });
  it('preposition choice, word order and multiple choice', () => {
    const p = prepositionQuiz('avoir tendance à + infinitif', rng)!;
    expect(p.answer).toBe('à');
    expect(p.prompt).toBe('avoir tendance ___');
    expect(p.options).toContain('à');
    expect(new Set(p.options).size).toBe(4);
    expect(prepositionQuiz("souffrir d'amblyopie", rng)!.answer).toBe('de');
    const o = orderQuiz('Je porte des lentilles depuis dix ans.', rng)!;
    expect(o.tokens.join(' ')).not.toBe(o.answer.join(' '));
    expect([...o.tokens].sort()).toEqual([...o.answer].sort());
    const mc = multipleChoice('눈이 아프다', ['눈이 아프다', '목이 아프다', '열이 나다', '배가 아프다', '코가 막히다'], rng);
    expect(mc).toHaveLength(4);
    expect(mc.filter((x) => x === '눈이 아프다')).toHaveLength(1);
  });
  it('includes the spec’s recurring errors as drills', () => {
    const wrongs = COMMON_ERRORS.map((e) => e.wrong);
    expect(wrongs.some((w) => w.includes('de la astigmatisme'))).toBe(true);
    expect(wrongs.some((w) => w.includes('Depuis de deux semaines'))).toBe(true);
    expect(COMMON_ERRORS.find((e) => e.right.includes("n'en porte plus"))?.type).toBe('pronom');
  });
  it('built-in vocabulary has the 3 categories and suggests one from a topic', () => {
    const all = flattenSeed();
    expect(new Set(all.map((v) => v.categoryKey))).toEqual(new Set(['optometrist', 'dentist', 'pediatrician']));
    expect(all.every((v) => v.source === 'builtin')).toBe(true);
    expect(new Set(all.map((v) => v.key)).size).toBe(all.length);
    expect(suggestCategory("Chez l'optométriste: examen de la vue")?.key).toBe('optometrist');
    expect(suggestCategory('Mon enfant a de la fièvre')?.key).toBe('pediatrician');
    expect(suggestCategory('À la banque')).toBeNull();
  });
});

describe('stats are independent and evidence-based', () => {
  it('computes each rate from its own data and returns null without data', () => {
    const empty = computeStats({ sessions: [], answers: [], expressions: [], errors: [] });
    expect(empty.memorizationRate).toBeNull();
    expect(empty.communicationRate).toBeNull();
    expect(empty.questions.rate).toBeNull();
    const st = { version: 1, slots: [], cursor: 0, requiredQuestionIds: ['a', 'b', 'c', 'd'], completedQuestionIds: ['a', 'b'] };
    const s = computeStats({
      sessions: [{ id: 's1', dialogue_id: 'd', user_role: 'B', mode: 'guided', status: 'stopped', elapsed_ms: 120_000, state: st, evaluation: null, created_at: '2026-12-01' }],
      answers: [
        { session_id: 's1', hint_level: 0, memorization_score: 1, communicative_ok: true, feedback: { is_correct_french: true }, used_expression_ids: ['e1'] },
        { session_id: 's1', hint_level: 2, memorization_score: 0.2, communicative_ok: true, feedback: { is_correct_french: false }, used_expression_ids: [] },
      ],
      expressions: [
        { id: 'e1', dialogue_id: 'd', mastery_level: 3, applied_success_count: 1, applied_attempt_count: 2 },
        { id: 'e2', dialogue_id: 'd', mastery_level: 0, applied_success_count: 0, applied_attempt_count: 0 },
      ],
      errors: [{ error_type: 'préposition', resolved: false }, { error_type: 'préposition', resolved: false }, { error_type: 'article', resolved: true }],
    });
    expect(s.questions).toMatchObject({ total: 4, done: 2, notDone: 2, rate: 0.5 });
    expect(s.memorizationRate).toBe(0.6);
    expect(s.communicationRate).toBe(1); // memorization low but communication fine: separate numbers
    expect(s.grammarAccuracy).toBe(0.5);
    expect(s.hintRate).toBe(0.5);
    expect(s.expressionUsedRate).toBe(0.5);
    expect(s.applicationRate).toBe(0.5);
    expect(s.topErrors[0]).toEqual(['préposition', 2]);
    expect(s.openErrors).toBe(2);
    expect(s.levels).toEqual([]);
  });
});
