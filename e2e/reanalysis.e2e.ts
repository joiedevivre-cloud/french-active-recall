import { test, expect } from './fixtures';
import { USER_ID, type MockDb } from './mockBackend';

const EXPR_ID = 'e2e-expr-0000-4000-8000-000000000001';
const SENTENCE = 'Elle prend la peine de répondre à la question.';

const OLD_ANALYSIS = {
  core_pattern: { pattern: 'prendre la peine de + infinitif', meaning_ko: '수고스럽게 ~하다', matched_form: 'prend la peine de répondre', explanation_ko: '설명' },
  sentence_structure: null,
  structure_components: [],
  grammar_points: [
    {
      pattern: 'prendre la peine de + infinitif',
      meaning: '옛 문법 설명',
      example: 'Il prend la peine de venir.',
      meaning_ko: '수고하다',
      required_complement: 'infinitif',
      mood_requirement: 'none',
      preposition_rule: 'de + infinitif',
      form_in_sentence: 'prend la peine de répondre',
      incorrect_example: null,
      alternatives: [],
      learning_tips: [],
    },
  ],
  vocabulary: [{ word: 'question', part_of_speech: 'nom féminin', meaning_ko: '질문', infinitive: null, tense_or_conjugation: null, gender_agreement: null, preposition: null, sentence_error: null, learning_point: null }],
  common_mistakes: [],
  similar_expressions: [],
  example_sentences: [{ fr: 'Ancien exemple numéro un.', ko: '옛 예문', structure_fr: 'Indicatif présent', cefr_level: 'B1' }],
  key_word_uses: { word: 'peine', uses: [{ expression: 'à peine', construction: 'locution adverbiale', meaning_ko: '거의 ~않다', nuance_ko: '', example_fr: "Je l'entends à peine.", example_ko: '거의 안 들린다.' }] },
};

function seedExpression(db: MockDb) {
  db.seed('user_settings', [{ user_id: USER_ID, dark_mode: false, silent_mode: false, card_display_mode: 'fr_first', daily_new_limit: 10, daily_review_limit: 30, daily_writing_target: 3, daily_speaking_target: 3, desired_retention: 0.9 }]);
  db.seed('expressions', [
    {
      id: EXPR_ID,
      expression_fr: SENTENCE,
      meaning_ko: '내가 직접 쓴 뜻',
      meaning_ko_user_edited: true,
      corrected_fr: null,
      cefr_level: 'B1',
      source_type: 'manual',
      is_favorite: true,
      ai_analysis_status: 'completed',
      analysis_requested_at: null,
      analyzed_at: '2026-12-01T00:00:00Z',
      analysis_version: 'detailed-v4',
      grammar_note: '옛 요약',
      detailed_analysis: OLD_ANALYSIS,
      study_meta: { memorized: true, review_count: 7 },
    },
  ]);
  db.seed('review_states', [{ id: 'rs-1', expression_id: EXPR_ID, reps: 7, lapses: 1, stability: 12.5, due_at: '2026-12-20T00:00:00Z' }]);
  db.seed('expression_examples', [{ id: 'ex-1', expression_id: EXPR_ID, sentence_fr: 'Ancien exemple numéro un.', translation_ko: '옛 예문', is_user_created: false }]);
}

const learning = (db: MockDb) => {
  const e = db.table('expressions').find((r) => r.id === EXPR_ID)!;
  return { id: e.id, is_favorite: e.is_favorite, meaning_ko: e.meaning_ko, study_meta: e.study_meta, review: db.table('review_states') };
};

test('표현장: 응용 예문만 재생성 replaces only the examples; learning data is untouched', async ({ page, db, pageErrors }) => {
  seedExpression(db);
  const before = JSON.parse(JSON.stringify(learning(db)));
  db.handlers['analyze-batch'] = (body) => {
    expect(body.part).toBe('examples');
    expect(body.core_pattern).toBe('prendre la peine de + infinitif');
    return {
      part: 'examples',
      prompt_version: 'detailed-v4',
      examples: { kept: 5, dropped: 2, top_up_rounds: 1, insufficient: false },
      results: [
        {
          example_sentences: [
            { fr: 'Il prend la peine de relire ses courriels.', ko: '그는 이메일을 수고스럽게 다시 읽는다.', structure_fr: 'Indicatif présent', cefr_level: 'B1' },
            { fr: "Elle n'a même pas pris la peine de répondre.", ko: '그녀는 답장할 수고조차 하지 않았다.', structure_fr: 'Passé composé + négation', cefr_level: 'B1' },
          ],
        },
      ],
    };
  };
  await page.goto(`expression/${EXPR_ID}`);
  await page.getByRole('button', { name: '응용 예문만 재생성' }).click();
  await expect(page.getByTestId('reanalysis-notice')).toContainText('응용 예문 5개를 새로 만들었습니다 (검증에서 빠진 2개를 1회 보충)');
  await expect(page.getByText('Il prend la peine de relire ses courriels.').first()).toBeVisible();

  const e = db.table('expressions').find((r) => r.id === EXPR_ID)! as Record<string, any>;
  expect(e.detailed_analysis.example_sentences.map((x: { fr: string }) => x.fr)).toEqual(['Il prend la peine de relire ses courriels.', "Elle n'a même pas pris la peine de répondre."]);
  expect(e.detailed_analysis.grammar_points).toEqual(OLD_ANALYSIS.grammar_points);
  expect(e.detailed_analysis.key_word_uses).toEqual(OLD_ANALYSIS.key_word_uses);
  expect(e.detailed_analysis.vocabulary).toEqual(OLD_ANALYSIS.vocabulary);
  expect(e.ai_analysis_status).toBe('completed');
  expect(learning(db)).toEqual(before);
  expect(db.table('expression_examples')).toHaveLength(1);
  expect(db.table('expression_examples')[0].sentence_fr).toBe('Il prend la peine de relire ses courriels.');
  expect(pageErrors).toEqual([]);
});

