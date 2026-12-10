// 단어장 v3 §7: merge decisions against the learner's existing entry.
//
// The AI decides MEANING (same sense or not -- string similarity cannot);
// the code guards STRUCTURE and idempotency:
//  - an existing id the AI names must belong to this lemma
//  - ADD_EXAMPLE / SKIP_DUPLICATE / UPDATE_EXISTING only onto a usage whose
//    construction really is the same; a different required preposition or
//    complement type turns it into ADD_CONSTRUCTION
//  - same sense + same construction already saved -> ADD_EXAMPLE (new
//    sentences) or SKIP_DUPLICATE (nothing new): re-running never duplicates
//  - qqn vs qqch is never merged by the code alone (recevoir un cadeau /
//    recevoir un invité): only the AI's meaning judgement can merge them
//  - uncertain / invalid items are never preselected
import { patternKey } from '../lemmaMatching.ts';
import { exampleKey, fold, type Decision, type RelationType } from './senseTypes.ts';
import { requiredPrepositions, type ConstructionDecision, type PreviewConstruction, type PreviewSense, type RejectedItem, type VerifyPayload } from './senseRules.ts';
import { RELATION_TYPES } from './senseTypes.ts';

export interface ExistingSense {
  id: string;
  meaning_ko: string;
  meaning_fr: string | null;
  user_edited_fields?: string[] | null;
}

export interface ExistingUsage {
  id: string;
  sense_id: string | null;
  label: string;
  meaning_ko: string | null;
  pattern: string | null;
  grammar_explanation_ko?: string | null;
  /** AI examples + real saved sentences linked to this usage */
  examples: string[];
  user_edited_fields?: string[] | null;
  label_user_edited?: boolean | null;
}

export interface ExistingEntry {
  senses: ExistingSense[];
  usages: ExistingUsage[];
}

export interface ExistingUpdate {
  existing_usage_id: string;
  existing_label: string;
  field: 'label' | 'meaning_ko' | 'pattern' | 'grammar_explanation_ko';
  before: string;
  after: string;
  reason_ko: string;
  /** the learner edited this field by hand -- shown, never preselected */
  user_edited: boolean;
  selected: boolean;
}

const normKo = (s: string | null | undefined) => fold(s ?? '').replace(/[\s.,·/()~\-]+/g, '');

