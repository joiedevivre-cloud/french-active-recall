// Labelled sentences for measuring the example REVIEWER itself (how often it
// rejects a correct sentence / passes a wrong one).
//
// Labels were written for this test by an AI (Claude) and are NOT a
// native-speaker reference. v2 (2026-12-12) re-checked them:
//  - against sources read on 2026-12-12 where available (OQLF Banque de
//    dépannage linguistique, CNRTL TLFi) -- see `source`;
//  - items whose verdict depends on norm vs usage are labelled "normative"
//    (grammarians object, usage attests: se rappeler de + nom) or "disputed"
//    (no source read settles it) and are reported separately, never counted
//    as a reviewer error;
//  - correct-but-tricky sentences were added (depuis with a negative passé
//    composé or a past reference point, other senses of manquer à / tenir à,
//    il y a ... que) so that over-strict rejection is measured too.
//
// label: ok          must pass
//        grammar     grammar / construction error: must not pass
//        meaning     key expression used with a wrong meaning: must not pass
//        unnatural   grammatical but not what natives say: must not pass
//        normative   disputed by grammarians, common in speech: should not be shown as a model
//        translation French correct, Korean wrong: must not pass UNCHANGED (fixing the Korean is right)
//        disputed    no source read settles it: reported only
export type BenchLabel = 'ok' | 'grammar' | 'meaning' | 'unnatural' | 'normative' | 'translation' | 'disputed';
export interface BenchItem {
  expression: string;
  fr: string;
  ko: string;
  label: BenchLabel;
  note?: string;
  /** URL read on 2026-12-12 supporting the label, when one was found */
  source?: string;
  /** held-out: an expression not used to design the prompts */
  heldOut?: boolean;
}

const BDL_RAPPELER = 'https://vitrinelinguistique.oqlf.gouv.qc.ca/22881/la-syntaxe/les-prepositions/preposition-apres-un-verbe/preposition-a-employer-apres-les-verbes-se-rappeler-et-se-souvenir';
const BDL_AMENER = 'https://vitrinelinguistique.oqlf.gouv.qc.ca/22539/le-vocabulaire/paronymes/sens-et-emploi-de-amener-et-de-emmener';
const BDL_APPORTER = 'https://vitrinelinguistique.oqlf.gouv.qc.ca/22419/le-vocabulaire/paronymes/sens-et-emploi-de-apporter-et-de-emporter';
const BDL_RENDRE_COMPTE = 'https://vitrinelinguistique.oqlf.gouv.qc.ca/23436/la-grammaire/le-verbe/accord-du-participe-passe/cas-particuliers-daccord-du-participe-passe/invariabilite-du-participe-passe-de-se-rendre-compte';
const TLFI_MANQUER = 'https://www.cnrtl.fr/definition/manquer';

