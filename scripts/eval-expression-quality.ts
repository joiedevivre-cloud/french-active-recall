// Real-model quality check for the 8 reference expressions.
//
// Runs EXACTLY the app's pipelines against OpenAI (same prompts, strict JSON
// Schemas, model, token caps, filters and top-up loop -- all imported from
// supabase/functions/_shared, nothing copied):
//   A. 표현장 full detailed analysis (analyze-batch detailed) + example top-up
//   B. 표현장 "응용 예문만 재생성" (analyze-batch part=examples) + top-up
//   C. 역할극 "응용 예문" (roleplay action=examples): Generate -> independent
//      review -> regenerate (max 3) -> only passed sentences
// then checks every kept example two ways:
//   - rules (deterministic): the required préposition / construction is there,
//     the reflexive pronoun is there for verbes pronominaux, known wrong forms
//     are absent, structures are distinct, the Korean is Korean;
//   - a judge model (default gpt-4o): native naturalness, grammar, préposition,
//     pronoun position, mood, Korean translation, CEFR.
// Nothing is written to Supabase; no user data is read or sent.
//
// Key: OPENAI_API_KEY in the environment, or in the git-ignored
// .env.eval.local file (OPENAI_API_KEY=...).
//   npx tsx scripts/eval-expression-quality.ts                 # all 8, judge gpt-4o
//   npx tsx scripts/eval-expression-quality.ts --only "avoir beau" --judge none
//   npx tsx scripts/eval-expression-quality.ts --dry-run       # no call: rule checks self-test
// Output: summary on stdout + data-private/eval/quality-<timestamp>.json
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSystemPrompt } from '../supabase/functions/_shared/prompts/detailedAnalysis';
import { buildResponseSchema, computeMaxOutputTokens, DETAILED_RESULT_ITEM_SCHEMA } from '../supabase/functions/_shared/detailedAnalysisSchema';
import { PART_MAX_OUTPUT_TOKENS, buildPartSystemPrompt, collectDetailedExamples, partSchema } from '../supabase/functions/_shared/prompts/partialAnalysis';
import { EXAMPLES_SCHEMA, EXAMPLES_SYSTEM_PROMPT, buildExamplesPrompt } from '../supabase/functions/_shared/roleplay';
import { REVIEW_SCHEMA, REVIEW_SYSTEM_PROMPT, buildReviewUserMessage, runValidatedExamples, type GeneratedExample } from '../supabase/functions/_shared/exampleReview';
import { sameSkeleton } from '../supabase/functions/_shared/exampleQuality';

// gpt-4o-mini / gpt-4o, USD per 1M tokens
const PRICE: Record<string, { input: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
};

const R = String.raw;
const REFL = R`(?:\b(?:me|te|se|nous|vous)\s+(?:y\s+|en\s+)?|\b[mts]'(?:y\s+)?|\b[mts]['’]y\s+)`;

export interface Case {
  expression: string;
  structure: string;
  sentence: string;
  /** every regex must match each example (normalized lowercase, ' apostrophes) */
  requires: { label: string; re: RegExp }[];
  /** none may match */
  wrong: { label: string; re: RegExp }[];
}

