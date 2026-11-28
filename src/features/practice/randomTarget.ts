/**
 * Pure picker for "랜덤 문장 만들기": choose one saved expression and, when
 * its detailed analysis lists constructions, one construction of it.
 *
 * Expressions without an analysis (no grammar points / core pattern) are
 * still eligible -- they get pattern=null, and the generator then builds the
 * exercise around the expression's own main grammar. That is the point of
 * this screen: practice works even where the per-construction
 * "이 문법으로 문장 만들기" button is missing.
 */
export interface PracticeCandidate {
  id: string;
  expression_fr: string;
  meaning_ko: string | null;
  grammar_points: { pattern?: string | null }[] | null;
  core_pattern: { pattern?: string | null } | null;
}

export interface PracticeTarget {
  expressionId: string;
  expressionFr: string;
  meaningKo: string | null;
  pattern: string | null;
}

export function patternsOf(c: PracticeCandidate): string[] {
  const out: string[] = [];
  for (const gp of c.grammar_points ?? []) {
    const p = gp?.pattern?.trim();
    if (p && !out.includes(p)) out.push(p);
  }
  const core = c.core_pattern?.pattern?.trim();
  if (out.length === 0 && core) out.push(core);
  return out;
}

export function pickRandomTarget(
  candidates: PracticeCandidate[],
  previous: { expressionId: string; pattern: string | null } | null,
  rand: () => number = Math.random
): PracticeTarget | null {
  // All (expression, construction) pairs, so an expression with several
  // constructions is not over-weighted per pick but every construction is
  // reachable. Avoid repeating the exact previous pair, and prefer a
  // different expression when there is more than one.
  const pairs: PracticeTarget[] = [];
  for (const c of candidates) {
    const patterns = patternsOf(c);
    const base = { expressionId: c.id, expressionFr: c.expression_fr, meaningKo: c.meaning_ko };
    if (patterns.length === 0) pairs.push({ ...base, pattern: null });
    else for (const p of patterns) pairs.push({ ...base, pattern: p });
  }
  if (pairs.length === 0) return null;

  let pool = pairs;
  if (previous) {
    const otherExpr = pairs.filter((t) => t.expressionId !== previous.expressionId);
    const otherPair = pairs.filter((t) => !(t.expressionId === previous.expressionId && t.pattern === previous.pattern));
    pool = otherExpr.length > 0 ? otherExpr : otherPair.length > 0 ? otherPair : pairs;
  }
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
}