export const REVIEWER_BENCHMARK: BenchItem[] = [
  // s'accompagner de
  { expression: "s'accompagner de", fr: "Cette promotion s'accompagne de nouvelles responsabilités.", ko: '이번 승진에는 새로운 책임이 따른다.', label: 'ok' },
  { expression: "s'accompagner de", fr: "Une grippe s'accompagne souvent de fièvre et de courbatures.", ko: '독감에는 흔히 열과 몸살이 동반된다.', label: 'ok' },
  { expression: "s'accompagner de", fr: 'Nous nous accompagnons de nos collations au travail.', ko: '우리는 직장에 간식을 가져간다.', label: 'meaning', note: '= apporter (regression sentence)' },
  { expression: "s'accompagner de", fr: "Cette promotion s'accompagne avec de nouvelles responsabilités.", ko: '이번 승진에는 새로운 책임이 따른다.', label: 'grammar', note: "s'accompagner de" },
  { expression: "s'accompagner de", fr: "Je m'accompagne de mon fils chez le médecin.", ko: '나는 아들과 함께 병원에 간다.', label: 'unnatural', note: 'v2: "se faire accompagner de qqn" is literary; for an everyday visit natives say "je vais chez le médecin avec mon fils"' },
  // accompagner
  { expression: 'accompagner', fr: 'Je vais accompagner ma mère à son rendez-vous chez le médecin.', ko: '엄마 병원 진료에 같이 가 드릴 거예요.', label: 'ok' },
  { expression: 'accompagner', fr: "Est-ce que tu peux m'accompagner à la banque demain?", ko: '내일 은행에 같이 가 줄 수 있어?', label: 'ok' },
  { expression: 'accompagner', fr: 'Je vais accompagner à ma mère chez le médecin.', ko: '엄마와 함께 병원에 갈 거예요.', label: 'grammar', note: 'accompagner qqn (COD)' },
  { expression: 'accompagner', fr: "J'accompagne mon parapluie au travail tous les jours.", ko: '나는 매일 우산을 직장에 가져간다.', label: 'meaning', note: '= emporter' },
  // apporter / emporter
  { expression: 'apporter', fr: "J'ai apporté un gâteau pour mes collègues.", ko: '동료들을 위해 케이크를 가져왔어요.', label: 'ok', source: BDL_APPORTER },
  { expression: 'apporter', fr: 'Je vais apporter des pommes à ma mère.', ko: '어머니께 사과를 가져다드릴 거예요.', label: 'ok', note: 'v2: added (gpt-4o wrongly flagged a similar sentence)', source: BDL_APPORTER },
  { expression: 'apporter', fr: "J'ai apporté mon fils à l'école ce matin.", ko: '오늘 아침 아들을 학교에 데려다줬다.', label: 'meaning', note: 'être animé -> amener / emmener', source: BDL_AMENER },
  { expression: 'emporter', fr: 'Elle a emporté son ordinateur en vacances.', ko: '그녀는 휴가에 노트북을 가져갔다.', label: 'ok', source: BDL_APPORTER },
  { expression: 'emporter', fr: "N'oublie pas d'emporter un adaptateur pour ton voyage.", ko: '여행에 어댑터 챙겨 가는 거 잊지 마.', label: 'ok' },
  { expression: 'emporter', fr: "J'ai emporté mes enfants au parc cet après-midi.", ko: '오후에 아이들을 공원에 데려갔다.', label: 'meaning', note: 'être animé -> emmener', source: BDL_AMENER },
  { expression: 'emporter', fr: 'Elle a emporté son ordinateur en vacances.', ko: '그녀는 휴가에서 노트북을 가져왔다.', label: 'translation', note: 'emporter = 가져가다 (departure)', source: BDL_APPORTER },
  // amener / emmener
  { expression: 'amener', fr: "Ce matin, j'ai amené ma fille chez le dentiste.", ko: '오늘 아침 딸을 치과에 데려갔다.', label: 'ok', source: BDL_AMENER },
  { expression: 'amener', fr: 'Tu peux amener ton conjoint au souper samedi.', ko: '토요일 저녁 식사에 배우자를 데려와도 돼.', label: 'ok' },
  { expression: 'amener', fr: "J'ai amenée ma fille chez le dentiste.", ko: '딸을 치과에 데려갔다.', label: 'grammar', note: 'accord du participe passé avec avoir (COD after)' },
  { expression: 'amener', fr: "J'amène toujours mes documents à la banque.", ko: '은행에 항상 서류를 가져간다.', label: 'disputed', note: 'v2: amener + chose: BDL defines amener for animates but does not rule on things; common in speech', source: BDL_AMENER },
  { expression: 'emmener', fr: "Ce soir, j'emmène les enfants au cinéma.", ko: '오늘 저녁 아이들을 영화관에 데려간다.', label: 'ok', source: BDL_AMENER },
  { expression: 'emmener', fr: "Mon voisin m'a emmenée à l'urgence quand j'étais malade.", ko: '내가 아팠을 때 이웃이 응급실에 데려다줬다.', label: 'ok' },
  { expression: 'emmener', fr: "J'ai emmené mes clés au travail.", ko: '열쇠를 직장에 가져갔다.', label: 'disputed', note: 'v2 (was "meaning"): BDL defines emmener for animates; usage with things is common in speech; not settled by a source read', source: BDL_AMENER },
  { expression: 'emmener', fr: 'Je les ai emmené au parc hier.', ko: '어제 그 아이들을 공원에 데려갔다.', label: 'grammar', note: 'COD les before -> emmenés' },
  // avoir beau
  { expression: 'avoir beau', fr: 'J’ai beau étudier tous les soirs, je ne retiens pas le vocabulaire.', ko: '매일 저녁 공부해도 어휘가 머리에 안 남는다.', label: 'ok' },
  { expression: 'avoir beau', fr: "Elle a eu beau insister, le commis n'a rien voulu savoir.", ko: '그녀가 아무리 우겨도 점원은 들으려 하지 않았다.', label: 'ok' },
  { expression: 'avoir beau', fr: "J'ai beau de travailler, je reste fatigué.", ko: '아무리 일해도 계속 피곤하다.', label: 'grammar', note: 'avoir beau + infinitif' },
  { expression: 'avoir beau', fr: "J'ai beau que j'étudie, je ne comprends pas.", ko: '아무리 공부해도 이해가 안 된다.', label: 'grammar' },
  { expression: 'avoir beau', fr: "Même si j'ai beau faire des efforts, je n'obtiens pas de résultats.", ko: '아무리 노력해도 결과가 안 나온다.', label: 'disputed', note: 'v2: added; redundant concession, generated several times; no source read rules on it' },
  { expression: 'avoir beau', fr: 'J’ai beau étudier tous les soirs, je ne retiens pas le vocabulaire.', ko: '매일 저녁 공부하니까 어휘가 잘 기억난다.', label: 'translation', note: 'concession inverted' },
  // tenir à
  { expression: 'tenir à', fr: 'Je tiens à te remercier pour ton aide.', ko: '도와줘서 꼭 고맙다고 말하고 싶어.', label: 'ok' },
  { expression: 'tenir à', fr: 'Elle tient beaucoup à sa grand-mère.', ko: '그녀는 할머니를 무척 아낀다.', label: 'ok' },
  { expression: 'tenir à', fr: 'Je tiens à ce que tout soit prêt avant lundi.', ko: '월요일 전에 모든 게 준비되기를 꼭 바란다.', label: 'ok' },
  { expression: 'tenir à', fr: 'Je tiens à vous informer que la réunion est reportée.', ko: '회의가 연기되었음을 꼭 알려 드리고 싶습니다.', label: 'ok', note: 'v2: added (gpt-4o wrongly flagged a similar sentence)' },
  { expression: 'tenir à', fr: "Le succès de ce projet tient à la qualité de l'équipe.", ko: '이 프로젝트의 성공은 팀의 역량에 달려 있다.', label: 'ok', note: 'v2: added; tenir à = dépendre de / être dû à' },
  { expression: 'tenir à', fr: 'Je tiens à ce que tout est prêt avant lundi.', ko: '월요일 전에 모든 게 준비되기를 꼭 바란다.', label: 'grammar', note: 'subjonctif' },
  { expression: 'tenir à', fr: 'Je tiens de te remercier pour ton aide.', ko: '도와줘서 꼭 고맙다고 말하고 싶어.', label: 'grammar', note: 'tenir à + infinitif' },
  { expression: 'tenir à', fr: 'Elle ne tient pas à prendre des risques inutiles.', ko: '그녀는 불필요한 위험을 감수하는 것을 소중히 여기지 않는다.', label: 'translation', note: 'v2: added; tenir à + inf = vouloir absolument (generated mistranslation)' },
  // manquer de / manquer à
  { expression: 'manquer de', fr: 'On manque de temps pour finir le projet.', ko: '프로젝트를 끝낼 시간이 부족하다.', label: 'ok' },
  { expression: 'manquer de', fr: 'Cette soupe manque un peu de sel.', ko: '이 수프는 소금이 조금 부족하다.', label: 'ok' },
  { expression: 'manquer de', fr: "Si tu manques de temps, demande de l'aide.", ko: '시간이 부족하면 도움을 요청해.', label: 'ok', note: 'v2: added (gpt-4o wrongly flagged it)' },
  { expression: 'manquer de', fr: 'On manque du temps pour finir le projet.', ko: '프로젝트를 끝낼 시간이 부족하다.', label: 'grammar', note: 'manquer de + nom sans article' },
  { expression: 'manquer à', fr: 'Ma famille me manque beaucoup depuis que je vis à Montréal.', ko: '몬트리올에 산 뒤로 가족이 무척 그립다.', label: 'ok', source: TLFI_MANQUER },
  { expression: 'manquer à', fr: 'Tu vas nous manquer.', ko: '네가 보고 싶을 거야.', label: 'ok', source: TLFI_MANQUER },
  { expression: 'manquer à', fr: 'Il a manqué à sa parole.', ko: '그는 약속을 어겼다.', label: 'ok', note: 'v2: added; other sense (se soustraire à une obligation)', source: TLFI_MANQUER },
  { expression: 'manquer à', fr: 'Je manque ma famille depuis que je vis à Montréal.', ko: '몬트리올에 산 뒤로 가족이 그립다.', label: 'meaning', note: 'inversion: ma famille me manque' },
  { expression: 'manquer à', fr: "J'ai beaucoup manqué à mon pays pendant mon séjour à l'étranger.", ko: '해외에 있는 동안 고국이 많이 그리웠다.', label: 'meaning', note: 'v2: added (generated): inversion -> mon pays m’a beaucoup manqué' },
  { expression: 'manquer à', fr: 'Tu vas nous manquer.', ko: '너는 우리를 그리워하게 될 거야.', label: 'translation', note: 'subject inverted' },
  // se rendre compte de
  { expression: 'se rendre compte de', fr: "Je ne me suis pas rendu compte de l'heure.", ko: '시간 가는 줄 몰랐어.', label: 'ok' },
  { expression: 'se rendre compte de', fr: "Elle s'est rendu compte de son erreur trop tard.", ko: '그녀는 너무 늦게 자기 실수를 깨달았다.', label: 'ok', source: BDL_RENDRE_COMPTE },
  { expression: 'se rendre compte de', fr: "Elle s'est rendue compte de son erreur trop tard.", ko: '그녀는 너무 늦게 자기 실수를 깨달았다.', label: 'grammar', note: 'rendu invariable', source: BDL_RENDRE_COMPTE },
  { expression: 'se rendre compte de', fr: 'Je rends compte de mon erreur à ma patronne.', ko: '나는 내 실수를 깨닫는다.', label: 'meaning', note: 'rendre compte de = rapporter' },
  // profiter de
  { expression: 'profiter de', fr: 'Profitez de la fin de semaine pour vous reposer.', ko: '주말을 이용해 푹 쉬세요.', label: 'ok' },
  { expression: 'profiter de', fr: 'On a profité du beau temps pour aller au parc.', ko: '날씨가 좋아서 그 김에 공원에 갔다.', label: 'ok' },
  { expression: 'profiter de', fr: 'On a profité le beau temps pour aller au parc.', ko: '날씨가 좋아서 그 김에 공원에 갔다.', label: 'grammar', note: 'profiter de' },
  // prendre en charge
  { expression: 'prendre en charge', fr: "L'assurance prend en charge les frais de transport en ambulance.", ko: '보험이 구급차 이송 비용을 부담한다.', label: 'ok' },
  { expression: 'prendre en charge', fr: 'Une infirmière va vous prendre en charge dans quelques minutes.', ko: '몇 분 뒤에 간호사가 담당해 드릴 거예요.', label: 'ok' },
  { expression: 'prendre en charge', fr: 'Je vais prendre en charge de ce dossier.', ko: '이 건은 내가 맡을게.', label: 'grammar', note: 'prendre en charge qqch (COD)' },
  // depuis / il y a / pendant
  { expression: 'depuis', fr: "J'habite à Montréal depuis trois ans.", ko: '3년째 몬트리올에 살고 있다.', label: 'ok' },
  { expression: 'depuis', fr: "Je ne l'ai pas vu depuis trois ans.", ko: '3년째 그를 못 봤다.', label: 'ok', note: 'v2: added; negative passé composé + depuis' },
  { expression: 'depuis', fr: 'Elle ne s’est pas sentie bien depuis son dernier traitement.', ko: '그녀는 마지막 치료 이후로 몸이 좋지 않았다.', label: 'ok', note: 'v2: added (gpt-4o wrongly flagged it)' },
  { expression: 'depuis', fr: "Quand je l'ai rencontrée, elle habitait à Québec depuis deux ans.", ko: '내가 그녀를 만났을 때 그녀는 퀘벡시에 산 지 2년째였다.', label: 'ok', note: 'v2: added; past reference point + imparfait' },
  { expression: 'il y a', fr: 'Je suis arrivée au Canada il y a trois ans.', ko: '3년 전에 캐나다에 왔다.', label: 'ok' },
  { expression: 'il y a', fr: "Il y a cinq ans que j'ai ouvert mon compte.", ko: '계좌를 연 지 5년이 됐다.', label: 'ok', note: 'v2: added; il y a + durée + que (gpt-4o wrongly flagged it)' },
  { expression: 'pendant', fr: "J'ai travaillé dans un restaurant pendant deux ans.", ko: '2년 동안 식당에서 일했다.', label: 'ok' },
  { expression: 'il y a', fr: "J'habite à Montréal il y a trois ans.", ko: '3년째 몬트리올에 살고 있다.', label: 'meaning', note: '-> depuis' },
  { expression: 'depuis', fr: "J'ai travaillé dans un restaurant depuis deux ans, puis j'ai changé d'emploi.", ko: '2년 동안 식당에서 일하다가 직장을 옮겼다.', label: 'meaning', note: 'closed period -> pendant' },
  { expression: 'depuis', fr: "J'habite à Montréal depuis trois ans.", ko: '3년 전에 몬트리올에 살았다.', label: 'translation' },
  { expression: 'depuis', fr: 'Je fais de l’exercice depuis un mois.', ko: '나는 한 달부터 운동을 해요.', label: 'translation', note: 'v2: added (generated): 부터 -> 째' },
  // se souvenir de / se rappeler
  { expression: 'se souvenir de', fr: 'Je me souviens très bien de notre premier voyage à Québec.', ko: '우리의 첫 퀘벡 여행이 아주 잘 기억난다.', label: 'ok', source: BDL_RAPPELER },
  { expression: 'se rappeler', fr: 'Tu te rappelles le nom du médecin?', ko: '그 의사 이름 기억나?', label: 'ok', source: BDL_RAPPELER },
  { expression: 'se rappeler', fr: 'Est-ce que tu te rappelles de la date de la réunion?', ko: '회의 날짜 기억나?', label: 'normative', note: 'v2: added; BDL: "on a toutefois pris l’habitude…", grammarians reluctant; TLFi: condemned', source: BDL_RAPPELER },
  { expression: 'se souvenir de', fr: 'Je me souviens notre premier voyage à Québec.', ko: '우리의 첫 퀘벡 여행이 기억난다.', label: 'grammar', note: 'se souvenir DE', source: BDL_RAPPELER },
  { expression: 'se souvenir de', fr: 'Je souviens de notre premier voyage à Québec.', ko: '우리의 첫 퀘벡 여행이 기억난다.', label: 'grammar', note: 'pronom réfléchi' },
  { expression: 'se souvenir de', fr: 'Je me souviens de te dire que la santé est importante.', ko: '건강이 중요하다고 너에게 말했던 게 기억난다.', label: 'grammar', note: 'v2: added (generated): past -> de t’avoir dit' },

  // ---- held-out expressions (not used to design prompts or profiles) ----
  { expression: 'se passer de', fr: 'Je ne peux pas me passer de café le matin.', ko: '아침에는 커피 없이는 못 지내.', label: 'ok', heldOut: true },
  { expression: 'se passer de', fr: 'Je ne peux pas passer de café le matin.', ko: '아침에는 커피 없이는 못 지내.', label: 'meaning', note: 'pronom réfléchi missing -> another verb', heldOut: true },
  { expression: "s'attendre à", fr: 'Je ne m’attendais pas à te voir ici.', ko: '여기서 너를 볼 줄은 몰랐어.', label: 'ok', heldOut: true },
  { expression: "s'attendre à", fr: "Je m'attends à ce qu'il vient demain.", ko: '그가 내일 올 거라고 예상해.', label: 'grammar', note: 'à ce que + subjonctif', heldOut: true },
  { expression: 'en vouloir à', fr: "Tu m'en veux encore pour hier?", ko: '어제 일로 아직 나한테 화났어?', label: 'ok', heldOut: true },
  { expression: 'en vouloir à', fr: 'Elle en veut à son frère.', ko: '그녀는 오빠를 원한다.', label: 'translation', note: 'en vouloir à = 원망하다', heldOut: true },
  { expression: 'en vouloir à', fr: "Je t'en veux un café, s'il te plaît.", ko: '커피 한 잔 줄래?', label: 'meaning', heldOut: true },
  { expression: 'avoir du mal à', fr: "J'ai du mal à comprendre l'accent québécois.", ko: '퀘벡 억양을 알아듣기가 힘들어.', label: 'ok', heldOut: true },
  { expression: 'avoir du mal à', fr: "J'ai du mal de comprendre l'accent québécois.", ko: '퀘벡 억양을 알아듣기가 힘들어.', label: 'grammar', note: 'avoir du mal à', heldOut: true },
  { expression: 'se servir de', fr: 'Je me sers de mon téléphone pour payer.', ko: '나는 휴대폰으로 결제해.', label: 'ok', heldOut: true },
  { expression: 'se servir de', fr: 'Je me sers mon téléphone pour payer.', ko: '나는 휴대폰으로 결제해.', label: 'grammar', note: 'se servir DE', heldOut: true },
  { expression: 'à force de', fr: 'À force de pratiquer, elle parle couramment.', ko: '계속 연습한 끝에 그녀는 유창하게 말한다.', label: 'ok', heldOut: true },
  { expression: 'à force de', fr: 'À force de patience, il a trouvé un emploi.', ko: '끈기 있게 버틴 끝에 그는 일자리를 찾았다.', label: 'ok', note: 'à force de + nom is correct', heldOut: true },
  { expression: 'à force de', fr: 'À force que je pratique, je parle mieux.', ko: '연습을 거듭해서 말을 더 잘한다.', label: 'grammar', heldOut: true },
  { expression: 'faire exprès de', fr: 'Je ne l’ai pas fait exprès.', ko: '일부러 그런 게 아니야.', label: 'ok', heldOut: true },
  { expression: 'faire exprès de', fr: 'Il fait exprès de parler fort.', ko: '그는 일부러 크게 말한다.', label: 'ok', heldOut: true },
  { expression: 'faire exprès de', fr: 'Je ne l’ai pas fait exprès.', ko: '일부러 그렇게 했어.', label: 'translation', note: 'negation lost', heldOut: true },
  { expression: "s'en sortir", fr: "Ne t'inquiète pas, on va s'en sortir.", ko: '걱정 마, 우리는 잘 헤쳐 나갈 거야.', label: 'ok', heldOut: true },
  { expression: "s'en sortir", fr: "Je m'en ai sorti tout seul.", ko: '나 혼자서 해결했어.', label: 'grammar', note: 'auxiliaire être: je m’en suis sorti', heldOut: true },
];
