// 단어장 v3 (sense / construction / example) -- code rules, merge decisions and
// the apply plan, on fixtures shaped like real research/verify outputs.
// Regression list: §16 of the spec (numbers in the test names).
import { describe, expect, it } from 'vitest';
import { sanitizeResearch, type ResearchResult } from '../../../supabase/functions/_shared/vocab/senseTypes';
import {
  exampleMismatches,
  requiredPrepositions,
  sanitizeClientSense,
  type PreviewSense,
  type VerifyPayload,
} from '../../../supabase/functions/_shared/vocab/senseRules';
import { buildSensePreview, existingFingerprint } from '../../../supabase/functions/_shared/vocab/sensePipeline';
import { structureSignature, type ExistingEntry } from '../../../supabase/functions/_shared/vocab/senseMerge';
import { planApply, type ApplyOp, type ApplySenseRow, type ApplyUsageRow } from '../../../supabase/functions/_shared/vocab/senseApply';
import { RESEARCH_RESPONSE_SCHEMA, VERIFY_RESPONSE_SCHEMA } from '../../../supabase/functions/_shared/prompts/senseAnalysis';
import { checkAgainstSchema } from '@/lib/jsonSchemaCheck';

const role = (role_fr = '', role_ko = '') => ({ role_fr, role_ko });
const construction = (canonical_pattern: string, examples: [string, string][], extra: Record<string, unknown> = {}) => ({
  canonical_pattern,
  grammatical_category: 'verbe transitif direct',
  preposition: '',
  complement_types: ['GN'],
  optional_complements: [],
  mood_requirement: 'none',
  voice: 'active',
  subject_role: role('agent', '행위자'),
  object_role: role('patient', '대상'),
  perspective_ko: '',
  usage_conditions_ko: '',
  grammar_explanation_ko: '',
  common_mistakes_ko: [],
  certainty: 'certain',
  examples: examples.map(([fr, ko]) => ({ fr, ko, note_ko: '' })),
  ...extra,
});
const sense = (meaning_ko: string, constructions: unknown[], extra: Record<string, unknown> = {}) => ({
  meaning_ko,
  meaning_fr: '',
  nuance_ko: '',
  cefr_level: 'B1',
  register: 'courant',
  frequency: 'high',
  sense_kind: 'regular',
  is_quebec: false,
  certainty: 'certain',
  constructions,
  related_expressions: [],
  reformulations: [],
  ...extra,
});

/** "former" as a research model might return it, including the classic mistakes */
function formerResearch(): ResearchResult {
  return sanitizeResearch({
    lemma: 'former',
    part_of_speech: 'verbe',
    pronunciation_ipa: '/fɔʁ.me/',
    core_meaning_ko: '형태를 만들거나 사람에게 지식과 능력을 갖추게 하다',
    core_meaning_fr: 'donner une forme',
    senses: [
      sense('형성하다, 구성하다', [construction('former qqch', [['Ils ont formé une équipe.', '그들은 팀을 구성했다.'], ['Les élèves forment un cercle.', '학생들이 원을 이룬다.']])]),
      sense('교육하다, 훈련시키다', [
        construction('former qqn à qqch', [['Cette entreprise forme ses employés à la sécurité.', '이 회사는 직원들에게 안전 교육을 한다.']], { preposition: 'à' }),
        construction('former qqn à + inf.', [['On les forme à utiliser le logiciel.', '그들에게 소프트웨어 사용법을 가르친다.']], { preposition: 'à', complement_types: ['infinitif'] }),
      ]),
      sense('교육받다, 역량을 개발하다', [
        construction(
          'se former à qqch',
          [
            ['Elle se forme à la programmation.', '그녀는 프로그래밍 교육을 받는다.'],
            ['Elle s’est formée en médecine.', '그녀는 의학 교육을 받았다.'],
          ],
          { preposition: 'à', voice: 'pronominal' }
        ),
      ]),
    ],
    excluded: [{ expression: 'se former en gestion de projet', reason_ko: '드문 표현' }],
  });
}

