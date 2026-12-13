import { describe, expect, it } from 'vitest';
import {
  WORD_POS,
  WORD_SYSTEM_PROMPT,
  buildExamplesPrompt,
  buildVariantsPrompt,
  filterExamples,
  sameSkeleton,
  sanitizeWordInfo,
  wordCacheKey,
} from '../../../../supabase/functions/_shared/roleplay';
import { frenchVoiceFor } from '@/lib/speech';

const HANGUL_GRAMMAR = /(동사|명사|형용사|부사|접속법|직설법|조건법|복합과거|반과거|직접목적어|간접목적어|관계절|종속절)/;

describe('word lookup', () => {
  it('cache key: same word + same sentence = same key, another sentence = another key', () => {
    expect(wordCacheKey('vois', 'Je vois flou.')).toBe(wordCacheKey(' Vois ', 'je  vois flou.'));
    expect(wordCacheKey('aujourd’hui', 'C’est aujourd’hui.')).toBe(wordCacheKey("aujourd'hui", "C'est aujourd'hui."));
    expect(wordCacheKey('été', 'Un été chaud.')).toBe(wordCacheKey('été', 'Un été chaud.'));
    expect(wordCacheKey('vois', 'Je vois flou.')).not.toBe(wordCacheKey('vois', 'Tu vois ce que je veux dire ?'));
  });

  it('part of speech is a French term; Korean or unknown values are replaced', () => {
    expect(WORD_POS.some((p) => HANGUL_GRAMMAR.test(p))).toBe(false);
    expect(sanitizeWordInfo({ lemma: 'voir', part_of_speech: 'verbe', meaning_ko: '보다', context_meaning_ko: '보이다' }, 'vois').part_of_speech).toBe('verbe');
    expect(sanitizeWordInfo({ lemma: 'voir', part_of_speech: '동사' }, 'vois').part_of_speech).toBe('locution');
    expect(sanitizeWordInfo({}, 'vois').lemma).toBe('vois');
  });

  it('the prompt forbids Korean grammar terms and IPA', () => {
    expect(WORD_SYSTEM_PROMPT).toMatch(/French only/);
    expect(WORD_SYSTEM_PROMPT).toMatch(/Never write Korean grammar terms/);
    expect(WORD_SYSTEM_PROMPT).toMatch(/Do not give IPA/);
  });
});

describe('application examples prompt', () => {
  const prompt = buildExamplesPrompt({ expressionFr: 'avoir tendance à', structure: 'avoir tendance à + infinitif', sourceSentence: "J'ai tendance à plisser les yeux.", level: 'B1', topics: [], count: 5, avoid: ['Il a tendance à oublier.'], withContrast: false });

  it('contains the naturalness, natural-variety, translation, per-sentence CEFR and French-terms rules', () => {
    expect(prompt).toMatch(/Naturalness/);
    expect(prompt).toMatch(/Variety comes from different real situations and messages/);
    expect(prompt).toMatch(/never reuse a situation with only a word swapped/);
    expect(prompt).toMatch(/THEN translate it into Korean/);
    expect(prompt).toMatch(/cefr_level = your estimate/);
    expect(prompt).toMatch(/independent reviewer will check every sentence/);
    expect(prompt).toMatch(/French only/);
    expect(prompt).toMatch(/never Korean grammar terms, never both/);
    expect(prompt).toContain('"Il a tendance à oublier."');
  });

  it('variants prompt also keeps grammar terms French only', () => {
    expect(buildVariantsPrompt({ questionFr: null, lineFr: 'Bonjour', count: 3, avoid: [] })).toMatch(/French grammar terminology only/);
  });
});

describe('filterExamples', () => {
  const ok = { grammar_ok: true, expression_used_correctly: true, natural_ok: true, translation_ok: true, structure_unique: true };
  const ex = (text_fr: string, structure_fr: string, extra: Record<string, unknown> = {}) => ({ text_fr, text_ko: '번역', structure_fr, cefr_level: 'B1', is_quebec: false, topic: 'santé', self_check: ok, ...extra });

  it('drops same-frame repeats, self-check failures and known sentences; keeps per-sentence CEFR', () => {
    const out = filterExamples(
      [
        ex("J'ai tendance à oublier mes clés.", 'présent + infinitif'),
        ex('Tu as tendance à oublier tes clés.', 'présent + infinitif (sujet tu)'), // only the subject swapped
        ex("Il n'a jamais eu tendance à se plaindre.", 'passé composé + négation ne… jamais', { cefr_level: 'B2' }),
        ex('Elle avait tendance à arriver en retard.', 'présent + infinitif'), // same structure_fr as #1
        ex('Si tu as tendance à te fatiguer, repose-toi.', 'subordonnée de condition + impératif', { self_check: { ...ok, natural_ok: false } }),
        ex('Il a tendance à oublier.', 'présent'), // already stored
        ex('Nous aurions tendance à refuser.', 'conditionnel présent', { cefr_level: 'Z9' }),
      ],
      { avoid: ['Il a tendance à oublier.'], level: 'B1' }
    );
    expect(out.map((e) => e.text_fr)).toEqual(["J'ai tendance à oublier mes clés.", "Il n'a jamais eu tendance à se plaindre.", 'Nous aurions tendance à refuser.']);
    expect(out.map((e) => e.cefr_level)).toEqual(['B1', 'B2', 'B1']);
  });

  it('sameSkeleton: one or two swapped words is the same sentence frame', () => {
    expect(sameSkeleton("J'ai tendance à oublier mes clés.", 'Tu as tendance à oublier tes clés.')).toBe(true);
    expect(sameSkeleton('Il est arrivé en retard à son travail.', 'Elle est arrivée en retard à son travail.')).toBe(true);
    expect(sameSkeleton("J'ai tendance à oublier mes clés.", "Il n'a jamais eu tendance à se plaindre.")).toBe(false);
    expect(sameSkeleton('Si tu as tendance à te fatiguer, repose-toi.', 'Tu as tendance à te fatiguer.')).toBe(false);
  });
});

describe('frenchVoiceFor: French text is never read by a non-French voice', () => {
  const en = { voiceURI: 'en', name: 'Google US English', lang: 'en-US' };
  const frFR = { voiceURI: 'frfr', name: 'Google français', lang: 'fr-FR' };
  const frCA = { voiceURI: 'frca', name: 'Microsoft Sylvie', lang: 'fr_CA' };

  it('blocks when the device lists voices but none is French', () => {
    expect(frenchVoiceFor([en], 'fr-CA')).toEqual({ voice: null, blocked: true });
  });
  it('prefers the requested accent, else any French voice', () => {
    expect(frenchVoiceFor([en, frFR, frCA], 'fr-CA').voice).toBe(frCA);
    expect(frenchVoiceFor([en, frFR], 'fr-CA').voice).toBe(frFR);
    expect(frenchVoiceFor([en, frFR, frCA], 'fr-FR').voice).toBe(frFR);
  });
  it('ignores a chosen voice that is not French', () => {
    expect(frenchVoiceFor([en, frFR], 'fr-CA', 'en').voice).toBe(frFR);
    expect(frenchVoiceFor([en, frFR, frCA], 'fr-FR', 'frca').voice).toBe(frCA);
  });
  it('does not block when the browser reports no voices at all (it gets lang=fr-*)', () => {
    expect(frenchVoiceFor([], 'fr-CA')).toEqual({ voice: null, blocked: false });
  });
});
