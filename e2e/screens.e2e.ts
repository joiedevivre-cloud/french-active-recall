import { expect, test } from './fixtures';

// The 10 Simulation orale screens, each with text that only appears once the
// screen has loaded its data from the (mock) backend.
const SCREENS: [string, string, RegExp][] = [
  ['', 'Mes dialogues', /Chez l'optométriste/],
  ['expressions', 'Expressions clés', /voir flou de loin/],
  ['listen', 'Écoute et prononciation', /je vois flou de loin/i],
  ['variants', 'Expressions variées', /qu'est-ce qui vous amène/i],
  ['vocab', 'Vocabulaire thématique', /avoir les yeux secs/],
  ['play', 'Dialogue IA', /Dialogue IA — 설정/],
  ['prompt', 'Générateur de prompt', /외부 AI 역할극 프롬프트/],
  ['exam', 'Examen oral', /Examen oral — 실전 모의시험/],
  ['errors', 'Mes erreurs', /J'ai tendance de plisser les yeux/],
  ['progress', 'Progression', /암기|활용/],
];

for (const [path, label, marker] of SCREENS) {
  test(`screen loads: ${label}`, async ({ page, pageErrors }) => {
    await page.goto(`roleplay${path ? `/${path}` : ''}`);
    await expect(page.getByRole('heading', { name: '🎭 Simulation orale' })).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(label) })).toHaveClass(/bg-indigo-600/);
    await expect(page.getByText(marker).filter({ visible: true }).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
}

test('menu navigation keeps the selected script on every screen', async ({ page }) => {
  await page.goto('roleplay');
  for (const [, label] of SCREENS) {
    await page.getByRole('link', { name: new RegExp(label) }).click();
    await expect(page.getByLabel('현재 스크립트', { exact: true })).toHaveValue('d0000000-0000-4000-8000-000000000001');
  }
});