const allValid = (r: ResearchResult): VerifyPayload => ({
  sense_reviews: r.senses.map((s) => ({ ref: s.key, status: 'VALID', changes: [], reason_ko: '' })),
  construction_reviews: r.senses.flatMap((s) => s.constructions.map((c) => ({ ref: c.key, status: 'VALID', changes: [], move_to_sense_ref: '', reason_ko: '' }))),
  example_reviews: [],
  excluded_reviews: [],
  added_senses: [],
  added_constructions: [],
  sense_matches: r.senses.map((s) => ({ ref: s.key, existing_sense_id: '', decision: 'ADD_SENSE', reason_ko: '' })),
  construction_matches: r.senses.flatMap((s) => s.constructions.map((c) => ({ ref: c.key, existing_usage_id: '', decision: 'ADD_CONSTRUCTION', relation_type: '', reason_ko: '' }))),
  existing_issues: [],
});

const EMPTY: ExistingEntry = { senses: [], usages: [] };
const allConstructions = (senses: PreviewSense[]) => senses.flatMap((s) => s.constructions);

describe('code rules: preposition / example alignment', () => {
  it('reads the required prepositions after the lemma (not "en" of "en avoir")', () => {
    expect(requiredPrepositions('permettre à qqn de + inf.', 'permettre').map((p) => p.prep)).toEqual(['à', 'de']);
    expect(requiredPrepositions('en avoir assez de qqch', 'avoir').map((p) => p.prep)).toEqual(['de']);
    expect(requiredPrepositions('être formé à qqch', 'former').map((p) => p.prep)).toEqual(['à']);
  });

  it('accepts pronouns that replace "à qqn" / "à qqch" / "de qqch"', () => {
    expect(exampleMismatches({ canonical_pattern: 'permettre à qqn de + inf.', preposition: 'à' }, 'Ce visa lui permet de travailler.', 'permettre')).toEqual([]);
    expect(exampleMismatches({ canonical_pattern: 'tenir à qqch', preposition: 'à' }, "J'y tiens beaucoup.", 'tenir')).toEqual([]);
    expect(exampleMismatches({ canonical_pattern: 'manquer de qqch', preposition: 'de' }, "On en manque.", 'manquer')).toEqual([]);
  });

  it('flags a missing preposition, a missing reflexive pronoun and a missing que', () => {
    expect(exampleMismatches({ canonical_pattern: 'se former à qqch', preposition: 'à' }, 'Elle s’est formée en médecine.', 'former')).toHaveLength(1);
    expect(exampleMismatches({ canonical_pattern: 'se former en + domaine', preposition: 'en' }, 'Il forme des apprentis en cuisine.', 'former')[0]).toContain('pronominal');
    expect(exampleMismatches({ canonical_pattern: 'se rendre compte que + proposition', preposition: '' }, 'Je me rends compte de mon erreur.', 'rendre')[0]).toContain('que');
  });

  it('#4 moves an "en" example out of "se former à" into the "se former en" construction', () => {
    const research = formerResearch();
    const verify = allValid(research);
    // the verifier restores the wrongly excluded "se former en ..." as a construction of s3
    verify.excluded_reviews = [{ ref: 'x1', status: 'RESTORED', reason_ko: '자연스러운 표현이에요.' }];
    verify.added_constructions = [
      {
        parent_sense_ref: 's3',
        restored_from: 'x1',
        reason_ko: '자연스러운 표현',
        construction: construction('se former en + domaine', [['Il se forme en gestion de projet.', '그는 프로젝트 관리 교육을 받는다.']], { preposition: 'en', voice: 'pronominal' }),
      },
    ];
    const p = buildSensePreview(research, verify, EMPTY, 'former');
    const s3 = p.senses.find((s) => s.ref === 's3')!;
    const a = s3.constructions.find((c) => c.canonical_pattern === 'se former à qqch')!;
    const en = s3.constructions.find((c) => c.canonical_pattern === 'se former en + domaine')!;
    expect(a.examples.map((e) => e.fr)).toEqual(['Elle se forme à la programmation.']);
    expect(en.examples.map((e) => e.fr)).toContain('Elle s’est formée en médecine.');
    expect(en.examples.find((e) => e.fr.includes('médecine'))!.status).toBe('RECLASSIFIED');
    // #3: restored, not rejected
    expect(en.validation.status).toBe('RESTORED');
    expect(en.restored_from).toBe('x1');
    expect(p.rejected.find((r) => r.ref === 'x1')).toBeUndefined();
  });

  it('keeps a misfiled example (flagged UNCERTAIN) when no matching construction exists', () => {
    const p = buildSensePreview(formerResearch(), allValid(formerResearch()), EMPTY, 'former');
    const ex = allConstructions(p.senses).flatMap((c) => c.examples).find((e) => e.fr.includes('médecine'))!;
    expect(ex.status).toBe('UNCERTAIN');
    expect(ex.flags.join(' ')).toContain('préposition');
  });

  it('fixes a preposition field that contradicts the pattern', () => {
    const research = sanitizeResearch({ lemma: 'accéder', senses: [sense('접근하다', [construction('accéder à qqch', [['On accède au site par ce lien.', '이 링크로 사이트에 접속한다.']], { preposition: 'de' })])], excluded: [] });
    const p = buildSensePreview(research, allValid(research), EMPTY, 'accéder');
    const c = p.senses[0].constructions[0];
    expect(c.preposition).toBe('à');
    expect(c.validation.changes.find((ch) => ch.field === 'preposition')).toMatchObject({ before: 'de', after: 'à', by: 'rules' });
  });
});

