// 단어장 v3: applies the verification patches to the research tree, then the
// deterministic code rules (§14: "프로그램으로 처리할 수 있는 검증은 코드로").
//
// Principles enforced here, for every lemma (no word-specific branches):
//  - nothing natural is silently deleted: an item with no verdict, or one
//    the rules find suspicious, becomes UNCERTAIN (needs review), not removed
//  - an example that does not match its construction's preposition is MOVED
//    to the sibling construction it does match, if one exists; else flagged
//  - every change keeps before / after / reason
import { patternKey } from '../lemmaMatching.ts';
import { calqueReason } from '../patternNotation.ts';
import {
  CEFR, FREQUENCIES, LIMITS, MOODS, REGISTERS, SENSE_KINDS, VOICES,
  exampleKey, fold, sanitizeComplementTypes, sanitizeConstruction, sanitizeExamples, sanitizeSense, str,
  type Construction, type Decision, type Example, type RelationType, type ResearchResult, type Sense, type ValidationStatus,
} from './senseTypes.ts';

export interface FieldChange {
  field: string;
  before: string;
  after: string;
  reason_ko: string;
  by: 'verify' | 'rules';
}

export interface Validation {
  status: ValidationStatus;
  reason_ko: string;
  changes: FieldChange[];
  /** code-rule observations shown to the learner (Korean) */
  flags: string[];
}

export interface PreviewExample extends Example {
  ref: string;
  status: ValidationStatus;
  reason_ko: string;
  flags: string[];
}

export interface ConstructionDecision {
  type: Decision;
  existing_usage_id: string | null;
  existing_label: string | null;
  existing_pattern: string | null;
  relation_type: RelationType | null;
  reason_ko: string;
  /** examples that the target usage does not have yet (ADD_EXAMPLE) */
  new_example_count?: number;
}

export interface SenseDecision {
  type: 'ADD_SENSE' | 'MATCH_EXISTING' | 'REQUIRES_REVIEW' | 'REJECT_INVALID';
  existing_sense_id: string | null;
  existing_meaning_ko: string | null;
  reason_ko: string;
}

export interface PreviewConstruction extends Omit<Construction, 'examples'> {
  ref: string;
  restored_from: string;
  validation: Validation;
  examples: PreviewExample[];
  decision: ConstructionDecision;
  selected: boolean;
}

export interface PreviewSense extends Omit<Sense, 'constructions'> {
  ref: string;
  restored_from: string;
  validation: Validation;
  constructions: PreviewConstruction[];
  decision: SenseDecision;
  selected: boolean;
}

export interface RejectedItem {
  ref: string;
  kind: 'sense' | 'construction' | 'example' | 'excluded';
  expression: string;
  reason_ko: string;
  stage: 'research' | 'verify' | 'rules';
}

export interface VerifyPayload {
  sense_reviews?: { ref: string; status: string; changes: { field: string; after: string }[]; reason_ko: string }[];
  construction_reviews?: { ref: string; status: string; changes: { field: string; after: string }[]; move_to_sense_ref: string; reason_ko: string }[];
  example_reviews?: { ref: string; status: string; fr: string; ko: string; move_to_construction_ref: string; reason_ko: string }[];
  excluded_reviews?: { ref: string; status: string; reason_ko: string }[];
  added_senses?: unknown[];
  added_constructions?: { parent_sense_ref: string; restored_from: string; reason_ko: string; construction: unknown }[];
  sense_matches?: { ref: string; existing_sense_id: string; decision: string; reason_ko: string }[];
  construction_matches?: { ref: string; existing_usage_id: string; decision: string; relation_type: string; reason_ko: string }[];
  existing_issues?: { existing_usage_id: string; field: string; after: string; reason_ko: string }[];
}

const PENDING_DECISION: ConstructionDecision = {
  type: 'REQUIRES_REVIEW', existing_usage_id: null, existing_label: null, existing_pattern: null, relation_type: null, reason_ko: '',
};
const PENDING_SENSE_DECISION: SenseDecision = { type: 'REQUIRES_REVIEW', existing_sense_id: null, existing_meaning_ko: null, reason_ko: '' };

