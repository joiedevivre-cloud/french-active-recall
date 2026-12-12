import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// Tap-a-word sentences (src/components/clickable/ClickableSentence.tsx).
// Speech synthesis is replaced by a recorder: every utterance is pushed to
// window.__spoken, lasts 150 ms, and cancel() interrupts it like a browser.

async function fakeSpeech(page: Page, opts: { french?: boolean } = {}) {
  await page.addInitScript((french) => {
    const w = window as unknown as { __spoken: string[]; __speaking: number };
    w.__spoken = [];
    w.__speaking = 0;
    type U = { text: string; rate: number; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null; _t?: number };
    let cur: U | null = null;
    const synth = {
      speaking: false,
      paused: false,
      pending: false,
      getVoices: () => [
        { voiceURI: 'test-en-US', name: 'Test English', lang: 'en-US', localService: true, default: true },
        ...(french ? [{ voiceURI: 'test-fr-CA', name: 'Test fr-CA', lang: 'fr-CA', localService: true, default: false }] : []),
      ],
      speak(u: U) {
        if (cur) throw new Error('two utterances at once');
        w.__spoken.push(u.text);
        cur = u;
        w.__speaking = 1;
        u._t = window.setTimeout(() => {
          if (cur !== u) return;
          cur = null;
          w.__speaking = 0;
          u.onend?.();
        }, 150);
      },
      cancel() {
        const u = cur;
        cur = null;
        w.__speaking = 0;
        if (u) {
          window.clearTimeout(u._t);
          u.onerror?.({ error: 'interrupted' });
        }
      },
      pause() {},
      resume() {},
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    (window as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = class {
      text: string;
      rate = 1;
      lang = '';
      voice = null;
      onend = null;
      onerror = null;
      constructor(t: string) {
        this.text = t;
      }
      addEventListener() {}
    };
  }, opts.french !== false);
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
const word = (page: Page, sentence: RegExp, w: string) =>
  page.getByTestId('clickable-sentence').filter({ hasText: sentence }).first().getByRole('button', { name: w, exact: true });

for (const vp of [
  { name: 'mobile', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1280, height: 800, touch: false },
]) {
  test.describe(`${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch });

    test(`tap a word in the script: only that word plays, panel with Forvo opens (${vp.name})`, async ({ page, pageErrors }, testInfo) => {
      await fakeSpeech(page);
      await page.goto('roleplay/listen');
      const vois = word(page, /je vois flou de loin/, 'vois');
      if (vp.touch) await vois.tap();
      else await vois.click();

      await expect(vois).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => spoken(page)).toEqual(['vois']); // the word, not the whole line
      const panel = page.getByTestId('word-panel');
      await expect(panel).toHaveCount(1);
      await expect(panel.getByRole('link', { name: /Forvo 원어민 발음: vois/ })).toHaveAttribute('href', 'https://forvo.com/word/vois/#fr');
      await expect(panel.getByRole('link', { name: /Forvo 원어민 발음/ })).toHaveAttribute('target', '_blank');
      await panel.screenshot({ path: testInfo.outputPath(`word-panel-${vp.name}.png`) });

      // elision: "l'astigmatisme" is one word; Forvo offers the form first, then "astigmatisme"
      await word(page, /Mon père a de/, "l'astigmatisme").click();
      await expect(page.getByTestId('word-panel')).toHaveCount(1); // the old selection closed
      await expect(vois).toHaveAttribute('aria-pressed', 'false');
      const p2 = page.getByTestId('word-panel');
      await expect(p2.getByRole('link', { name: /Forvo 원어민 발음: l'astigmatisme/ })).toHaveAttribute('href', `https://forvo.com/word/${encodeURIComponent("l'astigmatisme")}/#fr`);
      await expect(p2.getByRole('link', { name: '원형 “astigmatisme”으로 Forvo 검색' })).toHaveAttribute('href', 'https://forvo.com/word/astigmatisme/#fr');

      // the line text is unchanged
      await expect(page.getByTestId('clickable-sentence').filter({ hasText: /Mon père/ }).first()).toHaveText("Mon père a de l'astigmatisme.");
      expect(pageErrors).toEqual([]);
    });
  });
}

test('multi select: neighbouring words play as one phrase, separate words in order', async ({ page }) => {
  await fakeSpeech(page);
  await page.goto('roleplay/listen');
  const line = /je vois flou de loin/;
  await word(page, line, 'flou').click();
  const panel = page.getByTestId('word-panel');
  await panel.getByRole('button', { name: '복수 선택' }).click();
  await word(page, line, 'loin').click();
  await word(page, line, 'de').click();
  await word(page, line, 'Je').click();
  await expect(panel.getByTestId('word-panel-selection')).toHaveText('Je · flou de loin'); // sentence order
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe('Je'); // tapping a word plays it
  await page.evaluate(() => ((window as unknown as { __spoken: string[] }).__spoken = []));
  await panel.getByRole('button', { name: /선택 순서대로 듣기/ }).click();
  await expect.poll(() => spoken(page)).toEqual(['Je', 'flou de loin']);

  // deselect, then clear
  await word(page, line, 'Je').click();
  await expect(panel.getByTestId('word-panel-selection')).toHaveText('flou de loin');
  await panel.getByRole('button', { name: '선택 초기화' }).click();
  await expect(page.getByTestId('word-panel')).toHaveCount(0);
});

