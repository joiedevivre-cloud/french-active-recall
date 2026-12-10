// Personal error analysis (spec §4).
//
//  * classifyError: puts one wrong -> right pair into a grammar focus area
//    (deterministic rules first, the AI's coarse error type as fallback);
//  * asr suspicion: when the wrong and the right form SOUND the same in
//    French (opéré / opérer, sec / secs), the "error" may be a speech
//    recognition mishearing -- it is kept, flagged, and not counted as a
//    grammar weakness;
//  * errorsToRecord: only real errors go to the notebook -- a correct
//    sentence that merely differs from the textbook is never an error;
//  * weaknessProfile: recurring areas, most frequent first, for the quiz.

import { normalizeForMatch, tokens } from './textMatch';

export const GRAMMAR_TAGS = [
  'partitive_article',
  'negation_de',
  'preposition_construction',
  'duration',
  'agreement',
  'pronoun',
  'verb_structure',
  'lexical',
  'other',
] as const;
export type GrammarTag = (typeof GRAMMAR_TAGS)[number];

export const GRAMMAR_TAG_LABELS: Record<GrammarTag, string> = {
  partitive_article: '관사 (du · de la · de l’ · des · d’)',
  negation_de: '부정문의 de (ne… plus de)',
  preposition_construction: '전치사 구조 (avoir tendance à, avoir mal à…)',
  duration: '기간 표현 (depuis · pendant · il y a)',
  agreement: '수·성 일치 (les yeux sont secs)',
  pronoun: '대명사 (en · y · le · lui…)',
  verb_structure: '동사 구조 (se faire + 부정사, 조동사, 과거분사)',
  lexical: '어휘 선택 (plier ↔ plisser)',
  other: '기타',
};

/** Rough French sound key of one word: enough to tell "these two spellings are pronounced the same". */
export function soundKey(word: string): string {
  const w = word.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-zàâäçéèêëîïôöùûüœ']/g, '');
  const special: Record<string, string> = {
    est: 'E', et: 'E', ai: 'E', es: 'E', les: 'lE', des: 'dE', mes: 'mE', tes: 'tE', ses: 'sE', ces: 'sE',
    de: 'd@', le: 'l@', ne: 'n@', me: 'm@', se: 's@', te: 't@', ce: 's@', que: 'k@', je: 'j@',
    a: 'a', à: 'a', as: 'a', au: 'o', aux: 'o', eau: 'o', eaux: 'o', ou: 'u', où: 'u', sont: 'so~', son: 'so~',
  };
  if (special[w]) return special[w];
  let k = w.normalize('NFC');
  k = k.replace(/(ées|és|ée|é|er|ez|ais|ait|aient)$/, 'E');
  k = k.replace(/(ent)$/, '').replace(/[stxdp]+$/, '').replace(/e$/, '');
  k = k.replace(/[éèêë]/g, 'E').replace(/[àâä]/g, 'a').replace(/[îï]/g, 'i').replace(/[ôö]/g, 'o').replace(/[ùûü]/g, 'u');
  k = k.replace(/ss/g, 's').replace(/(.)\1/g, '$1');
  return k;
}

