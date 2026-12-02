// Real-model check of the detailed analysis prompt (v3 vs v4).
//
// Sends EXACTLY what analyze-batch sends for "AI 분석" / "AI 다시 분석"
// (same system prompt, same strict JSON Schema, same model, same
// max_tokens rule) straight to OpenAI -- the API the app already uses; no
// new service. Nothing is written to Supabase, no user data is read.
//
// Usage (key from the environment, or from the git-ignored .env.eval.local
// file as OPENAI_API_KEY=...):
//   npx tsx scripts/eval-detailed-analysis.ts                 # v3 + v4, 6 test sentences
//   npx tsx scripts/eval-detailed-analysis.ts --version v4 --runs 3
//   npx tsx scripts/eval-detailed-analysis.ts --cap 8000      # measure natural length above the app cap
//   npx tsx scripts/eval-detailed-analysis.ts "Une autre phrase."
//
// Output: a summary table on stdout + every raw response in
// data-private/eval/detailed-<timestamp>.json (git-ignored) for the
// qualitative review (grammar categories, translations, naturalness).
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as v4Prompt from '../supabase/functions/_shared/prompts/detailedAnalysis';
import * as v4Schema from '../supabase/functions/_shared/detailedAnalysisSchema';
import { checkAgainstSchema } from '../src/lib/jsonSchemaCheck';
import { guardDetailedResult } from '../src/features/ai-batch/detailedAnalysisGuard';

const V3_COMMIT = '635a5e4'; // last commit with detailed-v3
const DEFAULT_SENTENCES = [
  'Elle prend la peine de répondre à la question.',
  'Il ne prend même pas la peine de me comprendre.',
  "Elle prend la peine d'y répondre elle-même.",
  'Je suis touchée et un peu stupéfaite de cette célébrité mondiale.',
  "Je ne me projetais pas en me disant qu'un jour j'aurais mon nom en haut de l'affiche.",
  "Ce que je voulais, c'était faire des films.",
];
// gpt-4o-mini, USD per 1M tokens -- same table as analyze-batch.
const PRICE = { input: 0.15, output: 0.6 };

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

type PromptModule = { buildSystemPrompt: (n: number, detailed: boolean) => string; DETAILED_PROMPT_VERSION: string };
type SchemaModule = typeof v4Schema;

/** v3 prompt + schema straight from git, so the comparison uses the real old text. */
async function loadV3(): Promise<{ prompt: PromptModule; schema: SchemaModule }> {
  const dir = join(process.cwd(), 'data-private', 'eval', `v3-${V3_COMMIT}`);
  mkdirSync(dir, { recursive: true });
  for (const [src, dst] of [
    ['supabase/functions/_shared/prompts/detailedAnalysis.ts', 'prompt.ts'],
    ['supabase/functions/_shared/detailedAnalysisSchema.ts', 'schema.ts'],
  ]) {
    writeFileSync(join(dir, dst), execSync(`git show ${V3_COMMIT}:${src}`, { encoding: 'utf8' }));
  }
  return {
    prompt: (await import(pathToFileURL(join(dir, 'prompt.ts')).href)) as PromptModule,
    schema: (await import(pathToFileURL(join(dir, 'schema.ts')).href)) as SchemaModule,
  };
}

interface RunRecord {
  version: string;
  sentence: string;
  run: number;
  ms: number;
  maxTokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  finishReason: string;
  jsonOk: boolean;
  schemaErrors: string[];
  metrics: Record<string, unknown> | null;
  raw: unknown;
  error?: string;
}

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/[.!?…]+$/, '');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function metricsOf(r: any, sentence: string) {
  const gps = r.grammar_points ?? [];
  const exs = r.example_sentences ?? [];
  const exKeys = exs.map((e: { fr: string }) => norm(e.fr));
  const guarded = guardDetailedResult(r);
  return {
    core_pattern: r.core_pattern?.pattern ?? null,
    grammar_patterns: gps.map((g: { pattern: string }) => g.pattern),
    grammar_categories: gps.map((g: { category_fr?: string }) => g.category_fr ?? null),
    pronoun_transformations: gps
      .filter((g: { pronoun_transformation?: unknown }) => g.pronoun_transformation)
      .map((g: { pronoun_transformation: { replaced_text: string; pronoun: string; transformed_sentence: string } }) =>
        `${g.pronoun_transformation.replaced_text} → ${g.pronoun_transformation.pronoun}: ${g.pronoun_transformation.transformed_sentence}`),
    example_count: exs.length,
    example_structures: exs.map((e: { structure_fr?: string }) => e.structure_fr ?? null),
    distinct_structures: new Set(exs.map((e: { structure_fr?: string }) => e.structure_fr ?? '')).size,
    // duplicates the guard would drop: examples equal to the input or to each other
    duplicate_examples: exKeys.length - new Set(exKeys.filter((k: string) => k !== norm(sentence))).size,
    dropped_by_guard: {
      examples: exs.length - guarded.example_sentences.length,
      pronoun_transformations:
        gps.filter((g: { pronoun_transformation?: unknown }) => g.pronoun_transformation).length -
        guarded.grammar_points.filter((g) => g.pronoun_transformation).length,
      sentence_errors:
        (r.vocabulary ?? []).filter((v: { sentence_error?: string | null }) => v.sentence_error).length -
        guarded.vocabulary.filter((v) => v.sentence_error).length,
    },
    alternatives: gps.reduce((n: number, g: { alternatives?: unknown[] }) => n + (g.alternatives?.length ?? 0), 0),
    key_word: r.key_word_uses ? `${r.key_word_uses.word} (${r.key_word_uses.uses.length})` : null,
    vocabulary: (r.vocabulary ?? []).map((v: { word: string }) => v.word),
    grammar_note_chars: (r.grammar_note ?? '').length,
  };
}

