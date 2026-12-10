import { describe, expect, it } from 'vitest';
import { analysisToDraft, draftToRows, expressionOccursIn, parseDialogueText } from './draft';
import type { AnalysisResult } from '../client';

const SOURCE = `Optométriste : Bonjour, qu'est-ce qui vous amène ?
Patient : J'ai remarqué que j'ai tendance à plisser les yeux pour lire les petits caractères.
Optométriste : Depuis combien de temps ?
Patient : Depuis deux semaines. Je me suis fait opérer des yeux il y a trois ans.`;

const ANALYSIS: AnalysisResult = {
  title: "L'examen de la vue",
  topic: "Chez l'optométriste",
  category: 'optometrist',
  situation_ko: '검안 상황',
  cefr_level: 'B1',
  communicative_goals_ko: ['증상 설명'],
  roles: [
    { key: 'A', name: 'Optométriste', role_label: 'Optométriste', description_ko: '' },
    { key: 'B', name: 'Patient', role_label: 'Patient', description_ko: '' },
  ],
  was_reordered: false,
  reorder_note_ko: null,
  turns: [
    { speaker_key: 'A', source_position: 1, original_text: "Bonjour, qu'est-ce qui vous amène ?", illegible: false, corrected_text: null, translation_ko: '어떻게 오셨어요?', is_question: true, answered_by_index: 1, importance: 2 },
    { speaker_key: 'B', source_position: 2, original_text: "J'ai remarqué que j'ai tendance à plisser les yeux pour lire les petits caractères.", illegible: false, corrected_text: null, translation_ko: '…', is_question: false, answered_by_index: null, importance: 3 },
    { speaker_key: 'A', source_position: 3, original_text: 'Depuis combien de temps ?', illegible: false, corrected_text: null, translation_ko: '…', is_question: true, answered_by_index: 3, importance: 2 },
    { speaker_key: 'B', source_position: 4, original_text: 'Depuis deux semaines. Je me suis fait opérer des yeux il y a trois ans.', illegible: false, corrected_text: null, translation_ko: '…', is_question: false, answered_by_index: null, importance: 2 },
  ],
  // the analyzer forgot the 2nd question, and adds one practice item of its own
  required_items: [
    { turn_index: 0, purpose_ko: '방문 이유 확인', from_source: true, question_fr: null },
    { turn_index: null, purpose_ko: '가족력 확인', from_source: false, question_fr: 'Avez-vous des antécédents familiaux ?' },
  ],
  key_expressions: [
    { expression_fr: 'avoir tendance à + infinitif', expression_ko: '~하는 경향이 있다', structure: 'avoir tendance à + inf.', turn_index: 1, grammar_note_ko: '', collocations: [], contrast_note_ko: null, cefr_level: 'B1', priority: 3, category: '' },
    { expression_fr: 'se faire opérer', expression_ko: '수술을 받다', structure: 'se faire + inf.', turn_index: 3, grammar_note_ko: '', collocations: [], contrast_note_ko: null, cefr_level: 'B1', priority: 3, category: '' },
    // claims to be in turn 1, but is not there -> must become an AI recommendation
    { expression_fr: 'en fin de journée', expression_ko: '하루가 끝날 무렵', structure: '', turn_index: 1, grammar_note_ko: '', collocations: [], contrast_note_ko: null, cefr_level: 'A2', priority: 2, category: '' },
    { expression_fr: 'soulager la douleur', expression_ko: '통증을 덜다', structure: '', turn_index: null, grammar_note_ko: '', collocations: [], contrast_note_ko: null, cefr_level: 'B1', priority: 1, category: '' },
  ],
  vocabulary: [],
  grammar_structures: [],
  pronunciation_focus: ['caractères'],
};

let n = 0;
const id = () => `id-${++n}`;

describe('dialogue registration: original vs AI kept apart (Tests 1, 5)', () => {
  const draft = analysisToDraft(ANALYSIS, [false, false, false, false], { text: SOURCE, inputKind: 'text' });
  const rows = draftToRows(draft, 'u1', id);

  it('stores the pasted source verbatim and every line as original', () => {
    expect(rows.dialogue.original_text).toBe(SOURCE);
    expect(rows.turns.map((t) => t.original_text)).toEqual(ANALYSIS.turns.map((t) => t.original_text));
    expect(rows.turns.every((t) => t.source_type === 'original')).toBe(true);
    expect(rows.turns[0].answer_turn_id).toBe(rows.turns[1].id);
  });

  it('key expressions are original only when they really occur in their line', () => {
    const by = Object.fromEntries(rows.expressions.map((e) => [e.expression_fr as string, e]));
    expect(by['avoir tendance à + infinitif']).toMatchObject({ source_type: 'original', source_turn_id: rows.turns[1].id });
    expect(by['se faire opérer']).toMatchObject({ source_type: 'original', source_sentence_fr: ANALYSIS.turns[3].original_text });
    expect(by['en fin de journée']).toMatchObject({ source_type: 'ai', source_turn_id: null, source_sentence_fr: null });
    expect(by['soulager la douleur']).toMatchObject({ source_type: 'ai', source_sentence_fr: null });
  });

  it('every question line gets a checklist item; AI items are separate and not required', () => {
    const orig = rows.questions.filter((q) => q.source_type === 'original');
    expect(orig.map((q) => q.turn_id)).toEqual([rows.turns[0].id, rows.turns[2].id]);
    expect(orig.every((q) => q.required)).toBe(true);
    const ai = rows.questions.filter((q) => q.source_type === 'ai');
    expect(ai).toHaveLength(1);
    expect(ai[0]).toMatchObject({ turn_id: null, required: false, question_fr: 'Avez-vous des antécédents familiaux ?' });
  });

  it('image sources: illegible lines stay null + flagged, never guessed', () => {
    const a: AnalysisResult = {
      ...ANALYSIS,
      turns: [ANALYSIS.turns[0], { ...ANALYSIS.turns[1], original_text: null, illegible: true }],
      required_items: [],
      key_expressions: [],
    };
    const d = analysisToDraft(a, [false, true], { text: '', inputKind: 'image' });
    expect(d.turns[1]).toMatchObject({ originalText: null, needsVerification: true });
    expect(d.sourceText).toContain('[판독 불가]');
    const r = draftToRows(d, 'u1', id);
    expect(r.turns[1]).toMatchObject({ original_text: null, needs_verification: true });
  });

  it('expressionOccursIn handles conjugation and elision', () => {
    expect(expressionOccursIn("Mon fils souffre d'amblyopie.", 'souffrir de')).toBe(false); // d' + vowel is not "de"
    expect(expressionOccursIn('Il souffre de myopie.', 'souffrir de')).toBe(true);
    expect(expressionOccursIn("J'ai du mal à lire.", 'avoir du mal à + infinitif')).toBe(true);
  });
});

describe('plain paste parsing without AI', () => {
  it('splits "Name: text" lines into speakers and turns', () => {
    const d = parseDialogueText(SOURCE);
    expect(d.roles.map((r) => r.name)).toEqual(['Optométriste', 'Patient']);
    expect(d.turns).toHaveLength(4);
    expect(d.turns[1]).toMatchObject({ speakerKey: 'B', isQuestion: false });
    expect(d.turns[2]).toMatchObject({ speakerKey: 'A', isQuestion: true, originalText: 'Depuis combien de temps ?' });
    expect(d.sourceText).toBe(SOURCE);
  });
});