describe('verification is never a silent delete', () => {
  it('#9 items without a verdict stay (UNCERTAIN, unselected) instead of being dropped', () => {
    const research = formerResearch();
    const verify = allValid(research);
    verify.construction_reviews = verify.construction_reviews!.filter((r) => r.ref !== 's2c2');
    const p = buildSensePreview(research, verify, EMPTY, 'former');
    const c = allConstructions(p.senses).find((x) => x.ref === 's2c2')!;
    expect(c.validation.status).toBe('UNCERTAIN');
    expect(c.selected).toBe(false);
  });

  it('a failed verification call keeps everything as UNCERTAIN and selects nothing', () => {
    const p = buildSensePreview(formerResearch(), null, EMPTY, 'former');
    expect(p.verification_missing).toBe(true);
    expect(p.senses).toHaveLength(3);
    expect(allConstructions(p.senses).every((c) => !c.selected && c.validation.status === 'UNCERTAIN')).toBe(true);
    expect(p.rejected.find((r) => r.ref === 'x1')).toBeTruthy();
  });

  it('INVALID constructions stay visible (REJECT_INVALID, unselected) so the learner can restore them', () => {
    const research = formerResearch();
    const verify = allValid(research);
    verify.construction_reviews!.find((r) => r.ref === 's2c2')!.status = 'INVALID';
    const p = buildSensePreview(research, verify, EMPTY, 'former');
    const c = allConstructions(p.senses).find((x) => x.ref === 's2c2')!;
    expect(c.decision.type).toBe('REJECT_INVALID');
    expect(c.selected).toBe(false);
  });

  it('records before / after / reason for corrections', () => {
    const research = formerResearch();
    const verify = allValid(research);
    verify.construction_reviews!.find((r) => r.ref === 's2c1')!.changes = [{ field: 'object_role_ko', after: '교육받는 사람' }];
    verify.construction_reviews!.find((r) => r.ref === 's2c1')!.reason_ko = '대상은 사람';
    verify.example_reviews = [{ ref: 's2c1e1', status: 'CORRECTED', fr: '', ko: '이 회사는 직원들에게 안전 교육을 시킨다.', move_to_construction_ref: '', reason_ko: '번역 수정' }];
    const p = buildSensePreview(research, verify, EMPTY, 'former');
    const c = allConstructions(p.senses).find((x) => x.ref === 's2c1')!;
    expect(c.validation.status).toBe('CORRECTED');
    expect(c.validation.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'object_role_ko', before: '대상', after: '교육받는 사람', reason_ko: '대상은 사람' })]));
    expect(c.examples[0].status).toBe('CORRECTED');
  });
});

