// Real-model test of Simulation orale "Expressions variées" (role-play
// application examples). Nothing is mocked: every call goes to OpenAI.
//
// Pipelines
//   v3  the pipeline before 2026-12-12 round 2 (snapshot in data-private/eval/v3-snapshot):
//       profile written inside the first generation call, 0-100 score review, frame-label dedupe
//   v4  today's code (supabase/functions/_shared): shared usage profile built once per
//       expression (build model + cross-check model), generation and review both follow it,
//       checklist review with independent translation, translation-only fixes, no frame dedupe
//
// Suites (--suite, comma separated)
//   compare   model combinations A-E... on representative expressions (small)
//   full      one combination on the 18 test expressions x A2/B1/B2
//   heldout   one combination (+ A as baseline) on NEW expressions never used to design prompts
//   reviewer  v3 and v4 reviewers on the labelled benchmark (scripts/eval-data/reviewerBenchmark.ts)
// Every generated sentence the review saw is judged by a separate model
// (--judge, default gpt-6.2-sol). The judge is an AI too: its verdicts are
// estimates, never a native-speaker or dictionary check.
//
// Key: OPENAI_API_KEY in the environment or .env.eval.local (git-ignored), never printed.
//   npx tsx scripts/eval-roleplay-examples.ts --suite compare
//   npx tsx scripts/eval-roleplay-examples.ts --suite full,heldout,reviewer --combo E2
//   npx tsx scripts/eval-roleplay-examples.ts --dry-run
// Output: data-private/eval/roleplay2-<suite>-<timestamp>.{md,csv,json}
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as V4R from '../supabase/functions/_shared/exampleReview';
import * as V4G from '../supabase/functions/_shared/roleplay';
import { chatBody, costUsd, type ReasoningEffort } from '../supabase/functions/_shared/openaiChat';
import {
  USAGE_PROFILE_CHECK_SCHEMA,
  USAGE_PROFILE_SCHEMA,
  USAGE_PROFILE_VERSION,
  buildVerifiedUsageProfile,
  profileBrief,
  usageCacheKey,
  type ProfileProvenance,
  type UsageProfile,
} from '../supabase/functions/_shared/usageProfile';
import { REVIEWER_BENCHMARK, type BenchItem } from './eval-data/reviewerBenchmark';

// ---- configuration ----------------------------------------------------------

const UPPER = 'gpt-6.1-terra';
const PROFILE_MODEL = 'gpt-4.1';
const PROFILE_CHECK_MODEL = 'gpt-6.1-terra';

interface Combo {
  id: string;
  pipeline: 'v3' | 'v4';
  gen: string;
  rev: string;
  label: string;
}
const COMBOS: Combo[] = [
  { id: 'A', pipeline: 'v3', gen: 'gpt-4o-mini', rev: 'gpt-4o-mini', label: '기존: 경량 생성 + 경량 검수 (v3)' },
  { id: 'B', pipeline: 'v3', gen: 'gpt-4o-mini', rev: UPPER, label: `경량 생성 + 상위(${UPPER}) 검수 (v3)` },
  { id: 'C', pipeline: 'v3', gen: UPPER, rev: 'gpt-4o-mini', label: `상위(${UPPER}) 생성 + 경량 검수 (v3)` },
  { id: 'D', pipeline: 'v3', gen: UPPER, rev: UPPER, label: `상위 생성 + 상위 검수 (v3)` },
  { id: 'E', pipeline: 'v4', gen: 'gpt-4o-mini', rev: 'gpt-4o-mini', label: '용법 데이터 + 경량 생성 + 규칙(체크리스트) 검수 (v4, gpt-4o-mini)' },
  { id: 'E2', pipeline: 'v4', gen: 'gpt-6-luna', rev: 'gpt-6-luna', label: 'v4, gpt-6-luna 생성·검수' },
  { id: 'E3', pipeline: 'v4', gen: 'gpt-6-luna', rev: UPPER, label: `v4, gpt-6-luna 생성 + ${UPPER} 검수` },
  { id: 'E4', pipeline: 'v4', gen: 'gpt-4.1-mini', rev: 'gpt-4.1-mini', label: 'v4, gpt-4.1-mini 생성·검수' },
];