const NO_VERDICT = '검증 결과가 없어 확인이 필요해요.';

function validation(status: ValidationStatus, reason_ko = ''): Validation {
  return { status, reason_ko, changes: [], flags: [] };
}

function toPreviewConstruction(c: Construction, ref: string, status: ValidationStatus, restored_from = '', reason = ''): PreviewConstruction {
  const { examples, ...rest } = c;
  return {
    ...rest,
    key: ref,
    ref,
    restored_from,
    validation: validation(status, reason),
    examples: examples.map((e, i) => ({ ...e, ref: `${ref}e${i + 1}`, status: status === 'ADDED' || status === 'RESTORED' ? status : 'VALID', reason_ko: '', flags: [] })),
    decision: { ...PENDING_DECISION },
    selected: false,
  };
}

function toPreviewSense(s: Sense, ref: string, status: ValidationStatus, restored_from = '', reason = ''): PreviewSense {
  const { constructions, ...rest } = s;
  return {
    ...rest,
    key: ref,
    ref,
    restored_from,
    validation: validation(status, reason),
    constructions: constructions.map((c, i) => toPreviewConstruction(c, `${ref}c${i + 1}`, status === 'ADDED' || status === 'RESTORED' ? status : 'UNCERTAIN', restored_from)),
    decision: { ...PENDING_SENSE_DECISION },
    selected: false,
  };
}

const ITEM_STATUS = new Set(['VALID', 'CORRECTED', 'RECLASSIFIED', 'UNCERTAIN', 'INVALID']);
const asStatus = (s: string): ValidationStatus => (ITEM_STATUS.has(s) ? (s as ValidationStatus) : 'UNCERTAIN');

function applySenseChange(s: PreviewSense, field: string, after: string, reason: string) {
  const v = after.trim();
  const set = <K extends keyof PreviewSense>(k: K, value: PreviewSense[K]) => {
    const before = String(s[k] ?? '');
    if (before === String(value)) return;
    s.validation.changes.push({ field: String(k), before, after: String(value), reason_ko: reason, by: 'verify' });
    s[k] = value;
  };
  switch (field) {
    case 'meaning_ko': if (v) set('meaning_ko', v.slice(0, 200)); break;
    case 'meaning_fr': set('meaning_fr', v.slice(0, 300)); break;
    case 'nuance_ko': set('nuance_ko', v.slice(0, 400)); break;
    case 'cefr_level': if ((CEFR as readonly string[]).includes(v)) set('cefr_level', v as PreviewSense['cefr_level']); break;
    case 'register': if ((REGISTERS as readonly string[]).includes(v)) set('register', v as PreviewSense['register']); break;
    case 'frequency': if ((FREQUENCIES as readonly string[]).includes(v)) set('frequency', v as PreviewSense['frequency']); break;
    case 'sense_kind': if ((SENSE_KINDS as readonly string[]).includes(v)) set('sense_kind', v as PreviewSense['sense_kind']); break;
  }
}

