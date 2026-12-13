// Dictée: what the learner typed vs the original script, word by word.
// Comparison only -- no AI call. Accent-only and case/punctuation differences
// are reported separately from wrong or missing words.

export type DictationMark = 'ok' | 'accent' | 'wrong' | 'missing' | 'extra';

export interface DictationToken {
  mark: DictationMark;
  /** the original word (missing / ok / accent / wrong) */
  original?: string;
  /** what was typed (extra / wrong / accent) */
  typed?: string;
}

export interface DictationResult {
  tokens: DictationToken[];
  /** correct words (ok) / words of the original */
  correct: number;
  accentOnly: number;
  total: number;
}

const words = (s: string) =>
  s
    .replace(/[’`´]/g, "'")
    .split(/[\s ]+/)
    .map((w) => w.replace(/^[«»"“”(.,;:!?…\-–—]+|[«»"“”).,;:!?…\-–—]+$/g, ''))
    .filter(Boolean);
const loose = (w: string) => w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const exact = (w: string) => w.toLowerCase();

export function compareDictation(typed: string, original: string): DictationResult {
  const a = words(original);
  const b = words(typed);
  const n = a.length;
  const m = b.length;
  // LCS on accent-insensitive forms (sentences are short)
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = loose(a[i]) === loose(b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const raw: DictationToken[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (loose(a[i]) === loose(b[j])) {
      raw.push({ mark: exact(a[i]) === exact(b[j]) ? 'ok' : 'accent', original: a[i], typed: b[j] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) raw.push({ mark: 'missing', original: a[i++] });
    else raw.push({ mark: 'extra', typed: b[j++] });
  }
  while (i < n) raw.push({ mark: 'missing', original: a[i++] });
  while (j < m) raw.push({ mark: 'extra', typed: b[j++] });
  // a missing word next to an extra word = one wrong word
  const tokens: DictationToken[] = [];
  for (let k = 0; k < raw.length; k++) {
    const t = raw[k];
    const nx = raw[k + 1];
    if (nx && ((t.mark === 'missing' && nx.mark === 'extra') || (t.mark === 'extra' && nx.mark === 'missing'))) {
      tokens.push({ mark: 'wrong', original: t.original ?? nx.original, typed: t.typed ?? nx.typed });
      k++;
    } else tokens.push(t);
  }
  return { tokens, correct: tokens.filter((t) => t.mark === 'ok').length, accentOnly: tokens.filter((t) => t.mark === 'accent').length, total: n };
}