interface Expr {
  fr: string;
  structure: string;
  ko: string;
}
export const EXPRESSIONS: Expr[] = [
  { fr: "s'accompagner de", structure: "s'accompagner de + groupe nominal (GN)", ko: '~이 따르다, 수반되다' },
  { fr: 'accompagner', structure: 'accompagner qqn (quelque part)', ko: '~와 동행하다, 데려다주다' },
  { fr: 'apporter', structure: 'apporter qqch (à qqn)', ko: '(물건을) 가져오다' },
  { fr: 'emporter', structure: 'emporter qqch', ko: '(물건을) 가지고 가다' },
  { fr: 'amener', structure: 'amener qqn (quelque part)', ko: '(사람을) 데려오다, 데려가다' },
  { fr: 'emmener', structure: 'emmener qqn (quelque part)', ko: '(사람을) 데리고 가다' },
  { fr: 'avoir beau', structure: 'avoir beau + infinitif', ko: '아무리 ~해도' },
  { fr: 'tenir à', structure: 'tenir à + GN / infinitif / ce que + subjonctif', ko: '~을 소중히 여기다, 꼭 ~하고 싶다' },
  { fr: 'manquer de', structure: 'manquer de + nom (sans article)', ko: '~이 부족하다' },
  { fr: 'manquer à', structure: 'qqn/qqch manque à qqn', ko: '(누가) ~을 그리워하다' },
  { fr: 'se rendre compte de', structure: 'se rendre compte de + GN', ko: '~을 깨닫다' },
  { fr: 'profiter de', structure: 'profiter de + GN (pour + infinitif)', ko: '~을 이용하다, 누리다' },
  { fr: 'prendre en charge', structure: 'prendre en charge qqn / qqch', ko: '~을 맡다, 부담하다' },
  { fr: 'depuis', structure: 'depuis + durée / date (action qui continue)', ko: '~부터, ~째' },
  { fr: 'il y a', structure: 'il y a + durée (moment passé)', ko: '~ 전에' },
  { fr: 'pendant', structure: 'pendant + durée (durée délimitée)', ko: '~ 동안' },
  { fr: 'se souvenir de', structure: 'se souvenir de + GN / infinitif passé', ko: '~을 기억하다' },
  { fr: 'se rappeler', structure: 'se rappeler + GN / que + indicatif', ko: '~을 기억하다, 떠올리다' },
];
/** never used while designing prompts or profiles */
export const HELDOUT: Expr[] = [
  { fr: 'se passer de', structure: 'se passer de + GN / infinitif', ko: '~ 없이 지내다' },
  { fr: "s'attendre à", structure: "s'attendre à + GN / infinitif / ce que + subjonctif", ko: '~을 예상하다' },
  { fr: 'en vouloir à', structure: 'en vouloir à qqn (de + infinitif)', ko: '~을 원망하다, ~에게 화가 나 있다' },
  { fr: 'avoir du mal à', structure: 'avoir du mal à + infinitif', ko: '~하기가 힘들다' },
  { fr: 'se servir de', structure: 'se servir de + GN', ko: '~을 사용하다' },
  { fr: 'à force de', structure: 'à force de + infinitif / nom', ko: '~을 거듭한 끝에' },
  { fr: 'faire exprès de', structure: 'faire exprès de + infinitif', ko: '일부러 ~하다' },
  { fr: "s'en sortir", structure: "s'en sortir", ko: '(어려움을) 헤쳐 나가다' },
];
const REPRESENTATIVE = ["s'accompagner de", 'manquer à', 'avoir beau', 'depuis', 'tenir à', 'apporter'];
const LEVELS = ['A2', 'B1', 'B2'];
const TOPICS = ['hôpital / clinique', 'travail', 'logement', 'banque / finances', 'école', 'magasin / achats', 'famille', 'services publics', 'voyage', 'santé'];
const COUNT = 5;
const DIR = join(process.cwd(), 'data-private', 'eval');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function apiKey(): string {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = join(process.cwd(), '.env.eval.local');
  if (existsSync(file)) {
    const m = /^\s*OPENAI_API_KEY\s*=\s*(.+)$/m.exec(readFileSync(file, 'utf8'));
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  console.error('OPENAI_API_KEY가 없습니다 (.env.eval.local).');
  process.exit(1);
}

// ---- calls -----------------------------------------------------------------

interface CallRec {
  kind: 'profile_build' | 'profile_check' | 'profile_audit' | 'generate' | 'review' | 'judge' | 'bench';
  model: string;
  round?: number;
  asked?: number;
  ms: number;
  inT: number;
  outT: number;
  reasoningT: number;
  cost: number;
  error?: string;
}

let KEY = '';
async function call(rec: Omit<CallRec, 'ms' | 'inT' | 'outT' | 'reasoningT' | 'cost'>, log: CallRec[], o: { system: string; user: string; schema: unknown; name: string; maxTokens: number; effort?: ReasoningEffort }): Promise<any> {
  const t0 = Date.now();
  const entry: CallRec = { ...rec, ms: 0, inT: 0, outT: 0, reasoningT: 0, cost: 0 };
  log.push(entry);
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(chatBody({ model: rec.model, ...o })),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 2500 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`openai_http_${res.status}: ${(await res.text()).slice(0, 200)}`);
      const p = await res.json();
      const choice = p.choices?.[0];
      entry.inT += p.usage?.prompt_tokens ?? 0;
      entry.outT += p.usage?.completion_tokens ?? 0;
      entry.reasoningT += p.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      entry.cost = costUsd(rec.model, entry.inT, entry.outT);
      if (choice?.finish_reason !== 'stop') throw new Error(`output_truncated: finish_reason=${choice?.finish_reason}`);
      return JSON.parse(choice.message.content);
    }
  } catch (err) {
    entry.error = String(err).slice(0, 300);
    throw err;
  } finally {
    entry.ms = Date.now() - t0;
  }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

// ---- shared usage profiles (like the expression_usage_profiles table) -------

interface StoredProfile {
  expression: string;
  profile: UsageProfile;
  provenance: ProfileProvenance;
  build: CallRec[];
  audit?: { issues: { path: string; problem_ko: string; severity: string }[]; verdict: string };
}
const PROFILE_FILE = join(DIR, `profiles-${USAGE_PROFILE_VERSION}.json`);
const profiles: Record<string, StoredProfile> = existsSync(PROFILE_FILE) ? JSON.parse(readFileSync(PROFILE_FILE, 'utf8')) : {};
const building = new Map<string, Promise<StoredProfile | null>>();

const AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['accurate', 'minor_issues', 'major_issues'] },
    issues: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, problem_ko: { type: 'string' }, severity: { type: 'string', enum: ['major', 'minor'] } }, required: ['path', 'problem_ko', 'severity'], additionalProperties: false } },
  },
  required: ['verdict', 'issues'],
  additionalProperties: false,
};

async function getProfile(expressionFr: string, judgeModel: string): Promise<StoredProfile | null> {
  const key = usageCacheKey(expressionFr);
  if (profiles[key]) return profiles[key];
  if (!building.has(key)) {
    building.set(
      key,
      (async () => {
        const log: CallRec[] = [];
        const out = await buildVerifiedUsageProfile({
          expressionFr,
          model: PROFILE_MODEL,
          checkModel: PROFILE_CHECK_MODEL,
          build: (system, user) => call({ kind: 'profile_build', model: PROFILE_MODEL }, log, { system, user, schema: USAGE_PROFILE_SCHEMA, name: 'usage_profile', maxTokens: 5000 }),
          check: (system, user) => call({ kind: 'profile_check', model: PROFILE_CHECK_MODEL }, log, { system, user, schema: USAGE_PROFILE_CHECK_SCHEMA, name: 'usage_profile_check', maxTokens: 6000 }),
        });
        if (!out) return null;
        // eval only: a third model audits the stored profile (cache accuracy check; production does not do this)
        let audit: StoredProfile['audit'];
        try {
          audit = await call({ kind: 'profile_audit', model: judgeModel }, log, {
            system: 'You are a strict French lexicographer (standard and Québec French). Audit this usage profile written by AI for Korean-speaking learners: false rules, wrong subject/complement conditions, error patterns that are actually correct French, missing frequent senses, wrong register, Korean definitions that mistranslate. Report only real problems. Output JSON only.',
            user: JSON.stringify({ expression_fr: expressionFr, profile: out.profile }),
            schema: AUDIT_SCHEMA,
            name: 'profile_audit',
            maxTokens: 3000,
            effort: 'medium',
          });
        } catch {
          audit = undefined;
        }
        const sp: StoredProfile = { expression: expressionFr, profile: out.profile, provenance: out.provenance, build: log, audit };
        profiles[key] = sp;
        writeFileSync(PROFILE_FILE, JSON.stringify(profiles, null, 2));
        return sp;
      })().catch((err) => {
        console.log(`[profile] ${expressionFr}: ERROR ${String(err).slice(0, 120)}`);
        return null;
      })
    );
  }
  return building.get(key)!;
}

