// Example sentences: keep only good, varied ones, and top up what was
// dropped with a bounded number of extra AI calls.
//
// Used by the role-play "응용 예문" (roleplay action examples) and by the
// 표현장 detailed analysis (analyze-batch example_sentences). Pure / no Deno
// APIs -- the AI call is injected, so Vitest covers the loop
// (src/features/roleplay/core/wordAndExamples.test.ts).

/** Aim for 5–6 natural examples; accept 3 when the expression can't do more naturally. */
export const EXAMPLE_TARGET = 5;
export const EXAMPLE_MAX = 6;
export const EXAMPLE_MIN = 3;
/** Extra AI calls allowed to replace dropped examples (cost / loop bound). */
export const EXAMPLE_MAX_TOP_UP_ROUNDS = 2;

export interface ExampleSelfCheck {
  grammar_ok?: boolean;
  expression_used_correctly?: boolean;
  natural_ok?: boolean;
  translation_ok?: boolean;
  structure_unique?: boolean;
}

export interface ExampleAccessors<T> {
  text: (e: T) => string;
  frame: (e: T) => string;
  check?: (e: T) => ExampleSelfCheck | null | undefined;
}

const norm = (x: string) => x.normalize('NFC').replace(/[’ʼ]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

const SUBJECTS = new Set(['je', 'j', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'me', 'm', 'te', 't', 'se', 's']);
const POSSESSIVES = new Set(['mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'notre', 'nos', 'votre', 'vos', 'leur', 'leurs']);
const AUX_FORMS = new Set(['ai', 'as', 'a', 'avons', 'avez', 'ont', 'suis', 'es', 'est', 'sommes', 'êtes', 'sont']);

/**
 * True when two sentences have the same frame and differ only by who / whose
 * (subject pronoun, possessive, the matching avoir/être form) and a word or
 * so: "J'ai tendance à oublier mes clés." ~ "Tu as tendance à oublier tes clés."
 */
export function sameSkeleton(a: string, b: string): boolean {
  const w = (x: string) =>
    x
      .toLowerCase()
      .replace(/[’']/g, ' ')
      .replace(/[.,;:!?…«»"]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => (SUBJECTS.has(t) ? 'S' : POSSESSIVES.has(t) ? 'P' : AUX_FORMS.has(t) ? 'AUX' : t));
  const x = w(a);
  const y = w(b);
  if (Math.min(x.length, y.length) < 4 || Math.abs(x.length - y.length) > 1) return false;
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) dp[i][j] = x[i - 1] === y[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[x.length][y.length] / Math.max(x.length, y.length) >= 0.8;
}

function failedCheck(c: ExampleSelfCheck | null | undefined): boolean {
  if (!c) return false;
  return c.grammar_ok === false || c.expression_used_correctly === false || c.natural_ok === false || c.translation_ok === false || c.structure_unique === false;
}

/**
 * The candidates that may join `kept`: passed their self-check, are not a
 * known sentence (`avoidTexts` or kept), and use a grammatical frame not
 * already used (same structure label, or same sentence with only the
 * subject / a noun swapped).
 */
export function pickVariedExamples<T>(
  candidates: readonly T[],
  acc: ExampleAccessors<T>,
  /** frames:false = sharing a structure label is allowed (roleplay review-v2); only exact repeats and word swaps are dropped */
  opts: { avoidTexts?: readonly string[]; kept?: readonly T[]; frames?: boolean } = {}
): T[] {
  const kept = opts.kept ?? [];
  const seenText = new Set([...(opts.avoidTexts ?? []), ...kept.map(acc.text)].map(norm));
  const seenFrame = new Set(kept.map(acc.frame).map(norm).filter(Boolean));
  const accepted: T[] = [];
  for (const e of candidates) {
    const text = (acc.text(e) ?? '').trim();
    if (!text || seenText.has(norm(text))) continue;
    if (failedCheck(acc.check?.(e))) continue;
    const frame = opts.frames === false ? '' : norm(acc.frame(e) ?? '');
    if (frame && seenFrame.has(frame)) continue;
    if ([...kept, ...accepted].some((k) => sameSkeleton(acc.text(k), text))) continue;
    if ((opts.avoidTexts ?? []).some((t) => sameSkeleton(t, text))) continue; // stored examples too
    seenText.add(norm(text));
    if (frame) seenFrame.add(frame);
    accepted.push(e);
  }
  return accepted;
}

export interface CollectedExamples<T> {
  examples: T[];
  /** extra AI calls made to replace dropped examples */
  topUpRounds: number;
  /** candidates dropped by the checks over all rounds */
  dropped: number;
  /** fewer than EXAMPLE_MIN even after the allowed rounds */
  insufficient: boolean;
}

/**
 * Keeps what passed from `first`, then asks `more(need, kept)` for the
 * missing ones -- at most EXAMPLE_MAX_TOP_UP_ROUNDS times -- until
 * EXAMPLE_TARGET is reached. Examples that already passed are never
 * dropped; a failing top-up call ends the loop with what was kept.
 */
export async function collectExamples<T>(
  first: readonly T[],
  acc: ExampleAccessors<T>,
  more: (need: number, kept: readonly T[]) => Promise<readonly T[]>,
  opts: { avoidTexts?: readonly string[]; target?: number; max?: number; maxRounds?: number } = {}
): Promise<CollectedExamples<T>> {
  const target = opts.target ?? EXAMPLE_TARGET;
  const max = opts.max ?? EXAMPLE_MAX;
  const maxRounds = opts.maxRounds ?? EXAMPLE_MAX_TOP_UP_ROUNDS;
  let kept = pickVariedExamples(first, acc, { avoidTexts: opts.avoidTexts }).slice(0, max);
  let dropped = first.length - kept.length;
  let rounds = 0;
  while (kept.length < target && rounds < maxRounds) {
    rounds++;
    let candidates: readonly T[];
    try {
      candidates = await more(target - kept.length, kept);
    } catch {
      break;
    }
    const add = pickVariedExamples(candidates, acc, { avoidTexts: opts.avoidTexts, kept });
    dropped += candidates.length - add.length;
    kept = [...kept, ...add].slice(0, max);
  }
  return { examples: kept, topUpRounds: rounds, dropped: Math.max(0, dropped), insufficient: kept.length < EXAMPLE_MIN };
}
