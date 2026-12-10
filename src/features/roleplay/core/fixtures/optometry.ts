// "Chez l'optométriste" -- a complete test dialogue covering every item of
// the spec's example scope (visit reason ... closing). Used by the engine
// tests and the browser E2E (as the mocked database content). Written for
// these tests; not copied from a textbook.
import type { DialogueForEngine, EngineQuestion, EngineTurn } from '../engine';

export interface FixtureLine {
  speaker: 'A' | 'B';
  fr: string;
  ko: string;
  /** checklist purpose when this line asks something or must be covered */
  purpose?: string;
  question?: boolean;
}

export const OPTOMETRY_ROLES = [
  { key: 'A', name: 'Optométriste', role_label: 'Optométriste', description_ko: '검안사' },
  { key: 'B', name: 'Patient', role_label: 'Patient', description_ko: '환자' },
];

export const OPTOMETRY_LINES: FixtureLine[] = [
  { speaker: 'A', fr: "Bonjour, qu'est-ce qui vous amène aujourd'hui ?", ko: '안녕하세요, 오늘 어떻게 오셨어요?', purpose: '방문 목적', question: true },
  { speaker: 'B', fr: 'Bonjour. Je viens parce que je vois flou de loin.', ko: '안녕하세요. 멀리 있는 게 흐릿하게 보여서 왔어요.', purpose: '증상' },
  { speaker: 'A', fr: 'Depuis combien de temps avez-vous ce problème ?', ko: '언제부터 그런 문제가 있었나요?', purpose: '증상 지속 기간', question: true },
  { speaker: 'B', fr: "Depuis deux mois. J'ai tendance à plisser les yeux pour lire les petits caractères.", ko: '두 달 전부터요. 작은 글씨를 읽으려고 눈을 찡그리는 경향이 있어요.' },
  { speaker: 'A', fr: 'Avez-vous des maux de tête ?', ko: '두통이 있나요?', purpose: '두통', question: true },
  { speaker: 'B', fr: "Oui, j'ai souvent mal à la tête le soir.", ko: '네, 저녁에 자주 머리가 아파요.' },
  { speaker: 'A', fr: 'Vos yeux sont-ils secs ?', ko: '눈이 건조한가요?', purpose: '안구 건조', question: true },
  { speaker: 'B', fr: "Oui, j'ai les yeux secs quand je travaille à l'ordinateur.", ko: '네, 컴퓨터로 일할 때 눈이 건조해요.' },
  { speaker: 'A', fr: 'Y a-t-il des problèmes de vue dans votre famille ?', ko: '가족 중에 시력 문제가 있나요?', purpose: '가족력', question: true },
  { speaker: 'B', fr: "Mon père a de l'astigmatisme.", ko: '아버지가 난시가 있어요.' },
  { speaker: 'A', fr: 'Portez-vous des lunettes ?', ko: '안경을 쓰시나요?', purpose: '안경 착용', question: true },
  { speaker: 'B', fr: 'Oui, je porte des lunettes depuis dix ans.', ko: '네, 10년 전부터 안경을 써요.' },
  { speaker: 'A', fr: 'Et des lentilles de contact ?', ko: '콘택트렌즈는요?', purpose: '렌즈 착용', question: true },
  { speaker: 'B', fr: "Non, je n'en porte plus.", ko: '아니요, 이제는 안 껴요.' },
  { speaker: 'A', fr: 'Avez-vous déjà été opéré des yeux ?', ko: '눈 수술을 받은 적이 있나요?', purpose: '과거 수술', question: true },
  { speaker: 'B', fr: 'Non, je ne me suis jamais fait opérer.', ko: '아니요, 수술받은 적은 없어요.' },
  { speaker: 'A', fr: 'Nous allons faire un examen de la vue. Regardez le tableau, s\'il vous plaît.', ko: '시력 검사를 하겠습니다. 표를 봐 주세요.', purpose: '시력 검사 안내' },
  { speaker: 'A', fr: 'C\'est plus clair avec la lentille un ou la lentille deux ?', ko: '1번 렌즈와 2번 렌즈 중 어느 쪽이 더 선명한가요?', purpose: '시험용 렌즈 비교', question: true },
  { speaker: 'B', fr: "C'est plus clair avec la lentille deux.", ko: '2번 렌즈가 더 선명해요.' },
  { speaker: 'A', fr: "Vous avez une légère myopie et un peu d'astigmatisme.", ko: '가벼운 근시와 약간의 난시가 있어요.', purpose: '검사 결과 설명' },
  { speaker: 'A', fr: "Je vous conseille de porter des lunettes pour conduire et pour l'écran.", ko: '운전할 때와 화면 볼 때 안경을 쓰시길 권해요.', purpose: '치료 방법' },
  { speaker: 'A', fr: 'Portez-les surtout pour voir de loin.', ko: '주로 먼 곳을 볼 때 쓰세요.', purpose: '안경 착용 방법' },
  { speaker: 'A', fr: 'Pour la sécheresse, mettez une goutte dans chaque œil trois fois par jour.', ko: '건조함에는 하루 세 번 양쪽 눈에 한 방울씩 넣으세요.', purpose: '안약 사용 방법' },
  { speaker: 'B', fr: 'Est-ce que je dois revenir pour un contrôle ?', ko: '검진받으러 다시 와야 하나요?', purpose: '환자의 추가 질문', question: true },
  { speaker: 'A', fr: 'Oui, revenez dans un an.', ko: '네, 1년 뒤에 다시 오세요.' },
  { speaker: 'B', fr: 'Merci beaucoup. Au revoir !', ko: '정말 감사합니다. 안녕히 계세요!', purpose: '마무리 인사' },
  { speaker: 'A', fr: 'Au revoir, bonne journée !', ko: '안녕히 가세요, 좋은 하루 되세요!' },
];

export const turnId = (i: number) => `00000000-0000-4000-a000-${String(i + 1).padStart(12, '0')}`;
export const questionId = (i: number) => `00000000-0000-4000-b000-${String(i + 1).padStart(12, '0')}`;

export function optometryEngineDialogue(): DialogueForEngine {
  const turns: EngineTurn[] = OPTOMETRY_LINES.map((l, i) => ({
    id: turnId(i),
    sequence: i + 1,
    speakerKey: l.speaker,
    text: l.fr,
    translationKo: l.ko,
    isQuestion: !!l.question,
    required: true,
    importance: 2,
    learned: false,
    sourceType: 'original',
  }));
  const questions: EngineQuestion[] = OPTOMETRY_LINES.flatMap((l, i) =>
    l.purpose ? [{ id: questionId(i), sequence: i + 1, turnId: turnId(i), askerKey: l.speaker, purposeKo: l.purpose, questionFr: null, required: true, sourceType: 'original' as const }] : []
  );
  return { id: 'dlg-optometry', turns, questions };
}
