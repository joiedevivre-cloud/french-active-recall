import type { Page } from '@playwright/test';
import { OPTOMETRY_LINES } from '../src/features/roleplay/core/fixtures/optometry';
import { expect, test } from './fixtures';
import type { MockDb } from './mockBackend';

const okFeedback = (answer: string) => ({
  feedback: {
    communicative_ok: true,
    is_correct_french: true,
    corrected_fr: null,
    closer_to_original_fr: null,
    natural_alternatives: [],
    errors: [],
    explanation_ko: '좋아요.',
    used_key_expressions: /flou de loin/.test(answer) ? ['voir flou de loin'] : [],
    new_expression: null,
  },
});

const evaluation = {
  evaluation: {
    evidence_sufficient: true,
    criteria: {
      grammar: { score: 4, max: 5, comment_ko: '문법 양호' },
      vocabulary: { score: 4, max: 5, comment_ko: '어휘 양호' },
      comprehension: { score: 5, max: 5, comment_ko: '이해 양호' },
      fluency: { score: 3, max: 5, comment_ko: '유창성 보통' },
      interaction: { score: 4, max: 5, comment_ko: '상호작용 양호' },
      pronunciation: { score: null, max: 5, comment_ko: '텍스트 입력이라 평가 불가' },
    },
    cefr_estimate: 'B1',
    quebec_scale_estimate: 6,
    rationale_ko: 'E2E 평가 근거',
    well_used_expressions: ['voir flou de loin'],
    recurring_errors: [],
    more_natural: [],
    corrections: [],
    next_review_ko: ['avoir tendance à 복습'],
    total: { score: 20, max: 25 },
    disclaimer_ko: '학습용 추정치예요.',
  },
};

function mockAi(db: MockDb, feedback: (answer: string) => unknown = okFeedback) {
  db.handlers.feedback = (b) => feedback(String(b.answer));
  db.handlers.evaluate = () => evaluation;
  db.handlers.explain = () => ({ explanation: { answer_ko: '설명', examples: [] } });
}

async function startAsPatient(page: Page) {
  await page.goto('roleplay/play');
  await page.getByRole('button', { name: /나 = Patient/ }).click();
  await page.getByRole('button', { name: '▶ 시작' }).click();
  await expect(page).toHaveURL(/session=/);
}

const progressText = (page: Page) => page.getByText(/^필수 질문 \d+\/\d+$/);

/**
 * Plays one step: acknowledges an AI line, or answers the learner's turn with
 * the textbook line shown in guided mode. Returns false at the end.
 */
async function playStep(page: Page, answer?: (expected: string) => string): Promise<'ai' | 'user' | 'end'> {
  const cont = page.getByRole('button', { name: '들었어요 · 계속' });
  const expected = page.getByTestId('expected-text');
  const end = page.getByRole('heading', { name: /모든 필수 대화 완료|직접 종료/ });
  const lastLine = page.getByText('마지막 대사까지 왔어요.');
  await expect(cont.or(expected).or(end).or(lastLine).first()).toBeVisible();
  if (await cont.isVisible()) {
    await cont.click();
    return 'ai';
  }
  if (await expected.isVisible()) {
    const text = (await expected.textContent())!.trim();
    await page.getByPlaceholder('프랑스어로 답변을 입력하세요').fill(answer ? answer(text) : text);
    await page.getByRole('button', { name: '✅ 답변 완료' }).click();
    // wait for the app to finish with this answer: next step, or a correction to practise
    const hold = page.getByText('🔁 교정 문장 연습 중 — 다음 질문으로 넘어가지 않아요');
    await expect
      .poll(async () => {
        const now = await expected.allTextContents(); // never waits for a vanished element
        return (await hold.isVisible()) || now.length === 0 || now[0].trim() !== text;
      })
      .toBe(true);
    return 'user';
  }
  return 'end';
}

test('a full role-play reaches the end without skipping any required item', async ({ page, db, pageErrors }) => {
  mockAi(db);
  await startAsPatient(page);

  const patientLines = OPTOMETRY_LINES.filter((l) => l.speaker === 'B');
  let userTurns = 0;
  for (let i = 0; i < 80; i++) {
    const k = await playStep(page);
    if (k === 'user') userTurns++;
    if (k === 'end') break;
  }
  expect(userTurns).toBe(patientLines.length);

  const lastLine = page.getByText('마지막 대사까지 왔어요.');
  if (await lastLine.isVisible()) await page.getByRole('button', { name: '평가 및 종료', exact: true }).click();
  await expect(page.getByRole('heading', { name: '✅ 모든 필수 대화 완료' })).toBeVisible();
  await expect(page.getByText('미완료 항목 (부분 평가)')).toHaveCount(0);
  await expect(page.getByText('E2E 평가 근거')).toBeVisible();

  // every answer was stored once, in order, for the patient's lines only
  const answers = db.table('roleplay_answers');
  expect(answers.map((a) => a.answer_text)).toEqual(patientLines.map((l) => l.fr));
  expect(db.calls.filter((c) => c.action === 'feedback')).toHaveLength(patientLines.length);
  expect(db.calls.filter((c) => c.action === 'evaluate')).toHaveLength(1);
  const session = db.table('roleplay_sessions')[0];
  expect(session.status).toBe('completed');
  expect(session.ended_at).toBeTruthy();
  expect(pageErrors).toEqual([]);
});

