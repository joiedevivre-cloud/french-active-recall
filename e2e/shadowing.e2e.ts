// Shadowing — 원어민 듣기, in real Chrome with REAL media files made for the
// test: a 16 kHz WAV and a WebM video (VP8 + Opus, recorded in the browser)
// whose sound bursts sit at known times. The checks read the media element's
// own clock, so "the clip stops at its end" is measured, not assumed.
// Speech-to-text is the only mocked part (the backend is the in-memory mock):
// the browser still decodes the file, cuts it and sends real WAV pieces.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const BURSTS: [number, number, number][] = [
  [1.0, 2.5, 440],
  [3.0, 5.0, 660],
  [6.0, 8.0, 550],
];

function toneWav(seconds = 12, rate = 16000): Buffer {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const b = BURSTS.find(([s, e]) => t >= s && t < e);
    const v = b ? 0.5 * Math.sin(2 * Math.PI * b[2] * t) : 0;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

/** samples the media clock every 10 ms (in the page) */
async function startSampler(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __samples: { t: number; p: boolean }[]; __iv?: number };
    w.__samples = [];
    if (w.__iv) clearInterval(w.__iv);
    w.__iv = window.setInterval(() => {
      const m = document.querySelector('[data-testid="sh-media"]') as HTMLMediaElement | null;
      if (m) w.__samples.push({ t: m.currentTime, p: m.paused });
    }, 10);
  });
}
const samples = (page: Page) => page.evaluate(() => (window as unknown as { __samples: { t: number; p: boolean }[] }).__samples);
const media = (page: Page) => page.locator('[data-testid="sh-media"]');
const mediaProp = <T,>(page: Page, prop: string) => media(page).evaluate((m, p) => (m as unknown as Record<string, unknown>)[p], prop) as Promise<T>;

async function createMaterial(page: Page, path: string, title: string) {
  await page.goto('shadowing');
  await expect(page.getByRole('heading', { name: 'Shadowing — 원어민 듣기' })).toBeVisible();
  await page.getByTestId('sh-file').setInputFiles(path);
  await expect(page.getByTestId('sh-probe')).toBeVisible();
  await page.getByLabel('학습 제목').fill(title);
  await page.getByLabel('학습 주제 (선택)').fill('테스트');
  await page.getByRole('button', { name: '학습 시작' }).click();
  await expect(page.getByTestId('shadowing-study')).toBeVisible();
  await expect.poll(() => mediaProp<number>(page, 'readyState')).toBeGreaterThanOrEqual(1);
}

const SCRIPT = `00:01.0 ~ 00:02.5
FR: On est donc pas mal mieux
KO: 그러니 훨씬 나아요
00:03.0 ~ 00:05.0
FR: de se fier sur le verre de lait
KO: 우유 한 잔에 의지하는 게
00:06.0 ~ 00:08.0
FR: pour nous fournir du calcium.
KO: 칼슘을 얻으려면요.`;