async function callOnce(key: string, model: string, system: string, schema: unknown, sentence: string, maxTokens: number) {
  const started = Date.now();
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      response_format: { type: 'json_schema', json_schema: { name: 'batch_analysis', strict: true, schema } },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify([sentence]) },
      ],
    }),
  });
  const ms = Date.now() - started;
  if (!res.ok) throw new Error(`openai_http_${res.status}: ${(await res.text()).slice(0, 300)}`);
  return { ms, payload: await res.json() };
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const key = dryRun ? '' : apiKey();
  const model = arg('model') ?? 'gpt-4o-mini';
  const runs = Number(arg('runs') ?? 1);
  const which = arg('version') ?? 'both';
  const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'));
  const sentences = positional.length ? positional : DEFAULT_SENTENCES;

  const versions: { label: string; prompt: PromptModule; schema: SchemaModule }[] = [];
  if (which === 'both' || which === 'v3') versions.push({ label: 'v3', ...(await loadV3()) });
  if (which === 'both' || which === 'v4') versions.push({ label: 'v4', prompt: v4Prompt, schema: v4Schema });

  if (dryRun) {
    // No API call: shows what would be sent (sizes only).
    for (const v of versions) {
      const system = v.prompt.buildSystemPrompt(1, true);
      const schema = JSON.stringify(v.schema.buildResponseSchema(v.schema.DETAILED_RESULT_ITEM_SCHEMA));
      console.log(
        `${v.label} (${v.prompt.DETAILED_PROMPT_VERSION}): system ${system.length} chars, schema ${schema.length} chars, max_tokens ${arg('cap') ?? v.schema.computeMaxOutputTokens(1, 8000, true)}`
      );
    }
    return;
  }

  const records: RunRecord[] = [];
  for (const v of versions) {
    // Same rule as the server: min(per-item estimate + overhead, hard ceiling, user ceiling 8000).
    const maxTokens = Number(arg('cap') ?? v.schema.computeMaxOutputTokens(1, 8000, true));
    const system = v.prompt.buildSystemPrompt(1, true);
    const schema = v.schema.buildResponseSchema(v.schema.DETAILED_RESULT_ITEM_SCHEMA);
    for (const sentence of sentences) {
      for (let run = 1; run <= runs; run++) {
        const rec: RunRecord = {
          version: v.label, sentence, run, ms: 0, maxTokens, inputTokens: 0, outputTokens: 0, costUsd: 0,
          finishReason: '', jsonOk: false, schemaErrors: [], metrics: null, raw: null,
        };
        try {
          const { ms, payload } = await callOnce(key, model, system, schema, sentence, maxTokens);
          const choice = payload.choices?.[0];
          rec.ms = ms;
          rec.inputTokens = payload.usage?.prompt_tokens ?? 0;
          rec.outputTokens = payload.usage?.completion_tokens ?? 0;
          rec.costUsd = (rec.inputTokens * PRICE.input + rec.outputTokens * PRICE.output) / 1e6;
          rec.finishReason = choice?.finish_reason ?? '';
          const content: string = choice?.message?.content ?? '';
          try {
            const parsed = JSON.parse(content);
            rec.jsonOk = true;
            const item = parsed.results?.[0];
            rec.raw = item;
            rec.schemaErrors = checkAgainstSchema(item, v.schema.DETAILED_RESULT_ITEM_SCHEMA).errors;
            if (item) rec.metrics = metricsOf(item, sentence);
          } catch {
            rec.raw = content.slice(0, 2000);
          }
        } catch (err) {
          rec.error = err instanceof Error ? err.message : String(err);
        }
        records.push(rec);
        console.log(
          `[${v.label}] ${rec.error ? 'ERROR ' + rec.error : `${rec.ms}ms in=${rec.inputTokens} out=${rec.outputTokens}/${maxTokens} finish=${rec.finishReason} json=${rec.jsonOk} schemaErr=${rec.schemaErrors.length}`}  ${sentence}`
        );
      }
    }
  }

  console.log('\n=== summary ===');
  for (const v of versions) {
    const rs = records.filter((r) => r.version === v.label && !r.error);
    const out = rs.map((r) => r.outputTokens);
    console.log(
      `${v.label}: n=${rs.length} | in avg ${Math.round(rs.reduce((a, r) => a + r.inputTokens, 0) / (rs.length || 1))} | out p50 ${pct(out, 50)} p95 ${pct(out, 95)} max ${Math.max(0, ...out)} | ` +
        `latency p50 ${pct(rs.map((r) => r.ms), 50)}ms max ${Math.max(0, ...rs.map((r) => r.ms))}ms | ` +
        `truncated ${rs.filter((r) => r.finishReason === 'length').length} | invalid JSON ${rs.filter((r) => !r.jsonOk).length} | schema errors ${rs.filter((r) => r.schemaErrors.length).length} | ` +
        `avg cost $${(rs.reduce((a, r) => a + r.costUsd, 0) / (rs.length || 1)).toFixed(5)}`
    );
  }

  const outDir = join(process.cwd(), 'data-private', 'eval');
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `detailed-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ model, runs, sentences, records }, null, 2));
  console.log(`\nraw results: ${file}`);
}

void main();