test('finishing early is refused while required items remain', async ({ page, db }) => {
  mockAi(db);
  await startAsPatient(page);
  await playStep(page); // AI: visit reason
  await playStep(page); // me: symptom
  await page.getByRole('button', { name: '🏁 평가 및 종료' }).click();
  await expect(page.getByText(/아직 끝나지 않은 필수 항목이 \d+개 있어서 완료할 수 없어요/)).toBeVisible();
  expect(db.table('roleplay_sessions')[0].status).toBe('active');

  // "그만하기" ends with a partial evaluation that lists what was left
  await page.getByRole('button', { name: '그만하기' }).click();
  await expect(page.getByRole('heading', { name: '⏹ 직접 종료' })).toBeVisible();
  await expect(page.getByText('미완료 항목 (부분 평가)')).toBeVisible();
  await expect(page.getByText('두통')).toBeVisible();
});

test('a refresh resumes the session at the same question', async ({ page, db }) => {
  mockAi(db);
  await startAsPatient(page);
  for (let i = 0; i < 4; i++) await playStep(page);
  const before = await progressText(page).textContent();
  const expectedBefore = await page.getByTestId('expected-text').or(page.getByRole('button', { name: '들었어요 · 계속' })).first().textContent();
  // the session state is saved after a 600 ms debounce
  await expect.poll(() => (db.table('roleplay_sessions')[0].state as { answers: unknown[] }).answers.length).toBe(2);
  const url = page.url();

  await page.reload();
  await expect(page).toHaveURL(url);
  await expect(progressText(page)).toHaveText(before!);
  await expect(page.getByTestId('expected-text').or(page.getByRole('button', { name: '들었어요 · 계속' })).first()).toHaveText(expectedBefore!);
  expect(db.table('roleplay_sessions')).toHaveLength(1);
  expect(db.table('roleplay_answers')).toHaveLength(2);
});

test('a corrected answer holds the question, records the error and shows it in the notebook', async ({ page, db }) => {
  mockAi(db, (answer) =>
    /tendance de/.test(answer)
      ? {
          feedback: {
            communicative_ok: true,
            is_correct_french: false,
            corrected_fr: "Depuis deux mois. J'ai tendance à plisser les yeux pour lire les petits caractères.",
            closer_to_original_fr: null,
            natural_alternatives: [],
            errors: [{ type: 'préposition', wrong: 'tendance de', right: 'tendance à', note_ko: 'avoir tendance à + 부정사' }],
            explanation_ko: '전치사 à',
            used_key_expressions: [],
            new_expression: null,
          },
        }
      : okFeedback(answer)
  );
  await startAsPatient(page);
  await playStep(page); // AI asks
  await playStep(page); // me
  await playStep(page); // AI: depuis combien de temps
  const corrected = "J'ai tendance à plisser";
  await playStep(page, (t) => t.replace('tendance à', 'tendance de'));

  // the AI does not move on: the learner practises the corrected sentence
  await expect(page.getByText('🔁 교정 문장 연습 중 — 다음 질문으로 넘어가지 않아요')).toBeVisible();
  await expect(page.getByTestId('expected-text')).toContainText(corrected);
  const held = await progressText(page).textContent();

  // practising the corrected sentence is not stored as a new answer
  await page.getByPlaceholder('프랑스어로 답변을 입력하세요').fill("Depuis deux mois. J'ai tendance à plisser les yeux pour lire les petits caractères.");
  await page.getByRole('button', { name: '✅ 답변 완료' }).click();
  await expect(page.getByText(/정확해요!|거의 같아요!/)).toBeVisible();
  expect(db.table('roleplay_answers')).toHaveLength(2);
  await expect(progressText(page)).toHaveText(held!);

  await page.getByRole('button', { name: '⏭ 다음 질문' }).click();
  await expect(page.getByRole('button', { name: '들었어요 · 계속' })).toBeVisible();

  // the error is stored with its grammar area, merged with the earlier same mistake
  const errs = db.table('roleplay_errors').filter((e) => e.grammar_tag === 'preposition_construction');
  expect(errs).toHaveLength(1);
  expect(errs[0].occurrence_count).toBe(4);

  await page.getByRole('link', { name: /Mes erreurs/ }).click();
  await page.getByRole('button', { name: '📊 나의 약점 분석' }).click();
  await expect(page.getByText(/전치사 구조/).first()).toBeVisible();
});

test('exam mode gives no hints or original text', async ({ page, db }) => {
  mockAi(db);
  await page.goto('roleplay/exam');
  await page.getByRole('button', { name: /나 = Patient/ }).click();
  await page.getByRole('button', { name: '▶ 시작' }).click();
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('button', { name: '들었어요 · 계속' }).click();
  await expect(page.getByText(/내 차례/)).toBeVisible();
  await expect(page.getByTestId('expected-text')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /💡 힌트/ })).toHaveCount(0);
  await page.getByPlaceholder('프랑스어로 답변을 입력하세요').fill('Je vois mal de loin.');
  await page.getByRole('button', { name: '✅ 답변 완료' }).click();
  await expect(page.getByRole('button', { name: '들었어요 · 계속' })).toBeVisible();
  // no mid-exam correction
  expect(db.calls.filter((c) => c.action === 'feedback')).toHaveLength(0);
});
