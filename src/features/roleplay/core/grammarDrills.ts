// Personalized grammar drills (spec §5). A built-in bank of NEW sentences
// per focus area -- so the learner applies the rule in another context
// instead of re-reading the sentence they got wrong -- ordered by the
// learner's own weakness profile. One question at a time; the answer is
// never part of what is shown before grading.

import type { GrammarTag } from './errorAnalysis';
import { shuffle } from './quiz';

export interface GrammarItem {
  id: string;
  tag: GrammarTag;
  /** sub-skill, for the drill menu: e.g. "de l’", "avoir tendance à", "depuis" */
  focus: string;
  /** sentence with "___" where the answer goes */
  prompt: string;
  /** accepted answers for the blank (first = model answer) */
  answers: string[];
  /** offered choices (always includes the answers[0]); empty = free typing only */
  choices: string[];
  ko: string;
  explanationKo: string;
}

const ART = ['du', 'de la', "de l'", 'des', 'de', "d'"];
const DUR = ['depuis', 'pendant', 'il y a'];
const PRON = ['en', 'y', 'le', 'la', 'les', 'lui', 'leur'];

const i = (id: string, tag: GrammarTag, focus: string, prompt: string, answers: string[], choices: string[], ko: string, explanationKo: string): GrammarItem => ({
  id,
  tag,
  focus,
  prompt,
  answers,
  choices,
  ko,
  explanationKo,
});