export const CASES: Case[] = [
  {
    expression: 'se lancer dans',
    structure: 'se lancer dans + groupe nominal (GN) / infinitif',
    sentence: "Elle s'est lancée dans un nouveau projet.",
    requires: [
      { label: 'dans (ou y)', re: /lan[cç]\w*(?:-(?:toi|vous|nous))?\s+dans\b|\by\s+(?:\w+\s+){0,2}lan[cç]|[mts]'y\b|\b(?:nous|vous)\s+y\b/ },
      { label: 'pronom réfléchi', re: new RegExp(REFL + R`(?:\w+\s+){0,3}lan[cç]|lan[cç]e[zs]?-(?:toi|vous|nous)\b|\bse\s+lancer`) },
    ],
    wrong: [{ label: 'se lancer à + GN', re: /lan[cç]\w*\s+(?:à|au|aux)\s+(?:un|une|le|la|les|des|mon|ma|son|sa)\b/ }],
  },
  {
    expression: "s'attaquer à",
    structure: "s'attaquer à + groupe nominal (GN)",
    sentence: 'On va s’attaquer à ce problème dès demain.',
    requires: [
      { label: 'à (ou y)', re: /attaqu\w*\s+(?:à|au|aux)\b|[mts]'y\s+(?:\w+\s+){0,2}attaqu|\b(?:nous|vous)\s+y\s+(?:\w+\s+){0,2}attaqu|attaque[zs]?-(?:toi|vous|nous)-y/ },
      { label: 'pronom réfléchi', re: new RegExp(R`\b[mts]'(?:y\s+(?:\w+\s+){0,2})?attaqu|\b(?:nous|vous)\s+(?:y\s+)?attaqu|attaque[zs]?-(?:toi|vous|nous)`) },
    ],
    wrong: [{ label: "s'attaquer de / sur", re: /attaqu\w*\s+(?:de|du|des|sur)\s+(?:ce|cette|ces|le|la|les|un|une)\b/ }],
  },
  {
    expression: 'prendre la peine de',
    structure: 'prendre la peine de + infinitif',
    sentence: "Il a pris la peine de m'appeler.",
    requires: [{ label: 'la peine de + infinitif', re: /\bla\s+peine\s+(?:de|d')/ }],
    wrong: [{ label: 'la peine à / pour', re: /prendre la peine (?:à|pour)\b|pris la peine (?:à|pour)\b/ }],
  },
  {
    expression: 'avoir beau',
    structure: 'avoir beau + infinitif',
    sentence: "J'ai beau essayer, je n'y arrive pas.",
    requires: [
      { label: 'avoir + beau', re: /\b(?:ai|as|a|avons|avez|ont|avais|avait|avions|aviez|avaient|aurai|auras|aura|aurez|auront|aurais|aurait|aurions|auriez|auraient|aie|aies|ait|ayons|ayez|aient|eu|avoir)\s+(?:eu\s+)?beau\b/ },
      { label: 'beau + infinitif', re: /\bbeau\s+(?:(?:me|te|se|nous|vous|le|la|les|lui|leur|y|en)\s+|[mtsl]'|[mts]'y\s+)*\w+(?:er|ir|re|oir)\b/ },
    ],
    wrong: [{ label: 'avoir beau de / à', re: /\bbeau\s+(?:de|d'|à)\s/ }],
  },
  {
    expression: 'se rendre compte que',
    structure: "se rendre compte que + proposition à l'indicatif",
    sentence: "Je me suis rendu compte que j'avais oublié mes clés.",
    requires: [
      { label: 'rendre compte', re: /\brend\w*\s+compte\b|\brendu\s+compte\b/ },
      { label: 'pronom réfléchi', re: new RegExp(R`(?:\b(?:me|te|se|nous|vous)\s+|\b[mts]'|\b[mts]'en\s+)(?:\w+\s+){0,3}rend\w*\s+compte|rend\w*-(?:toi|vous|nous)\s+compte`) },
    ],
    wrong: [{ label: 'participe accordé (rendue/rendus compte)', re: /\brendu(?:e|s|es)\s+compte\b/ }],
  },
  {
    expression: 'bien que',
    structure: 'bien que + proposition au subjonctif',
    sentence: "Bien qu'il soit fatigué, il continue à travailler.",
    requires: [{ label: 'bien que', re: /\bbien\s+qu(?:e|')/ }],
    wrong: [
      {
        label: 'bien que + indicatif fréquent',
        re: /\bbien\s+qu(?:e\s+|')\s*(?:il|elle|on|je|j'|tu|nous|vous|ils|elles|ce|c')\s*(?:est|sont|suis|es|sommes|êtes|a|ont|ai|as|avons|avez|était|étaient|avait|avaient|va|vont|peut|peuvent|fait|font|sait|veut|doit|vient)\b/,
      },
    ],
  },
  {
    expression: 'avoir du mal à',
    structure: 'avoir du mal à + infinitif',
    sentence: "J'ai du mal à comprendre l'accent québécois.",
    requires: [{ label: 'du/de mal à', re: /\b(?:du|de|tant de|beaucoup de|un peu de|plus de|moins de)\s+mal\s+(?:à|a)\s/ }],
    wrong: [{ label: 'du mal de / pour', re: /\bdu\s+mal\s+(?:de|d'|pour)\s/ }],
  },
  {
    expression: 'faire en sorte que',
    structure: 'faire en sorte que + proposition au subjonctif',
    sentence: 'Il faut faire en sorte que tout le monde soit prêt.',
    requires: [{ label: 'en sorte que/de', re: /\ben\s+sorte\s+(?:que|qu'|de|d')/ }],
    wrong: [
      {
        label: 'faire en sorte que + indicatif fréquent',
        re: /\ben\s+sorte\s+qu(?:e\s+|')\s*(?:il|elle|on|je|j'|tu|nous|vous|ils|elles|tout le monde|personne)\s*(?:est|sont|a|ont|va|vont|peut|peuvent|fait|font|sait|sera|seront|aura|auront)\b/,
      },
    ],
  },
];

export const normFr = (s: string) => s.normalize('NFC').toLowerCase().replace(/[’ʼ]/g, "'").replace(/\s+/g, ' ');
const hasHangul = (s: string) => /[가-힣]/.test(s);

export interface RuleResult {
  fr: string;
  missing: string[];
  wrong: string[];
  koOk: boolean;
}

/** \w and \b are ASCII-only in JS: make every rule letter-aware (é, à, ç...). */
const BOUNDARY = String.raw`(?:(?<!\p{L})(?=\p{L})|(?<=\p{L})(?!\p{L}))`;
export function unicodeRule(re: RegExp): RegExp {
  return new RegExp(re.source.replace(/\\w/g, String.raw`\p{L}`).replace(/\\b/g, BOUNDARY), 'u');
}

export function ruleCheck(c: Case, ex: { fr: string; ko: string }): RuleResult {
  const fr = normFr(ex.fr);
  return {
    fr: ex.fr,
    missing: c.requires.filter((r) => !unicodeRule(r.re).test(fr)).map((r) => r.label),
    wrong: c.wrong.filter((w) => unicodeRule(w.re).test(fr)).map((w) => w.label),
    koOk: hasHangul(ex.ko) && !/[a-zA-Z]{12,}/.test(ex.ko),
  };
}

function diversity(examples: { fr: string; structure_fr?: string }[]) {
  const frames = examples.map((e) => normFr(e.structure_fr ?? ''));
  const skeletonPairs: string[] = [];
  for (let i = 0; i < examples.length; i++) for (let j = i + 1; j < examples.length; j++) if (sameSkeleton(examples[i].fr, examples[j].fr)) skeletonPairs.push(`${i + 1}~${j + 1}`);
  return { count: examples.length, distinctStructures: new Set(frames).size, skeletonPairs };
}

// ---- OpenAI ------------------------------------------------------------------

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function apiKey(): string {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = join(process.cwd(), '.env.eval.local');
  if (existsSync(file)) {
    const m = /^OPENAI_API_KEY=(.+)$/m.exec(readFileSync(file, 'utf8'));
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  console.error('OPENAI_API_KEY가 없습니다. 환경변수로 넘기거나 .env.eval.local 파일에 OPENAI_API_KEY=... 를 적어 주세요.');
  process.exit(1);
}

const usage = { calls: 0, costUsd: 0, byModel: {} as Record<string, { in: number; out: number }> };

async function call(key: string, model: string, system: string, user: string, schema: unknown, name: string, maxTokens: number): Promise<Record<string, unknown>> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`openai_http_${res.status}: ${(await res.text()).slice(0, 300)}`);
  const payload = await res.json();
  const choice = payload.choices?.[0];
  if (choice?.finish_reason !== 'stop') throw new Error(`output_truncated: ${choice?.finish_reason}`);
  const inT = payload.usage?.prompt_tokens ?? 0;
  const outT = payload.usage?.completion_tokens ?? 0;
  const p = PRICE[model] ?? PRICE['gpt-4o-mini'];
  usage.calls++;
  usage.costUsd += (inT * p.input + outT * p.output) / 1e6;
  usage.byModel[model] = { in: (usage.byModel[model]?.in ?? 0) + inT, out: (usage.byModel[model]?.out ?? 0) + outT };
  return JSON.parse(choice.message.content);
}

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          naturalness: { type: 'integer', description: '1-5, 5 = a native Quebec/France speaker would say it as is' },
          grammar_ok: { type: 'boolean' },
          construction_ok: { type: 'boolean', description: 'required préposition / mood / complement of the key expression' },
          pronoun_position_ok: { type: 'boolean' },
          translation_ok: { type: 'boolean', description: 'Korean faithful and natural' },
          cefr_ok: { type: 'boolean', description: 'the given CEFR level is plausible (±1)' },
          problem: { type: 'string', description: 'short, in Korean; empty if none' },
          suggested_fix_fr: { type: 'string', description: 'corrected sentence, or empty' },
        },
        required: ['index', 'naturalness', 'grammar_ok', 'construction_ok', 'pronoun_position_ok', 'translation_ok', 'cefr_ok', 'problem', 'suggested_fix_fr'],
        additionalProperties: false,
      },
    },
    same_structure_pairs: { type: 'array', items: { type: 'string' }, description: 'e.g. "2~4" when two sentences only swap subject/noun' },
  },
  required: ['items', 'same_structure_pairs'],
  additionalProperties: false,
};

async function judge(key: string, model: string, c: Case, examples: { fr: string; ko: string; structure_fr?: string; cefr_level?: string }[]) {
  const system = `You are a strict native French teacher (Québec and France) reviewing example sentences written for a Korean-speaking B1 learner. Judge each sentence on its own. Be strict about: the required préposition / mood of "${c.structure}", position of object and reflexive pronouns, agreement (e.g. "elle s'est rendu compte" is invariable), whether a native speaker would really say it (no calques, no stilted textbook French), and whether the Korean translation is faithful and natural. Output JSON only.`;
  const user = JSON.stringify({ key_expression: c.structure, sentences: examples.map((e, i) => ({ index: i + 1, fr: e.fr, ko: e.ko, structure_fr: e.structure_fr ?? '', cefr_level: e.cefr_level ?? '' })) });
  return call(key, model, system, user, JUDGE_SCHEMA, 'judge', 3000);
}

// ---- pipelines (same code paths as the functions) --------------------------

type Ex = { fr: string; ko: string; structure_fr?: string; cefr_level?: string };

async function pipelineFull(key: string, model: string, c: Case) {
  const item = (await call(key, model, buildSystemPrompt(1, true), JSON.stringify([c.sentence]), buildResponseSchema(DETAILED_RESULT_ITEM_SCHEMA), 'batch_analysis', computeMaxOutputTokens(1, 8000, true))) as {
    results: Record<string, unknown>[];
  };
  const r = item.results[0];
  const core = (r.core_pattern as { pattern?: string } | null)?.pattern ?? null;
  const raw = (r.example_sentences as Ex[]) ?? [];
  const collected = await collectDetailedExamples(raw, c.sentence, async (need, kept) => {
    const more = await call(key, model, buildPartSystemPrompt('examples', { corePattern: core, keepExamples: kept, need }), JSON.stringify([c.sentence]), partSchema('examples'), 'analysis_examples', PART_MAX_OUTPUT_TOKENS.examples);
    return more.example_sentences;
  });
  const gps = (r.grammar_points as { pattern: string; category_fr?: string; pronoun_transformation?: { transformed_sentence: string } | null }[]) ?? [];
  return {
    core_pattern: core,
    grammar_points: gps.map((g) => `${g.pattern} [${g.category_fr ?? ''}]`),
    pronoun_transformations: gps.filter((g) => g.pronoun_transformation).map((g) => g.pronoun_transformation!.transformed_sentence),
    key_word_uses: r.key_word_uses,
    raw_examples: raw,
    collected,
  };
}

async function pipelineExamplesOnly(key: string, model: string, c: Case, core: string | null) {
  const first = await call(key, model, buildPartSystemPrompt('examples', { corePattern: core }), JSON.stringify([c.sentence]), partSchema('examples'), 'analysis_examples', PART_MAX_OUTPUT_TOKENS.examples);
  const collected = await collectDetailedExamples(first.example_sentences, c.sentence, async (need, kept) => {
    const more = await call(key, model, buildPartSystemPrompt('examples', { corePattern: core, keepExamples: kept, need }), JSON.stringify([c.sentence]), partSchema('examples'), 'analysis_examples', PART_MAX_OUTPUT_TOKENS.examples);
    return more.example_sentences;
  });
  return { raw_examples: first.example_sentences, collected };
}

async function pipelineRoleplay(key: string, model: string, c: Case) {
  // same as roleplay action=examples: Generate -> independent review -> regenerate (max 3)
  const pipeline = { generations: 0, reviews: 0, profile: null as unknown, topic_fit: null as unknown };
  const result = await runValidatedExamples({
    target: 5,
    expression: c.expression,
    model,
    generate: async (need, kept, rejected) => {
      pipeline.generations++;
      const out = await call(
        key,
        model,
        EXAMPLES_SYSTEM_PROMPT,
        buildExamplesPrompt({ expressionFr: c.expression, structure: c.structure, sourceSentence: c.sentence, level: 'B1', topics: [], count: need, avoid: kept.map((k) => k.text_fr), withContrast: false, keptFrames: kept.map((k) => k.structure_fr), rejected: rejected.filter((r) => r.status !== 'filtered') }),
        EXAMPLES_SCHEMA,
        'roleplay_examples',
        6000
      );
      if (!pipeline.profile) {
        pipeline.profile = out.profile;
        pipeline.topic_fit = out.topic_fit;
      }
      return out.examples as GeneratedExample[];
    },
    review: async (candidates, kept) => {
      pipeline.reviews++;
      return call(key, model, REVIEW_SYSTEM_PROMPT, buildReviewUserMessage({ construction: c.structure, candidates, existing: kept.map((k) => k.text_fr) }), REVIEW_SCHEMA, 'example_review', 3500);
    },
  });
  return {
    ...pipeline,
    rejected: result.rejected,
    collected: {
      examples: result.examples.map((e) => ({ fr: e.text_fr, ko: e.text_ko, structure_fr: e.structure_fr, cefr_level: e.cefr_level, review: e.review.scores })),
      topUpRounds: result.regenerations,
      dropped: result.rejected.length,
      insufficient: result.shortfall > 0,
    },
  };
}

function dryRunSelfTest(): number {
  // rule checks against known-good and known-bad sentences (no API call)
  const good: Record<string, string[]> = {
    'se lancer dans': ["Je me suis lancée dans la cuisine végane.", "Lance-toi dans l'aventure!", "Il hésite à s'y lancer."],
    "s'attaquer à": ['Nous nous attaquons au ménage ce soir.', "Elle s'y est attaquée tout de suite."],
    'prendre la peine de': ["Merci d'avoir pris la peine d'écrire."],
    'avoir beau': ["Tu auras beau lui expliquer, il ne t'écoutera pas.", "J'ai beau me coucher tôt, je suis fatiguée."],
    'se rendre compte que': ["Elle s'est rendu compte qu'il pleuvait.", "Je ne m'en suis pas rendu compte."],
    'bien que': ["Bien qu'il fasse froid, on sort."],
    'avoir du mal à': ["Elle a eu du mal à trouver un logement."],
    'faire en sorte que': ['Fais en sorte que tout soit prêt.', "Je fais en sorte d'arriver tôt."],
  };
  const bad: Record<string, string[]> = {
    "s'attaquer à": ['Il attaque le problème.'],
    'avoir beau': ["J'ai beau de essayer."],
    'se rendre compte que': ["Elle s'est rendue compte qu'il pleuvait."],
    'bien que': ["Bien qu'il est fatigué, il travaille."],
    'avoir du mal à': ["J'ai du mal de dormir."],
    'faire en sorte que': ["Fais en sorte qu'il est là."],
  };
  let failures = 0;
  for (const c of CASES) {
    for (const fr of good[c.expression] ?? []) {
      const r = ruleCheck(c, { fr, ko: '번역' });
      if (r.missing.length || r.wrong.length) {
        failures++;
        console.log(`FALSE ALARM  ${c.expression}: ${fr}  missing=${r.missing} wrong=${r.wrong}`);
      }
    }
    for (const fr of bad[c.expression] ?? []) {
      const r = ruleCheck(c, { fr, ko: '번역' });
      if (!r.missing.length && !r.wrong.length) {
        failures++;
        console.log(`MISSED       ${c.expression}: ${fr}`);
      }
    }
  }
  console.log(failures ? `rule self-test: ${failures} problem(s)` : 'rule self-test: OK');
  return failures;
}

async function main() {
  if (process.argv.includes('--dry-run')) {
    process.exit(dryRunSelfTest() ? 1 : 0);
  }
  const key = apiKey();
  const model = arg('model') ?? 'gpt-4o-mini';
  const judgeModel = arg('judge') ?? 'gpt-4o';
  const only = arg('only');
  const cases = only ? CASES.filter((c) => c.expression === only) : CASES;
  const report: Record<string, unknown>[] = [];

  for (const c of cases) {
    console.log(`\n### ${c.expression}  —  ${c.sentence}`);
    const entry: Record<string, unknown> = { expression: c.expression, sentence: c.sentence };
    let core: string | null = c.structure;
    for (const [label, run] of [
      ['A 표현장 전체 분석', async () => pipelineFull(key, model, c)],
      ['B 응용 예문만 재생성', async () => pipelineExamplesOnly(key, model, c, core)],
      ['C 역할극 응용 예문 (생성→검수→재생성)', async () => pipelineRoleplay(key, model, c)],
    ] as const) {
      try {
        const out = (await run()) as { collected: { examples: Ex[]; topUpRounds: number; dropped: number; insufficient: boolean }; core_pattern?: string | null } & Record<string, unknown>;
        if (label.startsWith('A') && out.core_pattern) core = out.core_pattern;
        const examples = out.collected.examples;
        const rules = examples.map((e) => ruleCheck(c, e));
        const div = diversity(examples);
        const verdict = judgeModel === 'none' ? null : await judge(key, judgeModel, c, examples).catch((e) => ({ error: String(e) }));
        entry[label] = { ...out, rules, diversity: div, judge: verdict };
        const ruleBad = rules.filter((r) => r.missing.length || r.wrong.length || !r.koOk);
        console.log(
          `  ${label}: ${examples.length}개 (보충 ${out.collected.topUpRounds}회, 탈락 ${out.collected.dropped}${out.collected.insufficient ? ', 3개 미만!' : ''}) · 구조 ${div.distinctStructures}종${div.skeletonPairs.length ? ` · 같은 틀 ${div.skeletonPairs.join(',')}` : ''} · 규칙 위반 ${ruleBad.length}`
        );
        for (const [i, e] of examples.entries()) {
          const j = (verdict as { items?: { index: number; naturalness: number; grammar_ok: boolean; construction_ok: boolean; pronoun_position_ok: boolean; translation_ok: boolean; cefr_ok: boolean; problem: string }[] } | null)?.items?.find((x) => x.index === i + 1);
          const flags = [
            ...rules[i].missing.map((m) => `규칙:${m} 없음`),
            ...rules[i].wrong.map((w) => `규칙:${w}`),
            ...(rules[i].koOk ? [] : ['규칙:한국어 번역 이상']),
            ...(j ? [j.naturalness < 4 ? `자연스러움 ${j.naturalness}/5` : '', j.grammar_ok ? '' : '문법', j.construction_ok ? '' : '구문/전치사/법', j.pronoun_position_ok ? '' : '대명사 위치', j.translation_ok ? '' : '번역', j.cefr_ok ? '' : 'CEFR'].filter(Boolean) : []),
          ];
          console.log(`    ${i + 1}. [${e.cefr_level ?? '?'}] ${e.fr}  ‹${e.structure_fr ?? ''}›  — ${e.ko}${flags.length ? `   ⚠ ${flags.join(', ')}${j?.problem ? ` (${j.problem})` : ''}` : ''}`);
        }
      } catch (err) {
        entry[label] = { error: err instanceof Error ? err.message : String(err) };
        console.log(`  ${label}: ERROR ${entry[label] && (entry[label] as { error: string }).error}`);
      }
    }
    report.push(entry);
  }

  console.log(`\nOpenAI calls ${usage.calls}, est. cost $${usage.costUsd.toFixed(4)}`, usage.byModel);
  const outDir = join(process.cwd(), 'data-private', 'eval');
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `quality-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ model, judgeModel, report, usage }, null, 2));
  console.log(`raw results: ${file}`);
}

if (process.argv[1]?.includes('eval-expression-quality')) void main();
