import { expect, test } from './fixtures';

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 800 },
];

for (const vp of VIEWPORTS) {
  test(`home menu shows the role-play card next to practice (${vp.name})`, async ({ page, pageErrors }, testInfo) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('');
    const cards = page.locator('main a.rounded-2xl');
    await expect(page.getByRole('link', { name: /실전 역할극 \(Simulation orale\)/ })).toBeVisible();

    // every existing card is kept; role-play sits right after practice; AI chat stays its own card
    const labels = (await cards.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
    const order = ['수업 모드', '오늘의 학습', '문장·말하기 훈련', '실전 역할극 (Simulation orale)', 'AI 대화 시작', '전체 표현장', 'Shadowing — 원어민 듣기', '학습 대시보드'];
    expect(order.map((l) => labels.findIndex((x) => x.includes(l)))).toEqual(order.map((_, i) => labels.findIndex((x) => x.includes(order[0])) + i));

    // practice and role-play share a row (same top), each card fully on screen horizontally
    const practice = (await page.getByRole('link', { name: /문장·말하기 훈련/ }).boundingBox())!;
    const roleplay = (await page.getByRole('link', { name: /실전 역할극/ }).boundingBox())!;
    expect(Math.abs(practice.y - roleplay.y)).toBeLessThan(2);
    expect(roleplay.x).toBeGreaterThan(practice.x);
    expect(roleplay.x + roleplay.width).toBeLessThanOrEqual(vp.width);
    // same card size as its neighbour (same design)
    expect(Math.abs(practice.width - roleplay.width)).toBeLessThan(2);

    await page.screenshot({ path: testInfo.outputPath(`home-${vp.name}.png`), fullPage: true });

    // the last card can be scrolled clear of the fixed bottom nav and clicked
    await page.getByRole('link', { name: /학습 대시보드/ }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goBack();

    // reuses the existing route
    await page.getByRole('link', { name: /실전 역할극/ }).click();
    await expect(page).toHaveURL(/\/french-active-recall\/roleplay$/);
    await expect(page.getByRole('heading', { name: '🎭 Simulation orale' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
}

test('AI chat and the More-menu entry are unchanged', async ({ page }) => {
  await page.goto('');
  await page.getByRole('link', { name: /AI 대화 시작/ }).click();
  await expect(page).toHaveURL(/\/ai-chat$/);
  await page.goto('more');
  await page.getByRole('link', { name: /Simulation orale · 역할극/ }).click();
  await expect(page).toHaveURL(/\/roleplay$/);
});
