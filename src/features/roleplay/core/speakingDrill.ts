// Speaking drill (spec §7): a long sentence is learned in meaning units,
// growing step by step to the full sentence. Only text that really occurs in
// the sentence is used -- except the dictionary (infinitive) form of the key
// expression, which is labelled as such. No pronunciation scoring.

export interface DrillStep {
  text: string;
  /** 'expression' = dictionary form of the key expression (not literally in the sentence) */
  kind: 'focus' | 'chunk' | 'expression' | 'clause' | 'sentence';
}

const CONJ_AVOIR = /^(j'ai|j’ai|ai|as|a|avons|avez|ont|il a|elle a|on a|tu as|nous avons|vous avez|ils ont|elles ont)$/i;

/** Splits before subordinate links (pour, parce que, quand, mais, comma) and after "que/qu'" (which stays left). */
export function splitClauses(sentence: string): string[] {
  const s = sentence.trim().replace(/[.!?…]+$/, '');
  const marked = s
    .replace(/,\s+/g, ',|')
    .replace(/\s+(?=(pour|parce que|quand|mais|lorsque|si|comme|afin de|depuis que)\s)/gi, '|')
    .replace(/\b(que|qu['’])\s+/gi, (_m, q: string) => `${q}|`);
  return marked
    .split('|')
    .map((c) => c.replace(/,$/, '').trim())
    .filter(Boolean);
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function asSentence(s: string, end: string) {
  const t = s.trim().replace(/[,;]$/, '');
  return /[.!?]$/.test(t) ? cap(t) : `${cap(t)}${end}`;
}

/** The expression's literal part: "avoir tendance à + infinitif" -> "avoir tendance à". */
export function expressionCoreOf(expression: string | null | undefined): string {
  return (expression ?? '')
    .split('+')[0]
    .replace(/\b(qqch|qqn|quelque chose|quelqu'un)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function chunkLadder(sentence: string, opts: { focus?: string | null; expression?: string | null } = {}): DrillStep[] {
  const full = sentence.trim();
  const end = /[!?]$/.test(full) ? full.slice(-1) : '.';
  const clauses = splitClauses(full);
  const lower = (x: string) => x.toLowerCase().replace(/’/g, "'");
  const exprCore = expressionCoreOf(opts.expression);
  const exprRest = exprCore.replace(/^avoir\s+/i, '');
  const focus = (opts.focus ?? '').trim();
  const coreIdx = Math.max(
    0,
    clauses.findIndex((c) => (focus && lower(c).includes(lower(focus))) || (exprRest && lower(c).includes(lower(exprRest))))
  );
  const core = clauses[coreIdx] ?? full;
  // clause k..j as it is written in the sentence (punctuation kept)
  const starts: number[] = [];
  let from = 0;
  for (const c of clauses) {
    const at = full.indexOf(c, from);
    starts.push(at < 0 ? from : at);
    from = (at < 0 ? from : at) + c.length;
  }
  const span = (k: number, j: number) => full.slice(starts[k], starts[j] + clauses[j].length);
  const key = (x: string) => lower(x).replace(/[\s.!?,;]+/g, ' ').trim();
  const out: DrillStep[] = [];
  const push = (text: string, kind: DrillStep['kind']) => {
    const t = text.trim();
    if (t && key(t) !== key(full) && !out.some((o) => key(o.text) === key(t))) out.push({ text: t, kind });
  };
  // 1-2: the focus word, then the focus to the end of its clause
  if (focus && lower(core).includes(lower(focus))) {
    const at = lower(core).indexOf(lower(focus));
    push(core.slice(at, at + focus.length), 'focus');
    const tail = core.slice(at).split(/\s+/);
    if (tail.length > 1 && tail.length <= 6) push(tail.join(' '), 'chunk');
  }
  // 3: the clauses after the core, each on its own
  for (const c of clauses.slice(coreIdx + 1)) push(c, 'chunk');
  // 4: dictionary form of the key expression with what follows it ("avoir tendance à plisser les yeux")
  if (exprRest && lower(core).includes(lower(exprRest))) {
    const at = lower(core).indexOf(lower(exprRest));
    const before = core.slice(0, at).trim().split(/\s+/).pop() ?? '';
    const tail = core.slice(at);
    if (/^avoir\s/i.test(exprCore) && CONJ_AVOIR.test(before.replace(/^j['’]/i, "j'"))) push(`avoir ${tail}`, 'expression');
    else push(tail, 'chunk');
  }
  // 5: the core clause as a sentence
  push(asSentence(core, end), 'clause');
  // 6..: grow with the clauses before the core, then the ones after, to the full sentence
  for (let k = coreIdx - 1; k >= 0; k--) push(asSentence(span(k, coreIdx), end), 'clause');
  for (let j = coreIdx + 1; j < clauses.length; j++) push(asSentence(span(0, j), end), 'clause');
  out.push({ text: full, kind: 'sentence' });
  return out;
}
