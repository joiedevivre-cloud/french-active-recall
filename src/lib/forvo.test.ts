import { describe, expect, it } from 'vitest';
import { forvoTerm, forvoUrl } from './forvo';

describe('forvoUrl', () => {
  it('builds the French word page', () => {
    expect(forvoUrl('bonjour')).toBe('https://forvo.com/word/bonjour/#fr');
  });

  it('percent-encodes accented words', () => {
    expect(forvoUrl('élève')).toBe('https://forvo.com/word/%C3%A9l%C3%A8ve/#fr');
    expect(forvoUrl('ça')).toBe('https://forvo.com/word/%C3%A7a/#fr');
    expect(forvoUrl('œil')).toBe('https://forvo.com/word/%C5%93il/#fr');
  });

  it('turns a decomposed accent (e + combining acute) into the same URL as é', () => {
    expect(forvoUrl('élève')).toBe(forvoUrl('élève'));
  });

  it('encodes spaces and apostrophes of a multi-word entry', () => {
    expect(forvoUrl('aujourd’hui')).toBe(`https://forvo.com/word/${encodeURIComponent("aujourd'hui")}/#fr`);
    expect(forvoUrl('avoir du mal à')).toBe('https://forvo.com/word/avoir%20du%20mal%20%C3%A0/#fr');
  });

  it('returns empty for no word', () => {
    expect(forvoUrl('')).toBe('');
    expect(forvoUrl('   ')).toBe('');
    expect(forvoUrl(null)).toBe('');
  });
});

describe('forvoTerm', () => {
  it('drops learning notation and trailing punctuation', () => {
    expect(forvoTerm('avoir du mal à + infinitif')).toBe('avoir du mal à');
    expect(forvoTerm('se projeter dans (GN)')).toBe('se projeter dans');
    expect(forvoTerm('« astigmatisme »')).toBe('astigmatisme');
    expect(forvoTerm('Merci beaucoup !')).toBe('Merci beaucoup');
  });

  it('keeps hyphenated words and case', () => {
    expect(forvoTerm('peut-être')).toBe('peut-être');
    expect(forvoTerm('Québec')).toBe('Québec');
  });
});