// ---- generation pipelines ---------------------------------------------------

export interface CandidateRow {
  round: number;
  fr: string;
  ko: string;
  ko_original?: string;
  structure_fr: string;
  cefr_level: string;
  sense_id?: string;
  decision: 'shown' | 'rejected' | 'filtered' | 'passed_not_needed';
  reviewStatus?: string;
  reviewReason?: string;
  reviewDetail?: unknown;
  judge?: JudgeItem;
}
interface RequestResult {
  suite: string;
  combo: string;
  expression: string;
  level: string;
  topic: string;
  calls: CallRec[];
  wallMs: number;
  regenerations?: number;
  truncationRetries?: number;
  shown: number;
  candidates: CandidateRow[];
  topicFit?: unknown;
  error?: string;
}

type V3Mod = { R: any; G: any };
let v3: V3Mod | null = null;
async function loadV3(): Promise<V3Mod> {
  if (v3) return v3;
  const d = join(DIR, 'v3-snapshot');
  v3 = { R: await import(pathToFileURL(join(d, 'exampleReview.ts')).href), G: await import(pathToFileURL(join(d, 'roleplay.ts')).href) };
  return v3;
}
const v3ProfileCache = new Map<string, unknown>(); // v3 caches the in-generation profile per combo+expression

async function runRequest(suite: string, combo: Combo, e: Expr, level: string, topic: string, judgeModel: string): Promise<RequestResult> {
  const calls: CallRec[] = [];
  const candidates: CandidateRow[] = [];
  const base = { suite, combo: combo.id, expression: e.fr, level, topic, calls, candidates };
  let round = 0;
  let first: any = null;
  const t0 = Date.now();
  try {
    if (combo.pipeline === 'v4') {
      const sp = await getProfile(e.fr, judgeModel); // shared cache: built before the timed request, like production after the first learner
      const t1 = Date.now();
      const kinds = Object.fromEntries((sp?.profile.error_patterns ?? []).map((p) => [p.pattern_id, p.kind]));
      const result = await V4R.runValidatedExamples({
        target: COUNT,
        expression: e.fr,
        model: combo.rev,
        patternKinds: kinds,
        canContinue: () => Date.now() - t1 < 100_000,
        generate: async (need, kept, rejected) => {
          if (first !== null) round++;
          const out = await call({ kind: 'generate', model: combo.gen, round, asked: need }, calls, {
            system: V4G.EXAMPLES_SYSTEM_PROMPT,
            user: V4G.buildExamplesPrompt({ expressionFr: e.fr, structure: e.structure, sourceSentence: null, meaningKo: e.ko, level, topics: [topic], count: need, avoid: kept.map((k) => k.text_fr), withContrast: false, profileText: sp ? profileBrief(sp.profile) : null, rejected: rejected.filter((r) => r.status !== 'filtered') }),
            schema: V4G.EXAMPLES_SCHEMA,
            name: 'roleplay_examples',
            maxTokens: 4500,
          });
          if (first === null) first = out;
          return out.examples ?? [];
        },
        review: async (cands, kept) => {
          const raw = await call({ kind: 'review', model: combo.rev, round }, calls, {
            system: V4R.REVIEW_SYSTEM_PROMPT,
            user: V4R.buildReviewUserMessage({ meaningKo: e.ko, construction: e.structure, profileText: sp ? profileBrief(sp.profile, { forReview: true }) : null, candidates: cands, existing: kept.map((k) => k.text_fr) }),
            schema: V4R.REVIEW_SCHEMA,
            name: 'example_review',
            maxTokens: 5000,
          });
          const verdicts = V4R.normalizeVerdicts(raw, cands.length);
          cands.forEach((c, i) => {
            const a = V4R.acceptance(verdicts[i], kinds);
            candidates.push({
              round,
              fr: c.text_fr,
              ko: a.fixedKo ?? c.text_ko,
              ko_original: a.fixedKo ? c.text_ko : undefined,
              structure_fr: c.structure_fr ?? '',
              cefr_level: c.cefr_level ?? '',
              sense_id: verdicts[i].sense_id,
              decision: a.accepted ? 'passed_not_needed' : 'rejected',
              reviewStatus: a.status,
              reviewReason: V4R.fallbackReason(verdicts[i], a.status),
              reviewDetail: { checks: verdicts[i].checks, pattern_hits: verdicts[i].pattern_hits, ko_independent: verdicts[i].ko_independent, uncertain: verdicts[i].uncertain, duplicate_of: verdicts[i].duplicate_of },
            });
          });
          return raw;
        },
      });
      for (const r of result.rejected.filter((x) => x.status === 'filtered')) candidates.push({ round: r.round ?? 0, fr: r.text_fr, ko: r.text_ko ?? '', structure_fr: '', cefr_level: '', decision: 'filtered', reviewReason: r.reason_ko });
      for (const x of result.examples) {
        const row = candidates.find((c) => c.fr === x.text_fr && c.decision === 'passed_not_needed');
        if (row) row.decision = 'shown';
      }
      return { ...base, wallMs: Date.now() - t1, regenerations: result.regenerations, truncationRetries: result.truncationRetries, shown: result.examples.length, topicFit: first?.topic_fit };
    }
    // ---- v3 (snapshot) ----
    const { R, G } = await loadV3();
    const cacheKey = `${combo.id}|${e.fr}`;
    const cached = v3ProfileCache.get(cacheKey);
    const result = await R.runValidatedExamples({
      target: COUNT,
      expression: e.fr,
      model: combo.rev,
      canContinue: () => Date.now() - t0 < 100_000,
      generate: async (need: number, kept: any[], rejected: any[]) => {
        const isFirst = first === null;
        if (!isFirst) round++;
        const withProfile = isFirst && !cached;
        const out = await call({ kind: 'generate', model: combo.gen, round, asked: need }, calls, {
          system: G.EXAMPLES_SYSTEM_PROMPT,
          user: G.buildExamplesPrompt({ expressionFr: e.fr, structure: e.structure, sourceSentence: null, meaningKo: e.ko, level, topics: [topic], avoid: kept.map((k: any) => k.text_fr), count: need, withContrast: false, keptFrames: kept.map((k: any) => k.structure_fr).filter(Boolean), rejected: rejected.filter((r: any) => r.status !== 'filtered'), profile: withProfile ? undefined : cached ?? first?.profile ?? undefined }),
          schema: G.examplesSchema(withProfile),
          name: 'roleplay_examples',
          maxTokens: 6000,
        });
        if (isFirst) first = out;
        return out.examples ?? [];
      },
      review: async (cands: any[], kept: any[]) => {
        const raw = await call({ kind: 'review', model: combo.rev, round }, calls, {
          system: R.REVIEW_SYSTEM_PROMPT,
          user: R.buildReviewUserMessage({ meaningKo: e.ko, construction: e.structure, candidates: cands, existing: kept.map((k: any) => k.text_fr) }),
          schema: R.REVIEW_SCHEMA,
          name: 'example_review',
          maxTokens: 4000,
        });
        const verdicts = R.normalizeVerdicts(raw, cands.length);
        cands.forEach((c: any, i: number) => {
          const a = R.acceptance(verdicts[i]);
          candidates.push({ round, fr: c.text_fr, ko: a.fixedKo ?? c.text_ko, ko_original: a.fixedKo ? c.text_ko : undefined, structure_fr: c.structure_fr ?? '', cefr_level: c.cefr_level ?? '', decision: a.accepted ? 'passed_not_needed' : 'rejected', reviewStatus: a.status, reviewReason: verdicts[i].reason_ko, reviewDetail: { scores: verdicts[i].scores } });
        });
        return raw;
      },
    });
    if (!cached && first?.profile) v3ProfileCache.set(cacheKey, first.profile);
    for (const r of result.rejected.filter((x: any) => x.status === 'filtered')) candidates.push({ round: 0, fr: r.text_fr, ko: '', structure_fr: '', cefr_level: '', decision: 'filtered', reviewReason: r.reason_ko });
    for (const x of result.examples) {
      const row = candidates.find((c) => c.fr === x.text_fr && c.decision === 'passed_not_needed');
      if (row) row.decision = 'shown';
    }
    return { ...base, wallMs: Date.now() - t0, regenerations: result.regenerations, shown: result.examples.length, topicFit: first?.topic_fit };
  } catch (err) {
    return { ...base, wallMs: Date.now() - t0, shown: 0, error: String(err).slice(0, 300) };
  }
}

