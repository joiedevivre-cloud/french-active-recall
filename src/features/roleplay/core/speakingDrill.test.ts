import { describe, expect, it } from 'vitest';
import { chunkLadder, splitClauses } from './speakingDrill';

describe('chunkLadder (spec §7 example)', () => {
  it('reproduces the 7-step build-up', () => {
    const steps = chunkLadder("J'ai remarqué que j'ai tendance à plisser les yeux pour lire les petits caractères.", { focus: 'plisser', expression: 'avoir tendance à + infinitif' });
    expect(steps.map((s) => s.text)).toEqual([
      'plisser',
      'plisser les yeux',
      'pour lire les petits caractères',
      'avoir tendance à plisser les yeux',
      "J'ai tendance à plisser les yeux.",
      "J'ai remarqué que j'ai tendance à plisser les yeux.",
      "J'ai remarqué que j'ai tendance à plisser les yeux pour lire les petits caractères.",
    ]);
    expect(steps[3].kind).toBe('expression'); // dictionary form, labelled
    expect(steps[steps.length - 1].kind).toBe('sentence');
  });

  it('works without focus/expression and always ends on the full sentence', () => {
    const s = 'Pour la sécheresse, mettez une goutte dans chaque œil trois fois par jour.';
    const steps = chunkLadder(s);
    expect(steps[steps.length - 1].text).toBe(s);
    expect(steps.length).toBeGreaterThan(1);
    for (const st of steps.filter((x) => x.kind !== 'expression')) expect(s.toLowerCase()).toContain(st.text.replace(/\.$/, '').toLowerCase().replace(/^./, (c) => c));
  });

  it('a short sentence is just itself', () => {
    expect(chunkLadder('Au revoir !').map((s) => s.text)).toEqual(['Au revoir !']);
  });

  it('splits clauses at que / pour / comma', () => {
    expect(splitClauses("J'ai remarqué que j'ai tendance à plisser les yeux pour lire.")).toEqual(["J'ai remarqué que", "j'ai tendance à plisser les yeux", 'pour lire']);
  });
});