function applyConstructionChange(c: PreviewConstruction, field: string, after: string, reason: string, by: FieldChange['by'] = 'verify') {
  const v = after.trim();
  const record = (name: string, before: string, value: string) => {
    if (before === value) return false;
    c.validation.changes.push({ field: name, before, after: value, reason_ko: reason, by });
    return true;
  };
  switch (field) {
    case 'canonical_pattern': if (v && record(field, c.canonical_pattern, v)) c.canonical_pattern = v.slice(0, 160); break;
    case 'grammatical_category': if (record(field, c.grammatical_category, v)) c.grammatical_category = v.slice(0, 80); break;
    case 'preposition': if (record(field, c.preposition, v)) c.preposition = v.slice(0, 30); break;
    case 'complement_types': {
      const list = sanitizeComplementTypes(v);
      if (list.length && record(field, c.complement_types.join(', '), list.join(', '))) c.complement_types = list;
      break;
    }
    case 'mood_requirement': if ((MOODS as readonly string[]).includes(v) && record(field, c.mood_requirement, v)) c.mood_requirement = v as Construction['mood_requirement']; break;
    case 'voice': if ((VOICES as readonly string[]).includes(v) && record(field, c.voice, v)) c.voice = v as Construction['voice']; break;
    case 'subject_role_fr': if (record(field, c.subject_role.role_fr, v)) c.subject_role = { ...c.subject_role, role_fr: v.slice(0, 80) }; break;
    case 'subject_role_ko': if (record(field, c.subject_role.role_ko, v)) c.subject_role = { ...c.subject_role, role_ko: v.slice(0, 160) }; break;
    case 'object_role_fr': if (record(field, c.object_role.role_fr, v)) c.object_role = { ...c.object_role, role_fr: v.slice(0, 80) }; break;
    case 'object_role_ko': if (record(field, c.object_role.role_ko, v)) c.object_role = { ...c.object_role, role_ko: v.slice(0, 160) }; break;
    case 'perspective_ko': if (record(field, c.perspective_ko, v)) c.perspective_ko = v.slice(0, 200); break;
    case 'usage_conditions_ko': if (record(field, c.usage_conditions_ko, v)) c.usage_conditions_ko = v.slice(0, 300); break;
    case 'grammar_explanation_ko': if (record(field, c.grammar_explanation_ko, v)) c.grammar_explanation_ko = v.slice(0, 600); break;
  }
}

export interface VerifiedTree {
  senses: PreviewSense[];
  rejected: RejectedItem[];
}

/**
 * Applies the verifier's patches. Items the verifier did not mention become
 * UNCERTAIN (never dropped). INVALID senses/constructions stay in the tree
 * (decision REJECT_INVALID, unselected) so the learner can still restore them.
 */
