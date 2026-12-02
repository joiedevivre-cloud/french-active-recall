// YouGlish search terms built from analysis data we ALREADY have
// (core_pattern / grammar_points / example_sentences / key_word_uses /
// lemma_usages.pattern / key_phrase) -- no extra AI call, no DB change.
//
// A pattern such as "prendre la peine de + infinitif" is a learning notation,
// not something people say, so YouGlish finds nothing for it. This turns it
// into the French that is actually spoken ("prendre la peine de") and, from
// the sentences already stored with it, collects the conjugated forms that
// really occur ("pris la peine de", "ne prend même pas la peine de").
//
// Pure -- tested in src/lib/youglish.test.ts. The URL itself is built by the
// existing youglishUrl() (src/lib/speech.ts).

/** Placeholders and grammar notation that are never spoken. */
const PLACEHOLDER_WORDS = new Set([
  'infinitif', 'inf', 'inf.', 'gn', 'sn', 'qqn', 'qqch', 'qn', 'qch', 'qqc', 'quelqu\'un', 'quelque', 'chose',
  'proposition', 'subordonnée', 'subordonnee', 'indicatif', 'subjonctif', 'conditionnel', 'nom', 'pronom',
  'groupe', 'nominal', 'verbe', 'clause', 'personne', 'adjectif', 'cod', 'coi', 'phrase', 'participe', 'passé',
]);

/** Small grammatical words allowed to stay between placeholders ("à l'indicatif"). */
const NOTATION_GLUE = new Set(['à', 'a', 'au', 'en', 'l', "l'", 'le', 'la', 'de', 'du']);

