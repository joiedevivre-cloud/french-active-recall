import { describe, expect, it, vi } from 'vitest';
import { runPlaylist, type SpeakFn, type WaitFn } from './ttsPlaylist';
import { claimSpeech, releaseSpeech } from '@/lib/speechBus';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** speak() that stays "speaking" until the test ends the line or pause cancels it. */
function fakeSpeaker() {
  const spoken: string[] = [];
  let endLine: (() => void) | null = null;
  const speak: SpeakFn = (item) =>
    new Promise<void>((resolve) => {
      spoken.push(item.text);
      endLine = resolve;
    });
  return { spoken, speak, endLine: () => endLine?.() };
}
const wait: WaitFn = () => Promise.resolve();

describe('runPlaylist pause / resume', () => {
  it('pause holds playback and resume replays the cut line, then continues', async () => {
    const f = fakeSpeaker();
    const h = runPlaylist({ items: [{ key: 'a', text: 'flou' }, { key: 'b', text: 'de loin' }], rate: 1, gapMs: 0, rounds: 1, speak: f.speak, wait });
    await tick();
    expect(f.spoken).toEqual(['flou']);
    h.pause();
    f.endLine(); // the browser ends the utterance when pause cancels it
    await tick();
    await tick();
    expect(f.spoken).toEqual(['flou']);
    h.resume();
    await tick();
    expect(f.spoken).toEqual(['flou', 'flou']);
    f.endLine();
    await tick();
    expect(f.spoken).toEqual(['flou', 'flou', 'de loin']);
    f.endLine();
    await expect(h.done).resolves.toBe(true);
  });

  it('stop while paused ends playback', async () => {
    const f = fakeSpeaker();
    const h = runPlaylist({ items: [{ key: 'a', text: 'x' }], rate: 1, gapMs: 0, rounds: 0, speak: f.speak, wait });
    await tick();
    h.pause();
    f.endLine();
    await tick();
    h.stop();
    await expect(h.done).resolves.toBe(false);
  });
});

describe('speechBus', () => {
  it('stops the previous owner when another player claims speech', () => {
    const a = vi.fn();
    const b = vi.fn();
    claimSpeech(a);
    claimSpeech(b);
    expect(a).toHaveBeenCalledTimes(1);
    claimSpeech(b);
    expect(b).not.toHaveBeenCalled();
    releaseSpeech(b);
    claimSpeech(a);
    expect(b).not.toHaveBeenCalled();
    claimSpeech(null);
    expect(a).toHaveBeenCalledTimes(2);
  });
});