test('repeat forever, pause, resume and stop; a sentence never plays over a word', async ({ page }) => {
  await fakeSpeech(page);
  await page.goto('roleplay/listen');
  await word(page, /je vois flou de loin/, 'flou').click();
  const panel = page.getByTestId('word-panel');
  await panel.getByLabel('반복 횟수').selectOption('0');
  await panel.getByRole('button', { name: '🔁 반복 듣기' }).click();
  await expect.poll(async () => (await spoken(page)).length, { timeout: 15_000 }).toBeGreaterThan(3);

  await panel.getByRole('button', { name: '⏸ 일시정지' }).click();
  const atPause = (await spoken(page)).length;
  await page.waitForTimeout(2500);
  expect((await spoken(page)).length).toBe(atPause);

  await panel.getByRole('button', { name: '▶ 이어 듣기' }).click();
  await expect.poll(async () => (await spoken(page)).length, { timeout: 15_000 }).toBeGreaterThan(atPause);

  // playing the whole line stops the word loop (the fake throws if two overlap)
  await page.getByRole('button', { name: '2번 문장 듣기', exact: true }).click();
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe('Bonjour. Je viens parce que je vois flou de loin.');
  const afterLine = (await spoken(page)).length;
  await page.waitForTimeout(2500);
  expect((await spoken(page)).slice(afterLine).filter((t) => t === 'flou')).toEqual([]);

  // stop
  await word(page, /je vois flou de loin/, 'loin').click();
  await panel.getByRole('button', { name: '🔁 반복 듣기' }).click();
  await panel.getByRole('button', { name: '⏹ 중지' }).click();
  const atStop = (await spoken(page)).length;
  await page.waitForTimeout(2500);
  expect((await spoken(page)).length).toBe(atStop);
});

test('meaning only on request (one AI call, cached) and explicit add to the 단어장', async ({ page, db }) => {
  db.handlers.word = (body) => ({
    word: { lemma: 'voir', part_of_speech: 'verbe', gender: null, meaning_ko: '보다', context_meaning_ko: '(멀리 있는 것이) 보이다', form_note_ko: `${String(body.word)}: présent de l'indicatif, 1re personne du singulier` },
  });
  await fakeSpeech(page);
  await page.goto('roleplay/listen');
  await word(page, /je vois flou de loin/, 'vois').click();
  const panel = page.getByTestId('word-panel');
  expect(db.calls.filter((c) => c.action === 'word')).toHaveLength(0); // selecting costs nothing
  expect(db.table('lemmas')).toHaveLength(0); // ...and saves nothing

  await panel.getByRole('button', { name: /뜻·classe·lemme 보기/ }).click();
  await expect(panel.getByTestId('word-info')).toContainText('lemme voir');
  await expect(panel.getByTestId('word-info')).toContainText('classe verbe');
  await expect(panel.getByTestId('word-info')).not.toContainText('동사'); // grammar terms in French only
  await expect(panel.getByTestId('word-info')).toContainText('(멀리 있는 것이) 보이다');
  await expect(panel.getByRole('link', { name: '원형 “voir”으로 Forvo 검색' })).toHaveAttribute('href', 'https://forvo.com/word/voir/#fr');
  expect(db.calls.filter((c) => c.action === 'word')).toEqual([{ action: 'word', body: { action: 'word', word: 'vois', sentence: 'Bonjour. Je viens parce que je vois flou de loin.' } }]);

  await panel.getByRole('button', { name: '＋ 단어장에 추가 (voir)' }).click();
  await expect(panel.getByTestId('word-added')).toContainText('단어장에 추가했어요');
  expect(db.table('lemmas')).toEqual([expect.objectContaining({ lemma: 'voir', part_of_speech: 'verbe', forms: ['vois'] })]);
  expect(db.table('lemma_usages')).toEqual([expect.objectContaining({ label: '보다', meaning_ko: '보다', source: 'dictionary' })]);

  // same word again: from the cache, no second AI call
  await panel.getByRole('button', { name: '선택 초기화' }).click();
  await word(page, /je vois flou de loin/, 'vois').click();
  await expect(page.getByTestId('word-info')).toContainText('lemme voir');
  expect(db.calls.filter((c) => c.action === 'word')).toHaveLength(1);
});