export const GRAMMAR_BANK: GrammarItem[] = [
  // ---- partitive articles / elision ------------------------------------------
  i('art-01', 'partitive_article', "de l'", 'Mon père a ___ astigmatisme.', ["de l'"], ART, '아버지는 난시가 있어요.', 'astigmatisme은 모음으로 시작하는 남성명사 → de l’.'),
  i('art-02', 'partitive_article', "d'", 'Je souffre ___ amblyopie.', ["d'"], ART, '저는 약시가 있어요.', 'souffrir de + 모음 → d’amblyopie (관사 없이 de만).'),
  i('art-03', 'partitive_article', 'des', "J'ai ___ maux de tête le soir.", ['des'], ART, '저녁에 두통이 있어요.', '복수 maux → des.'),
  i('art-04', 'partitive_article', 'de', 'Je ne prends pas ___ médicaments.', ['de'], ART, '저는 약을 먹지 않아요.', '부정문: des → de.'),
  i('art-05', 'partitive_article', 'de la', "J'ai ___ fièvre depuis hier.", ['de la'], ART, '어제부터 열이 있어요.', 'fièvre는 셀 수 없는 여성명사 → de la.'),
  i('art-06', 'partitive_article', 'du', "Mon fils a ___ mal à respirer la nuit.", ['du'], ART, '아들이 밤에 숨쉬기 힘들어해요.', 'avoir du mal à: 고정 표현 (du mal).'),
  i('art-07', 'partitive_article', "de l'", "Il faut mettre ___ eau froide sur la brûlure.", ["de l'"], ART, '화상 부위에 찬물을 대야 해요.', 'eau는 모음 시작 → de l’eau.'),
  i('art-08', 'partitive_article', 'des', 'Le dentiste a trouvé ___ caries.', ['des'], ART, '치과의사가 충치를 발견했어요.', '복수 명사 → des.'),
  i('art-09', 'partitive_article', "d'", "Ma fille n'a pas ___ allergie.", ["d'"], ART, '딸은 알레르기가 없어요.', '부정문 + 모음 → d’.'),
  i('art-10', 'partitive_article', 'de la', "Je vous prescris ___ crème pour les yeux.", ['de la'], ART, '눈에 바르는 크림을 처방해 드릴게요.', '양을 정하지 않은 여성명사 → de la.'),
  i('art-11', 'partitive_article', 'du', "Buvez ___ thé chaud avec du miel.", ['du'], ART, '꿀 넣은 따뜻한 차를 드세요.', '셀 수 없는 남성명사 → du.'),
  i('art-12', 'partitive_article', "de l'", "Mon fils fait ___ asthme depuis l'hiver.", ["de l'"], ART, '아들이 겨울부터 천식이 있어요.', 'faire de l’asthme: 모음 시작 → de l’.'),
  // ---- negation + de ------------------------------------------------------------
  i('neg-01', 'negation_de', 'ne… plus de', 'Je ne porte plus ___ lentilles.', ['de'], ART, '저는 이제 렌즈를 안 껴요.', 'ne… plus + 직접목적어: des → de.'),
  i('neg-02', 'negation_de', 'ne… pas de', "Je n'ai pas ___ douleur aux dents.", ['de'], ART, '이가 아프지 않아요.', 'ne… pas: une → de.'),
  i('neg-03', 'negation_de', 'ne… jamais de', "Mon fils ne mange jamais ___ légumes.", ['de'], ART, '아들은 채소를 절대 안 먹어요.', 'ne… jamais: des → de.'),
  i('neg-04', 'negation_de', "ne… pas d'", "Je n'ai pas ___ antécédents familiaux.", ["d'"], ART, '가족력은 없어요.', '부정 + 모음 → d’.'),
  // ---- prepositions in constructions --------------------------------------------
  i('pre-01', 'preposition_construction', 'avoir tendance à', "J'ai tendance ___ oublier mes rendez-vous.", ['à'], ['à', 'de', 'pour'], '저는 약속을 잊는 경향이 있어요.', 'avoir tendance à + 동사원형.'),
  i('pre-02', 'preposition_construction', "avoir l'impression de", "J'ai l'impression ___ voir moins bien le soir.", ['de'], ['à', 'de', 'que'], '저녁에 덜 잘 보이는 느낌이에요.', 'avoir l’impression de + 동사원형 (que + 문장).'),
  i('pre-03', 'preposition_construction', 'avoir du mal à', "Ma fille a du mal ___ s'endormir.", ['à'], ['à', 'de', 'pour'], '딸이 잠들기 힘들어해요.', 'avoir du mal à + 동사원형.'),
  i('pre-04', 'preposition_construction', 'souffrir de', 'Mon grand-père souffre ___ diabète.', ['du'], ['du', 'de', 'au', 'avec'], '할아버지는 당뇨를 앓고 계세요.', 'souffrir de + le diabète → du diabète.'),
  i('pre-05', 'preposition_construction', 'se plaindre de', "Il se plaint ___ douleurs au dos.", ['de'], ['de', 'des', 'à', 'pour'], '그는 허리 통증을 호소해요.', 'se plaindre de + douleurs (복수, 관사 생략) → de.'),
  i('pre-06', 'preposition_construction', "s'accompagner de", "La fièvre s'accompagne ___ frissons.", ['de'], ['de', 'avec', 'par', 'des'], '열에 오한이 동반돼요.', 's’accompagner de + 명사.'),
  i('pre-07', 'preposition_construction', 'avoir mal à', "J'ai mal ___ yeux quand je lis.", ['aux'], ['aux', 'les', 'des', 'à'], '책을 읽을 때 눈이 아파요.', 'avoir mal à + les yeux → aux yeux.'),
  i('pre-08', 'preposition_construction', 'avoir mal à', "Mon fils a mal ___ ventre.", ['au'], ['au', 'le', 'du', 'à'], '아들이 배가 아파요.', 'à + le ventre → au ventre.'),
  i('pre-09', 'preposition_construction', 'avoir tendance à', "J'ai tendance ___ parler trop vite.", ['à'], ['à', 'de', 'pour'], '저는 말을 너무 빨리 하는 경향이 있어요.', 'avoir tendance à + 동사원형.'),
  i('pre-10', 'preposition_construction', 'avoir du mal à', "J'ai du mal ___ lire les petits caractères.", ['à'], ['à', 'de', 'pour'], '작은 글씨를 읽기 힘들어요.', 'avoir du mal à + 동사원형.'),
  // ---- durations -----------------------------------------------------------------
  i('dur-01', 'duration', 'depuis', 'Je porte des lentilles ___ dix ans.', ['depuis'], DUR, '10년째 렌즈를 끼고 있어요.', '지금도 계속 → depuis (현재형).'),
  i('dur-02', 'duration', 'pendant', "J'ai porté des lentilles ___ dix ans.", ['pendant'], DUR, '10년 동안 렌즈를 꼈어요 (지금은 아님).', '끝난 기간 → pendant (복합과거).'),
  i('dur-03', 'duration', 'il y a', 'Je me suis fait opérer ___ trois ans.', ['il y a'], DUR, '3년 전에 수술받았어요.', '과거 시점 “~전에” → il y a.'),
  i('dur-04', 'duration', 'depuis', "J'ai mal à la gorge ___ lundi.", ['depuis'], DUR, '월요일부터 목이 아파요.', '시작 시점부터 지금까지 → depuis.'),
  i('dur-05', 'duration', 'pendant', "Prenez ce sirop ___ une semaine.", ['pendant'], DUR, '이 시럽을 일주일 동안 드세요.', '정해진 기간 → pendant.'),
  i('dur-06', 'duration', 'il y a', "Mon fils a eu de la fièvre ___ deux jours.", ['il y a'], DUR, '아들이 이틀 전에 열이 났어요.', '과거의 한 시점 → il y a.'),
  i('dur-07', 'duration', 'depuis', "Elle tousse ___ deux semaines.", ['depuis'], DUR, '2주째 기침을 해요.', 'depuis 뒤에는 바로 기간 (depuis de ✗).'),
  i('dur-08', 'duration', 'pendant', "J'ai dormi ___ toute la consultation.", ['pendant'], DUR, '진료 내내 잤어요.', '어떤 일이 진행되는 동안 → pendant.'),
  // ---- pronouns --------------------------------------------------------------------
  i('pro-01', 'pronoun', 'en', 'Vous portez des lentilles ? — Non, je n’___ porte plus.', ['en'], PRON, '렌즈 끼세요? — 아니요, 이제 안 껴요.', 'des lentilles → en.'),
  i('pro-02', 'pronoun', 'en', "Vous prenez des médicaments ? — Oui, j’___ prends tous les matins.", ['en'], PRON, '약 드세요? — 네, 매일 아침 먹어요.', 'des médicaments → en.'),
  i('pro-03', 'pronoun', 'y', "Vous allez chez le dentiste demain ? — Oui, j’___ vais à dix heures.", ['y'], PRON, '내일 치과 가세요? — 네, 10시에 가요.', 'à/chez + 장소 → y.'),
  i('pro-04', 'pronoun', 'le', 'Vous prenez ce sirop le soir ? — Oui, je ___ prends avant de dormir.', ['le'], PRON, '이 시럽 저녁에 드세요? — 네, 자기 전에 먹어요.', '정관사 + 남성 단수 목적어 → le.'),
  i('pro-05', 'pronoun', 'la', 'Vous mettez la crème ? — Oui, je ___ mets deux fois par jour.', ['la'], PRON, '크림 바르세요? — 네, 하루 두 번 발라요.', 'la crème → la.'),
  i('pro-06', 'pronoun', 'les', 'Vous portez vos lunettes ? — Oui, je ___ porte pour conduire.', ['les'], PRON, '안경 쓰세요? — 네, 운전할 때 써요.', 'vos lunettes (특정, 복수) → les.'),
  i('pro-07', 'pronoun', 'lui', "Vous avez parlé au pédiatre ? — Oui, je ___ ai parlé hier.", ['lui'], PRON, '소아과 의사와 얘기했어요? — 네, 어제 얘기했어요.', 'parler à + 사람(단수) → lui.'),
  i('pro-08', 'pronoun', 'leur', "Vous avez donné les gouttes aux enfants ? — Oui, je ___ ai donné les gouttes.", ['leur'], PRON, '아이들에게 안약 넣어줬어요? — 네, 넣어줬어요.', 'donner à + 사람(복수) → leur.'),
  i('pro-09', 'pronoun', 'en', "Vous avez des maux de tête ? — Oui, j’___ ai souvent.", ['en'], PRON, '두통 있으세요? — 네, 자주 있어요.', 'des maux de tête → en.'),
  i('pro-10', 'pronoun', 'y', "Vous pensez à prendre vos gouttes ? — Oui, j’___ pense chaque matin.", ['y'], PRON, '안약 넣는 거 기억하세요? — 네, 매일 아침 기억해요.', 'penser à + 사물 → y.'),
  // ---- verb structures ----------------------------------------------------------
  i('vrb-01', 'verb_structure', 'se faire + infinitif', 'Je me suis fait ___ (opérer) des yeux.', ['opérer'], ['opérer', 'opéré', 'opérée'], '눈 수술을 받았어요.', 'se faire + 동사원형: fait opérer (과거분사 ✗).'),
  i('vrb-02', 'verb_structure', 'se faire + infinitif', 'Ma fille va se faire ___ (vacciner) la semaine prochaine.', ['vacciner'], ['vacciner', 'vaccinée', 'vacciné'], '딸이 다음 주에 예방접종을 받아요.', 'se faire + 동사원형.'),
  i('vrb-03', 'verb_structure', 'être + participe passé', 'Mon père ___ (aller) chez l’ophtalmologiste hier.', ['est allé'], ['est allé', 'a allé', 'est aller'], '아버지는 어제 안과에 가셨어요.', 'aller는 être 조동사 + 과거분사 allé.'),
  i('vrb-04', 'verb_structure', 'avoir + participe passé', "J'___ (avoir) une infection l'an dernier.", ['ai eu'], ['ai eu', 'suis eu', 'ai avoir'], '작년에 감염이 있었어요.', 'avoir의 복합과거: j’ai eu.'),
  i('vrb-05', 'verb_structure', 'commencer à + infinitif', "J'ai commencé ___ porter des lunettes à dix ans.", ['à'], ['à', 'de', 'par'], '열 살에 안경을 쓰기 시작했어요.', 'commencer à + 동사원형.'),
  i('vrb-06', 'verb_structure', 'conseiller de + infinitif', 'Le médecin me conseille ___ boire plus d’eau.', ['de'], ['de', 'à', 'pour'], '의사가 물을 더 마시라고 권해요.', 'conseiller à qqn de + 동사원형.'),
  i('vrb-07', 'verb_structure', 'être + participe passé', 'Ma fille ___ (tomber) à l’école.', ['est tombée'], ['est tombée', 'a tombé', 'est tombé'], '딸이 학교에서 넘어졌어요.', 'tomber는 être + 주어(여성) 일치: tombée.'),
  i('vrb-08', 'verb_structure', 'avoir + participe passé', "Le dentiste m'___ (faire) une radio.", ['a fait'], ['a fait', 'est fait', 'a faire'], '치과의사가 엑스레이를 찍었어요.', 'faire의 복합과거: a fait.'),
  i('vrb-09', 'verb_structure', 'se faire + infinitif', 'Je dois me faire ___ (soigner) une dent.', ['soigner'], ['soigner', 'soigné', 'soignée'], '이 하나를 치료받아야 해요.', 'se faire + 동사원형.'),
  i('vrb-10', 'verb_structure', 'conseiller de + infinitif', "L'optométriste m'a conseillé ___ porter mes lunettes pour conduire.", ['de'], ['de', 'à', 'pour'], '검안사가 운전할 때 안경을 쓰라고 권했어요.', 'conseiller de + 동사원형.'),
  // ---- agreement ------------------------------------------------------------------
  i('agr-01', 'agreement', 'sujet pluriel', 'Mes yeux ___ (être) secs le matin.', ['sont'], ['sont', 'est', 'es'], '아침에 눈이 건조해요.', 'les yeux (복수) → sont.'),
  i('agr-02', 'agreement', 'adjectif', 'Mes yeux sont ___ (rouge).', ['rouges'], ['rouges', 'rouge'], '눈이 빨개요.', '복수 주어 → 형용사도 복수 rouges.'),
  i('agr-03', 'agreement', 'adjectif', 'Ma fille est très ___ (fatigué).', ['fatiguée'], ['fatiguée', 'fatigué', 'fatigués'], '딸이 많이 피곤해해요.', '여성 단수 → fatiguée.'),
  i('agr-04', 'agreement', 'sujet pluriel', 'Les douleurs ___ (commencer) le soir.', ['commencent'], ['commencent', 'commence', 'commences'], '통증은 저녁에 시작돼요.', '복수 주어 → -ent.'),
  // ---- lexical -------------------------------------------------------------------
  i('lex-01', 'lexical', 'plisser', "J'ai tendance à ___ les yeux pour lire.", ['plisser'], ['plisser', 'plier', 'fermer'], '읽으려고 눈을 찡그려요.', '눈을 찡그리다 = plisser les yeux (plier = 접다).'),
  i('lex-02', 'lexical', 'voir flou', 'Je vois ___ de loin.', ['flou'], ['flou', 'flouté', 'floue'], '멀리 있는 게 흐릿하게 보여요.', 'voir flou: flou는 부사적으로 쓰여 변하지 않아요.'),
];

