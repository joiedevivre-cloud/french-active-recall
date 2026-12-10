// Memorization tests (spec §17). Pure generators; rng injected for tests.

import { normalizeForMatch } from './textMatch';

export type Rng = () => number;

export function shuffle<T>(arr: T[], rng: Rng = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Literal part of a chunk: "avoir tendance à + infinitif" -> "avoir tendance à". */
export function expressionCore(expr: string): string {
  return expr
    .split('+')[0]
    .replace(/\((.*?)\)/g, '')
    .replace(/\b(qqch|qqn|quelque chose|quelqu['’]un|inf\.?|infinitif)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const VERB_ENDINGS = /(er|ir|re|oir)$/;

/**
 * Finds the expression inside a sentence (conjugated verbs allowed: the
 * infinitive's first word is matched by its first 3 letters) and blanks it.
 * Returns null when it cannot be located -- never guesses.
 */
export function blankExpression(sentence: string, expression: string): { before: string; answer: string; after: string } | null {
  const core = expressionCore(expression);
  if (!core) return null;
  const words = sentence.split(/(\s+)/); // keep separators
  const plainWords = words.filter((_w, i) => i % 2 === 0);
  const coreWords = core.split(/\s+/);
  const norm = (w: string) => normalizeForMatch(w).replace(/'\s?/g, "'");
  const matchWord = (sw: string, cw: string) => {
    const a = norm(sw);
    const b = norm(cw);
    if (a === b) return true;
    // verbs may be conjugated (avoir -> ai/a/avons..., faire -> fait, plisser -> plisse)
    if (b === 'avoir') return ['ai', 'as', 'a', 'avons', 'avez', 'ont', 'avais', 'avait', 'aurai', "j'ai", 'eu', 'avoir'].includes(a);
    if (b === 'etre') return ['suis', 'es', 'est', 'sommes', 'etes', 'sont', "c'est", 'ete', 'etait'].includes(a);
    if (VERB_ENDINGS.test(b) && b.length >= 4 && a.length >= 3) return b.startsWith(a.slice(0, 3)) && Math.abs(a.length - b.length) <= 4;
    if (["se", "s'"].includes(b)) return ['me', "m'", 'te', "t'", 'se', "s'", 'nous', 'vous'].includes(a);
    return false;
  };
  for (let start = 0; start < plainWords.length; start++) {
    let si = start;
    let ok = true;
    for (let k = 0; k < coreWords.length; k++) {
      // allow one auxiliary word in between for compound tenses (me SUIS fait)
      if (si < plainWords.length && matchWord(plainWords[si], coreWords[k])) {
        si++;
        continue;
      }
      if (k > 0 && si + 1 < plainWords.length && ['suis', 'es', 'est', 'sommes', 'etes', 'sont', 'ai', 'a', 'avons', 'ont'].includes(norm(plainWords[si])) && matchWord(plainWords[si + 1], coreWords[k])) {
        si += 2;
        continue;
      }
      ok = false;
      break;
    }
    if (ok && si > start) {
      const startIdx = start * 2;
      const endIdx = (si - 1) * 2;
      return {
        before: words.slice(0, startIdx).join(''),
        answer: words.slice(startIdx, endIdx + 1).join(''),
        after: words.slice(endIdx + 1).join(''),
      };
    }
  }
  return null;
}

export const PREPOSITIONS = ['à', 'de', 'en', 'pour', 'avec', 'sur', 'dans', 'par', 'chez', 'depuis', 'pendant', 'contre', 'sans'] as const;

/** Preposition choice built from the expression itself ("avoir tendance [à]"). */
export function prepositionQuiz(expression: string, rng: Rng = Math.random): { prompt: string; answer: string; options: string[] } | null {
  const core = expressionCore(expression);
  const parts = core.split(/\s+/);
  const idx = parts.findIndex((p, i) => i > 0 && (PREPOSITIONS as readonly string[]).includes(p.toLowerCase().replace(/^d['’]$/, 'de')));
  const elided = parts.findIndex((p, i) => i > 0 && /^d['’]/i.test(p));
  const at = idx >= 0 ? idx : elided;
  if (at < 0) return null;
  const answer = parts[at].toLowerCase().startsWith('d’') || parts[at].toLowerCase().startsWith("d'") ? 'de' : parts[at].toLowerCase();
  const prompt = [...parts.slice(0, at), '___', ...parts.slice(at + 1).map((p, i) => (i === 0 && at === elided ? p.replace(/^d['’]/i, '') : p))].join(' ');
  const distractors = shuffle(PREPOSITIONS.filter((p) => p !== answer), rng).slice(0, 3);
  return { prompt, answer, options: shuffle([answer, ...distractors], rng) };
}

/** Word-order exercise: shuffled tokens of a sentence (never already in order). */
export function orderQuiz(sentence: string, rng: Rng = Math.random): { tokens: string[]; answer: string[] } | null {
  const answer = sentence.replace(/\s+/g, ' ').trim().split(' ');
  if (answer.length < 3 || answer.length > 18) return null;
  let tokens = shuffle(answer, rng);
  for (let tries = 0; tries < 5 && tokens.join(' ') === answer.join(' '); tries++) tokens = shuffle(answer, rng);
  if (tokens.join(' ') === answer.join(' ')) tokens = [...answer.slice(1), answer[0]];
  return { tokens, answer };
}

/** Multiple choice: correct + up to 3 distinct distractors from the pool. */
export function multipleChoice(correct: string, pool: string[], rng: Rng = Math.random): string[] {
  const seen = new Set([correct.trim().toLowerCase()]);
  const ds: string[] = [];
  for (const p of shuffle(pool, rng)) {
    const k = p.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    ds.push(p);
    if (ds.length === 3) break;
  }
  return shuffle([correct, ...ds], rng);
}

export interface CommonError {
  wrong: string;
  right: string;
  type: 'article' | 'préposition' | 'conjugaison' | 'accord' | 'pronom' | 'vocabulaire' | 'structure de phrase';
  note_ko: string;
}

/** The recurring learner errors from the spec, as error-correction drills. */
export const COMMON_ERRORS: CommonError[] = [
  { wrong: 'Mon père a de la astigmatisme.', right: "Mon père a de l'astigmatisme.", type: 'article', note_ko: '모음으로 시작하는 명사 앞에서 de la → de l’ (élision).' },
  { wrong: 'Mon fils souffre de amblyopie.', right: "Mon fils souffre d'amblyopie.", type: 'préposition', note_ko: '모음 앞에서 de → d’ (souffrir de + 명사).' },
  { wrong: 'Depuis de deux semaines, j’ai mal aux yeux.', right: 'Depuis deux semaines, j’ai mal aux yeux.', type: 'préposition', note_ko: 'depuis 다음에는 기간을 바로 씁니다. de를 넣지 않아요.' },
  { wrong: 'Je porte les lentilles depuis dix ans.', right: 'Je porte des lentilles depuis dix ans.', type: 'article', note_ko: '일반적으로 “렌즈를 낀다”는 부분/불특정 → des lentilles. les는 특정 렌즈일 때.' },
  { wrong: 'Les yeux est sec.', right: 'Les yeux sont secs.', type: 'accord', note_ko: '복수 주어 → sont, 형용사도 복수 secs.' },
  { wrong: "J'ai mal les yeux.", right: "J'ai mal aux yeux.", type: 'préposition', note_ko: 'avoir mal à + 신체 부위: à + les = aux.' },
  { wrong: "J'ai tendance de plisser les yeux.", right: "J'ai tendance à plisser les yeux.", type: 'préposition', note_ko: 'avoir tendance à + 동사원형.' },
  { wrong: 'Je plie les yeux pour lire.', right: 'Je plisse les yeux pour lire.', type: 'vocabulaire', note_ko: 'plier = 접다. 눈을 찡그리다 = plisser les yeux.' },
  { wrong: 'Je ne porte plus des lentilles.', right: 'Je ne porte plus de lentilles.', type: 'article', note_ko: '부정문(ne… plus)에서 des → de.' },
  { wrong: 'Je ne porte plus les.', right: "Je n'en porte plus.", type: 'pronom', note_ko: 'des lentilles(불특정 수량)를 대신하는 대명사는 en: je n’en porte plus.' },
  { wrong: 'Mes symptômes ça m’aggrave.', right: 'Mes symptômes s’aggravent.', type: 'structure de phrase', note_ko: 's’aggraver = (상태가) 악화되다. 주어가 스스로 나빠지는 대명동사.' },
  { wrong: "J'ai l'impression d'que ma vue a baissé.", right: "J'ai l'impression que ma vue a baissé.", type: 'structure de phrase', note_ko: 'avoir l’impression de + 동사원형 / avoir l’impression que + 절.' },
];

export type QuizKind =
  | 'fr_ko'
  | 'ko_fr'
  | 'listen_ko'
  | 'listen_repeat'
  | 'fill_blank'
  | 'preposition'
  | 'order'
  | 'error_fix'
  | 'apply'
  | 'variant';

export const QUIZ_LABELS: Record<QuizKind, string> = {
  fr_ko: '프랑스어 → 한국어',
  ko_fr: '한국어 → 프랑스어',
  listen_ko: '듣고 → 한국어 뜻',
  listen_repeat: '듣고 따라 말하기',
  fill_blank: '빈칸 채우기',
  preposition: '전치사 선택',
  order: '문장 순서 맞추기',
  error_fix: '문법 오류 교정',
  apply: '상황에 맞는 문장 만들기 (응용)',
  variant: '같은 의미의 다른 표현 만들기',
};
