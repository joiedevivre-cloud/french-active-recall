// Built-in thematic vocabulary (spec §9). Shipped with the app and labeled
// "앱 기본 제공" everywhere -- never presented as textbook text. Language
// learning material only; not medical advice.

import type { VocabSection } from './types';

export interface SeedItem {
  fr: string;
  ko: string;
  ex?: string;
  exKo?: string;
}

export interface SeedCategory {
  key: string;
  label: string;
  labelKo: string;
  /** keywords used to suggest this category for a new dialogue */
  keywords: string[];
  sections: Partial<Record<VocabSection, SeedItem[]>>;
}

export const SECTION_LABELS: Record<VocabSection, string> = {
  symptom: '증상',
  condition: '질환 · 상태',
  treatment: '검사 · 치료',
  question: '물어볼 수 있는 질문',
  other: '기타',
};

export const SEED_CATEGORIES: SeedCategory[] = [
  {
    key: 'optometrist',
    label: "Chez l'optométriste",
    labelKo: '검안사',
    keywords: ['optom', 'yeux', 'œil', 'oeil', 'vue', 'lunettes', 'lentilles', 'vision', 'ophtalm'],
    sections: {
      symptom: [
        { fr: 'avoir mal aux yeux', ko: '눈이 아프다', ex: "J'ai mal aux yeux après le travail.", exKo: '일하고 나면 눈이 아파요.' },
        { fr: 'avoir les yeux fatigués', ko: '눈이 피곤하다', ex: "J'ai les yeux fatigués en fin de journée.", exKo: '하루가 끝날 때쯤 눈이 피곤해요.' },
        { fr: 'avoir les yeux secs', ko: '눈이 건조하다', ex: "J'ai souvent les yeux secs devant l'ordinateur.", exKo: '컴퓨터 앞에서 눈이 자주 건조해요.' },
        { fr: 'avoir la vision floue', ko: '시야가 흐릿하다', ex: "J'ai la vision floue quand je lis.", exKo: '책을 읽을 때 시야가 흐릿해요.' },
        { fr: 'avoir du mal à voir de près', ko: '가까이 있는 것이 잘 보이지 않다', ex: "J'ai du mal à voir de près.", exKo: '가까운 것이 잘 안 보여요.' },
        { fr: 'avoir du mal à voir de loin', ko: '멀리 있는 것이 잘 보이지 않다', ex: "Mon fils a du mal à voir de loin, surtout le tableau.", exKo: '아들이 먼 곳, 특히 칠판이 잘 안 보인대요.' },
        { fr: 'plisser les yeux', ko: '눈을 찡그리다', ex: "J'ai tendance à plisser les yeux pour lire.", exKo: '글을 읽으려고 눈을 찡그리는 경향이 있어요.' },
        { fr: 'avoir les yeux qui piquent', ko: '눈이 따갑다', ex: "Le soir, j'ai les yeux qui piquent.", exKo: '저녁이면 눈이 따가워요.' },
        { fr: 'avoir les yeux qui brûlent', ko: '눈이 화끈거리다', ex: "J'ai les yeux qui brûlent quand il y a du vent.", exKo: '바람이 불면 눈이 화끈거려요.' },
        { fr: 'avoir les yeux qui larmoient', ko: '눈물이 나다', ex: "J'ai les yeux qui larmoient le matin.", exKo: '아침에 눈물이 나요.' },
        { fr: "avoir l'impression d'avoir du sable dans les yeux", ko: '눈에 모래가 들어간 느낌이 들다', ex: "J'ai l'impression d'avoir du sable dans les yeux.", exKo: '눈에 모래가 들어간 것 같아요.' },
        { fr: 'avoir des maux de tête', ko: '두통이 있다', ex: "J'ai des maux de tête presque tous les soirs.", exKo: '거의 매일 저녁 두통이 있어요.' },
        { fr: 'être sensible à la lumière', ko: '빛에 민감하다', ex: 'Je suis très sensible à la lumière.', exKo: '빛에 아주 민감해요.' },
        { fr: 'voir double', ko: '물체가 두 개로 보이다', ex: 'Parfois, je vois double.', exKo: '가끔 물체가 두 개로 보여요.' },
        { fr: 'avoir une baisse de la vue', ko: '시력이 저하되다', ex: "J'ai l'impression d'avoir une baisse de la vue.", exKo: '시력이 떨어진 것 같아요.' },
      ],
      condition: [
        { fr: 'la myopie', ko: '근시', ex: 'Ma fille a de la myopie.', exKo: '딸이 근시예요.' },
        { fr: "l'astigmatisme", ko: '난시', ex: "Mon père a de l'astigmatisme.", exKo: '아버지는 난시가 있어요.' },
        { fr: "l'hypermétropie", ko: '원시', ex: "L'hypermétropie rend la lecture difficile.", exKo: '원시 때문에 읽기가 어려워요.' },
        { fr: 'la presbytie', ko: '노안', ex: 'Avec l’âge, on développe de la presbytie.', exKo: '나이가 들면 노안이 생겨요.' },
        { fr: "l'amblyopie", ko: '약시', ex: "Mon fils souffre d'amblyopie.", exKo: '아들은 약시가 있어요.' },
        { fr: 'le glaucome', ko: '녹내장', ex: "Il y a des cas de glaucome dans ma famille.", exKo: '가족 중에 녹내장이 있어요.' },
        { fr: 'la cataracte', ko: '백내장', ex: "Ma grand-mère s'est fait opérer de la cataracte.", exKo: '할머니가 백내장 수술을 받으셨어요.' },
        { fr: 'la sécheresse oculaire', ko: '안구건조증', ex: 'La sécheresse oculaire est fréquente en hiver.', exKo: '겨울에는 안구건조증이 흔해요.' },
        { fr: 'la fatigue oculaire', ko: '눈의 피로', ex: 'Les écrans causent de la fatigue oculaire.', exKo: '화면 때문에 눈이 피로해져요.' },
      ],
      treatment: [
        { fr: 'passer un examen de la vue', ko: '시력 검사를 받다', ex: "Je voudrais passer un examen de la vue.", exKo: '시력 검사를 받고 싶어요.' },
        { fr: 'vérifier la vue de près et de loin', ko: '근거리·원거리 시력을 확인하다', ex: 'On va vérifier votre vue de près et de loin.', exKo: '가까운 곳과 먼 곳 시력을 확인할게요.' },
        { fr: 'porter des lunettes', ko: '안경을 쓰다', ex: 'Je porte des lunettes pour conduire.', exKo: '운전할 때 안경을 써요.' },
        { fr: 'porter des lentilles', ko: '콘택트렌즈를 끼다', ex: "J'ai porté des lentilles pendant dix ans.", exKo: '10년 동안 렌즈를 꼈어요.' },
        { fr: 'corriger la myopie', ko: '근시를 교정하다', ex: 'Ces lunettes corrigent la myopie.', exKo: '이 안경은 근시를 교정해요.' },
        { fr: 'mesurer la pression intraoculaire', ko: '안압을 재다', ex: 'Je vais mesurer la pression intraoculaire.', exKo: '안압을 재 보겠습니다.' },
        { fr: 'utiliser des gouttes lubrifiantes', ko: '인공 눈물(윤활 점안액)을 쓰다', ex: 'Utilisez des gouttes lubrifiantes trois fois par jour.', exKo: '윤활 점안액을 하루 세 번 쓰세요.' },
        { fr: 'utiliser des larmes artificielles', ko: '인공눈물을 쓰다', ex: "J'utilise des larmes artificielles le soir.", exKo: '저녁에 인공눈물을 써요.' },
        { fr: 'se faire opérer des yeux au laser', ko: '레이저 눈 수술을 받다', ex: 'Je me suis fait opérer des yeux au laser il y a trois ans.', exKo: '3년 전에 레이저 눈 수술을 받았어요.' },
        { fr: "suivre un traitement à base d'atropine", ko: '아트로핀 치료를 받다', ex: "Ma fille suit un traitement à base d'atropine.", exKo: '딸은 아트로핀 치료를 받고 있어요.' },
        { fr: 'ralentir la progression de la myopie', ko: '근시 진행을 늦추다', ex: 'Ce traitement ralentit la progression de la myopie.', exKo: '이 치료는 근시 진행을 늦춰요.' },
        { fr: 'faire une pause régulièrement', ko: '규칙적으로 쉬다', ex: 'Faites une pause régulièrement devant l’écran.', exKo: '화면 앞에서 규칙적으로 쉬세요.' },
      ],
      question: [
        { fr: 'Est-ce que c’est grave ?', ko: '심각한가요?' },
        { fr: 'Est-ce que ma vue a baissé ?', ko: '시력이 떨어졌나요?' },
        { fr: 'Est-ce que je dois porter mes lunettes toute la journée ?', ko: '안경을 하루 종일 써야 하나요?' },
        { fr: 'À quelle fréquence dois-je mettre les gouttes ?', ko: '안약은 얼마나 자주 넣어야 하나요?' },
        { fr: 'Est-ce que je peux continuer à porter des lentilles ?', ko: '렌즈를 계속 껴도 되나요?' },
        { fr: 'Quand devrais-je revenir pour un examen de contrôle ?', ko: '정기 검진은 언제 다시 와야 하나요?' },
      ],
    },
  },
  {
    key: 'dentist',
    label: 'Chez le dentiste',
    labelKo: '치과',
    keywords: ['dent', 'dentiste', 'gencive', 'carie', 'bouche', 'mâchoire'],
    sections: {
      symptom: [
        { fr: 'avoir mal aux dents', ko: '치통이 있다', ex: "J'ai mal aux dents depuis hier.", exKo: '어제부터 이가 아파요.' },
        { fr: 'avoir mal à une dent', ko: '특정 치아가 아프다', ex: "J'ai mal à une dent en bas à gauche.", exKo: '왼쪽 아래 이 하나가 아파요.' },
        { fr: 'avoir les dents sensibles', ko: '치아가 민감하다', ex: "J'ai les dents sensibles au froid.", exKo: '이가 찬 것에 민감해요.' },
        { fr: 'avoir mal en mâchant', ko: '씹을 때 아프다', ex: "J'ai mal en mâchant du côté droit.", exKo: '오른쪽으로 씹을 때 아파요.' },
        { fr: 'avoir mal quand je bois quelque chose de froid', ko: '차가운 것을 마실 때 아프다', ex: "J'ai mal quand je bois quelque chose de froid.", exKo: '차가운 걸 마시면 아파요.' },
        { fr: 'avoir les gencives qui saignent', ko: '잇몸에서 피가 나다', ex: "J'ai les gencives qui saignent quand je me brosse les dents.", exKo: '양치할 때 잇몸에서 피가 나요.' },
        { fr: 'avoir les gencives enflées', ko: '잇몸이 붓다', ex: "J'ai les gencives enflées depuis trois jours.", exKo: '사흘째 잇몸이 부어 있어요.' },
        { fr: 'avoir une dent cassée', ko: '치아가 부러지다', ex: "J'ai une dent cassée.", exKo: '이가 하나 부러졌어요.' },
        { fr: 'avoir une dent qui bouge', ko: '치아가 흔들리다', ex: "Mon fils a une dent qui bouge.", exKo: '아들 이가 흔들려요.' },
        { fr: 'avoir une douleur persistante', ko: '통증이 지속되다', ex: "J'ai une douleur persistante à la mâchoire.", exKo: '턱 통증이 계속돼요.' },
        { fr: 'avoir une douleur lancinante', ko: '욱신거리는 통증이 있다', ex: "J'ai une douleur lancinante la nuit.", exKo: '밤에 욱신거리는 통증이 있어요.' },
        { fr: 'avoir du mal à ouvrir la bouche', ko: '입을 벌리기 어렵다', ex: "J'ai du mal à ouvrir la bouche.", exKo: '입을 벌리기 힘들어요.' },
      ],
      condition: [
        { fr: 'une carie', ko: '충치', ex: 'Vous avez une carie sur cette dent.', exKo: '이 치아에 충치가 있어요.' },
        { fr: 'une infection dentaire', ko: '치아 감염', ex: "C'est peut-être une infection dentaire.", exKo: '치아 감염일 수도 있어요.' },
        { fr: 'un abcès dentaire', ko: '치아 농양', ex: 'Un abcès dentaire peut être très douloureux.', exKo: '치아 농양은 매우 아플 수 있어요.' },
        { fr: 'une radiographie dentaire', ko: '치과 엑스레이', ex: 'On va faire une radiographie dentaire.', exKo: '치과 엑스레이를 찍을게요.' },
        { fr: 'une anesthésie locale', ko: '국소마취', ex: 'Je vais vous faire une anesthésie locale.', exKo: '국소마취를 해 드릴게요.' },
        { fr: 'un traitement de canal', ko: '신경치료', ex: 'Il faut faire un traitement de canal.', exKo: '신경치료를 해야 해요.' },
        { fr: 'une extraction dentaire', ko: '발치', ex: "L'extraction dentaire prend vingt minutes.", exKo: '발치는 20분 걸려요.' },
        { fr: 'un plombage', ko: '충전 치료(때우기)', ex: 'Mon plombage est tombé.', exKo: '때운 것이 빠졌어요.' },
        { fr: 'une couronne', ko: '치아 크라운', ex: 'Vous aurez besoin d’une couronne.', exKo: '크라운이 필요할 거예요.' },
      ],
      treatment: [
        { fr: 'se faire arracher une dent', ko: '이를 뽑다', ex: 'Je me suis fait arracher une dent de sagesse.', exKo: '사랑니를 뽑았어요.' },
        { fr: 'se faire enlever une dent', ko: '이를 빼다', ex: 'Je vais me faire enlever une dent.', exKo: '이를 하나 뺄 거예요.' },
        { fr: 'faire un détartrage', ko: '스케일링을 하다', ex: 'Je voudrais faire un détartrage.', exKo: '스케일링을 하고 싶어요.' },
        { fr: 'soulager la douleur', ko: '통증을 완화하다', ex: 'Ce médicament va soulager la douleur.', exKo: '이 약이 통증을 덜어 줄 거예요.' },
        { fr: 'ressentir une pression', ko: '압박감을 느끼다', ex: 'Vous allez ressentir une pression, mais pas de douleur.', exKo: '압박감은 있겠지만 아프지는 않을 거예요.' },
      ],
      question: [
        { fr: 'Est-ce que ça va faire mal ?', ko: '아플까요?' },
        { fr: 'Est-ce que vous allez me faire une anesthésie locale ?', ko: '국소마취를 해 주시나요?' },
        { fr: "Combien de temps dure l'effet de l'anesthésie ?", ko: '마취 효과는 얼마나 가나요?' },
        { fr: 'Est-ce que je pourrai manger après le traitement ?', ko: '치료 후에 먹을 수 있나요?' },
        { fr: 'Combien de temps dois-je garder la compresse en place ?', ko: '거즈를 얼마나 물고 있어야 하나요?' },
        { fr: 'Est-ce que je dois prendre un antidouleur ?', ko: '진통제를 먹어야 하나요?' },
      ],
    },
  },
  {
    key: 'pediatrician',
    label: 'Chez le pédiatre',
    labelKo: '소아과',
    keywords: ['pédiatre', 'pediatre', 'enfant', 'fièvre', 'bébé', 'toux', 'otite'],
    sections: {
      symptom: [
        { fr: 'avoir de la fièvre', ko: '열이 나다', ex: 'Ma fille a de la fièvre depuis hier soir.', exKo: '딸이 어젯밤부터 열이 나요.' },
        { fr: 'avoir des frissons', ko: '오한이 있다', ex: 'Il a des frissons et il a froid.', exKo: '아이가 오한이 나고 추워해요.' },
        { fr: 'avoir mal à la gorge', ko: '목이 아프다', ex: 'Il se plaint d’avoir mal à la gorge.', exKo: '목이 아프다고 해요.' },
        { fr: "avoir mal à l'oreille", ko: '귀가 아프다', ex: "Elle a mal à l'oreille droite.", exKo: '오른쪽 귀가 아프대요.' },
        { fr: 'avoir le nez bouché', ko: '코가 막히다', ex: 'Il a le nez bouché la nuit.', exKo: '밤에 코가 막혀요.' },
        { fr: 'avoir le nez qui coule', ko: '콧물이 나다', ex: 'Elle a le nez qui coule depuis trois jours.', exKo: '사흘째 콧물이 나요.' },
        { fr: 'avoir une toux sèche', ko: '마른기침을 하다', ex: 'Il a une toux sèche le soir.', exKo: '저녁에 마른기침을 해요.' },
        { fr: 'avoir une toux grasse', ko: '가래가 있는 기침을 하다', ex: 'Depuis hier, il a une toux grasse.', exKo: '어제부터 가래 기침을 해요.' },
        { fr: 'avoir mal au ventre', ko: '배가 아프다', ex: 'Elle a mal au ventre après les repas.', exKo: '식사 후에 배가 아프대요.' },
        { fr: 'avoir des nausées', ko: '메스꺼움이 있다', ex: 'Il a des nausées le matin.', exKo: '아침에 메스꺼워해요.' },
        { fr: 'avoir la diarrhée', ko: '설사하다', ex: 'Il a la diarrhée depuis deux jours.', exKo: '이틀째 설사를 해요.' },
        { fr: 'vomir', ko: '구토하다', ex: 'Elle a vomi deux fois cette nuit.', exKo: '밤에 두 번 토했어요.' },
        { fr: "manquer d'appétit", ko: '식욕이 없다', ex: "Il manque d'appétit depuis quelques jours.", exKo: '며칠째 입맛이 없어요.' },
        { fr: 'être grognon', ko: '짜증을 내다', ex: 'Elle est grognon et elle pleure souvent.', exKo: '짜증을 내고 자주 울어요.' },
        { fr: "être plus fatigué que d'habitude", ko: '평소보다 피곤하다', ex: "Il est plus fatigué que d'habitude.", exKo: '평소보다 더 피곤해해요.' },
        { fr: 'avoir du mal à respirer', ko: '호흡하기 어렵다', ex: 'Il a du mal à respirer quand il court.', exKo: '뛰면 숨쉬기 힘들어해요.' },
        { fr: 'se réveiller en pleurant', ko: '울면서 잠에서 깨다', ex: 'Elle se réveille en pleurant la nuit.', exKo: '밤에 울면서 깨요.' },
        { fr: 'se plaindre de douleurs', ko: '통증을 호소하다', ex: 'Il se plaint de douleurs aux jambes.', exKo: '다리가 아프다고 해요.' },
      ],
      condition: [
        { fr: 'une otite', ko: '중이염 등 귀의 염증', ex: "C'est une otite.", exKo: '중이염이에요.' },
        { fr: 'une infection virale', ko: '바이러스 감염', ex: "C'est probablement une infection virale.", exKo: '아마 바이러스 감염일 거예요.' },
        { fr: 'une infection bactérienne', ko: '세균 감염', ex: 'Une infection bactérienne se traite avec un antibiotique.', exKo: '세균 감염은 항생제로 치료해요.' },
        { fr: 'un rhume', ko: '감기', ex: "Ce n'est qu'un rhume.", exKo: '그냥 감기예요.' },
        { fr: 'une gastro-entérite', ko: '위장염', ex: 'Il y a beaucoup de gastro-entérite à la garderie.', exKo: '어린이집에 위장염이 많이 돌아요.' },
        { fr: 'une allergie', ko: '알레르기', ex: 'Est-ce qu’il a une allergie ?', exKo: '알레르기가 있나요?' },
        { fr: 'un antibiotique', ko: '항생제', ex: 'Je vais vous prescrire un antibiotique.', exKo: '항생제를 처방해 드릴게요.' },
        { fr: 'un antipyrétique', ko: '해열제', ex: 'Donnez-lui un antipyrétique si la fièvre monte.', exKo: '열이 오르면 해열제를 주세요.' },
        { fr: 'la posologie', ko: '약물 용법 및 용량', ex: 'Respectez bien la posologie.', exKo: '용법·용량을 잘 지키세요.' },
      ],
      treatment: [
        { fr: 'faire baisser la fièvre', ko: '열을 내리다', ex: 'Ce sirop aide à faire baisser la fièvre.', exKo: '이 시럽은 열을 내리는 데 도움이 돼요.' },
        { fr: 'soulager la douleur', ko: '통증을 완화하다', ex: 'Pour soulager la douleur, donnez-lui de l’acétaminophène.', exKo: '통증 완화를 위해 아세트아미노펜을 주세요.' },
        { fr: 'prescrire un traitement', ko: '치료를 처방하다', ex: 'Le médecin a prescrit un traitement de sept jours.', exKo: '의사가 7일 치료를 처방했어요.' },
        { fr: 'respecter la posologie', ko: '용법·용량을 지키다', ex: 'Il faut respecter la posologie.', exKo: '용법·용량을 지켜야 해요.' },
        { fr: "surveiller l'évolution des symptômes", ko: '증상의 변화를 지켜보다', ex: "Surveillez l'évolution des symptômes pendant 48 heures.", exKo: '48시간 동안 증상 변화를 지켜보세요.' },
      ],
      question: [
        { fr: 'Est-ce que c’est contagieux ?', ko: '전염되나요?' },
        { fr: "Est-ce qu'il peut retourner à l'école ?", ko: '학교에 다시 가도 되나요?' },
        { fr: 'Combien de temps le traitement va-t-il durer ?', ko: '치료는 얼마나 걸리나요?' },
        { fr: 'À quelle fréquence dois-je lui donner ce médicament ?', ko: '이 약은 얼마나 자주 줘야 하나요?' },
        { fr: "Quand devrions-nous revenir si ça ne s'améliore pas ?", ko: '나아지지 않으면 언제 다시 와야 하나요?' },
        { fr: 'Quels signes dois-je surveiller ?', ko: '어떤 증상을 지켜봐야 하나요?' },
      ],
    },
  },
];