export interface DrillProgress {
  item_key: string;
  correct_count: number;
  wrong_count: number;
  next_review_date: string | null;
}

/**
 * The quiz for today: weakest areas first (from weaknessProfile order), then
 * the rest; within an area, items not yet answered correctly and due items
 * first. Sentences identical to one the learner got wrong are excluded --
 * the point is the rule in a new context.
 */
export function buildGrammarQuiz(opts: {
  weakTags: GrammarTag[];
  progress?: DrillProgress[];
  avoidSentences?: string[];
  onlyTag?: GrammarTag | null;
  count?: number;
  today?: string;
  random?: () => number;
}): GrammarItem[] {
  const count = opts.count ?? 10;
  const prog = new Map((opts.progress ?? []).map((p) => [p.item_key, p]));
  const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-zà-ÿ' ]/g, ' ').replace(/\s+/g, ' ').trim();
  const avoid = new Set((opts.avoidSentences ?? []).map(norm));
  const pool = GRAMMAR_BANK.filter((it) => (!opts.onlyTag || it.tag === opts.onlyTag) && !avoid.has(norm(fillBlank(it.prompt, it.answers[0]))));
  const today = opts.today ?? '9999-12-31';
  const itemScore = (it: GrammarItem) => {
    const p = prog.get(it.id);
    if (!p) return 2; // never seen
    if (p.next_review_date && p.next_review_date <= today) return 3; // due
    if (p.wrong_count > p.correct_count) return 2;
    return 0;
  };
  const tagRank = new Map(opts.weakTags.map((t, idx) => [t, idx]));
  const rnd = opts.random ?? Math.random;
  const ordered = shuffle(pool, rnd).sort((a, b) => {
    const ra = tagRank.get(a.tag) ?? 99;
    const rb = tagRank.get(b.tag) ?? 99;
    if (ra !== rb) return ra - rb;
    return itemScore(b) - itemScore(a);
  });
  // weakest area first, but interleave so one quiz is not 10x the same rule
  const byTag = new Map<GrammarTag, GrammarItem[]>();
  for (const it of ordered) byTag.set(it.tag, [...(byTag.get(it.tag) ?? []), it]);
  const tags = [...byTag.keys()];
  const out: GrammarItem[] = [];
  const weights = tags.map((t, idx) => (tagRank.has(t) ? Math.max(1, 3 - idx) : 1));
  while (out.length < count && [...byTag.values()].some((l) => l.length)) {
    tags.forEach((t, idx) => {
      for (let k = 0; k < weights[idx] && out.length < count; k++) {
        const next = byTag.get(t)!.shift();
        if (next) out.push(next);
      }
    });
  }
  return out;
}