export function applyVerification(research: ResearchResult, verify: VerifyPayload | null): VerifiedTree {
  const rejected: RejectedItem[] = [];
  const senses: PreviewSense[] = research.senses.map((s) => toPreviewSense(s, s.key, 'UNCERTAIN'));
  const findSense = (ref: string) => senses.find((s) => s.ref === ref) ?? null;
  const allConstructions = () => senses.flatMap((s) => s.constructions.map((c) => ({ sense: s, c })));
  const findConstruction = (ref: string) => allConstructions().find((x) => x.c.ref === ref) ?? null;

  if (!verify) {
    for (const s of senses) s.validation.reason_ko = NO_VERDICT;
    for (const { c } of allConstructions()) c.validation.reason_ko = NO_VERDICT;
    for (const x of research.excluded) rejected.push({ ref: x.key, kind: 'excluded', expression: x.expression, reason_ko: x.reason_ko, stage: 'research' });
    return { senses, rejected };
  }

  const reviewedSenses = new Set<string>();
  for (const r of verify.sense_reviews ?? []) {
    const s = findSense(r.ref);
    if (!s || reviewedSenses.has(r.ref)) continue;
    reviewedSenses.add(r.ref);
    s.validation.status = asStatus(r.status);
    s.validation.reason_ko = str(r.reason_ko, 300);
    for (const ch of r.changes ?? []) applySenseChange(s, ch.field, str(ch.after, 600), s.validation.reason_ko);
    if (s.validation.status === 'VALID' && s.validation.changes.length > 0) s.validation.status = 'CORRECTED';
  }
  for (const s of senses) if (!reviewedSenses.has(s.ref)) s.validation.reason_ko = NO_VERDICT;

  const reviewedConstructions = new Set<string>();
  for (const r of verify.construction_reviews ?? []) {
    const hit = findConstruction(r.ref);
    if (!hit || reviewedConstructions.has(r.ref)) continue;
    reviewedConstructions.add(r.ref);
    const { c } = hit;
    c.validation.status = asStatus(r.status);
    c.validation.reason_ko = str(r.reason_ko, 300);
    for (const ch of r.changes ?? []) applyConstructionChange(c, ch.field, str(ch.after, 600), c.validation.reason_ko);
    if (c.validation.status === 'VALID' && c.validation.changes.length > 0) c.validation.status = 'CORRECTED';
  }
  for (const { c } of allConstructions()) if (!reviewedConstructions.has(c.ref)) c.validation.reason_ko = NO_VERDICT;

  // added / restored senses
  const excludedRefs = new Set(research.excluded.map((x) => x.key));
  const restoredRefs = new Set<string>();
  (verify.added_senses ?? []).slice(0, LIMITS.senses).forEach((raw, i) => {
    const ref = `a${i + 1}`;
    const sense = sanitizeSense(raw, ref);
    if (!sense) return;
    const restoredFrom = str((raw as { restored_from?: unknown })?.restored_from, 20);
    const isRestored = excludedRefs.has(restoredFrom);
    if (isRestored) restoredRefs.add(restoredFrom);
    const reason = str((raw as { reason_ko?: unknown })?.reason_ko, 300) || (isRestored ? '조사 단계에서 제외됐지만 검증에서 복원했어요.' : '검증 단계에서 빠진 의미로 추가했어요.');
    senses.push(toPreviewSense(sense, ref, isRestored ? 'RESTORED' : 'ADDED', isRestored ? restoredFrom : '', reason));
  });

  // moves of constructions between senses (after added senses exist)
  for (const r of verify.construction_reviews ?? []) {
    if (!r.move_to_sense_ref) continue;
    const hit = findConstruction(r.ref);
    const target = findSense(r.move_to_sense_ref);
    if (!hit || !target || target === hit.sense) continue;
    hit.sense.constructions = hit.sense.constructions.filter((c) => c !== hit.c);
    target.constructions.push(hit.c);
    hit.c.validation.status = 'RECLASSIFIED';
    hit.c.validation.changes.push({ field: 'sense', before: hit.sense.meaning_ko, after: target.meaning_ko, reason_ko: str(r.reason_ko, 300), by: 'verify' });
  }

  // added / restored constructions
  (verify.added_constructions ?? []).slice(0, LIMITS.senses * 2).forEach((a, i) => {
    const ref = `n${i + 1}`;
    const parent = findSense(str(a?.parent_sense_ref, 20));
    const c = sanitizeConstruction(a?.construction, ref);
    const restoredFrom = str(a?.restored_from, 20);
    const isRestored = excludedRefs.has(restoredFrom);
    if (!c) return;
    if (!parent) {
      rejected.push({ ref, kind: 'construction', expression: c.canonical_pattern, reason_ko: '검증에서 추가했지만 소속 의미를 찾지 못했어요. 필요하면 다시 분석해 주세요.', stage: 'verify' });
      return;
    }
    if (isRestored) restoredRefs.add(restoredFrom);
    const reason = str(a?.reason_ko, 300) || (isRestored ? '조사 단계에서 제외됐지만 검증에서 복원했어요.' : '검증 단계에서 빠진 문법 구조로 추가했어요.');
    parent.constructions.push(toPreviewConstruction(c, ref, isRestored ? 'RESTORED' : 'ADDED', isRestored ? restoredFrom : '', reason));
  });

  // example patches (refs are the ORIGINAL positions, resolved before any move)
  const exampleIndex = new Map<string, { owner: PreviewConstruction; ex: PreviewExample }>();
  for (const { c } of allConstructions()) for (const ex of c.examples) exampleIndex.set(ex.ref, { owner: c, ex });
  for (const r of verify.example_reviews ?? []) {
    const hit = exampleIndex.get(r.ref);
    if (!hit) continue;
    const { ex } = hit;
    const reason = str(r.reason_ko, 300);
    const status = asStatus(r.status);
    const fr = str(r.fr, 300);
    const ko = str(r.ko, 300);
    if (status === 'INVALID') {
      hit.owner.examples = hit.owner.examples.filter((e) => e !== ex);
      rejected.push({ ref: ex.ref, kind: 'example', expression: ex.fr, reason_ko: reason || '검증에서 부자연스러운 예문으로 판단했어요.', stage: 'verify' });
      continue;
    }
    if (fr && fr !== ex.fr) {
      hit.owner.validation.changes.push({ field: `example ${ex.ref}`, before: ex.fr, after: fr, reason_ko: reason, by: 'verify' });
      ex.fr = fr;
      ex.status = 'CORRECTED';
    }
    if (ko && ko !== ex.ko) {
      hit.owner.validation.changes.push({ field: `example ${ex.ref} (ko)`, before: ex.ko, after: ko, reason_ko: reason, by: 'verify' });
      ex.ko = ko;
      ex.status = 'CORRECTED';
    }
    ex.reason_ko = reason;
    if (status === 'UNCERTAIN') ex.status = 'UNCERTAIN';
    const target = r.move_to_construction_ref ? findConstruction(r.move_to_construction_ref) : null;
    if (target && target.c !== hit.owner) {
      hit.owner.examples = hit.owner.examples.filter((e) => e !== ex);
      target.c.examples.push(ex);
      ex.status = 'RECLASSIFIED';
      ex.flags.push(`"${hit.owner.canonical_pattern}"에서 "${target.c.canonical_pattern}"(으)로 옮겼어요.`);
      hit.owner.validation.changes.push({ field: `example ${ex.ref}`, before: hit.owner.canonical_pattern, after: target.c.canonical_pattern, reason_ko: reason, by: 'verify' });
    }
  }

  // excluded list: every item gets a judgement
  const excludedReviews = new Map((verify.excluded_reviews ?? []).map((r) => [r.ref, r]));
  for (const x of research.excluded) {
    if (restoredRefs.has(x.key)) continue;
    const r = excludedReviews.get(x.key);
    if (!r) {
      rejected.push({ ref: x.key, kind: 'excluded', expression: x.expression, reason_ko: `${x.reason_ko} (검증 결과 없음: 확인 필요)`, stage: 'research' });
    } else if (r.status === 'RESTORED') {
      rejected.push({ ref: x.key, kind: 'excluded', expression: x.expression, reason_ko: `검증에서 자연스러운 표현이라고 했지만 구조 정보가 없어 추가하지 못했어요. 다시 분석해 주세요. (${str(r.reason_ko, 200)})`, stage: 'verify' });
    } else {
      rejected.push({ ref: x.key, kind: 'excluded', expression: x.expression, reason_ko: str(r.reason_ko, 300) || x.reason_ko, stage: r.status === 'INVALID' ? 'verify' : 'research' });
    }
  }

  return { senses, rejected };
}