test('Shadowing: full-sentence button, word practice keeps the step, position survives a reload', async ({ page }) => {
  await fakeSpeech(page);
  await page.goto('roleplay/listen');
  await page.getByRole('button', { name: /Shadowing/ }).click();
  await page.getByRole('combobox').last().selectOption({ label: '2. Bonjour. Je viens parce que je vois flou de loin.' });
  await page.getByRole('button', { name: '다음 단계' }).click();
  await page.getByRole('button', { name: '다음 단계' }).click();
  await expect(page.getByText('3. 다시 들어 보세요')).toBeVisible();

  await page.getByRole('button', { name: '🔊 전체 문장 듣기' }).click();
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe('Bonjour. Je viens parce que je vois flou de loin.');

  await word(page, /Je viens parce que/, 'flou').click();
  await expect(page.getByTestId('word-panel')).toHaveCount(1);
  await expect(page.getByText('3. 다시 들어 보세요')).toBeVisible(); // step not reset

  // e.g. the mobile browser reloads the tab after a Forvo visit
  await page.reload();
  await page.getByRole('button', { name: /Shadowing/ }).click();
  await expect(page.getByText('3. 다시 들어 보세요')).toBeVisible();
  await expect(word(page, /Je viens parce que/, 'flou')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('word-panel')).toHaveCount(1);
});

test('key expressions, examples and the speaking drill use the same tappable words', async ({ page }) => {
  await fakeSpeech(page);
  await page.goto('roleplay/expressions');
  const card = page.getByTestId('clickable-sentence').filter({ hasText: /voir flou de loin/ }).first();
  await card.getByRole('button', { name: 'flou', exact: true }).click();
  await expect(page.getByTestId('word-panel')).toHaveCount(1);
  await expect.poll(() => spoken(page)).toEqual(['flou']);
  // tapping a word didn't open/close the card
  await expect(page.getByRole('button', { name: '자세히 ▾' }).first()).toBeVisible();

  await page.goto('roleplay/listen');
  await page.getByRole('button', { name: /말하기 집중 훈련/ }).click();
  const drill = page.getByTestId('speaking-drill');
  await drill.getByTestId('clickable-sentence').first().getByRole('button').first().click();
  await expect(drill.getByTestId('word-panel')).toHaveCount(1);
});

test('a device without any French voice never reads French with the English voice', async ({ page }) => {
  await fakeSpeech(page, { french: false });
  await page.goto('roleplay/listen');
  await word(page, /je vois flou de loin/, 'vois').click();
  await expect(page.getByTestId('no-french-voice')).toBeVisible();
  await page.getByRole('button', { name: '2번 문장 듣기', exact: true }).click();
  await page.waitForTimeout(1000);
  expect(await spoken(page)).toEqual([]);
  // Forvo still works
  await expect(page.getByTestId('word-panel').getByRole('link', { name: /Forvo 원어민 발음: vois/ })).toBeVisible();
});

test('words are tappable in AI corrections and textbook lines (오답 노트)', async ({ page }) => {
  await fakeSpeech(page);
  await page.goto('roleplay/errors');
  await page.getByText("J'ai tendance de plisser les yeux.").click(); // open the card
  const corrected = page.getByTestId('clickable-sentence').filter({ hasText: "J'ai tendance à plisser les yeux." }).first();
  await corrected.getByRole('button', { name: 'à', exact: true }).click();
  await expect.poll(() => spoken(page)).toEqual(['à']);
  await expect(page.getByTestId('word-panel')).toHaveCount(1);
  const original = page.getByTestId('clickable-sentence').filter({ hasText: 'Depuis deux mois' }).first();
  await original.getByRole('button', { name: 'caractères', exact: true }).click();
  await expect(page.getByTestId('word-panel').getByRole('link', { name: /Forvo 원어민 발음: caractères/ })).toHaveAttribute('href', 'https://forvo.com/word/caract%C3%A8res/#fr');
});

test('generated examples show their own structure and CEFR and are tappable', async ({ page, db }) => {
  db.handlers.examples = (body) => {
    const rows = [
      { text_fr: "Il n'a jamais eu tendance à se plaindre.", text_ko: '그는 불평하는 경향이 전혀 없었다.', structure: 'passé composé + négation ne… jamais', level: 'B2' },
      { text_fr: 'Si tu as tendance à oublier, note tout.', text_ko: '잊어버리는 경향이 있다면 다 적어 둬.', structure: 'subordonnée de condition + impératif', level: 'B1' },
    ].map((r) => ({ ...r, key_expression_id: body.keyExpressionId, kind: 'application', source_type: 'ai' }));
    db.seed('roleplay_examples', rows);
    return { examples: db.table('roleplay_examples').slice(-rows.length) };
  };
  await fakeSpeech(page);
  await page.goto('roleplay/expressions');
  await page.getByRole('button', { name: '자세히 ▾' }).first().click();
  await page.getByRole('button', { name: /응용 예문 5개 생성|예문 5개 더 생성/ }).first().click();
  await expect(page.getByText('passé composé + négation ne… jamais')).toBeVisible();
  await expect(page.getByText(/B2/).first()).toBeVisible();
  await page.getByTestId('clickable-sentence').filter({ hasText: "Il n'a jamais eu tendance" }).first().getByRole('button', { name: 'plaindre', exact: true }).click();
  await expect.poll(() => spoken(page)).toEqual(['plaindre']);
});