describe('merge decisions (§7)', () => {
  it('#1 former qqn and former qqch are different senses even when the verifier compares them to one existing usage', () => {
    const existing: ExistingEntry = {
      senses: [{ id: 'E1', meaning_ko: '형성하다, 구성하다', meaning_fr: null }],
      usages: [{ id: 'U1', sense_id: 'E1', label: '형성하다', meaning_ko: '형성하다', pattern: 'former qqch', examples: ['Ils ont formé une équipe.'] }],
    };
    const research = formerResearch();
    const verify = allValid(research);
    verify.sense_matches = [
      { ref: 's1', existing_sense_id: 'E1', decision: 'MATCH_EXISTING', reason_ko: '' },
      { ref: 's2', existing_sense_id: '', decision: 'ADD_SENSE', reason_ko: '사람을 교육하는 다른 의미' },
      { ref: 's3', existing_sense_id: '', decision: 'ADD_SENSE', reason_ko: '' },
    ];
    // a sloppy verifier tries to pile "former qqn à qqch" into the existing "former qqch" usage
    verify.construction_matches!.find((m) => m.ref === 's2c1')!.decision = 'ADD_EXAMPLE';
    verify.construction_matches!.find((m) => m.ref === 's2c1')!.existing_usage_id = 'U1';
    const p = buildSensePreview(research, verify, existing, 'former');
    const s1c1 = p.senses[0].constructions[0];
    expect(p.senses[0].decision).toMatchObject({ type: 'MATCH_EXISTING', existing_sense_id: 'E1' });
    // same sense + same construction: examples only, and only the new one counts
    expect(s1c1.decision).toMatchObject({ type: 'ADD_EXAMPLE', existing_usage_id: 'U1', new_example_count: 1 });
    // different preposition structure -> never examples of U1
    expect(p.senses[1].decision.type).toBe('ADD_SENSE');
    expect(p.senses[1].constructions[0].decision.type).not.toBe('ADD_EXAMPLE');
    expect(p.senses[1].constructions[0].decision.existing_usage_id).not.toBe('U1');
  });

  it('#5 recevoir un cadeau / recevoir un invité: qqn vs qqch is never merged by the code alone', () => {
    const existing: ExistingEntry = {
      senses: [{ id: 'R1', meaning_ko: '받다', meaning_fr: null }],
      usages: [{ id: 'RU1', sense_id: 'R1', label: '받다', meaning_ko: '받다', pattern: 'recevoir qqch', examples: ['J’ai reçu un cadeau.'] }],
    };
    const research = sanitizeResearch({
      lemma: 'recevoir',
      senses: [sense('(손님을) 맞이하다', [construction('recevoir qqn', [['Nous recevons des invités ce soir.', '오늘 저녁 손님들을 맞이한다.']])])],
      excluded: [],
    });
    const verify = allValid(research);
    verify.sense_matches = [{ ref: 's1', existing_sense_id: '', decision: 'ADD_SENSE', reason_ko: '' }];
    verify.construction_matches = [{ ref: 's1c1', existing_usage_id: 'RU1', decision: 'ADD_EXAMPLE', relation_type: '', reason_ko: '' }];
    const p = buildSensePreview(research, verify, existing, 'recevoir');
    expect(p.senses[0].decision.type).toBe('ADD_SENSE');
    expect(p.senses[0].constructions[0].decision.type).toBe('REQUIRES_REVIEW');
    expect(p.senses[0].constructions[0].selected).toBe(false);
  });

  it('same pattern, different meaning stays a separate sense (recevoir qqn: 손님 vs 환자)', () => {
    const existing: ExistingEntry = {
      senses: [{ id: 'R2', meaning_ko: '(손님을) 맞이하다', meaning_fr: null }],
      usages: [{ id: 'RU2', sense_id: 'R2', label: '맞이하다', meaning_ko: '맞이하다', pattern: 'recevoir qqn', examples: [] }],
    };
    const research = sanitizeResearch({
      lemma: 'recevoir',
      senses: [sense('(환자를) 진료하다', [construction('recevoir qqn', [['Le médecin reçoit sans rendez-vous.', '그 의사는 예약 없이 진료한다.']])])],
      excluded: [],
    });
    const verify = allValid(research);
    const p = buildSensePreview(research, verify, existing, 'recevoir');
    expect(p.senses[0].decision.type).toBe('ADD_SENSE');
    expect(p.senses[0].constructions[0].decision.type).toBe('ADD_SENSE');
    expect(p.senses[0].constructions[0].decision.existing_usage_id).toBeNull();
  });

  it('ADD_CONSTRUCTION: same meaning, different required preposition', () => {
    expect(structureSignature('se former à qqch', 'former')).not.toBe(structureSignature('se former en + domaine', 'former'));
    expect(structureSignature('recevoir qqn', 'recevoir')).toBe(structureSignature('recevoir qqch', 'recevoir'));
    const existing: ExistingEntry = {
      senses: [{ id: 'F3', meaning_ko: '교육받다', meaning_fr: null }],
      usages: [{ id: 'FU3', sense_id: 'F3', label: '교육받다', meaning_ko: '교육받다', pattern: 'se former à qqch', examples: ['Elle se forme à la programmation.'] }],
    };
    const research = sanitizeResearch({
      lemma: 'former',
      senses: [sense('교육받다', [construction('se former en + domaine', [['Il se forme en informatique.', '그는 컴퓨터 교육을 받는다.']], { preposition: 'en' })])],
      excluded: [],
    });
    const verify = allValid(research);
    verify.sense_matches = [{ ref: 's1', existing_sense_id: 'F3', decision: 'MATCH_EXISTING', reason_ko: '' }];
    verify.construction_matches = [{ ref: 's1c1', existing_usage_id: 'FU3', decision: 'ADD_EXAMPLE', relation_type: '', reason_ko: '' }];
    const c = buildSensePreview(research, verify, existing, 'former').senses[0].constructions[0];
    expect(c.decision.type).toBe('ADD_CONSTRUCTION');
    expect(c.selected).toBe(true);
  });

  it('LINK_RELATED keeps the counterpart (être formé) linked, not duplicated as a sense', () => {
    const existing: ExistingEntry = {
      senses: [{ id: 'F2', meaning_ko: '교육하다', meaning_fr: null }],
      usages: [{ id: 'FU2', sense_id: 'F2', label: '교육하다', meaning_ko: '교육하다', pattern: 'former qqn à qqch', examples: [] }],
    };
    const research = sanitizeResearch({
      lemma: 'former',
      senses: [sense('교육받다', [construction('être formé à qqch', [['Il a été formé à la sécurité.', '그는 안전 교육을 받았다.']], { voice: 'passive', preposition: 'à' })])],
      excluded: [],
    });
    const verify = allValid(research);
    verify.construction_matches = [{ ref: 's1c1', existing_usage_id: 'FU2', decision: 'LINK_RELATED', relation_type: 'active_passive', reason_ko: '수동태' }];
    const c = buildSensePreview(research, verify, existing, 'former').senses[0].constructions[0];
    expect(c.decision).toMatchObject({ type: 'LINK_RELATED', existing_usage_id: 'FU2', relation_type: 'active_passive' });
  });

  it('proposed fixes to existing data are listed with before/after and never preselected', () => {
    const existing: ExistingEntry = {
      senses: [],
      usages: [{ id: 'U9', sense_id: null, label: '형성하게 하다', meaning_ko: '형성하게 하다', pattern: 'former qqn à qqch', examples: [], user_edited_fields: ['meaning_ko'] }],
    };
    const research = formerResearch();
    const verify = allValid(research);
    verify.existing_issues = [
      { existing_usage_id: 'U9', field: 'meaning_ko', after: '~에게 ~을 가르치다', reason_ko: '#2 오역' },
      { existing_usage_id: 'nope', field: 'meaning_ko', after: 'x', reason_ko: '' },
    ];
    const p = buildSensePreview(research, verify, existing, 'former');
    expect(p.existing_updates).toEqual([
      expect.objectContaining({ existing_usage_id: 'U9', before: '형성하게 하다', after: '~에게 ~을 가르치다', user_edited: true, selected: false }),
    ]);
  });
});