export interface FlatVocab {
  /** stable progress key */
  key: string;
  categoryKey: string;
  categoryLabel: string;
  section: VocabSection;
  fr: string;
  ko: string;
  ex: string | null;
  exKo: string | null;
  source: 'builtin' | 'ai' | 'original' | 'user';
}

export function flattenSeed(): FlatVocab[] {
  const out: FlatVocab[] = [];
  for (const c of SEED_CATEGORIES) {
    for (const [sec, items] of Object.entries(c.sections) as [VocabSection, SeedItem[]][]) {
      for (const i of items) out.push({ key: `builtin:${c.key}:${i.fr}`, categoryKey: c.key, categoryLabel: c.label, section: sec, fr: i.fr, ko: i.ko, ex: i.ex ?? null, exKo: i.exKo ?? null, source: 'builtin' });
    }
  }
  return out;
}

/** Suggests a built-in category for a dialogue from its topic/category/text. */
export function suggestCategory(text: string): SeedCategory | null {
  const t = text.toLowerCase();
  let best: { c: SeedCategory; n: number } | null = null;
  for (const c of SEED_CATEGORIES) {
    const n = c.keywords.filter((k) => t.includes(k)).length + (t.includes(c.key) ? 3 : 0);
    if (n > 0 && (!best || n > best.n)) best = { c, n };
  }
  return best?.c ?? null;
}