// ---- judge --------------------------------------------------------------------

export interface JudgeItem {
  index: number;
  grammar_ok: boolean;
  meaning_ok: boolean;
  normative_issue: boolean;
  naturalness: number;
  collocation_ok: boolean;
  preposition_ok: boolean;
  usable_ok: boolean;
  translation_ok: boolean;
  cefr_ok: boolean;
  quebec_ok: boolean;
  memorize_ok: boolean;
  uncertain: boolean;
  rationale_ko: string;
}
const B = { type: 'boolean' };
const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          grammar_ok: B,
          meaning_ok: { type: 'boolean', description: 'the key expression is used with one of its real senses and constructions' },
          normative_issue: { type: 'boolean', description: 'only a usage disputed by grammarians but common in speech (not a plain error)' },
          naturalness: { type: 'integer', description: '1-5; 5 = a native would say exactly this; 3 = understandable but not what a native says' },
          collocation_ok: B,
          preposition_ok: B,
          usable_ok: B,
          translation_ok: { type: 'boolean', description: 'the Korean says what the French says (who/what, direction, time, negation)' },
          cefr_ok: B,
          quebec_ok: B,
          memorize_ok: { type: 'boolean', description: 'a learner can memorize it and say it as is' },
          uncertain: { type: 'boolean', description: 'you are not sure of your verdict' },
          rationale_ko: { type: 'string' },
        },
        required: ['index', 'grammar_ok', 'meaning_ok', 'normative_issue', 'naturalness', 'collocation_ok', 'preposition_ok', 'usable_ok', 'translation_ok', 'cefr_ok', 'quebec_ok', 'memorize_ok', 'uncertain', 'rationale_ko'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

async function judgeRequest(r: RequestResult, model: string, log: CallRec[]): Promise<void> {
  const rows = r.candidates.filter((c) => c.decision !== 'filtered' && c.fr);
  if (!rows.length) return;
  const e = [...EXPRESSIONS, ...HELDOUT].find((x) => x.fr === r.expression)!;
  const system = `You are a strict but fair native French linguist (Québec and France) and FLE examiner. Judge each sentence on its own, for a Korean-speaking learner who will memorize it and say it in real conversations in Québec. Key expression: "${e.fr}" (${e.structure}; learner's gloss: ${e.ko}); any real sense of the expression is acceptable. A grammatical sentence natives would not say gets naturalness ≤ 3. Do not flag a construction that is correct in standard French (e.g. in another sense, with a negation, with a past reference point); when unsure, set uncertain=true instead of flagging. Normative issues (disputed by grammarians, common in speech) go in normative_issue, not in grammar_ok. rationale_ko: Korean, 1-2 sentences, always. Output JSON only.`;
  for (let i = 0; i < rows.length; i += 8) {
    const batch = rows.slice(i, i + 8);
    try {
      const out = await call({ kind: 'judge', model }, log, { system, user: JSON.stringify({ sentences: batch.map((c, k) => ({ index: k + 1, fr: c.fr, ko: c.ko, cefr_level: c.cefr_level })) }), schema: JUDGE_SCHEMA, name: 'judge', maxTokens: 4000, effort: 'medium' });
      for (const it of (out.items ?? []) as JudgeItem[]) if (batch[it.index - 1]) batch[it.index - 1].judge = it;
    } catch (err) {
      console.log(`[judge] ${r.combo} ${r.expression} ${r.level}: ERROR ${String(err).slice(0, 100)}`);
    }
  }
}

const serious = (j: JudgeItem) => !j.grammar_ok || !j.meaning_ok;
const problem = (j: JudgeItem) => serious(j) || j.naturalness <= 3 || !j.translation_ok || !j.preposition_ok || j.normative_issue;
const judgeFlags = (j: JudgeItem) =>
  [!j.grammar_ok && '문법', !j.meaning_ok && '의미', j.normative_issue && '규범', j.naturalness <= 3 && `자연 ${j.naturalness}`, !j.collocation_ok && '결합', !j.preposition_ok && '전치사', !j.translation_ok && '번역', !j.usable_ok && '실사용', !j.cefr_ok && 'CEFR', !j.quebec_ok && '퀘벡', !j.memorize_ok && '암기X', j.uncertain && '판정불확실'].filter(Boolean).join(', ');

// ---- reviewer benchmark ------------------------------------------------------

interface BenchResult {
  reviewer: string;
  run: number;
  item: BenchItem;
  status: string;
  accepted: boolean;
  fixedKo: string | null;
  reason: string;
}

async function runBench(reviewers: { id: string; pipeline: 'v3' | 'v4'; model: string }[], runs: number, judgeModel: string, log: CallRec[]): Promise<BenchResult[]> {
  const out: BenchResult[] = [];
  const byExpr = new Map<string, BenchItem[]>();
  for (const b of REVIEWER_BENCHMARK) byExpr.set(b.expression, [...(byExpr.get(b.expression) ?? []), b]);
  const all = [...EXPRESSIONS, ...HELDOUT];
  for (const rv of reviewers) {
    for (let run = 1; run <= runs; run++) {
      const groups = [...byExpr.entries()];
      const res = await pool(groups, 4, async ([expr, items]) => {
        const e = all.find((x) => x.fr === expr)!;
        // a different order per run
        const batch = run % 2 ? [...items] : [...items].reverse();
        try {
          if (rv.pipeline === 'v4') {
            const sp = await getProfile(expr, judgeModel);
            const kinds = Object.fromEntries((sp?.profile.error_patterns ?? []).map((p) => [p.pattern_id, p.kind]));
            const raw = await call({ kind: 'bench', model: rv.model }, log, { system: V4R.REVIEW_SYSTEM_PROMPT, user: V4R.buildReviewUserMessage({ meaningKo: e.ko, construction: e.structure, profileText: sp ? profileBrief(sp.profile, { forReview: true }) : null, candidates: batch.map((b) => ({ text_fr: b.fr, text_ko: b.ko, expression: expr })) }), schema: V4R.REVIEW_SCHEMA, name: 'example_review', maxTokens: 5000 });
            const v = V4R.normalizeVerdicts(raw, batch.length);
            return batch.map((item, i) => {
              const a = V4R.acceptance(v[i], kinds);
              return { reviewer: rv.id, run, item, status: a.status, accepted: a.accepted, fixedKo: a.fixedKo, reason: V4R.fallbackReason(v[i], a.status) };
            });
          }
          const { R } = await loadV3();
          const raw = await call({ kind: 'bench', model: rv.model }, log, { system: R.REVIEW_SYSTEM_PROMPT, user: R.buildReviewUserMessage({ meaningKo: e.ko, construction: e.structure, candidates: batch.map((b) => ({ text_fr: b.fr, text_ko: b.ko, expression: expr })) }), schema: R.REVIEW_SCHEMA, name: 'example_review', maxTokens: 4000 });
          const v = R.normalizeVerdicts(raw, batch.length);
          return batch.map((item, i) => {
            const a = R.acceptance(v[i]);
            return { reviewer: rv.id, run, item, status: a.status, accepted: a.accepted, fixedKo: a.fixedKo, reason: v[i].reason_ko };
          });
        } catch (err) {
          return batch.map((item) => ({ reviewer: rv.id, run, item, status: 'error', accepted: false, fixedKo: null, reason: String(err).slice(0, 100) }));
        }
      });
      out.push(...res.flat());
    }
  }
  return out;
}

function benchScore(rs: BenchResult[]) {
  const by = (l: string) => rs.filter((r) => r.item.label === l);
  const ok = by('ok');
  const bad = rs.filter((r) => ['grammar', 'meaning', 'unnatural'].includes(r.item.label));
  const tr = by('translation');
  return {
    okN: ok.length,
    falseReject: ok.filter((r) => !r.accepted).length,
    badN: bad.length,
    falseAccept: bad.filter((r) => r.accepted).length,
    trN: tr.length,
    trPassedUnchanged: tr.filter((r) => r.accepted && !r.fixedKo).length,
    trFixed: tr.filter((r) => r.accepted && r.fixedKo).length,
    trFrenchDiscarded: tr.filter((r) => !r.accepted).length,
    normN: by('normative').length,
    normPassed: by('normative').filter((r) => r.accepted).length,
    okKoChanged: ok.filter((r) => r.accepted && r.fixedKo).length,
  };
}

// ---- report ----------------------------------------------------------------

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—');
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pctl = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const esc = (x: unknown) => String(x ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const prodCalls = (r: RequestResult) => r.calls.filter((c) => c.kind === 'generate' || c.kind === 'review');

function stats(rs: RequestResult[]) {
  const ok = rs.filter((r) => !r.error);
  const shown = ok.flatMap((r) => r.candidates.filter((c) => c.decision === 'shown'));
  const judged = shown.filter((c) => c.judge);
  const reviewed = ok.flatMap((r) => r.candidates.filter((c) => c.reviewStatus));
  const r0 = reviewed.filter((c) => c.round === 0);
  const passed = reviewed.filter((c) => c.decision === 'shown' || c.decision === 'passed_not_needed');
  const rejected = reviewed.filter((c) => c.decision === 'rejected');
  const walls = ok.map((r) => r.wallMs);
  return {
    requests: rs.length,
    failed: rs.length - ok.length,
    short: ok.filter((r) => r.shown < COUNT).length,
    shown: shown.length,
    judged: judged.length,
    serious: judged.filter((c) => serious(c.judge!)).length,
    problem: judged.filter((c) => problem(c.judge!)).length,
    unnatural: judged.filter((c) => c.judge!.naturalness <= 3).length,
    translation: judged.filter((c) => !c.judge!.translation_ok).length,
    normative: judged.filter((c) => c.judge!.normative_issue).length,
    judgeUncertain: judged.filter((c) => c.judge!.uncertain).length,
    koFixed: shown.filter((c) => c.ko_original).length,
    firstPass: r0.length ? r0.filter((c) => c.decision !== 'rejected').length / r0.length : 0,
    r0n: r0.length,
    revFP: passed.filter((c) => c.judge && problem(c.judge)).length,
    passedN: passed.filter((c) => c.judge).length,
    revFN: rejected.filter((c) => c.judge && !problem(c.judge) && c.judge.naturalness >= 4 && !c.judge.uncertain).length,
    rejectedN: rejected.filter((c) => c.judge).length,
    avgCalls: avg(ok.map((r) => prodCalls(r).length)),
    twoCalls: ok.filter((r) => prodCalls(r).length <= 2).length,
    okN: ok.length,
    avgWall: avg(walls),
    p50: pctl(walls, 50),
    p95: pctl(walls, 95),
    maxWall: Math.max(0, ...walls),
    avgCost: avg(ok.map((r) => sum(prodCalls(r).map((c) => c.cost)))),
    avgIn: avg(ok.map((r) => sum(prodCalls(r).map((c) => c.inT)))),
    avgOut: avg(ok.map((r) => sum(prodCalls(r).map((c) => c.outT)))),
    genMs: avg(ok.flatMap((r) => r.calls.filter((c) => c.kind === 'generate').map((c) => c.ms))),
    revMs: avg(ok.flatMap((r) => r.calls.filter((c) => c.kind === 'review').map((c) => c.ms))),
    truncRetries: sum(ok.map((r) => r.truncationRetries ?? 0)),
    regenRequests: ok.filter((r) => (r.regenerations ?? 0) > 0).length,
  };
}

function report(o: { suites: string[]; gen: RequestResult[]; bench: BenchResult[]; judgeModel: string; judgeLog: CallRec[]; benchLog: CallRec[]; startedAt: string; usedProfiles: StoredProfile[] }): string {
  const L: string[] = [];
  const push = (s = '') => L.push(s);
  push(`# Expressions variées — 2차 개선 실제 모델 테스트 (${o.suites.join(', ')})`);
  push(`실행 ${o.startedAt} · 평가(judge) ${o.judgeModel} · 용법 프로필: 생성 ${PROFILE_MODEL} → 교차 검증 ${PROFILE_CHECK_MODEL} (${USAGE_PROFILE_VERSION})`);
  push(`> judge도 AI입니다. 판정은 추정이며 원어민 검증·사전 대조가 아닙니다. 가격: developers.openai.com/api/docs/pricing (2026-12-12 확인).`);

  const groups = [...new Set(o.gen.map((r) => `${r.suite}|${r.combo}`))];
  if (groups.length) {
    push(`\n## 1. 조합별 결과 (학습자에게 표시된 문장 기준 · 운영 호출만, judge·프로필 비용 제외)`);
    push(`| 시험 | 조합 | 요청 | 표시 | 심각(문법·의미) | 문제 전체 | 부자연 | 번역 오류 | 규범 | 최초 통과율 | 검수 FP(문제 통과) | 검수 FN(정상 거부) | 평균 호출 | 2회 이내 | 평균/P50/P95/최대 | 요청당 비용 | 실패 |`);
    push(`|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
    for (const g of groups) {
      const [suite, id] = g.split('|');
      const s = stats(o.gen.filter((r) => r.suite === suite && r.combo === id));
      const c = COMBOS.find((x) => x.id === id)!;
      push(
        `| ${suite} | ${id}: ${esc(c.label)} | ${s.requests} | ${s.shown} | ${s.serious} (${pct(s.serious, s.judged)}) | ${s.problem} (${pct(s.problem, s.judged)}) | ${pct(s.unnatural, s.judged)} | ${pct(s.translation, s.judged)} | ${pct(s.normative, s.judged)} | ${(100 * s.firstPass).toFixed(0)}% (${s.r0n}) | ${s.revFP}/${s.passedN} (${pct(s.revFP, s.passedN)}) | ${s.revFN}/${s.rejectedN} | ${s.avgCalls.toFixed(2)} | ${s.twoCalls}/${s.okN} | ${sec(s.avgWall)} / ${sec(s.p50)} / ${sec(s.p95)} / ${sec(s.maxWall)} | $${s.avgCost.toFixed(5)} | ${s.failed}${s.short ? ` (5개 미만 ${s.short})` : ''} |`
      );
    }
    push(`\n- 심각 = judge가 문법 오류 또는 의미·용법 오류로 판정. 문제 전체 = 심각 + 자연스러움 ≤ 3 + 번역 오류 + 전치사 + 규범 문제.`);
    push(`- 최초 통과율 = 첫 생성에서 검수에 들어간 후보 중 검수를 통과한 비율. 검수 FP/FN은 judge 판정과 비교한 값 (어느 쪽이 맞는지는 문장별 확인 필요).`);
    for (const g of groups) {
      const [suite, id] = g.split('|');
      const s = stats(o.gen.filter((r) => r.suite === suite && r.combo === id));
      push(`- ${suite}/${id}: 생성 호출 평균 ${sec(s.genMs)}, 검수 호출 평균 ${sec(s.revMs)}, 토큰 입력 ${Math.round(s.avgIn)} / 출력 ${Math.round(s.avgOut)}, 재생성 요청 ${s.regenRequests}/${s.okN}, 잘림 후 재시도 ${s.truncRetries}회, 번역만 수정 ${s.koFixed}문장, judge 불확실 ${s.judgeUncertain}`);
    }
  }

  if (o.usedProfiles.length) {
    push(`\n## 2. 용법 프로필 (공유 캐시) — 생성·검증 비용과 감사 결과`);
    push(`| 표현 | 상태 | 의미 수 | 오류 패턴 | 교차 검증 지적 | 확신도 | 감사(${o.judgeModel}) | 생성+검증 시간 | 비용 |\n|---|---|---|---|---|---|---|---|---|`);
    for (const p of o.usedProfiles) {
      const b = p.build.filter((c) => c.kind !== 'profile_audit');
      push(`| ${esc(p.expression)} | ${p.provenance.verification_status} | ${p.profile.senses.length} | ${p.profile.error_patterns.length} | ${p.provenance.check_issues.length} | ${p.provenance.check_confidence ?? '-'} | ${p.audit ? `${p.audit.verdict} (major ${p.audit.issues.filter((i) => i.severity === 'major').length})` : '없음'} | ${sec(sum(b.map((c) => c.ms)))} | $${sum(b.map((c) => c.cost)).toFixed(4)} |`);
    }
    push(`\n감사에서 지적된 major 문제:`);
    for (const p of o.usedProfiles) for (const i of p.audit?.issues.filter((x) => x.severity === 'major') ?? []) push(`- ${p.expression} · ${i.path}: ${i.problem_ko}`);
  }

  if (o.bench.length) {
    push(`\n## 3. 검수 AI 기준 문장 테스트 (라벨: AI 작성·출처 일부 확인, 원어민 검증 아님)`);
    push(`| 검수기 | 범위 | 정상 거부(FN) | 오류 통과(FP) | 잘못된 번역 그대로 통과 | 번역만 수정 | 번역 때문에 프랑스어 폐기 | 규범 문장 통과 | 정상 문장 번역 변경 |\n|---|---|---|---|---|---|---|---|---|`);
    for (const rv of [...new Set(o.bench.map((b) => b.reviewer))]) {
      for (const [scope, f] of [
        ['기존 표현', (b: BenchResult) => !b.item.heldOut],
        ['새 표현', (b: BenchResult) => !!b.item.heldOut],
      ] as const) {
        const s = benchScore(o.bench.filter((b) => b.reviewer === rv && f(b)));
        push(`| ${rv} | ${scope} | ${s.falseReject}/${s.okN} (${pct(s.falseReject, s.okN)}) | ${s.falseAccept}/${s.badN} (${pct(s.falseAccept, s.badN)}) | ${s.trPassedUnchanged}/${s.trN} (${pct(s.trPassedUnchanged, s.trN)}) | ${s.trFixed} | ${s.trFrenchDiscarded} | ${s.normPassed}/${s.normN} | ${s.okKoChanged} |`);
      }
    }
    push(`\n전체 판정:\n| 검수기 | 회차 | 라벨 | 표현 | 문장 | 한국어 | 결과 | 사유 |\n|---|---|---|---|---|---|---|---|`);
    for (const b of o.bench) push(`| ${b.reviewer} | ${b.run} | ${b.item.label}${b.item.heldOut ? ' (새)' : ''} | ${esc(b.item.expression)} | ${esc(b.item.fr)} | ${esc(b.item.ko)} | ${b.accepted ? (b.fixedKo ? `통과·번역 수정: ${esc(b.fixedKo)}` : '통과') : b.status} | ${esc(b.reason)} |`);
  }

  const acc = o.gen.filter((r) => r.expression === "s'accompagner de");
  if (acc.length) {
    push(`\n## 4. s'accompagner de — 모든 생성·검수 과정`);
    for (const r of acc) {
      push(`\n### ${r.suite}/${r.combo} · ${r.level} · ${r.topic} · 호출 ${prodCalls(r).length} · ${sec(r.wallMs)}${r.error ? ` · 오류 ${esc(r.error)}` : ''}`);
      for (const c of r.candidates) push(`- [${c.round}회차 ${c.decision}${c.reviewStatus ? `/${c.reviewStatus}` : ''}] ${c.fr} — ${c.ko}${c.ko_original ? ` (원래 번역: ${c.ko_original})` : ''}${c.reviewReason ? ` · 검수: ${c.reviewReason}` : ''}${c.judge ? ` · judge: ${judgeFlags(c.judge) || '문제 없음'} — ${c.judge.rationale_ko}` : ''}`);
    }
  }

  push(`\n## 5. 전체 문장 (생략 없음)`);
  push(`결정: shown=표시 · rejected=검수 거부 · passed_not_needed=통과했지만 순위 밖 · filtered=검수 전 탈락(중복·핵심 표현 누락)`);
  for (const r of o.gen) {
    push(`\n### ${r.suite}/${r.combo} · ${r.expression} · ${r.level} · ${r.topic} · ${sec(r.wallMs)} · 호출 ${prodCalls(r).length}${r.error ? ` · 오류: ${esc(r.error)}` : ''}`);
    push(`| 회차 | 결정 | 프랑스어 | 한국어 | 의미 | CEFR | 검수 | 검수 사유 | judge | judge 근거 |\n|---|---|---|---|---|---|---|---|---|---|`);
    for (const c of r.candidates) push(`| ${c.round} | ${c.decision} | ${esc(c.fr)} | ${esc(c.ko)}${c.ko_original ? ` (원래: ${esc(c.ko_original)})` : ''} | ${c.sense_id ?? ''} | ${c.cefr_level} | ${c.reviewStatus ?? ''} | ${esc(c.reviewReason)} | ${c.judge ? judgeFlags(c.judge) || '없음' : ''} | ${esc(c.judge?.rationale_ko)} |`);
  }

  const prodCost = sum(o.gen.flatMap((r) => prodCalls(r).map((c) => c.cost)));
  const profCost = sum(o.usedProfiles.flatMap((p) => p.build.filter((c) => c.kind !== 'profile_audit').map((c) => c.cost)));
  const auditCost = sum(o.usedProfiles.flatMap((p) => p.build.filter((c) => c.kind === 'profile_audit').map((c) => c.cost)));
  push(`\n## 비용\n운영과 같은 호출 $${prodCost.toFixed(4)} · 용법 프로필 생성+교차 검증 $${profCost.toFixed(4)} (표현당 1회, 이전 실행에서 만든 것 포함) · 프로필 감사(평가용) $${auditCost.toFixed(4)} · judge $${sum(o.judgeLog.map((c) => c.cost)).toFixed(4)} · 검수 벤치마크 $${sum(o.benchLog.map((c) => c.cost)).toFixed(4)}`);
  push(`\n## 미검증\n- 원어민 검토 없음 (생성·검수·judge 모두 AI)\n- 사전 자동 조회 없음 (기준 문장 라벨 일부만 BDL·CNRTL 확인)\n- Edge Function·DB를 거친 실제 응답 시간 미측정 (OpenAI 직접 호출)\n- 비교 카드 생성·검수 미포함`);
  return L.join('\n');
}

function toCsv(gen: RequestResult[], bench: BenchResult[]): string {
  const q = (x: unknown) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const head = ['kind', 'suite', 'combo', 'expression', 'level', 'topic', 'request_error', 'request_calls', 'request_ms', 'request_cost_usd', 'round', 'decision', 'fr', 'ko', 'ko_original', 'sense_id', 'cefr', 'review_status', 'review_reason', 'review_detail', 'judge_grammar_ok', 'judge_meaning_ok', 'judge_normative_issue', 'judge_naturalness', 'judge_collocation_ok', 'judge_preposition_ok', 'judge_usable_ok', 'judge_translation_ok', 'judge_cefr_ok', 'judge_quebec_ok', 'judge_memorize_ok', 'judge_uncertain', 'judge_rationale_ko'];
  const rows = [head.join(',')];
  for (const r of gen) {
    const pc = prodCalls(r);
    for (const c of r.candidates) {
      const j = c.judge;
      rows.push(['generated', r.suite, r.combo, r.expression, r.level, r.topic, r.error ?? '', pc.length, r.wallMs, sum(pc.map((x) => x.cost)).toFixed(6), c.round, c.decision, c.fr, c.ko, c.ko_original ?? '', c.sense_id ?? '', c.cefr_level, c.reviewStatus ?? '', c.reviewReason ?? '', JSON.stringify(c.reviewDetail ?? ''), j?.grammar_ok, j?.meaning_ok, j?.normative_issue, j?.naturalness, j?.collocation_ok, j?.preposition_ok, j?.usable_ok, j?.translation_ok, j?.cefr_ok, j?.quebec_ok, j?.memorize_ok, j?.uncertain, j?.rationale_ko].map(q).join(','));
    }
  }
  for (const b of bench) rows.push(['reviewer_benchmark', b.item.heldOut ? 'heldout' : 'test', b.reviewer, b.item.expression, '', '', '', '', '', '', b.run, `label:${b.item.label}`, b.item.fr, b.item.ko, '', '', '', b.accepted ? (b.fixedKo ? 'pass(ko fixed)' : 'pass') : b.status, b.reason, b.fixedKo ?? ''].map(q).join(','));
  return '﻿' + rows.join('\n');
}

// ---- main ------------------------------------------------------------------

async function main() {
  const suites = (arg('suite') ?? 'compare').split(',');
  const judgeModel = arg('judge') ?? 'gpt-6.2-sol';
  const comboIds = (arg('combos') ?? arg('combo') ?? (suites.includes('compare') ? COMBOS.map((c) => c.id).join(',') : 'E')).split(',');
  const combos = COMBOS.filter((c) => comboIds.includes(c.id));
  const runs = Number(arg('runs') ?? 2);
  const topicOf = (i: number, j: number) => TOPICS[(i * 3 + j) % TOPICS.length];

  const plan: { suite: string; combo: Combo; e: Expr; level: string; topic: string }[] = [];
  if (suites.includes('compare'))
    REPRESENTATIVE.forEach((fr, i) => {
      const e = EXPRESSIONS.find((x) => x.fr === fr)!;
      for (const [j, level] of ['B1', i % 2 ? 'A2' : 'B2'].entries()) for (const c of combos) plan.push({ suite: 'compare', combo: c, e, level, topic: topicOf(EXPRESSIONS.indexOf(e), j) });
    });
  if (suites.includes('full')) EXPRESSIONS.forEach((e, i) => LEVELS.forEach((level, j) => combos.forEach((c) => plan.push({ suite: 'full', combo: c, e, level, topic: topicOf(i, j) }))));
  if (suites.includes('heldout')) {
    const withA = [...combos, ...(combos.some((c) => c.id === 'A') ? [] : COMBOS.filter((c) => c.id === 'A'))];
    HELDOUT.forEach((e, i) => LEVELS.forEach((level, j) => withA.forEach((c) => plan.push({ suite: 'heldout', combo: c, e, level, topic: topicOf(i + 5, j) }))));
  }

  if (process.argv.includes('--dry-run')) {
    console.log(`suites ${suites.join(',')} · combos ${combos.map((c) => c.id).join(',')} · requests ${plan.length} · judge ${judgeModel} · bench ${REVIEWER_BENCHMARK.length} items (${REVIEWER_BENCHMARK.filter((b) => b.heldOut).length} held-out)`);
    console.log(`v4 generation prompt (no profile) ${V4G.buildExamplesPrompt({ expressionFr: 'tenir à', structure: null, sourceSentence: null, level: 'B1', topics: ['travail'], count: 7, avoid: [], withContrast: false }).length} chars · review system prompt ${V4R.REVIEW_SYSTEM_PROMPT.length} chars · cached profiles ${Object.keys(profiles).length}`);
    await loadV3();
    console.log('v3 snapshot loads');
    return;
  }
  KEY = apiKey();
  mkdirSync(DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  const judgeLog: CallRec[] = [];
  const benchLog: CallRec[] = [];

  // profiles first (shared cache), so request timings exclude the one-time build -- like production after the first learner
  const needProfiles = [...new Set(plan.filter((p) => p.combo.pipeline === 'v4').map((p) => p.e.fr))];
  if (suites.includes('reviewer')) for (const b of REVIEWER_BENCHMARK) if (!needProfiles.includes(b.expression)) needProfiles.push(b.expression);
  await pool(needProfiles, 4, async (fr) => {
    const t = Date.now();
    const had = !!profiles[usageCacheKey(fr)];
    const p = await getProfile(fr, judgeModel);
    if (!had) console.log(`[profile] ${fr}: ${p ? `${p.provenance.verification_status}, ${p.profile.senses.length} senses, ${p.profile.error_patterns.length} patterns, audit ${p.audit?.verdict ?? '-'}` : 'FAILED'} · ${sec(Date.now() - t)}`);
  });

  const gen = await pool(plan, 4, async (p) => {
    const r = await runRequest(p.suite, p.combo, p.e, p.level, p.topic, judgeModel);
    console.log(`[${p.suite}/${p.combo.id}] ${p.e.fr} ${p.level}: ${r.error ? `ERROR ${r.error.slice(0, 80)}` : `${r.shown}/${COUNT}`} · ${prodCalls(r).length} calls · ${sec(r.wallMs)}`);
    return r;
  });
  await pool(gen, 4, (r) => judgeRequest(r, judgeModel, judgeLog));

  const v4Reviewers = combos.filter((c) => c.pipeline === 'v4').map((c) => ({ id: `v4 ${c.rev}`, pipeline: 'v4' as const, model: c.rev }));
  const bench = suites.includes('reviewer')
    ? await runBench([{ id: 'v3 gpt-4o-mini', pipeline: 'v3', model: 'gpt-4o-mini' }, ...v4Reviewers.filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i)], runs, judgeModel, benchLog)
    : [];

  const usedProfiles = needProfiles.map((fr) => profiles[usageCacheKey(fr)]).filter(Boolean);
  const md = report({ suites, gen, bench, judgeModel, judgeLog, benchLog, startedAt, usedProfiles });
  console.log(md.split('\n## 4.')[0].split('\n전체 판정:')[0]);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = join(DIR, `roleplay2-${suites.join('+')}-${stamp}`);
  writeFileSync(`${base}.json`, JSON.stringify({ startedAt, suites, judgeModel, combos: COMBOS, gen, bench, judgeLog, benchLog, profiles: usedProfiles }, null, 2));
  writeFileSync(`${base}.md`, md);
  writeFileSync(`${base}.csv`, toCsv(gen, bench));
  console.log(`\nsaved: ${base}.{md,csv,json}`);
}

if (process.argv[1]?.includes('eval-roleplay-examples')) void main();
