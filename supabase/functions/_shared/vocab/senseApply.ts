// 단어장 v3: turns the learner's choices into DB operations -- a PURE plan
// (no I/O) so idempotency and data preservation are unit-tested
// (src/features/vocabulary/senseApply.test.ts). analyze-lemma executes it.
//
// Guarantees:
//  - existing rows are only UPDATED, never deleted; fields the learner edited
//    by hand (user_edited_fields / label_user_edited) are skipped unless the
//    learner explicitly picked that exact fix
//  - review_states / expression_analysis are never touched, so review history
//    and source-sentence links survive any apply
//  - re-applying the same preview creates nothing new (same Korean meaning
//    -> same sense; same construction in the same sense -> examples only;
//    examples de-duplicated)
//  - every write has a log entry with before / after / reason
import { patternKey } from '../lemmaMatching.ts';
import { exampleKey, fold, str, type Construction, type RelatedExpression, type Reformulation } from './senseTypes.ts';
import type { PreviewConstruction, PreviewSense } from './senseRules.ts';

export type SenseRef = { id: string } | { ref: string };
export type UsageRef = { id: string } | { ref: string };

export interface LogEntry {
  status: string;
  item_ref: string | null;
  sense?: SenseRef;
  usage?: UsageRef;
  before_value: unknown;
  after_value: unknown;
  reason_ko: string;
}

export type ApplyOp =
  | { op: 'update_lemma'; fields: Record<string, unknown> }
  | { op: 'insert_sense'; ref: string; row: Record<string, unknown> }
  | { op: 'update_sense'; id: string; fields: Record<string, unknown> }
  | { op: 'insert_usage'; ref: string; sense: SenseRef; row: Record<string, unknown> }
  | { op: 'update_usage'; id: string; sense?: SenseRef; fields: Record<string, unknown> }
  | { op: 'log'; entry: LogEntry };

export interface ApplyLemma {
  id: string;
  lemma: string;
  part_of_speech: string | null;
  pronunciation_ipa: string | null;
  core_meaning_ko: string | null;
  core_meaning_fr: string | null;
}

export interface ApplySenseRow {
  id: string;
  meaning_ko: string;
  meaning_fr: string | null;
  nuance_ko: string | null;
  cefr_level: string | null;
  register: string | null;
  related_expressions: unknown;
  reformulations: unknown;
  user_edited_fields: string[] | null;
}

export interface ApplyUsageRow {
  id: string;
  sense_id: string | null;
  label: string;
  meaning_ko: string | null;
  pattern: string | null;
  grammar_explanation_ko: string | null;
  ai_example_sentences: unknown;
  /** real saved sentences linked to the usage (dedupe only, never written) */
  linked_sentences: string[];
  user_edited_fields: string[] | null;
  label_user_edited: boolean | null;
  sort_order: number;
}

export interface ApplyExistingFix {
  existing_usage_id: string;
  field: 'label' | 'meaning_ko' | 'pattern' | 'grammar_explanation_ko';
  after: string;
  reason_ko: string;
}

export interface ApplyInput {
  lemma: ApplyLemma;
  word: { part_of_speech: string; pronunciation_ipa: string; core_meaning_ko: string; core_meaning_fr: string };
  senses: PreviewSense[];
  fixes: ApplyExistingFix[];
  existingSenses: ApplySenseRow[];
  existingUsages: ApplyUsageRow[];
}

const normKo = (s: string | null | undefined) => fold(s ?? '').replace(/[\s.,·/()~\-]+/g, '');
const editedField = (u: { user_edited_fields: string[] | null }, f: string) => (u.user_edited_fields ?? []).includes(f);

function legacyComplement(c: Construction): string | null {
  const t = c.complement_types;
  if (t.includes('infinitif')) return 'infinitif';
  if (t.includes('proposition')) return 'clause';
  if (t.includes('GN')) return 'nom';
  if (t.includes('none')) return 'independent';
  return null;
}

function examplesJson(list: { fr: string; ko: string; note_ko?: string }[]) {
  return list.map((e) => (e.note_ko ? { fr: e.fr, ko: e.ko, note_ko: e.note_ko } : { fr: e.fr, ko: e.ko }));
}