test('표현장: a failed re-analysis keeps every old part (full and partial)', async ({ page, db }) => {
  seedExpression(db);
  const snapshot = JSON.stringify(db.table('expressions'));
  db.handlers['analyze-batch'] = () => ({ ok: false, error: 'openai_call_failed' });
  await page.goto(`expression/${EXPR_ID}`);

  await page.getByRole('button', { name: '문법 설명만 재분석' }).click();
  await expect(page.getByTestId('reanalysis-error')).toContainText('기존 내용은 그대로 유지했습니다');
  expect(JSON.stringify(db.table('expressions'))).toBe(snapshot);

  await page.getByRole('button', { name: '전체 재분석' }).click();
  await expect(page.getByTestId('reanalysis-notice')).toContainText('기존 분석 내용은 그대로 유지했습니다');
  const e = db.table('expressions').find((r) => r.id === EXPR_ID)! as Record<string, any>;
  expect(e.detailed_analysis).toEqual(OLD_ANALYSIS);
  expect(e.ai_analysis_status).toBe('completed');
  expect(e.is_favorite).toBe(true);
  expect(db.table('review_states')[0]).toMatchObject({ reps: 7, lapses: 1 });
  await expect(page.getByText('Ancien exemple numéro un.').first()).toBeVisible();
});

test('표현장: 핵심 단어 쓰임 / 문법 설명 재분석 replace only their own part', async ({ page, db }) => {
  seedExpression(db);
  db.handlers['analyze-batch'] = (body) =>
    body.part === 'key_word_uses'
      ? { part: 'key_word_uses', results: [{ key_word_uses: { word: 'peine', uses: [{ expression: 'valoir la peine de', construction: 'valoir la peine de + infinitif', meaning_ko: '~할 가치가 있다', nuance_ko: '', example_fr: 'Ça vaut la peine de essayer.', example_ko: '해 볼 만하다.' }] } }] }
      : {
          part: 'grammar',
          results: [{ grammar_note: '새 요약', core_pattern: OLD_ANALYSIS.core_pattern, sentence_structure: null, structure_components: [], grammar_points: [{ ...OLD_ANALYSIS.grammar_points[0], meaning: '새 문법 설명' }], common_mistakes: [], similar_expressions: [] }],
        };
  await page.goto(`expression/${EXPR_ID}`);
  await page.getByRole('button', { name: '핵심 단어 쓰임만 재분석' }).click();
  await expect(page.getByTestId('reanalysis-notice')).toContainText('핵심 단어의 다양한 쓰임');
  await page.getByRole('button', { name: '문법 설명만 재분석' }).click();
  await expect(page.getByTestId('reanalysis-notice')).toContainText('문법 설명');

  const e = db.table('expressions').find((r) => r.id === EXPR_ID)! as Record<string, any>;
  expect(e.detailed_analysis.key_word_uses.uses[0].expression).toBe('valoir la peine de');
  expect(e.detailed_analysis.grammar_points[0].meaning).toBe('새 문법 설명');
  expect(e.grammar_note).toBe('새 요약');
  expect(e.detailed_analysis.example_sentences).toEqual(OLD_ANALYSIS.example_sentences);
  expect(e.meaning_ko).toBe('내가 직접 쓴 뜻');
});

test('설정: shows the French TTS voice name + language code, install check, Forvo vs TTS', async ({ page, db }) => {
  seedExpression(db);
  await page.addInitScript(() => {
    const voices = [
      { name: 'Microsoft Zira', lang: 'en-US', voiceURI: 'zira', localService: true, default: true },
      { name: 'Microsoft Sylvie', lang: 'fr-CA', voiceURI: 'sylvie', localService: true, default: false },
    ];
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { getVoices: () => voices, speak: () => {}, cancel: () => {}, pause: () => {}, resume: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
    });
  });
  await page.goto('settings');
  const box = page.getByTestId('voice-settings');
  await expect(box.getByTestId('voice-row').first()).toContainText('Microsoft Sylvie');
  await expect(box.getByTestId('voice-row').first()).toContainText('(fr-CA)');
  await expect(box.getByTestId('voice-install-report')).toContainText('fr-CA ✅ 있음');
  await expect(box.getByTestId('voice-install-report')).toContainText('fr-FR ❌ 없음');
  await expect(box).toContainText('실제 사람의 녹음');
  await expect(box).toContainText('합성 음성(TTS)');
  await box.getByRole('button', { name: '🔎 프랑스어 음성 설치 확인' }).click();
  await expect(box.getByTestId('voice-install-report')).toContainText('확인');
});

test('설정: a device without French voices says so', async ({ page, db }) => {
  seedExpression(db);
  await page.addInitScript(() => {
    const voices = [{ name: 'Microsoft Zira', lang: 'en-US', voiceURI: 'zira', localService: true, default: true }];
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { getVoices: () => voices, speak: () => {}, cancel: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
    });
  });
  await page.goto('settings');
  await expect(page.getByTestId('voice-row').first()).toContainText('프랑스어 음성 없음');
  await expect(page.getByTestId('voice-install-report')).toContainText('프랑스어 음성 0개');
  await expect(page.getByRole('button', { name: '▶ 합성 음성 테스트' })).toBeDisabled();
});
