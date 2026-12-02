import { describe, expect, it } from 'vitest';
import { flashcardYouglishQueries, realizedForm, youglishCandidates, youglishQueryFromPattern } from '@/lib/youglish';
import { youglishUrl } from '@/lib/speech';

describe('youglishQueryFromPattern: notation -> spoken French', () => {
  it.each([
    ['prendre la peine de + infinitif', 'prendre la peine de'],
    ['répondre à + groupe nominal (GN)', 'répondre à'],
    ['répondre à + GN', 'répondre à'],
    ['avoir du mal à + infinitif', 'avoir du mal à'],
    ['être stupéfait de + GN', 'stupéfait de'],
    ['se projeter dans + groupe nominal (GN)', 'se projeter dans'],
    ['se mettre à + inf.', 'se mettre à'],
    ['bien que + proposition au subjonctif', 'bien que'],
    ["se rendre compte que + proposition à l'indicatif", 'se rendre compte que'],
    ['continuer à / de + infinitif', 'continuer à'],
    ['faire de la peine à qqn', 'faire de la peine à'],
    ['confier qqch à qqn', 'confier'],
    ['penser à qqn/qqch', 'penser à'],
    ['à peine', 'à peine'],
    ["ce n'est pas la peine de + infinitif", "ce n'est pas la peine de"],
    ['malgré + groupe nominal (GN)', 'malgré'],
    ['être', 'être'],
    ['', ''],
  ])('%s -> %s', (pattern, expected) => {
    expect(youglishQueryFromPattern(pattern)).toBe(expected);
  });
});

describe('realizedForm: the conjugated form used in a real sentence', () => {
  const q = 'prendre la peine de';
  it.each([
    ['Elle prend la peine de répondre à la question.', 'prend la peine de'],
    ['Il ne prend même pas la peine de me comprendre.', 'ne prend même pas la peine de'],
    ["Il n'a même pas pris la peine de me répondre.", "n'a même pas pris la peine de"],
    ["Merci d'avoir pris la peine de me prévenir.", "d'avoir pris la peine de"],
    ["Elle prend la peine d'y répondre elle-même.", "prend la peine d'y"],
    ["Tu aurais pu prendre la peine de m'appeler.", 'prendre la peine de'],
  ])('%s', (sentence, expected) => {
    expect(realizedForm(sentence, q)).toBe(expected);
  });

  it('null when the expression is not in the sentence or the anchor is too short', () => {
    expect(realizedForm('Je suis fatiguée.', q)).toBeNull();
    expect(realizedForm('Je me suis mise à chercher.', 'se mettre à')).toBeNull();
  });
});

describe('youglishCandidates', () => {
  it('base form first, then forms from this sentence and the stored examples, no duplicates', () => {
    expect(
      youglishCandidates('prendre la peine de + infinitif', {
        forms: ['prend la peine de répondre'],
        sentences: ["Il n'a même pas pris la peine de me répondre.", 'Elle prend toujours la peine de m’écouter.', 'Elle prend la peine de venir.'],
      })
    ).toEqual(['prendre la peine de', 'prend la peine de', "n'a même pas pris la peine de", 'prend toujours la peine de']);
  });

  it('uses a short stored form as-is when the pattern has no usable anchor', () => {
    expect(youglishCandidates('être stupéfait de + GN', { forms: ['stupéfaite de'] })).toEqual(['stupéfait de', 'stupéfaite de']);
  });

  it('the URL is the existing helper: encoded expression + /french', () => {
    expect(youglishUrl("n'a même pas pris la peine de")).toBe(
      `https://youglish.com/pronounce/${encodeURIComponent("n'a même pas pris la peine de")}/french`
    );
  });
});

describe('flashcardYouglishQueries', () => {
  it('uses the core pattern + the form used in the saved sentence', () => {
    expect(
      flashcardYouglishQueries({
        expressionFr: 'Il ne prend même pas la peine de me comprendre.',
        corePattern: 'prendre la peine de + infinitif',
        matchedForm: 'ne prend même pas la peine de me comprendre',
      })
    ).toEqual(['prendre la peine de', 'ne prend même pas la peine de']);
  });

  it('falls back to key_phrase, then to a short expression as-is; a long unanalysed sentence gets nothing', () => {
    expect(flashcardYouglishQueries({ expressionFr: "J'ai du mal à dormir.", keyPhrase: 'avoir du mal à + infinitif' })[0]).toBe('avoir du mal à');
    expect(flashcardYouglishQueries({ expressionFr: 'Ça ne fait rien.' })).toEqual(['Ça ne fait rien']);
    expect(flashcardYouglishQueries({ expressionFr: 'Je ne me projetais pas en me disant qu’un jour j’aurais mon nom.' })).toEqual([]);
  });
});
