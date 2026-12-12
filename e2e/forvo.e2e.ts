import { expect, test } from './fixtures';

// Forvo is only a link to the public word page: new tab, URL built from the word.

test('pronunciation cards link to Forvo and no longer show AI IPA or syllables', async ({ page, pageErrors }) => {
  await page.goto('roleplay/listen');
  await page.getByRole('button', { name: /발음 집중/ }).click();
  await expect(page.getByRole('button', { name: '🔊 astigmatisme' }).first()).toBeVisible();

  const link = page.getByRole('link', { name: '🔊 Forvo 원어민 발음' });
  await expect(link).toHaveAttribute('href', 'https://forvo.com/word/astigmatisme/#fr');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);

  await expect(page.getByText('as.tig.ma.tism')).toHaveCount(0);
  await expect(page.getByText(/음절/)).toHaveCount(0);
  // the rest of the card (TTS, AI features) is kept
  await expect(page.getByText('-sme 끝소리')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Vocabulaire thématique words link to their Forvo page', async ({ page }) => {
  await page.goto('roleplay/vocab');
  await expect(page.getByText('avoir les yeux secs').first()).toBeVisible();
  await expect(page.locator('a[href="https://forvo.com/word/avoir%20les%20yeux%20secs/#fr"]')).toHaveAttribute('target', '_blank');
});