// --- deterministic rules -----------------------------------------------------------

const PREPOSITIONS = ['à', 'de', 'en', 'pour', 'sur', 'avec', 'par', 'dans', 'chez', 'contre', 'entre', 'vers', 'sans', 'sous', 'auprès', 'après', 'devant', 'derrière'];
const REFLEXIVE = new Set(['me', 'te', 'se', 'nous', 'vous', "m'", "t'", "s'", 'toi']);
const PERSON_PRONOUNS = new Set(['me', 'te', 'lui', 'nous', 'vous', 'leur', "m'", "t'"]);

/** lowercase NFC tokens, keeping accents (à must not become "a") and elisions ("d'", "s'") */
export function tokenize(text: string): string[] {
  return (text.normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").match(/[\p{L}]+'?/gu) ?? []).map((t) => t);
}

/** index of the token that is the lemma (or a form of it) in a pattern; -1 if none */
export function lemmaTokenIndex(patternTokens: string[], lemma: string): number {
  const target = fold(lemma.trim());
  if (!target) return -1;
  const stemLen = Math.max(3, Math.min(target.length - 2, 5));
  const stem = target.slice(0, stemLen);
  const idx = patternTokens.findIndex((t) => fold(t) === target);
  if (idx >= 0) return idx;
  return patternTokens.findIndex((t) => fold(t).replace(/'$/, '').startsWith(stem));
}

/** Prepositions the pattern requires AFTER the lemma, with the slot that follows each. */
export function requiredPrepositions(pattern: string, lemma: string): { prep: string; next: string }[] {
  const tokens = tokenize(pattern.replace(/\binf\./g, ' inf ').replace(/\+/g, ' '));
  const start = Math.max(0, lemmaTokenIndex(tokens, lemma));
  const out: { prep: string; next: string }[] = [];
  for (let i = start + 1; i < tokens.length; i++) {
    const t = tokens[i] === "d'" ? 'de' : tokens[i];
    if (PREPOSITIONS.includes(t)) out.push({ prep: t, next: tokens[i + 1] ?? '' });
  }
  return out;
}

/** Can this example contain the preposition (incl. contractions and the pronouns that replace "à/de + slot")? */
export function exampleHasPreposition(exampleTokens: string[], prep: string, next: string): boolean {
  const has = (...forms: string[]) => forms.some((f) => exampleTokens.includes(f));
  if (prep === 'à') {
    if (has('à', 'au', 'aux')) return true;
    if (next === 'qqn' && exampleTokens.some((t) => PERSON_PRONOUNS.has(t))) return true;
    if ((next === 'qqch' || next === 'qqn/qqch') && has('y')) return true;
    return false;
  }
  if (prep === 'de') {
    if (has('de', "d'", 'du', 'des')) return true;
    if (next !== 'inf' && has('en')) return true;
    return false;
  }
  return has(prep);
}

export function isPronominalPattern(pattern: string): boolean {
  const t = tokenize(pattern);
  return t[0] === 'se' || t[0] === "s'";
}

function exampleIsPronominal(tokens: string[], raw: string): boolean {
  return tokens.some((t) => REFLEXIVE.has(t)) || /-(toi|vous|nous)\b/i.test(raw);
}

/** Mismatch reasons of one example against one construction ([] = consistent). */
export function exampleMismatches(c: { canonical_pattern: string; preposition: string }, fr: string, lemma: string): string[] {
  const tokens = tokenize(fr);
  const reasons: string[] = [];
  for (const { prep, next } of requiredPrepositions(c.canonical_pattern, lemma)) {
    if (!exampleHasPreposition(tokens, prep, next)) reasons.push(`예문에 구조의 préposition "${prep}"가 보이지 않아요.`);
  }
  if (isPronominalPattern(c.canonical_pattern) && !exampleIsPronominal(tokens, fr)) reasons.push('verbe pronominal 구조인데 예문에 재귀대명사(se/me/te...)가 없어요.');
  const pt = tokenize(c.canonical_pattern);
  const lemmaIdx = lemmaTokenIndex(pt, lemma);
  if (pt.slice(lemmaIdx + 1).includes('que') && !tokens.some((t) => t === 'que' || t === "qu'")) reasons.push('"que + proposition" 구조인데 예문에 que가 없어요.');
  return reasons;
}

/** The pattern should contain the lemma (or one of its forms, e.g. "être formé à qqch"). */
export function patternMentionsLemma(pattern: string, lemma: string): boolean {
  return lemmaTokenIndex(tokenize(pattern), lemma) >= 0;
}

function inferComplementTypes(pattern: string): Construction['complement_types'] {
  const p = fold(pattern);
  const out = new Set<Construction['complement_types'][number]>();
  if (/\binf\b|\binfinitif/.test(p)) out.add('infinitif');
  if (/\bproposition\b|\bque\b/.test(p)) out.add('proposition');
  if (/\bqqn\b|\bqqch\b|\bgn\b|domaine/.test(p)) out.add('GN');
  if (/\badj\b|adjectif/.test(p)) out.add('adjectif');
  return out.size ? [...out] : ['none'];
}

function downgrade(v: Validation) {
  if (v.status === 'VALID' || v.status === 'CORRECTED') v.status = 'UNCERTAIN';
}

/**
 * Deterministic checks after verification. Mutates and returns the tree.
 *  - pattern contains the lemma (else flagged, not removed)
 *  - English calques -> INVALID
 *  - preposition field consistent with the pattern (fixed by rules)
 *  - complement_types never empty
 *  - examples aligned with their construction; misfiled ones moved to a matching sibling
 *  - duplicate constructions in one sense merged; duplicate examples removed
 *  - construction without examples -> needs review (kept)
 */
export function applyCodeRules(tree: VerifiedTree, lemma: string): VerifiedTree {
  const seenExamples = new Set<string>();
  for (const sense of tree.senses) {
    // duplicate constructions inside one sense
    const byKey = new Map<string, PreviewConstruction>();
    sense.constructions = sense.constructions.filter((c) => {
      const key = patternKey(c.canonical_pattern);
      const first = byKey.get(key);
      if (!first) {
        byKey.set(key, c);
        return true;
      }
      first.examples.push(...c.examples);
      first.validation.flags.push(`같은 구조 "${c.canonical_pattern}"가 두 번 나와 하나로 합쳤어요.`);
      tree.rejected.push({ ref: c.ref, kind: 'construction', expression: c.canonical_pattern, reason_ko: `같은 의미의 "${first.canonical_pattern}"와 같은 구조라 예문을 합쳤어요.`, stage: 'rules' });
      return false;
    });

    for (const c of sense.constructions) {
      if (!patternMentionsLemma(c.canonical_pattern, lemma)) {
        c.validation.flags.push(`구조에 "${lemma}"가 보이지 않아요. 다른 단어의 쓰임인지 확인해 주세요.`);
        downgrade(c.validation);
      }
      const calque = calqueReason(c.canonical_pattern);
      if (calque) {
        c.validation.status = 'INVALID';
        c.validation.flags.push(calque);
      }
      const preps = requiredPrepositions(c.canonical_pattern, lemma).map((p) => p.prep);
      if (c.preposition && !preps.some((p) => fold(p) === fold(c.preposition)) && preps.length > 0) {
        applyConstructionChange(c, 'preposition', preps.join(', '), '대표 구조에 쓰인 préposition과 맞췄어요.', 'rules');
      } else if (!c.preposition && preps.length > 0) {
        c.preposition = preps.join(', ');
      }
      if (c.complement_types.length === 0) c.complement_types = inferComplementTypes(c.canonical_pattern);
    }

    // example alignment: move to a sibling with the matching construction, else flag
    for (const c of sense.constructions) {
      for (const ex of [...c.examples]) {
        const problems = exampleMismatches(c, ex.fr, lemma);
        if (problems.length === 0) continue;
        const sibling = sense.constructions.find((o) => o !== c && o.validation.status !== 'INVALID' && exampleMismatches(o, ex.fr, lemma).length === 0 && requiredPrepositions(o.canonical_pattern, lemma).length > 0);
        if (sibling) {
          c.examples = c.examples.filter((e) => e !== ex);
          sibling.examples.push(ex);
          ex.status = 'RECLASSIFIED';
          ex.flags.push(`${problems[0]} "${sibling.canonical_pattern}" 구조로 옮겼어요.`);
          c.validation.changes.push({ field: `example ${ex.ref}`, before: c.canonical_pattern, after: sibling.canonical_pattern, reason_ko: problems[0], by: 'rules' });
        } else {
          ex.flags.push(...problems);
          if (ex.status === 'VALID' || ex.status === 'CORRECTED') ex.status = 'UNCERTAIN';
        }
      }
    }

    for (const c of sense.constructions) {
      c.examples = c.examples.filter((ex) => {
        const k = exampleKey(ex.fr);
        if (seenExamples.has(k)) return false;
        seenExamples.add(k);
        return true;
      });
      c.examples = c.examples.slice(0, LIMITS.examplesPerConstruction + 2);
      if (c.examples.length === 0) {
        c.validation.flags.push('예문이 없어요. 저장 전에 확인해 주세요.');
        downgrade(c.validation);
      }
      if (c.certainty === 'uncertain' && c.validation.status === 'UNCERTAIN' && !c.validation.reason_ko) c.validation.reason_ko = '조사 단계에서 확신하지 못한 표현이에요.';
    }
  }
  return tree;
}

// --- client input for apply ----------------------------------------------------------

/**
 * Rebuilds a PreviewSense from the client's apply body: content fields go
 * through the same sanitizers as AI output; decision / selection are
 * re-validated later against the DB (senseApply.ts).
 */
export function sanitizeClientSense(raw: unknown, index: number): PreviewSense | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ref = str(r.ref, 20) || `c${index + 1}`;
  const base = sanitizeSense({ ...r, constructions: [] }, ref);
  if (!base) return null;
  const rawConstructions = Array.isArray(r.constructions) ? r.constructions : [];
  const constructions: PreviewConstruction[] = [];
  rawConstructions.slice(0, LIMITS.constructionsPerSense + 4).forEach((rc, j) => {
    if (!rc || typeof rc !== 'object') return;
    const cr = rc as Record<string, unknown>;
    const cref = str(cr.ref, 20) || `${ref}c${j + 1}`;
    const c = sanitizeConstruction(cr, cref);
    if (!c) return;
    const examples = sanitizeExamples(cr.examples, LIMITS.examplesPerConstruction + 2);
    const pc = toPreviewConstruction({ ...c, examples }, cref, asClientStatus(cr.validation));
    const d = (cr.decision ?? {}) as Record<string, unknown>;
    pc.decision = {
      type: (DECISION_SET.has(String(d.type)) ? d.type : 'REQUIRES_REVIEW') as Decision,
      existing_usage_id: typeof d.existing_usage_id === 'string' && d.existing_usage_id ? d.existing_usage_id : null,
      existing_label: null,
      existing_pattern: null,
      relation_type: typeof d.relation_type === 'string' && d.relation_type ? (d.relation_type as RelationType) : null,
      reason_ko: str(d.reason_ko, 300),
    };
    pc.selected = cr.selected === true;
    pc.validation.reason_ko = str((cr.validation as Record<string, unknown> | undefined)?.reason_ko, 300);
    constructions.push(pc);
  });
  const ps = toPreviewSense({ ...base, constructions: [] }, ref, asClientStatus(r.validation));
  ps.constructions = constructions;
  const d = (r.decision ?? {}) as Record<string, unknown>;
  const type = ['ADD_SENSE', 'MATCH_EXISTING', 'REQUIRES_REVIEW', 'REJECT_INVALID'].includes(String(d.type)) ? (d.type as SenseDecision['type']) : 'REQUIRES_REVIEW';
  ps.decision = { type, existing_sense_id: typeof d.existing_sense_id === 'string' && d.existing_sense_id ? d.existing_sense_id : null, existing_meaning_ko: null, reason_ko: str(d.reason_ko, 300) };
  ps.selected = r.selected === true;
  ps.validation.reason_ko = str((r.validation as Record<string, unknown> | undefined)?.reason_ko, 300);
  return ps;
}

const DECISION_SET = new Set<string>(['ADD_EXAMPLE', 'ADD_CONSTRUCTION', 'ADD_SENSE', 'LINK_RELATED', 'UPDATE_EXISTING', 'SKIP_DUPLICATE', 'REQUIRES_REVIEW', 'REJECT_INVALID']);
const VALIDATION_SET = new Set<string>(['VALID', 'CORRECTED', 'ADDED', 'RECLASSIFIED', 'RESTORED', 'UNCERTAIN', 'INVALID']);
function asClientStatus(v: unknown): ValidationStatus {
  const s = (v as { status?: unknown } | undefined)?.status;
  return VALIDATION_SET.has(String(s)) ? (s as ValidationStatus) : 'UNCERTAIN';
}

