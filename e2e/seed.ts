// Database content for the E2E tests: the optometry dialogue the engine tests
// use, plus a few key expressions, vocabulary and past errors.
import { OPTOMETRY_LINES, OPTOMETRY_ROLES, questionId, turnId } from '../src/features/roleplay/core/fixtures/optometry';
import { MockDb } from './mockBackend';

export const DIALOGUE_ID = 'd0000000-0000-4000-8000-000000000001';
export const SECOND_DIALOGUE_ID = 'd0000000-0000-4000-8000-000000000002';

export const KEY_EXPRESSIONS = [
  { id: 'ke000000-0000-4000-8000-000000000001', expression_fr: 'voir flou de loin', expression_ko: '멀리 있는 게 흐릿하게 보이다', turn: 1 },
  { id: 'ke000000-0000-4000-8000-000000000002', expression_fr: 'avoir tendance à + inf.', expression_ko: '~하는 경향이 있다', turn: 3 },
  { id: 'ke000000-0000-4000-8000-000000000003', expression_fr: 'avoir mal à la tête', expression_ko: '머리가 아프다', turn: 5 },
];

export function seededDb(): MockDb {
  const db = new MockDb();
  const t = '2026-12-01T10:00:00.000Z';
  db.seed('dialogues', [
    {
      id: DIALOGUE_ID,
      title: "Chez l'optométriste",
      topic: 'Optométrie',
      category: 'santé',
      situation_ko: '시력이 떨어져 검안사를 찾아간 상황',
      cefr_level: 'B1',
      communicative_goals: ['증상 설명하기', '검사 결과 이해하기'],
      grammar_structures: [{ structure: 'depuis + durée', note_ko: '기간 표현' }],
      roles: OPTOMETRY_ROLES,
      // ipa/syllables as an older AI generation stored them -- the UI must no longer show them
      pronunciation: [
        { word: 'astigmatisme', ipa: 'as.tig.ma.tism', syllables: 'as-tig-ma-tisme', features_ko: '-sme 끝소리', liaison_ko: null, hangul: '아스띠그마띠슴', example_fr: null, source_type: 'ai' },
      ],
      input_kind: 'text',
      original_text: OPTOMETRY_LINES.map((l) => `${l.speaker}: ${l.fr}`).join('\n'),
      status: 'confirmed',
      created_at: t,
      updated_at: t,
    },
    {
      id: SECOND_DIALOGUE_ID,
      title: 'À la pharmacie',
      topic: 'Pharmacie',
      roles: [
        { key: 'A', name: 'Pharmacien', role_label: 'Pharmacien' },
        { key: 'B', name: 'Client', role_label: 'Client' },
      ],
      status: 'confirmed',
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-11-01T10:00:00.000Z',
    },
  ]);
  db.seed(
    'dialogue_turns',
    OPTOMETRY_LINES.map((l, i) => ({
      id: turnId(i),
      dialogue_id: DIALOGUE_ID,
      sequence: i + 1,
      source_position: i + 1,
      speaker_key: l.speaker,
      original_text: l.fr,
      translation_ko: l.ko,
      is_question: !!l.question,
      importance: 2,
      required: true,
    }))
  );
  db.seed(
    'dialogue_questions',
    OPTOMETRY_LINES.flatMap((l, i) =>
      l.purpose ? [{ id: questionId(i), dialogue_id: DIALOGUE_ID, sequence: i + 1, turn_id: turnId(i), asker_key: l.speaker, purpose_ko: l.purpose, required: true }] : []
    )
  );
  db.seed(
    'key_expressions',
    KEY_EXPRESSIONS.map((k, i) => ({
      id: k.id,
      dialogue_id: DIALOGUE_ID,
      expression_fr: k.expression_fr,
      expression_ko: k.expression_ko,
      source_sentence_fr: OPTOMETRY_LINES[k.turn].fr,
      source_turn_id: turnId(k.turn),
      priority: 3 - i,
      cefr_level: 'B1',
    }))
  );
  db.seed('thematic_vocabulary', [
    { category_key: 'optometry', category_label: 'Optométrie', section: 'symptom', text_fr: 'avoir les yeux secs', text_ko: '눈이 건조하다', dialogue_id: DIALOGUE_ID },
    { category_key: 'optometry', category_label: 'Optométrie', section: 'condition', text_fr: 'la myopie', text_ko: '근시', dialogue_id: DIALOGUE_ID },
  ]);
  db.seed('roleplay_errors', [
    {
      dialogue_id: DIALOGUE_ID,
      user_answer: "J'ai tendance de plisser les yeux.",
      corrected_fr: "J'ai tendance à plisser les yeux.",
      original_fr: OPTOMETRY_LINES[3].fr,
      explanation_ko: 'de → à: avoir tendance à + 부정사',
      expression_fr: 'tendance à',
      error_type: 'préposition',
      grammar_tag: 'preposition_construction',
      occurrence_count: 3,
      last_seen_at: t,
      created_at: t,
    },
    {
      dialogue_id: DIALOGUE_ID,
      user_answer: "Je n'en porte plus des lentilles.",
      corrected_fr: 'Je ne porte plus de lentilles.',
      explanation_ko: 'des → de: 부정문의 de',
      expression_fr: 'ne… plus de',
      error_type: 'article',
      grammar_tag: 'negation_de',
      occurrence_count: 2,
      last_seen_at: t,
      created_at: t,
    },
  ]);
  return db;
}
