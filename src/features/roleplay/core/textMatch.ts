// Pure text helpers for the role-play engine: filler/hesitation detection,
// "let me try again" intent, end-of-answer detection for live speech, and a
// deterministic memorization score (lexical closeness to the textbook line).
// Memorization is deliberately NOT communication success: a different but
// correct answer scores low here and is judged separately by the AI.

export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/'/g, "' ")
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(s: string): string[] {
  return normalizeForMatch(s)
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

const FILLER_RE = /^(e+u+h*|h?e+u+h+|h+u+m+|h+m+|m+h*|b[ae]+n|bah|ah+|oh+|hein|eh+|bon|alors|voila|voila\.?|okay|ok|hmm+|mmh+|uh+|um+|euh+m*)$/;

/** True when the text is only hesitation sounds (euh, hum, mm...). Such input is never an answer. */
export function isFillerOnly(text: string): boolean {
  if (/[가-힣]/.test(text)) return false; // Korean words are never a hesitation sound
  const t = tokens(text);
  if (t.length === 0) return true;
  return t.every((w) => FILLER_RE.test(w.replace(/'/g, '')));
}

const RETRY_RE =
  /(je (vais )?(re)?commencer?|je recommence|je reprends|je peux (re)?essayer|je (re)?essaie|laisse[sz]?-moi (re)?essayer|encore une fois|attendez|attends|un instant|une seconde|un moment|je reformule|다시 (할게|말할게|해볼게|해 볼게|할께)|잠깐|잠시만)/i;

/** "Attendez, je recommence" -- the learner wants to retry: keep the current question, do not record an answer. */
export function isRetryIntent(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  const words = tokens(raw).filter((w) => !FILLER_RE.test(w));
  return RETRY_RE.test(raw) && words.length <= 8;
}

/** A message mostly in Korean = a question to the teacher (e.g. "이건 어떻게 말해요?"), not an answer. */
export function isKoreanMetaQuestion(text: string): boolean {
  const hangul = (text.match(/[가-힣]/g) ?? []).length;
  const latin = (text.match(/[A-Za-zÀ-ÿ]/g) ?? []).length;
  if (hangul === 0) return false;
  // "vois flou는 무슨 뜻이에요?" has more Latin than Hangul letters but is still a question in Korean
  return hangul >= latin || /(무슨|뭐|어떻게|왜|뜻|차이|맞아요|맞나요|되나요|인가요|[가-힣](요|까|니)\s*\?)/.test(text);
}

const DANGLING = new Set([
  'et', 'mais', 'ou', 'donc', 'parce', 'que', "qu'", 'qui', 'de', "d'", 'du', 'des', 'a', 'au', 'aux', 'le', 'la', "l'", 'les', 'un', 'une',
  'pour', 'avec', 'sans', 'dans', 'sur', 'chez', 'en', 'si', 'quand', 'comme', 'mon', 'ma', 'mes', 'ton', 'ta', 'son', 'sa', 'ses', 'notre', 'votre',
  'je', "j'", 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'ce', "c'", 'est', 'ai', 'suis', 'me', "m'", 'se', "s'", 'ne', "n'", 'pas', 'tres', 'plus',
]);

/**
 * Live-speech end-of-answer rule. Never fires for hesitation-only text,
 * waits for `silenceMs` without new speech, and waits twice as long when
 * the sentence visibly isn't finished (ends on "parce que", "de", "et"...,
 * or on a filler) -- the learner is still looking for a word.
 */
export function shouldAutoSubmit(input: { text: string; lastSpeechAt: number; now: number; silenceMs: number }): boolean {
  if (!input.text.trim() || isFillerOnly(input.text)) return false;
  if (isRetryIntent(input.text)) return false;
  const t = tokens(input.text);
  const last = t[t.length - 1] ?? '';
  const unfinished = DANGLING.has(last) || FILLER_RE.test(last.replace(/'/g, ''));
  const need = unfinished ? input.silenceMs * 2 : input.silenceMs;
  return input.now - input.lastSpeechAt >= need;
}

function lcsLength(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const prev = new Array<number>(b.length + 1).fill(0);
  const cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/** 0..1 closeness of the answer to the textbook line (order-aware, hesitation words ignored). */
export function memorizationScore(answer: string, original: string): number {
  const a = tokens(answer).filter((w) => !FILLER_RE.test(w.replace(/'/g, '')));
  const o = tokens(original);
  if (!o.length || !a.length) return 0;
  const l = lcsLength(a, o);
  return Math.round(((2 * l) / (a.length + o.length)) * 100) / 100;
}

export type AnswerMatch = 'exact' | 'close' | 'wrong';

/** Typed-answer check for quizzes: exact ignoring case/punctuation; "close" = accent-only or near-identical. */
export function compareAnswer(user: string, expected: string): AnswerMatch {
  const strip = (s: string) => s.toLowerCase().replace(/[’'`]/g, "'").replace(/[.,!?;:«»"]/g, '').replace(/\s+/g, ' ').trim();
  if (strip(user) === strip(expected)) return 'exact';
  if (normalizeForMatch(user) === normalizeForMatch(expected)) return 'close';
  return memorizationScore(user, expected) >= 0.85 ? 'close' : 'wrong';
}

/**
 * Pronunciation build-up: word -> expression -> clause -> full sentence
 * (spec 10.1), using only text that really occurs in the sentence.
 */
export function buildUpLadder(sentence: string, word: string, expression?: string | null): string[] {
  const out: string[] = [];
  const push = (s: string | null | undefined) => {
    const v = (s ?? '').trim().replace(/[.,;:!?]+$/, '');
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  push(word);
  const lower = sentence.toLowerCase();
  const wi = lower.indexOf(word.toLowerCase());
  // the expression's literal part (before "+ infinitif" etc.) when it occurs in the sentence
  const exprCore = (expression ?? '').split('+')[0].replace(/\b(qqch|qqn|quelque chose|quelqu'un)\b/gi, '').trim();
  if (exprCore && lower.includes(exprCore.toLowerCase())) {
    const ei = lower.indexOf(exprCore.toLowerCase());
    push(sentence.slice(ei, ei + exprCore.length));
  }
  if (wi >= 0) {
    // smallest window around the word, growing by 2 words each side, up to the clause
    const words = sentence.split(/\s+/);
    let pos = 0;
    let idx = 0;
    for (let i = 0; i < words.length; i++) {
      if (pos <= wi && wi < pos + words[i].length + 1) idx = i;
      pos += words[i].length + 1;
    }
    for (let r = 1; r <= 4; r++) {
      const piece = words.slice(Math.max(0, idx - r), Math.min(words.length, idx + r + 1)).join(' ');
      if (piece.length < sentence.length * 0.85) push(piece);
    }
    const clauses = sentence.split(/(?<=[,;:])\s+|\s+(?=(?:pour|parce que|que|qui|quand|mais)\s)/i);
    const clause = clauses.find((c) => c.toLowerCase().includes(word.toLowerCase()));
    if (clause && clause.length < sentence.length) push(clause);
  }
  push(sentence);
  return out.sort((a, b) => a.length - b.length);
}

// ---------------------------------------------------------------------------
// What did the learner mean by this utterance? (spec: the current question and
// progress are kept for everything except a real answer)
// ---------------------------------------------------------------------------

export type UtteranceIntent = 'filler' | 'retry' | 'ask_original' | 'ask_alternative' | 'meta_question' | 'answer';

const ASK_ORIGINAL_RE =
  /(원문|교재(에서는|에는| 표현| 문장)|책(에는|에서는)|원래 (표현|문장)|본문(에는|에서는)?|la phrase (du livre|originale|du texte|du manuel)|dans le (texte|livre|manuel)|c'est quoi la (bonne )?phrase|quelle est la phrase)/i;
const ASK_ALTERNATIVE_RE =
  /(다른 표현|다르게 (말|표현)|자연스러운 표현|더 자연스럽게|비슷한 표현|autrement|une autre (façon|facon|manière|maniere|expression)|plus naturel(lement)?|comment le dire (mieux|autrement))/i;

/**
 * Classifies one learner utterance in a role-play. Order matters: a request
 * for the textbook line or for another expression is answered without
 * touching the dialogue state, exactly like a retry or a Korean question.
 */
export function classifyUtterance(text: string): UtteranceIntent {
  if (isFillerOnly(text)) return 'filler';
  const raw = text.trim();
  const short = tokens(raw).length <= 12;
  if (short && ASK_ORIGINAL_RE.test(raw)) return 'ask_original';
  if (short && ASK_ALTERNATIVE_RE.test(raw)) return 'ask_alternative';
  if (isRetryIntent(raw)) return 'retry';
  if (isKoreanMetaQuestion(raw)) return 'meta_question';
  return 'answer';
}

// Explicit self-repair markers. Bare "non" / "enfin" are NOT markers: they
// are ordinary answer words ("Non, je ne porte plus de lentilles.").
const REPAIR_RE = /\s*[,;.]?\s*(?:euh\s+)?(?:non\s*,?\s*pardon|pardon|je veux dire|je voulais dire|je me corrige|enfin\s+non|euh\s+non)\s*[,;:]?\s*/i;

/**
 * "Mon père a de la, pardon, de l'astigmatisme" -> "Mon père a de l'astigmatisme".
 * The repair replaces the part it restarts: from the last occurrence (before
 * the marker) of the repair's first word. Applied repeatedly. Text without a
 * marker is returned unchanged.
 */
export function splitSelfCorrection(text: string): { text: string; selfCorrected: boolean } {
  let cur = text.trim();
  let changed = false;
  for (let guard = 0; guard < 4; guard++) {
    const m = REPAIR_RE.exec(cur);
    if (!m || m.index === 0) break;
    const before = cur.slice(0, m.index).trim();
    const after = cur.slice(m.index + m[0].length).trim();
    if (tokens(before).length < 2 || tokens(after).length < 1) break;
    const first = (after.split(/\s+/)[0] ?? '').toLowerCase().replace(/[’']/g, "'");
    const firstKey = first.includes("'") ? first.slice(0, first.indexOf("'") + 1) : first;
    const words = before.split(/\s+/);
    let cut = -1;
    for (let i = words.length - 1; i >= 0; i--) {
      const w = words[i].toLowerCase().replace(/[’']/g, "'").replace(/[,;.]+$/, '');
      if (w === first || (firstKey.endsWith("'") && w.startsWith(firstKey))) {
        cut = i;
        break;
      }
    }
    cur = cut >= 0 ? [...words.slice(0, cut), after].join(' ') : tokens(after).length >= 3 ? after : `${before} ${after}`;
    changed = true;
  }
  if (!changed) return { text: cur, selfCorrected: false };
  // tidy only the seams the splice can leave (" ," / " ."); the space French
  // puts before ? ! : ; is kept
  return { text: cur.replace(/\s+([,.])/g, '$1').trim(), selfCorrected: true };
}