function mergeExampleList(existing: unknown, linked: string[], added: { fr: string; ko: string; note_ko?: string }[]) {
  const base = Array.isArray(existing) ? (existing as { fr?: unknown; ko?: unknown }[]).filter((e) => typeof e?.fr === 'string') : [];
  const seen = new Set([...base.map((e) => exampleKey(String(e.fr))), ...linked.map(exampleKey)]);
  const fresh = added.filter((e) => {
    const k = exampleKey(e.fr);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { merged: [...base, ...examplesJson(fresh)], added: fresh.length };
}

function mergeByKey<T>(existing: unknown, added: T[], key: (x: T) => string): { merged: T[]; added: number } {
  const base = (Array.isArray(existing) ? existing : []) as T[];
  const seen = new Set(base.map(key));
  const fresh = added.filter((x) => {
    const k = key(x);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { merged: [...base, ...fresh], added: fresh.length };
}

const relKey = (r: RelatedExpression) => `${fold(r.expression)}|${r.relation_type}`;
const refoKey = (r: Reformulation) => `${fold(r.original_expression)}=>${fold(r.reformulated_expression)}`;

export function planApply(input: ApplyInput): ApplyOp[] {
  const ops: ApplyOp[] = [];
  const log = (entry: LogEntry) => ops.push({ op: 'log', entry });
  const { lemma } = input;

  // ---- word level: only fill what is empty
  const lemmaFields: Record<string, unknown> = {};
  if (!lemma.core_meaning_ko && input.word.core_meaning_ko) lemmaFields.core_meaning_ko = input.word.core_meaning_ko;
  if (!lemma.core_meaning_fr && input.word.core_meaning_fr) lemmaFields.core_meaning_fr = input.word.core_meaning_fr;
  if (!lemma.part_of_speech && input.word.part_of_speech) lemmaFields.part_of_speech = input.word.part_of_speech;
  if (!lemma.pronunciation_ipa && input.word.pronunciation_ipa) lemmaFields.pronunciation_ipa = input.word.pronunciation_ipa;
  if (Object.keys(lemmaFields).length) ops.push({ op: 'update_lemma', fields: lemmaFields });

  const sensesById = new Map(input.existingSenses.map((s) => [s.id, s]));
  const usagesById = new Map(input.existingUsages.map((u) => [u.id, u]));
  const takenLabels = new Set(input.existingUsages.map((u) => fold(u.label)));
  /** pending sense-level json merges, applied once per existing sense */
  const senseJson = new Map<string, { related: RelatedExpression[]; reform: Reformulation[] }>();
  /** constructions planned in this apply, per sense: key -> usage ref (dedupe inside one apply) */
  const planned = new Map<string, Map<string, UsageRef>>();
  const sensePlanKey = (s: SenseRef) => ('id' in s ? `id:${s.id}` : `ref:${s.ref}`);
  let sortOrder = input.existingUsages.reduce((m, u) => Math.max(m, u.sort_order), -1) + 1;
  let senseOrder = input.existingSenses.length;
  const newSenseByKo = new Map<string, SenseRef>();

  const queueSenseJson = (target: SenseRef, related: RelatedExpression[], reform: Reformulation[]) => {
    if (!('id' in target)) return; // new senses get them in the insert row
    const cur = senseJson.get(target.id) ?? { related: [], reform: [] };
    cur.related.push(...related);
    cur.reform.push(...reform);
    senseJson.set(target.id, cur);
  };

  const makeLabel = (base: string, pattern: string) => {
    const candidates = [base.slice(0, 60), `${base} · ${pattern}`.slice(0, 80)];
    for (let i = 2; i < 50; i++) candidates.push(`${base.slice(0, 60)} · ${pattern}`.slice(0, 74) + ` (${i})`);
    const label = candidates.find((c) => !takenLabels.has(fold(c))) ?? `${base.slice(0, 40)} ${Date.now()}`;
    takenLabels.add(fold(label));
    return label;
  };

  for (const sense of input.senses) {
    if (!sense.selected) continue;
    const chosen = sense.constructions.filter((c) => c.selected);
    const forcedReview = sense.decision.type === 'REQUIRES_REVIEW' || sense.decision.type === 'REJECT_INVALID' || sense.validation.status === 'UNCERTAIN';

    // ---- resolve the target sense
    let target: SenseRef;
    const matchId = sense.decision.existing_sense_id && sensesById.has(sense.decision.existing_sense_id) ? sense.decision.existing_sense_id : null;
    const sameKo = input.existingSenses.find((s) => normKo(s.meaning_ko) === normKo(sense.meaning_ko));
    if ((sense.decision.type === 'MATCH_EXISTING' || sense.decision.type === 'REQUIRES_REVIEW') && matchId) {
      target = { id: matchId };
      const row = sensesById.get(matchId)!;
      const fill: Record<string, unknown> = {};
      if (!row.meaning_fr && sense.meaning_fr && !editedField(row, 'meaning_fr')) fill.meaning_fr = sense.meaning_fr;
      if (!row.nuance_ko && sense.nuance_ko && !editedField(row, 'nuance_ko')) fill.nuance_ko = sense.nuance_ko;
      if (!row.cefr_level) fill.cefr_level = sense.cefr_level;
      if (!row.register) fill.register = sense.register;
      if (Object.keys(fill).length) ops.push({ op: 'update_sense', id: matchId, fields: fill });
    } else if (sameKo) {
      target = { id: sameKo.id };
      log({ status: 'SKIP_DUPLICATE', item_ref: sense.ref, sense: target, before_value: null, after_value: { meaning_ko: sense.meaning_ko }, reason_ko: '같은 뜻의 의미가 이미 있어 새로 만들지 않았어요.' });
    } else if (newSenseByKo.has(normKo(sense.meaning_ko))) {
      target = newSenseByKo.get(normKo(sense.meaning_ko))!;
    } else {
      target = { ref: sense.ref };
      newSenseByKo.set(normKo(sense.meaning_ko), target);
      ops.push({
        op: 'insert_sense',
        ref: sense.ref,
        row: {
          meaning_ko: sense.meaning_ko,
          meaning_fr: sense.meaning_fr || null,
          nuance_ko: sense.nuance_ko || null,
          cefr_level: sense.cefr_level,
          register: sense.register,
          frequency: sense.frequency,
          sense_kind: sense.sense_kind,
          is_quebec: sense.is_quebec,
          related_expressions: sense.related_expressions,
          reformulations: sense.reformulations,
          sort_order: senseOrder++,
          source: 'dictionary',
          validation_status: sense.validation.status,
          needs_review: forcedReview,
        },
      });
      log({ status: 'ADD_SENSE', item_ref: sense.ref, sense: target, before_value: null, after_value: { meaning_ko: sense.meaning_ko }, reason_ko: sense.decision.reason_ko || sense.validation.reason_ko });
    }
    if ('id' in target) queueSenseJson(target, sense.related_expressions, sense.reformulations);

    const plannedHere = planned.get(sensePlanKey(target)) ?? new Map<string, UsageRef>();
    planned.set(sensePlanKey(target), plannedHere);

    for (const c of chosen) {
      let type = c.decision.type;
      const targetUsage = c.decision.existing_usage_id ? usagesById.get(c.decision.existing_usage_id) ?? null : null;
      let needsReview = forcedReview || c.validation.status === 'UNCERTAIN';
      if (type === 'REQUIRES_REVIEW' || type === 'REJECT_INVALID') {
        type = targetUsage && type === 'REQUIRES_REVIEW' ? 'ADD_EXAMPLE' : 'ADD_CONSTRUCTION';
        needsReview = true;
      }
      if (type === 'ADD_SENSE') type = 'ADD_CONSTRUCTION';
      if ((type === 'ADD_EXAMPLE' || type === 'SKIP_DUPLICATE' || type === 'UPDATE_EXISTING' || type === 'LINK_RELATED') && !targetUsage) type = 'ADD_CONSTRUCTION';

      const key = patternKey(c.canonical_pattern);
      // idempotency: same construction already in this (existing) sense, or planned earlier in this apply
      if (type === 'ADD_CONSTRUCTION') {
        const existingSame = 'id' in target ? input.existingUsages.find((u) => u.sense_id === target.id && u.pattern && patternKey(u.pattern) === key) : undefined;
        if (existingSame) {
          examplesInto(existingSame, c, target, 'ADD_EXAMPLE', '같은 의미에 같은 구조가 이미 있어 예문만 합쳤어요.');
          continue;
        }
        if (plannedHere.has(key)) {
          log({ status: 'SKIP_DUPLICATE', item_ref: c.ref, sense: target, usage: plannedHere.get(key), before_value: null, after_value: { pattern: c.canonical_pattern }, reason_ko: '같은 저장 안에서 같은 구조가 두 번 나와 하나만 저장했어요.' });
          continue;
        }
      }

      if (type === 'ADD_EXAMPLE' || type === 'SKIP_DUPLICATE') {
        examplesInto(targetUsage!, c, target, type, c.decision.reason_ko);
        continue;
      }
      if (type === 'UPDATE_EXISTING') {
        const u = targetUsage!;
        const fields: Record<string, unknown> = {};
        const before: Record<string, unknown> = {};
        const set = (f: string, cur: unknown, value: unknown) => {
          if (value === '' || value == null || cur === value || editedField(u, f)) return;
          before[f] = cur;
          fields[f] = value;
        };
        set('meaning_ko', u.meaning_ko, sense.meaning_ko);
        set('pattern', u.pattern, c.canonical_pattern);
        set('grammar_explanation_ko', u.grammar_explanation_ko, c.grammar_explanation_ko);
        if (!editedField(u, 'ai_example_sentences')) {
          const m = mergeExampleList(u.ai_example_sentences, u.linked_sentences, c.examples);
          if (m.added) fields.ai_example_sentences = m.merged;
        }
        Object.assign(fields, constructionColumns(c));
        ops.push({ op: 'update_usage', id: u.id, sense: u.sense_id ? undefined : target, fields });
        log({ status: 'UPDATE_EXISTING', item_ref: c.ref, sense: target, usage: { id: u.id }, before_value: before, after_value: fields, reason_ko: c.decision.reason_ko });
        continue;
      }
      if (type === 'LINK_RELATED') {
        const u = targetUsage!;
        const linkSense: SenseRef = u.sense_id ? { id: u.sense_id } : target;
        const rel: RelatedExpression = { expression: c.canonical_pattern, relation_type: c.decision.relation_type ?? 'active_passive', note_ko: c.decision.reason_ko || sense.meaning_ko };
        if ('id' in linkSense) queueSenseJson(linkSense, [rel], []);
        else {
          const ins = ops.find((o) => o.op === 'insert_sense' && o.ref === (linkSense as { ref: string }).ref) as Extract<ApplyOp, { op: 'insert_sense' }> | undefined;
          if (ins) ins.row.related_expressions = [...(ins.row.related_expressions as RelatedExpression[]), rel];
        }
        log({ status: 'LINK_RELATED', item_ref: c.ref, sense: linkSense, usage: { id: u.id }, before_value: null, after_value: rel, reason_ko: c.decision.reason_ko });
        continue;
      }

      // ADD_CONSTRUCTION
      const ref = c.ref;
      plannedHere.set(key, { ref });
      ops.push({
        op: 'insert_usage',
        ref,
        sense: target,
        row: {
          label: makeLabel(sense.meaning_ko, c.canonical_pattern),
          meaning_ko: sense.meaning_ko,
          pattern: c.canonical_pattern,
          required_complement: legacyComplement(c),
          mood_requirement: c.mood_requirement === 'none' ? null : c.mood_requirement,
          grammar_explanation_ko: c.grammar_explanation_ko || null,
          common_mistakes_ko: c.common_mistakes_ko,
          ai_example_sentences: examplesJson(c.examples),
          source: 'dictionary',
          sort_order: sortOrder++,
          ...constructionColumns(c),
          validation_status: c.validation.status,
          needs_review: needsReview,
          evidence: [{ source_name: 'AI 분석', source_url: '', evidence_type: 'ai_analysis', verified_at: '', verified_construction: c.canonical_pattern, verification_note: '외부 사전·corpus를 조회하지 않은 AI 판단이에요.' }],
        },
      });
      log({ status: c.decision.type === 'ADD_SENSE' ? 'ADD_SENSE' : 'ADD_CONSTRUCTION', item_ref: ref, sense: target, usage: { ref }, before_value: null, after_value: { pattern: c.canonical_pattern, examples: c.examples.length }, reason_ko: c.decision.reason_ko || c.validation.reason_ko });
    }
  }

  // ---- fixes to existing usages the learner picked
  for (const fix of input.fixes) {
    const u = usagesById.get(fix.existing_usage_id);
    if (!u) continue;
    const after = str(fix.after, fix.field === 'grammar_explanation_ko' ? 600 : 200);
    const before = (u as unknown as Record<string, unknown>)[fix.field] ?? null;
    if (!after || after === before) continue;
    const fields: Record<string, unknown> = { [fix.field]: after };
    if (fix.field === 'label') {
      if (takenLabels.has(fold(after))) continue; // unique (lemma_id, label)
      takenLabels.add(fold(after));
    }
    ops.push({ op: 'update_usage', id: u.id, fields });
    log({ status: 'UPDATE_EXISTING', item_ref: null, usage: { id: u.id }, before_value: { [fix.field]: before }, after_value: fields, reason_ko: fix.reason_ko });
  }

  // ---- sense-level json merges for existing senses
  for (const [id, add] of senseJson) {
    const row = sensesById.get(id);
    if (!row) continue;
    const rel = mergeByKey(row.related_expressions, add.related, relKey);
    const refo = mergeByKey(row.reformulations, add.reform, refoKey);
    const fields: Record<string, unknown> = {};
    if (rel.added && !editedField(row, 'related_expressions')) fields.related_expressions = rel.merged;
    if (refo.added && !editedField(row, 'reformulations')) fields.reformulations = refo.merged;
    if (Object.keys(fields).length) ops.push({ op: 'update_sense', id, fields });
  }
  return ops;

  function examplesInto(u: ApplyUsageRow, c: PreviewConstruction, target: SenseRef, status: string, reason: string) {
    const fields: Record<string, unknown> = {};
    let added = 0;
    if (!editedField(u, 'ai_example_sentences')) {
      const m = mergeExampleList(u.ai_example_sentences, u.linked_sentences, c.examples);
      added = m.added;
      if (m.added) {
        fields.ai_example_sentences = m.merged;
        u.ai_example_sentences = m.merged; // later constructions in the same apply see these
      }
    }
    // a legacy usage with no sense yet is attached to the sense it was matched to
    const attach = !u.sense_id;
    if (Object.keys(fields).length || attach) ops.push({ op: 'update_usage', id: u.id, sense: attach ? target : undefined, fields });
    if (attach && 'id' in target) u.sense_id = target.id;
    log({ status: added ? 'ADD_EXAMPLE' : 'SKIP_DUPLICATE', item_ref: c.ref, sense: target, usage: { id: u.id }, before_value: null, after_value: { added_examples: added, attached_to_sense: attach }, reason_ko: reason || (status === 'SKIP_DUPLICATE' ? '이미 저장된 내용이에요.' : '') });
  }
}

/** construction metadata columns (migration 0022) shared by insert and update */
function constructionColumns(c: Construction): Record<string, unknown> {
  return {
    grammatical_category: c.grammatical_category || null,
    preposition: c.preposition,
    complement_types: c.complement_types,
    optional_complements: c.optional_complements,
    voice: c.voice,
    subject_role: c.subject_role.role_fr || c.subject_role.role_ko ? c.subject_role : null,
    object_role: c.object_role.role_fr || c.object_role.role_ko ? c.object_role : null,
    perspective_ko: c.perspective_ko || null,
    usage_conditions_ko: c.usage_conditions_ko || null,
  };
}