export function fillBlank(prompt: string, answer: string): string {
  // "n’___" + "en" -> "n’en"; "de ___ astigmatisme" with "de l'" -> "de l'astigmatisme"
  // the "(opérer)" verb hint right after a blank is not part of the sentence
  return prompt.replace(/___\s*\([^)]*\)/, answer).replace(/___/, answer).replace(/(['’]) +/g, '$1');
}

const normAnswer = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’`´]/g, "'")
    .replace(/\s*'\s*/g, "'")
    .replace(/[.,!?;:]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Grades one answer: accent and apostrophe style tolerant, nothing else. */
export function gradeGrammarAnswer(item: GrammarItem, input: string): { correct: boolean; model: string; full: string } {
  const v = normAnswer(input);
  const correct = item.answers.some((a) => normAnswer(a) === v);
  return { correct, model: item.answers[0], full: fillBlank(item.prompt, item.answers[0]) };
}

/** Error-notebook items that a drill answer of this area counts for (transfer to a new sentence). */
export function errorsForTransfer<E extends { grammar_tag: string | null; resolved: boolean; asr_suspect?: boolean; next_review_date: string; linked_expression_id: string | null }>(
  errors: E[],
  tag: GrammarTag,
  today: string
): E[] {
  return errors.filter((e) => e.grammar_tag === tag && !e.resolved && !e.asr_suspect && !e.linked_expression_id && e.next_review_date <= today).slice(0, 1);
}
