// One voice at a time across the whole app. Every player (the role-play
// playlist hook, speakFrench, speakFrenchLoop, playFrench, the word panel)
// claims the speech channel before it speaks; the previous owner is stopped
// so a sentence and a word never play together, and a repeating loop
// doesn't carry on after another player starts.

let owner: (() => void) | null = null;

/** Stops whoever is playing (unless it is `stop` itself) and makes `stop` the owner. */
export function claimSpeech(stop: (() => void) | null): void {
  const prev = owner;
  owner = stop;
  if (prev && prev !== stop) {
    try {
      prev();
    } catch {
      /* a broken player must not block the new one */
    }
  }
}

/** Called by a player that finished on its own. */
export function releaseSpeech(stop: () => void): void {
  if (owner === stop) owner = null;
}
