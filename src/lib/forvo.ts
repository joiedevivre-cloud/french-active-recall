// Forvo: native speakers' recordings of a word. We only LINK to the public
// word page (opens in a new tab) -- no Forvo API, no key, no audio download,
// no scraping.
//
// Pure -- tested in src/lib/forvo.test.ts.

/**
 * The term to look up for a card's headword:
 * - Unicode NFC, so an accent typed as "e + ◌́" (macOS/iOS input) becomes the
 *   single "é" Forvo uses in its URLs;
 * - curly apostrophes -> "'" ("aujourd’hui" -> "aujourd'hui");
 * - learning notation dropped: "avoir du mal à + infinitif" -> "avoir du mal à",
 *   "se projeter dans (GN)" -> "se projeter dans";
 * - surrounding quotes and trailing punctuation dropped, spaces collapsed.
 * Case is kept (proper nouns).
 */
export function forvoTerm(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .normalize('NFC')
    .replace(/[’‘`ʼ]/g, "'")
    .split(/\s\+\s|\s\+$|^\+\s/)[0]
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[«»"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.,;:!?…/+-]+$/u, '')
    .trim();
}

/** https://forvo.com/word/{encodeURIComponent(word)}/#fr -- '' when there is no word. */
export function forvoUrl(word: string | null | undefined): string {
  const term = forvoTerm(word);
  return term ? `https://forvo.com/word/${encodeURIComponent(term)}/#fr` : '';
}