/** structural signature: required prepositions + clause/infinitive slots (qqn/qqch deliberately NOT part of it) */
export function structureSignature(pattern: string, lemma: string): string {
  const preps = requiredPrepositions(pattern, lemma).map((p) => p.prep).join(',');
  const f = fold(pattern);
  const slots = [/\binf\b|infinitif/.test(f) ? 'inf' : '', /\bproposition\b|\bque\b/.test(f) ? 'prop' : '', /^(se |s')/.test(f) ? 'pron' : '', /^etre /.test(f) ? 'pass' : '']
    .filter(Boolean)
    .join(',');
  return `${preps}|${slots}`;
}

function newExamples(c: PreviewConstruction, target: ExistingUsage): number {
  const have = new Set(target.examples.map(exampleKey));
  return c.examples.filter((e) => !have.has(exampleKey(e.fr))).length;
}

function withTarget(d: Omit<ConstructionDecision, 'existing_label' | 'existing_pattern'>, target: ExistingUsage | null): ConstructionDecision {
  return { ...d, existing_label: target?.label ?? null, existing_pattern: target?.pattern ?? null };
}

const SELECTABLE_BY_DEFAULT = new Set<Decision>(['ADD_EXAMPLE', 'ADD_CONSTRUCTION', 'ADD_SENSE', 'LINK_RELATED']);

export function decideMerges(
  senses: PreviewSense[],
  verify: VerifyPayload | null,
  existing: ExistingEntry,
  lemma: string
): { senses: PreviewSense[]; existingUpdates: ExistingUpdate[] } {
  const senseById = new Map(existing.senses.map((s) => [s.id, s]));
  const usageById = new Map(existing.usages.map((u) => [u.id, u]));
  const senseMatch = new Map((verify?.sense_matches ?? []).map((m) => [m.ref, m]));
  const constructionMatch = new Map((verify?.construction_matches ?? []).map((m) => [m.ref, m]));

  for (const sense of senses) {
    // ---- sense level
    const m = senseMatch.get(sense.ref);
    const aiExisting = m?.existing_sense_id && senseById.has(m.existing_sense_id) ? senseById.get(m.existing_sense_id)! : null;
    const sameKo = existing.senses.find((s) => normKo(s.meaning_ko) === normKo(sense.meaning_ko)) ?? null;

    if (sense.validation.status === 'INVALID') {
      sense.decision = { type: 'REJECT_INVALID', existing_sense_id: null, existing_meaning_ko: null, reason_ko: sense.validation.reason_ko || '검증에서 실제 쓰이지 않는 의미로 판단했어요.' };
    } else if (m?.decision === 'MATCH_EXISTING' && aiExisting) {
      sense.decision = { type: 'MATCH_EXISTING', existing_sense_id: aiExisting.id, existing_meaning_ko: aiExisting.meaning_ko, reason_ko: m.reason_ko };
    } else if (m?.decision === 'ADD_SENSE' && sameKo) {
      // idempotency: the same Korean meaning is already a sense of this lemma
      sense.decision = { type: 'MATCH_EXISTING', existing_sense_id: sameKo.id, existing_meaning_ko: sameKo.meaning_ko, reason_ko: '같은 뜻의 의미가 이미 있어 그 의미에 연결해요. 다른 의미라면 "새 의미로"를 고르세요.' };
    } else if (m?.decision === 'ADD_SENSE') {
      sense.decision = { type: 'ADD_SENSE', existing_sense_id: null, existing_meaning_ko: null, reason_ko: m.reason_ko };
    } else if (!m && sameKo) {
      sense.decision = { type: 'MATCH_EXISTING', existing_sense_id: sameKo.id, existing_meaning_ko: sameKo.meaning_ko, reason_ko: '같은 뜻의 기존 의미에 연결해요(검증 판단 없음).' };
    } else if (!m && existing.senses.length === 0) {
      sense.decision = { type: 'ADD_SENSE', existing_sense_id: null, existing_meaning_ko: null, reason_ko: '' };
    } else {
      sense.decision = {
        type: 'REQUIRES_REVIEW',
        existing_sense_id: aiExisting?.id ?? null,
        existing_meaning_ko: aiExisting?.meaning_ko ?? null,
        reason_ko: m?.reason_ko || '기존 의미와 같은지 판단이 필요해요.',
      };
    }
    const targetSenseId = sense.decision.type === 'MATCH_EXISTING' ? sense.decision.existing_sense_id : null;

    // ---- construction level
    for (const c of sense.constructions) {
      const cm = constructionMatch.get(c.ref);
      const key = patternKey(c.canonical_pattern);
      const sig = structureSignature(c.canonical_pattern, lemma);
      const aiTarget = cm?.existing_usage_id ? usageById.get(cm.existing_usage_id) ?? null : null;
      const relation = (RELATION_TYPES as readonly string[]).includes(cm?.relation_type ?? '') ? (cm!.relation_type as RelationType) : null;
      // same construction already saved in the SAME sense (or a legacy usage with no sense yet, if the AI agreed)
      const sameInSense = targetSenseId ? existing.usages.find((u) => u.sense_id === targetSenseId && u.pattern && patternKey(u.pattern) === key) ?? null : null;

      let decision: ConstructionDecision;
      if (c.validation.status === 'INVALID' || sense.decision.type === 'REJECT_INVALID') {
        decision = withTarget({ type: 'REJECT_INVALID', existing_usage_id: null, relation_type: null, reason_ko: c.validation.reason_ko || c.validation.flags[0] || '검증에서 잘못된 구조로 판단했어요.' }, null);
      } else if (sameInSense) {
        const n = newExamples(c, sameInSense);
        decision = withTarget({ type: n > 0 ? 'ADD_EXAMPLE' : 'SKIP_DUPLICATE', existing_usage_id: sameInSense.id, relation_type: null, reason_ko: n > 0 ? '같은 의미·같은 구조가 이미 있어 새 예문만 추가해요.' : '같은 의미·구조·예문이 이미 저장돼 있어요.', new_example_count: n }, sameInSense);
      } else if (cm && aiTarget && ['ADD_EXAMPLE', 'SKIP_DUPLICATE', 'UPDATE_EXISTING'].includes(cm.decision)) {
        const targetKey = aiTarget.pattern ? patternKey(aiTarget.pattern) : '';
        const targetSig = aiTarget.pattern ? structureSignature(aiTarget.pattern, lemma) : '';
        if (targetSenseId && aiTarget.sense_id && aiTarget.sense_id !== targetSenseId) {
          decision = withTarget({ type: 'REQUIRES_REVIEW', existing_usage_id: aiTarget.id, relation_type: null, reason_ko: '연결하려는 기존 쓰임이 다른 의미에 속해 있어요. 확인해 주세요.' }, aiTarget);
        } else if (targetKey !== key && targetSig !== sig) {
          decision = withTarget({ type: 'ADD_CONSTRUCTION', existing_usage_id: null, relation_type: null, reason_ko: `뜻은 "${aiTarget.label}"와 같지만 필수 préposition·complément 구조가 달라 새 문법 구조로 저장해요.` }, null);
        } else if (targetKey !== key && !(targetSenseId && aiTarget.sense_id === targetSenseId)) {
          // only qqn/qqch (or a qualifier) differs and the meaning link is not established at sense level:
          // never merged by the code (recevoir un cadeau / recevoir un invité)
          decision = withTarget({ type: 'REQUIRES_REVIEW', existing_usage_id: aiTarget.id, relation_type: null, reason_ko: `"${aiTarget.pattern}"와 목적어 종류(qqn/qqch)만 달라요. 뜻이 같으면 "예문 추가", 다르면 "새 문법 구조"를 고르세요.` }, aiTarget);
        } else if (cm.decision === 'UPDATE_EXISTING') {
          decision = withTarget({ type: 'UPDATE_EXISTING', existing_usage_id: aiTarget.id, relation_type: null, reason_ko: cm.reason_ko }, aiTarget);
        } else {
          const n = newExamples(c, aiTarget);
          const note = targetKey !== key ? ' (qqn/qqch 등 목적어 종류가 달라요. 뜻이 같은지 확인하세요.)' : '';
          if (!targetSenseId && aiTarget.sense_id && sense.decision.type === 'ADD_SENSE') {
            decision = withTarget({ type: 'REQUIRES_REVIEW', existing_usage_id: aiTarget.id, relation_type: null, reason_ko: '새 의미로 판단했는데 기존 의미의 쓰임에 예문을 넣으려고 해요. 확인해 주세요.' }, aiTarget);
          } else {
            decision = withTarget({ type: n > 0 ? 'ADD_EXAMPLE' : 'SKIP_DUPLICATE', existing_usage_id: aiTarget.id, relation_type: null, reason_ko: (cm.reason_ko || '') + note, new_example_count: n }, aiTarget);
          }
        }
      } else if (cm?.decision === 'LINK_RELATED' && aiTarget) {
        decision = withTarget({ type: 'LINK_RELATED', existing_usage_id: aiTarget.id, relation_type: relation ?? 'active_passive', reason_ko: cm.reason_ko }, aiTarget);
      } else if (cm?.decision === 'REQUIRES_REVIEW' || (!cm && existing.usages.length > 0) || sense.decision.type === 'REQUIRES_REVIEW') {
        decision = withTarget({ type: 'REQUIRES_REVIEW', existing_usage_id: aiTarget?.id ?? null, relation_type: null, reason_ko: cm?.reason_ko || (sense.decision.type === 'REQUIRES_REVIEW' ? '의미 분류를 먼저 확인해 주세요.' : '기존 쓰임과 비교한 결과가 없어 확인이 필요해요.') }, aiTarget);
      } else {
        decision = withTarget({ type: sense.decision.type === 'ADD_SENSE' ? 'ADD_SENSE' : 'ADD_CONSTRUCTION', existing_usage_id: null, relation_type: null, reason_ko: cm?.reason_ko ?? '' }, null);
      }

      // a construction whose content is uncertain is never preselected (see below); keep why
      if (c.validation.status === 'UNCERTAIN' && !decision.reason_ko) decision = { ...decision, reason_ko: c.validation.reason_ko };
      c.decision = decision;
      c.selected = SELECTABLE_BY_DEFAULT.has(decision.type) && c.validation.status !== 'UNCERTAIN' && sense.decision.type !== 'REQUIRES_REVIEW';
    }
    sense.selected = (sense.decision.type === 'ADD_SENSE' || sense.decision.type === 'MATCH_EXISTING') && sense.validation.status !== 'UNCERTAIN';
    if (!sense.selected) for (const c of sense.constructions) c.selected = false;
  }

  // ---- proposed fixes to EXISTING data (never preselected)
  const existingUpdates: ExistingUpdate[] = [];
  for (const issue of verify?.existing_issues ?? []) {
    const u = usageById.get(issue.existing_usage_id);
    const field = issue.field as ExistingUpdate['field'];
    if (!u || !['label', 'meaning_ko', 'pattern', 'grammar_explanation_ko'].includes(field)) continue;
    const before = String((u as unknown as Record<string, unknown>)[field] ?? '');
    const after = issue.after.trim();
    if (!after || after === before) continue;
    const userEdited = field === 'label' ? u.label_user_edited === true : (u.user_edited_fields ?? []).includes(field);
    existingUpdates.push({ existing_usage_id: u.id, existing_label: u.label, field, before, after, reason_ko: issue.reason_ko, user_edited: userEdited, selected: false });
  }
  return { senses, existingUpdates };
}

export interface PreviewSummary {
  existing_senses: number;
  new_senses: number;
  matched_senses: number;
  new_constructions: number;
  new_examples: number;
  links: number;
  updates: number;
  restored: number;
  needs_review: number;
  rejected: number;
  duplicates: number;
}

export function summarize(senses: PreviewSense[], existingUpdates: ExistingUpdate[], rejected: RejectedItem[], existingSenseCount: number): PreviewSummary {
  const cs = senses.flatMap((s) => s.constructions);
  return {
    existing_senses: existingSenseCount,
    new_senses: senses.filter((s) => s.decision.type === 'ADD_SENSE').length,
    matched_senses: senses.filter((s) => s.decision.type === 'MATCH_EXISTING').length,
    new_constructions: cs.filter((c) => c.decision.type === 'ADD_CONSTRUCTION' || c.decision.type === 'ADD_SENSE').length,
    new_examples: cs.filter((c) => c.decision.type === 'ADD_EXAMPLE').reduce((n, c) => n + (c.decision.new_example_count ?? 0), 0),
    links: cs.filter((c) => c.decision.type === 'LINK_RELATED').length,
    updates: cs.filter((c) => c.decision.type === 'UPDATE_EXISTING').length + existingUpdates.length,
    restored: senses.filter((s) => s.validation.status === 'RESTORED').length + cs.filter((c) => c.validation.status === 'RESTORED').length,
    needs_review:
      senses.filter((s) => s.decision.type === 'REQUIRES_REVIEW' || s.validation.status === 'UNCERTAIN').length +
      cs.filter((c) => c.decision.type === 'REQUIRES_REVIEW' || c.validation.status === 'UNCERTAIN').length,
    rejected: rejected.length + senses.filter((s) => s.decision.type === 'REJECT_INVALID').length + cs.filter((c) => c.decision.type === 'REJECT_INVALID').length,
    duplicates: cs.filter((c) => c.decision.type === 'SKIP_DUPLICATE').length,
  };
}