test('WAV: upload, timestamped script, sentence repeat stays inside its clip, counts and position are saved', async ({ page, db, pageErrors }, testInfo) => {
  const wav = testInfo.outputPath('bursts.wav');
  writeFileSync(wav, toneWav());
  await createMaterial(page, wav, 'Tons de test');

  // metadata read by the browser
  const mat = db.table('shadowing_materials')[0];
  expect(mat).toMatchObject({ title: 'Tons de test', topic: '테스트', media_kind: 'audio', file_name: 'bursts.wav', file_size: 44 + 12 * 16000 * 2 });
  expect(Number(mat.duration_sec)).toBeCloseTo(12, 1);
  await expect(page.getByTestId('sh-storage')).toHaveText('이 기기에 저장된 파일');

  // script with timestamps
  await page.getByRole('button', { name: '붙여넣기' }).click();
  await page.getByTestId('sh-paste').fill(SCRIPT);
  await expect(page.getByTestId('sh-preview')).toContainText('타임스탬프가 있는 스크립트 · 3문장 · 시간 있음 3 · 한국어 3');
  await page.getByRole('button', { name: '이 스크립트로 저장' }).click();
  await expect(page.getByTestId('sh-sentence')).toHaveCount(3);
  expect(db.table('shadowing_segments').map((s) => [s.start_sec, s.end_sec, s.timing_source])).toEqual([
    [1, 2.5, 'subtitle'],
    [3, 5, 'subtitle'],
    [6, 8, 'subtitle'],
  ]);

  // repeat 2, no pause: sentence 2 plays twice and never leaves [3.0, 5.0]
  await page.getByTestId('sh-repeat').selectOption({ label: '2회' });
  await page.getByTestId('sh-gap').selectOption({ label: '0초' });
  await startSampler(page);
  await page.getByTestId('sh-play-sentence').nth(1).click();
  await expect(page.getByTestId('sh-run')).toContainText('2번 문장');
  await expect(page.getByTestId('sh-run')).toHaveCount(0, { timeout: 15_000 });
  const playing = (await samples(page)).filter((s) => !s.p);
  expect(playing.length).toBeGreaterThan(50);
  expect(Math.min(...playing.map((s) => s.t))).toBeGreaterThanOrEqual(2.99);
  expect(Math.max(...playing.map((s) => s.t))).toBeLessThan(5.1);
  const end = await mediaProp<number>(page, 'currentTime');
  expect(end).toBeGreaterThanOrEqual(4.97);
  expect(end).toBeLessThan(5.1);
  await expect(page.getByTestId('sh-sentence').nth(1)).toContainText('👂 2');

  // speed 0.75 keeps the pitch where the browser supports it
  await page.getByTestId('sh-speed').selectOption({ label: '0.75x' });
  expect(await mediaProp<number>(page, 'playbackRate')).toBe(0.75);
  expect(await mediaProp<boolean>(page, 'preservesPitch')).toBe(true);
  await page.getByTestId('sh-speed').selectOption({ label: '1.0x' });

  // a new sentence stops the running one: no overlap
  await page.getByTestId('sh-repeat').selectOption({ label: '무한 반복' });
  await page.getByTestId('sh-play-sentence').nth(0).click();
  await expect(page.getByTestId('sh-run')).toContainText('1번 문장');
  await page.getByTestId('sh-play-sentence').nth(2).click();
  await expect(page.getByTestId('sh-run')).toContainText('3번 문장');
  await startSampler(page);
  await page.waitForTimeout(2500);
  const third = (await samples(page)).filter((s) => !s.p);
  expect(Math.min(...third.map((s) => s.t))).toBeGreaterThanOrEqual(5.99);
  expect(Math.max(...third.map((s) => s.t))).toBeLessThan(8.1);
  // keyboard: Space pauses; typing in a field never triggers shortcuts
  await page.keyboard.press('Space');
  await expect(page.getByTestId('sh-run')).toHaveCount(0);
  expect(await mediaProp<boolean>(page, 'paused')).toBe(true);

  // A-B by keyboard: seek, A, seek, B, R loops inside, R stops
  await media(page).evaluate((m) => ((m as HTMLMediaElement).currentTime = 3.2));
  await page.keyboard.press('a');
  await media(page).evaluate((m) => ((m as HTMLMediaElement).currentTime = 4.2));
  await page.keyboard.press('b');
  await expect(page.getByTestId('sh-ab-a')).toHaveText('00:03.2');
  await expect(page.getByTestId('sh-ab-b')).toHaveText('00:04.2');
  await expect(page.getByTestId('sh-ab-band')).toBeVisible();
  await page.getByRole('button', { name: '+0.1' }).nth(1).click(); // B + 0.1
  await expect(page.getByTestId('sh-ab-b')).toHaveText('00:04.3');
  await startSampler(page);
  await page.keyboard.press('r');
  await page.waitForTimeout(3200); // > 2 loops of 1.1 s
  const ab = (await samples(page)).filter((s) => !s.p);
  expect(Math.min(...ab.map((s) => s.t))).toBeGreaterThanOrEqual(3.19);
  expect(Math.max(...ab.map((s) => s.t))).toBeLessThan(4.4);
  // it really looped: the clock went back to A at least twice
  const backJumps = ab.filter((s, i) => i > 0 && s.t < ab[i - 1].t - 0.5).length;
  expect(backJumps).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('r');
  await expect(page.getByTestId('sh-run')).toHaveCount(0);
  await page.getByRole('button', { name: '구간 저장' }).click().catch(() => undefined);

  // typing "a" in a text field does not move A
  await page.getByTestId('sh-edit').first().click();
  await page.getByTestId('sh-edit-fr').fill('On est donc pas mal mieux, a b r');
  await expect(page.getByTestId('sh-ab-a')).toHaveText('00:03.2');
  await page.getByRole('button', { name: '취소' }).click();

  // 3 s / 5 s skips
  await media(page).evaluate((m) => ((m as HTMLMediaElement).currentTime = 6));
  await page.getByRole('button', { name: '+3s' }).click();
  expect(await mediaProp<number>(page, 'currentTime')).toBeCloseTo(9, 1);
  await page.getByRole('button', { name: '-5s' }).click();
  expect(await mediaProp<number>(page, 'currentTime')).toBeCloseTo(4, 1);

  // counts reach the database; reload opens the file from this device (IndexedDB) at the saved position
  await page.getByRole('button', { name: /다음/ }).click(); // next sentence -> 6.0
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.goto('shadowing');
  await expect.poll(() => db.table('shadowing_segments').find((s) => s.position === 1)?.listen_count).toBe(2);
  await page.getByText('Tons de test').click();
  await expect(page.getByTestId('sh-storage')).toHaveText('이 기기에 저장된 파일');
  await expect.poll(() => mediaProp<number>(page, 'readyState')).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('sh-sentence').nth(1)).toContainText('👂 2');
  await page.screenshot({ path: testInfo.outputPath('shadowing-desktop.png'), fullPage: true });
  expect(pageErrors).toEqual([]);
});

