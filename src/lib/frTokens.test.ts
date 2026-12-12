import { describe, expect, it } from 'vitest';
import { groupSelection, searchTextFr, stripElision, tokenizeFr } from './frTokens';

const words = (s: string) => tokenizeFr(s).filter((t) => t.wordIndex !== undefined).map((t) => t.text);

describe('tokenizeFr', () => {
  it('rebuilds the original text exactly', () => {
    for (const s of ["Qu'est-ce qui vous amène aujourd’hui ?", 'Je vois flou\nde loin… « Bon » !', '  a-t-il 15 ans ?  ']) {
      expect(tokenizeFr(s).map((t) => t.text).join('')).toBe(s);
    }
  });

  it('keeps elisions, apostrophes and hyphenated words as one unit', () => {
    expect(words("Qu'il dit que j'ai vu l'enfant.")).toEqual(["Qu'il", 'dit', 'que', "j'ai", 'vu', "l'enfant"]);
    expect(words('Est-ce que tu viens ? Peut-être, a-t-il dit.')).toEqual(['Est-ce', 'que', 'tu', 'viens', 'Peut-être', 'a-t-il', 'dit']);
    expect(words('aujourd’hui c’est-à-dire')).toEqual(['aujourd’hui', 'c’est-à-dire']);
  });

  it('handles accents, including decomposed ones', () => {
    expect(words('élève, ça, œil, Noël')).toEqual(['élève', 'ça', 'œil', 'Noël']);
    expect(words('élève')).toEqual(['élève']);
  });

  it('does not treat a dialogue dash or a blank as a word', () => {
    expect(words('- Bonjour ____ madame')).toEqual(['Bonjour', 'madame']);
  });
});

describe('searchTextFr / stripElision', () => {
  it('normalizes for TTS and search but keeps accents', () => {
    expect(searchTextFr('« aujourd’hui »')).toBe("aujourd'hui");
    expect(searchTextFr('élève,')).toBe('élève');
    expect(searchTextFr('vois-tu ?')).toBe('vois-tu');
  });

  it('strips elided articles and pronouns for the base-form search', () => {
    expect(stripElision("l'enfant")).toBe('enfant');
    expect(stripElision('qu’il')).toBe('il');
    expect(stripElision("jusqu'ici")).toBe('ici');
    expect(stripElision('enfant')).toBeNull();
    expect(stripElision("aujourd'hui")).toBeNull();
  });
});

describe('groupSelection', () => {
  const text = "Je vois flou de loin, surtout l'après-midi.";
  const tokens = tokenizeFr(text);

  it('merges neighbouring words into one phrase in sentence order', () => {
    const g = groupSelection(text, tokens, [3, 2, 4]);
    expect(g).toEqual([{ wordIndexes: [2, 3, 4], display: 'flou de loin', speak: 'flou de loin' }]);
  });

  it('keeps separate words separate, and punctuation inside a phrase', () => {
    expect(groupSelection(text, tokens, [6, 0, 4]).map((x) => x.display)).toEqual(['Je', 'loin', "l'après-midi"]);
    const g = groupSelection(text, tokens, [5, 4]);
    expect(g.map((x) => x.display)).toEqual(['loin, surtout']);
    expect(g[0].speak).toBe('loin, surtout');
  });

  it('ignores out-of-range indexes', () => {
    expect(groupSelection(text, tokens, [99])).toEqual([]);
  });
});