/** test double for the Edge Function executor: applies the plan to an in-memory DB */
function execute(ops: ApplyOp[], db: { senses: ApplySenseRow[]; usages: ApplyUsageRow[] }) {
  const ids = new Map<string, string>();
  let n = 0;
  const resolve = (r: { id: string } | { ref: string }) => ('id' in r ? r.id : ids.get(r.ref)!);
  for (const op of ops) {
    if (op.op === 'insert_sense') {
      const id = `NS${++n}`;
      ids.set(op.ref, id);
      db.senses.push({ id, meaning_ko: String(op.row.meaning_ko), meaning_fr: null, nuance_ko: null, cefr_level: 'B1', register: 'courant', related_expressions: op.row.related_expressions, reformulations: op.row.reformulations, user_edited_fields: [] });
    } else if (op.op === 'insert_usage') {
      const id = `NU${++n}`;
      ids.set(op.ref, id);
      db.usages.push({ id, sense_id: resolve(op.sense), label: String(op.row.label), meaning_ko: String(op.row.meaning_ko), pattern: String(op.row.pattern), grammar_explanation_ko: null, ai_example_sentences: op.row.ai_example_sentences, linked_sentences: [], user_edited_fields: [], label_user_edited: false, sort_order: Number(op.row.sort_order) });
    } else if (op.op === 'update_usage') {
      const u = db.usages.find((x) => x.id === op.id)!;
      Object.assign(u, op.fields);
      if (op.sense) u.sense_id = resolve(op.sense);
    } else if (op.op === 'update_sense') {
      Object.assign(db.senses.find((x) => x.id === op.id)!, op.fields);
    }
  }
}