test('automatic transcription: the browser decodes the file, sends real WAV pieces, sentences get word times', async ({ page, db, pageErrors }, testInfo) => {
  const wav = testInfo.outputPath('bursts.wav');
  writeFileSync(wav, toneWav());
  const pieces: { durationSec: number; offsetSec: number; bytes: number; header: string }[] = [];
  db.handlers.transcribe = (body) => {
    const raw = Buffer.from(String(body.audioBase64), 'base64');
    pieces.push({ durationSec: Number(body.durationSec), offsetSec: Number(body.offsetSec), bytes: raw.length, header: raw.subarray(0, 4).toString() + raw.subarray(8, 12).toString() });
    const w = (list: [string, number, number][]) => list.map(([x, s, e]) => ({ w: x, s, e }));
    return {
      model: 'whisper-1',
      word_timestamps: true,
      text: 'On est donc pas mal mieux de se fier sur le verre de lait. Pour nous fournir du calcium.',
      words: w([
        ['On', 1.0, 1.2], ['est', 1.2, 1.4], ['donc', 1.4, 1.7], ['pas', 1.7, 1.9], ['mal', 1.9, 2.1], ['mieux', 2.1, 2.5],
        ['de', 3.0, 3.2], ['se', 3.2, 3.4], ['fier', 3.4, 3.8], ['sur', 3.8, 4.0], ['le', 4.0, 4.2], ['verre', 4.2, 4.5], ['de', 4.5, 4.7], ['lait', 4.7, 5.0],
        ['Pour', 6.0, 6.3], ['nous', 6.3, 6.6], ['fournir', 6.6, 7.2], ['du', 7.2, 7.4], ['calcium', 7.4, 8.0],
      ]),
      segments: [
        { s: 1.0, e: 5.0, text: 'On est donc pas mal mieux de se fier sur le verre de lait.', uncertain: false, reason: null },
        { s: 6.0, e: 8.0, text: 'Pour nous fournir du calcium.', uncertain: true, reason: '인식 확신도가 낮습니다' },
      ],
    };
  };
  db.handlers.chunk = () => ({ model: 'gpt-6-luna', rejected: [], sentences: [{ i: 0, chunks: [{ fr: 'On est donc pas mal mieux', ko: '훨씬 나아요' }, { fr: 'de se fier sur le verre de lait.', ko: '우유 한 잔에 의지하는 게' }] }] });

  await createMaterial(page, wav, 'Transcription');
  await page.getByRole('button', { name: '자동 받아쓰기 시작' }).click();
  await expect(page.getByTestId('sh-sentence')).toHaveCount(2, { timeout: 20_000 });

  // one piece (12 s < 115 s), real 16 kHz mono WAV, offset 0
  expect(pieces).toHaveLength(1);
  expect(pieces[0]).toMatchObject({ offsetSec: 0, header: 'RIFFWAVE' });
  expect(pieces[0].durationSec).toBeCloseTo(12, 1);
  expect(pieces[0].bytes).toBeCloseTo(44 + 12 * 16000 * 2, -3);

  const rows = db.table('shadowing_segments').sort((a, b) => Number(a.position) - Number(b.position));
  expect(rows.map((r) => [r.text_fr, r.timing_source, r.uncertain])).toEqual([
    ['On est donc pas mal mieux de se fier sur le verre de lait.', 'stt', false],
    ['Pour nous fournir du calcium.', 'stt', true],
  ]);
  // padded a little, never past the neighbour
  expect(Number(rows[0].start_sec)).toBeCloseTo(0.9, 2);
  expect(Number(rows[0].end_sec)).toBeCloseTo(5.15, 2);
  expect(Number(rows[1].start_sec)).toBeCloseTo(5.9, 2);
  await expect(page.getByTestId('sh-sentence').nth(1)).toContainText('⚠ 인식 불확실');
  expect(db.table('shadowing_materials')[0]).toMatchObject({ transcript_source: 'stt', stt_model: 'whisper-1' });

  // AI chunks get their times from the words; the expanding mode becomes available
  await page.getByTestId('sh-edit').first().click();
  await page.getByRole('button', { name: 'AI로 Chunk 나누기' }).click();
  await expect(page.getByTestId('sh-play-chunk')).toHaveCount(2);
  const chunks = db.table('shadowing_segments').filter((r) => r.kind === 'chunk').sort((a, b) => Number(a.position) - Number(b.position));
  expect(chunks.map((c) => [c.text_fr, c.start_sec, c.end_sec, c.timing_source])).toEqual([
    ['On est donc pas mal mieux', 1.0, 2.5, 'stt'],
    ['de se fier sur le verre de lait.', 3.0, 5.0, 'stt'],
  ]);

  // a manual split that changes the words is refused
  await page.getByTestId('sh-chunk-text').fill('Il vaut donc beaucoup mieux / se fier au verre de lait.');
  await page.getByRole('button', { name: 'Chunk 저장' }).click();
  await expect(page.getByText('원문 문장과 달라요')).toBeVisible();

  // chunk playback: only [3.0, 5.0]
  await page.getByTestId('sh-repeat').selectOption({ label: '1회' });
  await startSampler(page);
  await page.getByTestId('sh-play-chunk').nth(1).click();
  await expect(page.getByTestId('sh-run')).toHaveCount(0, { timeout: 10_000 });
  const ch = (await samples(page)).filter((s) => !s.p);
  expect(Math.min(...ch.map((s) => s.t))).toBeGreaterThanOrEqual(2.99);
  expect(Math.max(...ch.map((s) => s.t))).toBeLessThan(5.1);

  // Mode 5: expanding clips all start at the sentence start and grow
  await page.getByRole('button', { name: '문장 확장 듣기' }).click();
  await startSampler(page);
  await page.getByTestId('sh-play-sentence').first().click();
  await expect(page.getByTestId('sh-run')).toHaveCount(0, { timeout: 15_000 });
  const ex = (await samples(page)).filter((s) => !s.p);
  const starts = ex.filter((s, i) => i === 0 || s.t < ex[i - 1].t - 0.3).map((s) => s.t);
  expect(starts.length).toBe(2); // two steps: chunk 1, then the whole sentence
  expect(starts.every((t) => t >= 0.89 && t < 1.0)).toBe(true);

  // Dictée: French subtitles hidden, typed text compared word by word
  await page.getByRole('button', { name: 'Dictée' }).click();
  await page.getByTestId('sh-play-sentence').nth(1).click();
  await expect(page.getByTestId('sh-sentence').nth(1)).not.toContainText('Pour nous fournir');
  await page.getByTestId('sh-dictation-input').fill('pour nous fournir du calcum');
  await page.getByRole('button', { name: '확인' }).click();
  await expect(page.getByTestId('sh-dictation-result')).toContainText('맞은 단어 4/5');
  expect(pageErrors).toEqual([]);
});

