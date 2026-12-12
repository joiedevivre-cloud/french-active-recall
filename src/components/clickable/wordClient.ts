// Word panel data: the on-demand AI lookup (cached on this device so the same
// word in the same sentence never costs a second call) and the explicit
// "단어장에 추가". Selecting a word never writes anything.
import { supabase } from '@/lib/supabase';
import { searchTextFr } from '@/lib/frTokens';
import { describeRoleplayError, roleplayApi, type WordInfo } from '@/features/roleplay/client';

export type { WordInfo };

// v2: French-only grammar labels (word-v2 prompt)
const CACHE_KEY = 'word-info:v2';
const CACHE_MAX = 300;

type Cache = Record<string, { at: number; info: WordInfo }>;

export function wordCacheKey(word: string, sentence: string): string {
  return `${searchTextFr(word).toLowerCase()}|${searchTextFr(sentence).toLowerCase()}`;
}

function readCache(): Cache {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Cache;
  } catch {
    return {};
  }
}

export function cachedWordInfo(word: string, sentence: string): WordInfo | null {
  return readCache()[wordCacheKey(word, sentence)]?.info ?? null;
}

function writeCache(word: string, sentence: string, info: WordInfo) {
  const cache = readCache();
  cache[wordCacheKey(word, sentence)] = { at: Date.now(), info };
  const keys = Object.keys(cache);
  if (keys.length > CACHE_MAX) {
    keys.sort((a, b) => cache[a].at - cache[b].at);
    for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete cache[k];
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage full: the lookup still works, it just isn't cached */
  }
}

/** Cached answer, or ONE AI call. Errors come back as a Korean message. */
export async function lookupWord(word: string, sentence: string): Promise<{ ok: true; info: WordInfo } | { ok: false; message: string }> {
  const hit = cachedWordInfo(word, sentence);
  if (hit) return { ok: true, info: hit };
  const r = await roleplayApi.word(searchTextFr(word), sentence);
  if (!r.ok) return { ok: false, message: describeRoleplayError(r.error) };
  writeCache(word, sentence, r.data.word);
  return { ok: true, info: r.data.word };
}

/**
 * Adds the lemma to the 단어장 (lemmas), remembers the tapped form (forms[],
 * used by search) and stores the meaning as a 'dictionary' usage. Existing
 * entries are never overwritten. Returns the lemma id and whether it was new.
 */
export async function addWordToVocabulary(userId: string, info: WordInfo, tappedForm: string): Promise<{ lemmaId: string; created: boolean }> {
  const lemma = info.lemma.trim();
  const form = searchTextFr(tappedForm);
  const { data: existing, error: readErr } = await supabase.from('lemmas').select('id, forms').eq('user_id', userId).eq('lemma', lemma).maybeSingle();
  if (readErr) throw new Error(readErr.message);

  let lemmaId: string;
  let created = false;
  if (existing) {
    lemmaId = existing.id as string;
    const forms = Array.isArray(existing.forms) ? (existing.forms as string[]) : [];
    if (form && form.toLowerCase() !== lemma.toLowerCase() && !forms.some((f) => f.toLowerCase() === form.toLowerCase())) {
      await supabase.from('lemmas').update({ forms: [...forms, form] }).eq('id', lemmaId);
    }
  } else {
    const row: Record<string, unknown> = { user_id: userId, lemma, part_of_speech: info.part_of_speech || null };
    if (form && form.toLowerCase() !== lemma.toLowerCase()) row.forms = [form];
    const { data, error } = await supabase.from('lemmas').insert(row).select('id').single();
    if (error || !data) throw new Error(error?.message ?? 'insert_failed');
    lemmaId = data.id as string;
    created = true;
  }

  const meaning = info.meaning_ko.trim();
  if (meaning) {
    await supabase
      .from('lemma_usages')
      .upsert({ user_id: userId, lemma_id: lemmaId, label: meaning.slice(0, 60), meaning_ko: meaning, source: 'dictionary' }, { onConflict: 'lemma_id,label', ignoreDuplicates: true });
  }
  return { lemmaId, created };
}