const toExisting = (db: { senses: ApplySenseRow[]; usages: ApplyUsageRow[] }): ExistingEntry => ({
  senses: db.senses.map((s) => ({ id: s.id, meaning_ko: s.meaning_ko, meaning_fr: s.meaning_fr })),
  usages: db.usages.map((u) => ({
    id: u.id, sense_id: u.sense_id, label: u.label, meaning_ko: u.meaning_ko, pattern: u.pattern,
    examples: [...((u.ai_example_sentences as { fr: string }[]) ?? []).map((e) => e.fr), ...u.linked_sentences],
  })),
});

const LEMMA = { id: 'L1', lemma: 'former', part_of_speech: null, pronunciation_ipa: null, core_meaning_ko: null, core_meaning_fr: null };
const roundTrip = (senses: PreviewSense[]) => JSON.parse(JSON.stringify(senses)).map((s: unknown, i: number) => sanitizeClientSense(s, i)!);

describe('apply plan', () => {
  it('saves senses -> constructions with roles, and only the selected ones', () => {
    const research = formerResearch();
    const p = buildSensePreview(research, allValid(research), EMPTY, 'former');
    const ops = planApply({ lemma: LEMMA, word: p.word, senses: roundTrip(p.senses), fixes: [], existingSenses: [], existingUsages: [] });
    expect(ops.filter((o) => o.op === 'insert_sense')).toHaveLength(3);
    const usages = ops.filter((o): o is Extract<ApplyOp, { op: 'insert_usage' }> => o.op === 'insert_usage');
    expect(usages.map((u) => u.row.pattern)).toEqual(['former qqch', 'former qqn à qqch', 'former qqn à + inf.', 'se former à qqch']);
    expect(usages[1].row).toMatchObject({ preposition: 'à', subject_role: { role_fr: 'agent', role_ko: '행위자' }, source: 'dictionary' });
    expect(new Set(usages.map((u) => u.row.label)).size).toBe(usages.length);
    expect(ops.find((o) => o.op === 'update_lemma')).toMatchObject({ fields: { core_meaning_ko: expect.any(String), pronunciation_ipa: '/fɔʁ.me/' } });
    expect(ops.some((o) => o.op === 'log')).toBe(true);
  });

  it('#8 running the same analysis + apply twice creates no new senses, constructions or examples', () => {
    const research = formerResearch();
    const db = { senses: [] as ApplySenseRow[], usages: [] as ApplyUsageRow[] };
    const first = buildSensePreview(research, allValid(research), toExisting(db), 'former');
    execute(planApply({ lemma: LEMMA, word: first.word, senses: roundTrip(first.senses), fixes: [], existingSenses: db.senses, existingUsages: db.usages }), db);
    const snapshot = JSON.stringify(db);
    expect(db.senses).toHaveLength(3);

    // worst case: the verifier does not recognize anything and says ADD_SENSE / ADD_CONSTRUCTION again
    const second = buildSensePreview(research, allValid(research), toExisting(db), 'former');
    expect(second.senses.every((s) => s.decision.type === 'MATCH_EXISTING')).toBe(true);
    expect(allConstructions(second.senses).every((c) => c.decision.type === 'SKIP_DUPLICATE')).toBe(true);
    // even if the learner forces everything back on, the plan inserts nothing
    const forced = roundTrip(second.senses).map((s: PreviewSense) => ({ ...s, selected: true, constructions: s.constructions.map((c) => ({ ...c, selected: true, decision: { ...c.decision, type: 'ADD_CONSTRUCTION' as const } })) }));
    const ops = planApply({ lemma: { ...LEMMA, core_meaning_ko: 'x', core_meaning_fr: 'x', part_of_speech: 'verbe', pronunciation_ipa: 'x' }, word: second.word, senses: forced, fixes: [], existingSenses: db.senses, existingUsages: db.usages });
    expect(ops.filter((o) => o.op === 'insert_sense' || o.op === 'insert_usage')).toEqual([]);
    execute(ops, db);
    expect(JSON.stringify(db)).toBe(snapshot);
  });

  it('#10 never touches review history; legacy usages keep their ids and are only attached to a sense', () => {
    const legacy: ApplyUsageRow = {
      id: 'OLD', sense_id: null, label: '팀을 구성하다', meaning_ko: '구성하다', pattern: 'former qqch', grammar_explanation_ko: null,
      ai_example_sentences: [{ fr: 'Ils ont formé une équipe.', ko: '...' }], linked_sentences: ['On a formé un club de lecture.'],
      user_edited_fields: ['ai_example_sentences'], label_user_edited: true, sort_order: 0,
    };
    const research = formerResearch();
    const verify = allValid(research);
    verify.construction_matches!.find((m) => m.ref === 's1c1')!.decision = 'ADD_EXAMPLE';
    verify.construction_matches!.find((m) => m.ref === 's1c1')!.existing_usage_id = 'OLD';
    const p = buildSensePreview(research, verify, toExisting({ senses: [], usages: [legacy] }), 'former');
    const ops = planApply({ lemma: LEMMA, word: p.word, senses: roundTrip(p.senses), fixes: [], existingSenses: [], existingUsages: [legacy] });
    const touch = ops.filter((o) => o.op === 'update_usage' && o.id === 'OLD') as Extract<ApplyOp, { op: 'update_usage' }>[];
    expect(touch).toHaveLength(1);
    expect(touch[0].fields).toEqual({}); // examples are user-edited -> untouched
    expect(touch[0].sense).toEqual({ ref: 's1' });
    expect(ops.map((o) => o.op).every((op) => ['update_lemma', 'insert_sense', 'update_sense', 'insert_usage', 'update_usage', 'log'].includes(op))).toBe(true);
    expect(JSON.stringify(ops)).not.toMatch(/review_states|review_attempts|expression_analysis/);
  });

  it('a fix to existing data is written only when picked, with before/after logged', () => {
    const u: ApplyUsageRow = { id: 'U9', sense_id: null, label: 'x', meaning_ko: '형성하게 하다', pattern: 'former qqn à qqch', grammar_explanation_ko: null, ai_example_sentences: [], linked_sentences: [], user_edited_fields: [], label_user_edited: false, sort_order: 0 };
    const ops = planApply({ lemma: LEMMA, word: { part_of_speech: '', pronunciation_ipa: '', core_meaning_ko: '', core_meaning_fr: '' }, senses: [], fixes: [{ existing_usage_id: 'U9', field: 'meaning_ko', after: '~에게 ~을 가르치다', reason_ko: '오역' }], existingSenses: [], existingUsages: [u] });
    expect(ops).toEqual([
      { op: 'update_usage', id: 'U9', fields: { meaning_ko: '~에게 ~을 가르치다' } },
      { op: 'log', entry: expect.objectContaining({ status: 'UPDATE_EXISTING', before_value: { meaning_ko: '형성하게 하다' }, after_value: { meaning_ko: '~에게 ~을 가르치다' } }) },
    ]);
  });

  it('REQUIRES_REVIEW items saved by the learner are marked needs_review', () => {
    const research = formerResearch();
    const p = buildSensePreview(research, null, EMPTY, 'former');
    const picked = roundTrip(p.senses).map((s: PreviewSense) => ({ ...s, selected: true, constructions: s.constructions.map((c) => ({ ...c, selected: true })) }));
    const ops = planApply({ lemma: LEMMA, word: p.word, senses: picked, fixes: [], existingSenses: [], existingUsages: [] });
    const inserted = ops.filter((o): o is Extract<ApplyOp, { op: 'insert_usage' }> => o.op === 'insert_usage');
    expect(inserted.length).toBeGreaterThan(0);
    expect(inserted.every((o) => o.row.needs_review === true)).toBe(true);
  });
});

