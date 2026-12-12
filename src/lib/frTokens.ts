// French sentence -> clickable word tokens, for the "tap a word to hear it"
// sentences (src/components/clickable/ClickableSentence.tsx).
//
// The display never changes: every character of the input belongs to exactly
// one token, in order, so joining the token texts gives back the original
// sentence (spaces, NBSP before "?", line breaks, punctuation, curly
// apostrophes). The text used for TTS / Forvo is computed separately.
//
// Word = letters/digits joined by apostrophes or hyphens, so the units are
// pronounced as they are said: "qu'il", "j'ai", "l'enfant", "aujourd'hui",
// "est-ce", "peut-être", "a-t-il", "c'est-à-dire" each stay ONE token
// (an elided "j'" alone cannot be pronounced). The base form for a Forvo
// fallback strips the elided article/pronoun: "l'enfant" -> "enfant".
//
// Pure -- tested in src/lib/frTokens.test.ts.

export interface FrToken {
  /** exact substring of the input */
  text: string;
  start: number;
  end: number;
  /** 0,1,2... over word tokens only; undefined for spaces / punctuation */
  wordIndex?: number;
}

const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:['’ʼ‑-][\p{L}\p{M}\p{N}]+)*/gu;

export function tokenizeFr(text: string): FrToken[] {
  const out: FrToken[] = [];
  let last = 0;
  let w = 0;
  for (const m of text.matchAll(WORD_RE)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ text: text.slice(last, start), start: last, end: start });
    out.push({ text: m[0], start, end: start + m[0].length, wordIndex: w++ });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), start: last, end: text.length });
  return out;
}

/**
 * What to speak / search for a piece of the sentence: NFC (one "é", not
 * "e + ◌́"), curly apostrophes and non-breaking hyphens made plain,
 * punctuation at the edges removed, spaces collapsed. Accents and inner
 * apostrophes/hyphens are kept.
 */
export function searchTextFr(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[’ʼ‘]/g, "'")
    .replace(/‑/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

const ELISION = /^(?:jusqu|lorsqu|puisqu|quoiqu|presqu|qu|[cdjlmnst])'(?=[\p{L}])/iu;

/** "l'enfant" -> "enfant", "qu'il" -> "il", "j'ai" -> "ai"; null when there is nothing to strip. */
export function stripElision(word: string): string | null {
  const s = searchTextFr(word);
  const m = s.match(ELISION);
  return m ? s.slice(m[0].length) : null;
}

export interface SelectionGroup {
  /** word indexes in sentence order */
  wordIndexes: number[];
  /** exact original substring from the first to the last word (keeps the apostrophes, commas, spacing) */
  display: string;
  /** what TTS speaks / Forvo searches */
  speak: string;
}

/**
 * Selected words -> groups in sentence order. Neighbouring words form ONE
 * group (a phrase, spoken as one utterance so liaison and intonation stay
 * natural); a gap starts a new group (spoken one after the other).
 */
export function groupSelection(text: string, tokens: FrToken[], selected: Iterable<number>): SelectionGroup[] {
  const words = tokens.filter((t) => t.wordIndex !== undefined);
  const idx = [...new Set(selected)].filter((i) => i >= 0 && i < words.length).sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const i of idx) {
    const g = groups[groups.length - 1];
    if (g && g[g.length - 1] === i - 1) g.push(i);
    else groups.push([i]);
  }
  return groups.map((g) => {
    const display = text.slice(words[g[0]].start, words[g[g.length - 1]].end);
    return { wordIndexes: g, display, speak: searchTextFr(display) };
  });
}
