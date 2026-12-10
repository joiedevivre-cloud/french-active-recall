import { test as base, expect } from '@playwright/test';
import { fakeSessionStorage, type MockDb } from './mockBackend';
import { DIALOGUE_ID, seededDb } from './seed';

/**
 * Every test gets a fresh seeded mock database and a page that is already
 * signed in, has the optometry script selected and uses typed answers.
 * Speech synthesis is removed so AI lines wait for "들었어요 · 계속"
 * instead of depending on installed voices.
 */
export const test = base.extend<{ db: MockDb; pageErrors: string[] }>({
  db: async ({}, use) => {
    await use(seededDb());
  },
  pageErrors: async ({}, use) => {
    await use([]);
  },
  page: async ({ page, db, pageErrors }, use) => {
    await db.install(page);
    const [key, value] = fakeSessionStorage();
    await page.addInitScript(
      ([k, v, dialogueId]) => {
        if (!localStorage.getItem('e2e:init')) {
          localStorage.setItem(k, v);
          localStorage.setItem('roleplay:selected-dialogue', dialogueId);
          localStorage.setItem('roleplay:answer-prefs', JSON.stringify({ mode: 'text', silenceMs: 0 }));
          localStorage.setItem('e2e:init', '1');
        }
        // no TTS in headless runs: the app falls back to its "no voice" path
        Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true });
      },
      [key, value, DIALOGUE_ID] as const
    );
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await use(page);
  },
});

export { expect };