function wordsOf(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/([a-zà-ÿ])'/g, "$1' ")
    .split(/[\s,.;:!?«»"()]+/)
    .filter(Boolean);
}

/** The differing middle part of two sentences (common prefix/suffix removed). */
export function diffSpan(wrong: string, right: string): { wrong: string[]; right: string[] } {
  const a = wordsOf(wrong);
  const b = wordsOf(right);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return { wrong: a.slice(i, a.length - j), right: b.slice(i, b.length - j) };
}

/** True when the wrong and right forms are pronounced (roughly) the same: possibly a speech-recognition error. */
export function isHomophoneSwap(wrong: string, right: string): boolean {
  const d = diffSpan(wrong, right);
  if (!d.wrong.length || !d.right.length) return false;
  return d.wrong.map(soundKey).join(' ') === d.right.map(soundKey).join(' ');
}

const ARTICLES = new Set(['du', 'de', "d'", 'des', 'la', "l'", 'le', 'les', 'un', 'une']);
const PRONOUNS = new Set(['en', 'y', 'le', 'la', "l'", 'les', 'lui', 'leur', 'me', "m'", 'te', 'se', "s'", 'nous', 'vous']);
const PREP_VERBS = /(tendance|impression|du mal|souffr|plain|accompagn|commenc|conseill|mal)\b/;

export interface ClassifiedError {
  tag: GrammarTag;
  asrSuspect: boolean;
  noteKo: string;
}

const AI_TYPE_TO_TAG: Record<string, GrammarTag> = {
  article: 'partitive_article',
  préposition: 'preposition_construction',
  conjugaison: 'verb_structure',
  'temps verbal': 'verb_structure',
  accord: 'agreement',
  pronom: 'pronoun',
  vocabulaire: 'lexical',
  'structure de phrase': 'verb_structure',
  'expression naturelle': 'lexical',
};

/** One wrong -> right pair into a focus area. `aiType` is the AI's coarse type (fallback only). */
export function classifyError(input: { wrong: string; right: string; aiType?: string | null }): ClassifiedError {
  const w = normalizeForMatch(input.wrong);
  const r = normalizeForMatch(input.right);
  const d = diffSpan(input.wrong, input.right);
  const dw = d.wrong.join(' ');
  const dr = d.right.join(' ');
  const asrSuspect = isHomophoneSwap(input.wrong, input.right);
  const touched = [...d.wrong, ...d.right];
  const make = (tag: GrammarTag, noteKo: string): ClassifiedError => ({ tag, asrSuspect, noteKo: asrSuspect ? `${noteKo} (발음이 같아서 음성 인식 오류일 수도 있어요)` : noteKo });

  // durations: "depuis de deux semaines", depuis <-> pendant <-> il y a
  if (/\bdepuis de\b/.test(w) && !/\bdepuis de\b/.test(r)) return make('duration', 'depuis 뒤에는 바로 기간이 와요 (depuis deux semaines).');
  if (touched.some((t) => ['depuis', 'pendant', 'il', 'y', 'a', 'ya'].includes(t)) && /(depuis|pendant|il y a)/.test(dw + ' ' + dr) && /(depuis|pendant|il y a)/.test(dr))
    return make('duration', '계속 중이면 depuis, 끝난 기간은 pendant, ~전에는 il y a.');
  // negation + de: "je ne porte plus des lentilles"
  if (/\bn(e|')\b.*\b(pas|plus|jamais)\b/.test(r) && d.wrong.some((t) => ['des', 'du', 'la', 'un', 'une', "l'"].includes(t)) && d.right.some((t) => ['de', "d'"].includes(t)))
    return make('negation_de', '부정문에서 직접목적어의 부정관사·부분관사는 de/d’가 돼요 (je ne porte plus de lentilles).');
  // prepositions in fixed constructions
  // (no \b around "à": it is not a word character in JS regexes -- compare tokens)
  if (PREP_VERBS.test(r) && touched.some((t) => ['à', 'a', 'au', 'aux', 'de', "d'", 'du', 'des', 'les', 'le', 'la'].includes(t)) && d.right.some((t) => ['à', 'au', 'aux', 'de', "d'"].includes(t))) {
    if (/\bmal\b/.test(r) && d.right.some((t) => ['à', 'au', 'aux'].includes(t))) return make('preposition_construction', 'avoir mal + à (au/aux/à la): j’ai mal aux yeux.');
    return make('preposition_construction', '동사·표현마다 정해진 전치사가 있어요 (avoir tendance à, avoir l’impression de, souffrir de).');
  }
  // articles & elision: "de la astigmatisme", "de amblyopie"
  if (d.wrong.some((t) => ARTICLES.has(t)) || d.right.some((t) => ARTICLES.has(t))) {
    if (d.right.some((t) => t === "l'" || t === "d'")) return make('partitive_article', '모음으로 시작하는 명사 앞에서는 de la/de → de l’/d’ 로 축약해요.');
    if (!d.wrong.some((t) => PRONOUNS.has(t) && !ARTICLES.has(t))) return make('partitive_article', '셀 수 없는 것·막연한 양에는 부분관사(du, de la, de l’, des)를 써요.');
  }
  // pronouns: en / y / le / lui …
  if (touched.some((t) => ['en', 'y', 'lui', 'leur'].includes(t))) return make('pronoun', 'de + 명사는 en, à + 장소는 y, à + 사람은 lui/leur 로 받아요.');
  // verb structures: se faire + infinitive, participle vs infinitive, auxiliaries
  if (/\bfai[ts]?\b/.test(r) && d.right.some((t) => /er$/.test(t)) && d.wrong.some((t) => /(é|ée|és|ées)$/.test(t)))
    return make('verb_structure', 'se faire + 동사원형: je me suis fait opérer (opéré 아님).');
  if (d.right.some((t) => /^(suis|es|est|sommes|êtes|sont|ai|as|avons|avez|ont)$/.test(t)) && d.wrong.some((t) => /^(suis|es|est|sommes|êtes|sont|ai|as|avons|avez|ont)$/.test(t)) && !/\byeux|ils|elles\b/.test(r))
    return make('verb_structure', '복합과거 조동사 être/avoir 선택을 확인하세요.');
  // agreement: "les yeux est sec"
  if (d.right.some((t) => /^(sont|ont|vont|font|étaient|avaient)$/.test(t)) || (d.wrong.length === d.right.length && d.wrong.every((t, i) => d.right[i] === t + 's' || d.right[i] === t + 'e' || d.right[i] === t + 'es')))
    return make('agreement', '주어와 동사, 명사와 형용사의 수·성을 맞춰요 (les yeux sont secs).');
  // one content word swapped for another: lexical
  if (d.wrong.length === 1 && d.right.length === 1 && !ARTICLES.has(d.wrong[0]) && !PRONOUNS.has(d.wrong[0])) return make('lexical', `“${d.wrong[0]}” 대신 “${d.right[0]}”를 써요.`);
  const fallback = input.aiType ? AI_TYPE_TO_TAG[input.aiType] : undefined;
  return make(fallback ?? 'other', '교정 문장과 비교해 보세요.');
}

export interface FeedbackLike {
  is_correct_french: boolean;
  errors: { type: string; wrong: string; right: string; note_ko: string }[];
}

/**
 * Which feedback errors belong in the error notebook. A sentence the AI
 * judged correct French has no errors, whatever the textbook says
 * ("Mon père est astigmate." is right even if the book says "a de
 * l'astigmatisme"); style-only suggestions are not errors either.
 */
export function errorsToRecord(f: FeedbackLike) {
  if (f.is_correct_french) return [];
  return f.errors.filter((e) => e.type !== 'expression naturelle' && normalizeForMatch(e.wrong) !== normalizeForMatch(e.right));
}

/** Stable identity of a recurring error: same correction in the same area = same notebook entry. */
export function errorDedupeKey(tag: GrammarTag, right: string): string {
  return `${tag}|${tokens(right).join(' ')}`;
}

export interface ProfileError {
  grammar_tag: string | null;
  error_type: string;
  asr_suspect?: boolean;
  occurrence_count?: number;
  resolved: boolean;
  last_seen_at?: string | null;
  created_at: string;
  user_answer?: string;
  corrected_fr?: string | null;
}

export interface Weakness {
  tag: GrammarTag;
  label: string;
  count: number;
  open: number;
  recent: number;
  asrOnly: number;
  examples: { wrong: string; right: string }[];
}

/**
 * Recurring weak areas. Speech-recognition suspects are listed apart and do
 * not raise an area's priority; resolved items still count (history) but
 * open and recent ones weigh more.
 */
export function weaknessProfile(errors: ProfileError[], now = new Date()): Weakness[] {
  const byTag = new Map<GrammarTag, Weakness>();
  const recentCut = new Date(now.getTime() - 14 * 86400000).toISOString();
  for (const e of errors) {
    const tag = (GRAMMAR_TAGS as readonly string[]).includes(e.grammar_tag ?? '') ? (e.grammar_tag as GrammarTag) : AI_TYPE_TO_TAG[e.error_type] ?? 'other';
    const w = byTag.get(tag) ?? { tag, label: GRAMMAR_TAG_LABELS[tag], count: 0, open: 0, recent: 0, asrOnly: 0, examples: [] };
    const n = Math.max(1, e.occurrence_count ?? 1);
    if (e.asr_suspect) w.asrOnly += n;
    else {
      w.count += n;
      if (!e.resolved) w.open += n;
      if ((e.last_seen_at ?? e.created_at) >= recentCut) w.recent += n;
    }
    if (w.examples.length < 3 && e.user_answer && e.corrected_fr) w.examples.push({ wrong: e.user_answer, right: e.corrected_fr });
    byTag.set(tag, w);
  }
  return [...byTag.values()].filter((w) => w.count > 0 || w.asrOnly > 0).sort((a, b) => b.open * 2 + b.recent + b.count - (a.open * 2 + a.recent + a.count));
}