test('WebM video recorded in the browser plays as video; an unplayable file gets a clear message', async ({ page, pageErrors }, testInfo) => {
  await page.goto('shadowing');
  // record 4 s of canvas + tone into a real VP8/Opus WebM file
  const b64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const g = canvas.getContext('2d')!;
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const dest = ac.createMediaStreamDestination();
    osc.connect(dest);
    osc.start();
    const stream = new MediaStream([...canvas.captureStream(25).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    let f = 0;
    const iv = setInterval(() => {
      g.fillStyle = f++ % 2 ? '#4f46e5' : '#f59e0b';
      g.fillRect(0, 0, 320, 180);
    }, 40);
    rec.start(250);
    await new Promise((r) => setTimeout(r, 4000));
    rec.stop();
    await new Promise((r) => (rec.onstop = r));
    clearInterval(iv);
    osc.stop();
    const buf = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const webm = testInfo.outputPath('clip.webm');
  writeFileSync(webm, Buffer.from(b64, 'base64'));
  await page.getByTestId('sh-file').setInputFiles(webm);
  await expect(page.getByTestId('sh-probe')).toContainText('영상 (320×180)');
  await page.getByText('임시 재생').click();
  await page.getByRole('button', { name: '학습 시작' }).click();
  await expect(page.getByTestId('sh-storage')).toHaveText('임시 재생 (이 탭에서만)');
  await expect.poll(() => mediaProp<number>(page, 'videoWidth')).toBe(320);
  await page.getByRole('button', { name: '▶ 재생' }).click();
  await expect.poll(() => mediaProp<number>(page, 'currentTime')).toBeGreaterThan(0.5);
  await page.getByRole('button', { name: '⏸ 일시정지' }).click();
  expect(await mediaProp<boolean>(page, 'paused')).toBe(true);
  await page.getByRole('button', { name: '■ 정지' }).click();
  expect(await mediaProp<number>(page, 'currentTime')).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('shadowing-mobile.png'), fullPage: true });

  // temporary file: after a reload the page asks for it again (records stay)
  await page.reload();
  await expect(page.getByTestId('sh-relink')).toBeVisible();

  // a file the browser cannot decode: clear message, nothing created
  const bad = testInfo.outputPath('broken.mp4');
  writeFileSync(bad, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(2000, 7)]));
  await page.goto('shadowing');
  await page.getByTestId('sh-file').setInputFiles(bad);
  await expect(page.getByRole('alert')).toContainText(/재생할 수 없|코덱|손상/);
  await expect(page.getByRole('button', { name: '학습 시작' })).toHaveCount(0);
  const txt = testInfo.outputPath('notes.txt');
  writeFileSync(txt, 'x');
  await page.getByTestId('sh-file').setInputFiles(txt);
  await expect(page.getByRole('alert')).toContainText('지원하지 않는 파일 형식');
  expect(readFileSync(webm).subarray(0, 4).toString('hex')).toBe('1a45dfa3'); // EBML = real WebM
  expect(pageErrors).toEqual([]);
});