function normApos(s: string): string {
  return s.replace(/[’‘`]/g, "'");
}

function isPlaceholderSegment(seg: string): boolean {
  const words = seg
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[\s']+/)
    .filter(Boolean);
  if (words.length === 0) return true;
  // "proposition à l'indicatif", "groupe nominal", "infinitif", "qqn/qqch"
  return words.every((w) => w.split('/').every((p) => PLACEHOLDER_WORDS.has(p) || NOTATION_GLUE.has(p))) && words.some((w) => w.split('/').some((p) => PLACEHOLDER_WORDS.has(p)));
}

/**
 * "prendre la peine de + infinitif"   -> "prendre la peine de"
 * "être stupéfait de + GN"            -> "stupéfait de"   (copula "être" is conjugated in speech -- searching it adds nothing)
 * "se projeter dans + groupe nominal (GN)" -> "se projeter dans"
 * "confier qqch à qqn"                -> "confier"  ... unless that loses everything after the verb, see below
 * "continuer à / de + infinitif"      -> "continuer à"  (first alternative)
 * "bien que + proposition au subjonctif" -> "bien que"
 */
export function youglishQueryFromPattern(pattern: string | null | undefined): string {
  if (!pattern) return '';
  let s = normApos(pattern).replace(/\s+/g, ' ').trim();
  // drop trailing parentheses notes and "(personne)" qualifiers
  s = s.replace(/\([^)]*\)/g, ' ');
  // keep the spoken part: every "+"-segment up to the first placeholder segment
  const segments = s.split(/\s*\+\s*/);
  const kept: string[] = [];
  for (const seg of segments) {
    if (isPlaceholderSegment(seg)) break;
    kept.push(seg);
  }
  s = kept.join(' ');
  // "à / de" alternatives -> first one
  s = s.replace(/(\S+)\s*\/\s*\S+/g, '$1');
  // inline placeholders ("confier qqch à qqn", "faire de la peine à qqn")
  const words = s.split(' ').filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    const lw = w.toLowerCase().replace(/[.,;:!?…]+$/, '');
    if (PLACEHOLDER_WORDS.has(lw) && lw !== 'nom' && lw !== 'chose' && lw !== 'personne' && lw !== 'passé') {
      out.push('\u0000');
      continue;
    }
    out.push(w);
  }
  // cut at the first placeholder if nothing spoken follows it; otherwise just remove the placeholder
  const firstGap = out.indexOf('\u0000');
  let spoken: string[];
  if (firstGap === -1) spoken = out;
  else {
    const after = out.slice(firstGap + 1).filter((w) => w !== '\u0000');
    spoken = after.length > 0 && !after.every((w) => NOTATION_GLUE.has(w.toLowerCase())) ? out.filter((w) => w !== '\u0000') : out.slice(0, firstGap);
  }
  // copula: "être stupéfait de" -> "stupéfait de" (only when something follows)
  if (spoken.length > 1 && spoken[0].toLowerCase() === 'être') spoken = spoken.slice(1);
  return spoken.join(' ').replace(/[\s.,;:!?…]+$/u, '').trim();
}

const PARTICLES = new Set(['ne', "n'", 'pas', 'même', 'jamais', 'plus', 'rien', 'guère', 'toujours', 'vraiment', 'bien', 'déjà', 'encore', 'souvent']);
const AUX = new Set([
  'ai', 'as', 'a', 'avons', 'avez', 'ont', 'avait', 'avais', 'avions', 'aviez', 'avaient', 'aurai', 'auras', 'aura', 'aurons', 'aurez', 'auront',
  'aurais', 'aurait', 'aurions', 'auriez', 'auraient', 'aie', 'ait', 'avoir', 'eu',
  'suis', 'es', 'est', 'sommes', 'êtes', 'sont', 'étais', 'était', 'étions', 'étiez', 'étaient', 'serai', 'sera', 'serais', 'serait', 'être', 'été',
]);
const REFLEXIVE = new Set(['me', "m'", 'te', "t'", 'se', "s'", 'nous', 'vous']);

function tokens(s: string): string[] {
  return normApos(s).replace(/[«»"“”]/g, ' ').split(/\s+/).filter(Boolean);
}
function bare(w: string): string {
  return w.toLowerCase().replace(/^[([{]+|[.,;:!?…)\]}]+$/g, '');
}
/** "n'a" -> "a", "d'avoir" -> "avoir", "l'ai" -> "ai" */
function unElide(w: string): string {
  return bare(w).replace(/^(?:n|d|l|j|m|t|s|qu)'/, '');
}
/**
 * The fixed part of the expression that follows its verb -- what we look for
 * in real sentences. "prendre la peine de" -> ["la","peine","de"];
 * "se mettre à" -> ["à"] (too short to be a reliable anchor, see MIN_ANCHOR).
 */
function anchorOf(query: string): string[] {
  const t = tokens(query).map(bare);
  let verbIdx = 0;
  if (t.length > 1 && REFLEXIVE.has(t[0])) verbIdx = 1;
  return t.slice(verbIdx + 1);
}
const MIN_ANCHOR = 2;

function tokenMatches(sentenceTok: string, anchorTok: string, isLast: boolean): boolean {
  const s = bare(sentenceTok);
  if (s === anchorTok) return true;
  // elided last word: "de" matches "d'y", "que" matches "qu'il", "le" matches "l'"
  if (isLast && /^(de|que|le|la|je|me|te|se|ne)$/.test(anchorTok)) return s.startsWith(anchorTok[0] === 'q' ? "qu'" : `${anchorTok[0]}'`);
  return false;
}

/**
 * Finds the expression as it is actually realized in `sentence`:
 * "Il n'a même pas pris la peine de me répondre." + "prendre la peine de"
 * -> "n'a même pas pris la peine de". Takes the verb right before the
 * anchor plus any negation/adverb particles, auxiliary and reflexive
 * pronoun in front of it. null when the anchor isn't there.
 */
export function realizedForm(sentence: string, query: string): string | null {
  const anchor = anchorOf(query);
  if (anchor.length < MIN_ANCHOR) return null;
  const t = tokens(sentence);
  for (let i = 0; i + anchor.length <= t.length; i++) {
    if (!anchor.every((a, k) => tokenMatches(t[i + k], a, k === anchor.length - 1))) continue;
    if (i === 0) return null;
    let start = i;
    let j = i - 1;
    // particles directly before the anchor ("ne prend même pas la peine")
    while (j >= 0 && PARTICLES.has(bare(t[j]))) j--;
    if (j < 0) return null;
    // the verb (conjugated, participle or infinitive)
    start = j;
    j--;
    // particles / auxiliary / reflexive / "ne" in front of the verb
    while (j >= 0) {
      const b = bare(t[j]);
      if (PARTICLES.has(b) || AUX.has(unElide(t[j])) || REFLEXIVE.has(b) || /^n'/.test(b) || /^[dsmt]'/.test(b) && AUX.has(unElide(t[j]))) {
        start = j;
        j--;
        continue;
      }
      break;
    }
    const last = t[i + anchor.length - 1];
    const form = [...t.slice(start, i + anchor.length - 1), bare(last) === anchor[anchor.length - 1] ? anchor[anchor.length - 1] : last.replace(/[.,;:!?…]+$/, '')];
    return form.join(' ').replace(/[.,;:!?…]+$/u, '');
  }
  return null;
}

/** A stored "form in this sentence" is usable as-is when it's short (YouGlish needs an exact, short phrase). */
function shortForm(s: string | null | undefined, maxWords = 6): string | null {
  if (!s) return null;
  const cleaned = youglishQueryFromPattern(s);
  if (!cleaned) return null;
  return tokens(cleaned).length <= maxWords ? cleaned : null;
}

/**
 * Search candidates for one expression, most useful first, de-duplicated:
 * 1. the spoken base form of the pattern;
 * 2. the form found in this sentence (matched_form / form_in_sentence);
 * 3. the conjugated forms found in the stored example sentences.
 */
export function youglishCandidates(
  pattern: string | null | undefined,
  opts: { forms?: (string | null | undefined)[]; sentences?: (string | null | undefined)[]; max?: number } = {}
): string[] {
  const base = youglishQueryFromPattern(pattern);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q: string | null | undefined) => {
    if (!q) return;
    const key = q.toLowerCase().trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(q.trim());
  };
  add(base);
  for (const f of opts.forms ?? []) {
    if (!f) continue;
    add((base && realizedForm(f, base)) || shortForm(f));
  }
  if (base) for (const s of opts.sentences ?? []) if (s) add(realizedForm(s, base));
  return out.slice(0, opts.max ?? 6);
}

/**
 * Flashcard back: the saved expression's core pattern (detailed analysis) or
 * key_phrase (light analysis), with the form used in the card's own
 * sentences; a short expression is searched as-is when nothing was analyzed.
 */
export function flashcardYouglishQueries(card: {
  expressionFr: string;
  corePattern?: string | null;
  matchedForm?: string | null;
  keyPhrase?: string | null;
  exampleSentence?: string | null;
}): string[] {
  const pattern = card.corePattern || card.keyPhrase || (tokens(card.expressionFr).length <= 6 ? card.expressionFr : null);
  if (!pattern) return [];
  return youglishCandidates(pattern, {
    forms: [card.matchedForm],
    sentences: [card.expressionFr, card.exampleSentence],
  });
}