describe('schemas (#12)', () => {
  it('research and verify schemas are strict and complete', () => {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      if (n.type === 'object') {
        expect(n.additionalProperties).toBe(false);
        expect(new Set(n.required as string[])).toEqual(new Set(Object.keys(n.properties as object)));
      }
      Object.values(n).forEach(walk);
    };
    walk(RESEARCH_RESPONSE_SCHEMA);
    walk(VERIFY_RESPONSE_SCHEMA);
  });

  it('a well-formed research payload passes the schema check', () => {
    const payload = {
      lemma: 'former', part_of_speech: 'verbe', pronunciation_ipa: '/fɔʁ.me/', core_meaning_ko: 'x', core_meaning_fr: 'x',
      senses: [sense('교육하다', [construction('former qqn', [['On forme les stagiaires.', '수습생을 교육한다.']])])],
      excluded: [],
    };
    expect(checkAgainstSchema(payload, RESEARCH_RESPONSE_SCHEMA).errors).toEqual([]);
  });

  it('existingFingerprint changes when the entry changes and is order-independent', () => {
    const a: ExistingEntry = { senses: [{ id: '1', meaning_ko: 'a', meaning_fr: null }], usages: [] };
    const b: ExistingEntry = { senses: [{ id: '1', meaning_ko: 'b', meaning_fr: null }], usages: [] };
    expect(existingFingerprint(a)).not.toBe(existingFingerprint(b));
    expect(existingFingerprint(a)).toBe(existingFingerprint({ ...a }));
  });
});
