import { OPTOMETRY_LINES } from '../src/features/roleplay/core/fixtures/optometry';
import { expect, test } from './fixtures';

const KINDS = ['1. 원문 전체 역할극', '2. 원문 기반 자유 역할극', '3. 핵심 표현 암기', '4. 핵심 표현 응용 말하기', '5. 주제별 증상 표현 암기', '6. 개인 오답 집중 훈련', '7. 발음 집중 훈련', '8. 무작위 실전 시험'];

test('the copied prompt is exactly the preview: full script, numbered checklist, past errors', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('roleplay/prompt');
  await page.getByRole('button', { name: KINDS[0], exact: true }).click();
  const preview = page.getByTestId('prompt-preview');
  await expect(preview).toHaveValue(/Q01/);

  await page.getByRole('button', { name: /^📋 선택한 프롬프트/ }).click();
  await expect(page.getByText(/복사됨 \([\d,]+자\)/)).toBeVisible();
  // the Windows clipboard hands text back with CRLF line ends
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  expect(copied).toBe(await preview.inputValue());

  // nothing of the original script is summarized away
  for (const l of OPTOMETRY_LINES) expect(copied).toContain(l.fr);
  // every required item is numbered, and the "don't end early" rule is there
  const qCount = OPTOMETRY_LINES.filter((l) => l.purpose && l.question).length;
  for (let i = 1; i <= qCount; i++) expect(copied).toContain(`Q${String(i).padStart(2, '0')}`);
  expect(copied).toMatch(/L01/);
  // past mistakes from the error notebook are included
  expect(copied).toContain("J'ai tendance de plisser les yeux.");
});

test('each of the 8 prompt types has a full preview', async ({ page }) => {
  await page.goto('roleplay/prompt');
  const preview = page.getByTestId('prompt-preview');
  const seen = new Set<string>();
  for (const k of KINDS) {
    await page.getByRole('button', { name: k, exact: true }).click();
    await expect(page.getByText(`전체 미리보기 — ${k}`)).toBeVisible();
    const text = await preview.inputValue();
    expect(text.length).toBeGreaterThan(500);
    seen.add(text);
  }
  expect(seen.size).toBe(KINDS.length);
});

test('the grammar quiz starts with the weakest area, in a new sentence', async ({ page, db }) => {
  await page.goto('roleplay/errors');
  await page.getByRole('button', { name: '📊 나의 약점 분석' }).click();
  await expect(page.getByText(/전치사 구조/).first()).toBeVisible();

  await page.getByRole('button', { name: '🧩 맞춤 문법 퀴즈' }).click();
  const quiz = page.getByTestId('grammar-quiz');
  await expect(quiz).toContainText('전치사 구조');
  const prompt = (await page.getByTestId('grammar-prompt').textContent())!.trim();
  for (const e of db.table('roleplay_errors')) expect(prompt).not.toBe(e.user_answer);

  await quiz.getByPlaceholder('빈칸에 들어갈 말').fill('zzz');
  await quiz.getByRole('button', { name: '확인' }).click();
  await expect(quiz.getByText(/오답 — 정답:/)).toBeVisible();
  // the wrong quiz answer counts as a failed review of the matching notebook entry
  await expect(quiz.getByText(/복습에 실패으로 반영했어요/)).toBeVisible();
  await expect.poll(() => db.table('study_progress').filter((p) => p.item_kind === 'grammar').length).toBe(1);

  await quiz.getByRole('button', { name: '다음 문제' }).click();
  await expect(page.getByTestId('grammar-prompt')).not.toHaveText(prompt);
});
