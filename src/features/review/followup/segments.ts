import type { Segment, SegmentRole } from '../../../../supabase/functions/_shared/reviewFollowup';

/** Color per syntactic role (Sujet gray, Verbe purple, COD blue, COI green, Complément prépositionnel orange). */
export const ROLE_STYLES: Record<SegmentRole, { text: string; tag: string; short: string }> = {
  sujet: { text: 'text-slate-700 dark:text-slate-200 border-slate-400', tag: 'text-slate-500', short: 'Sujet' },
  verbe: { text: 'text-purple-700 dark:text-purple-300 border-purple-500', tag: 'text-purple-600 dark:text-purple-400', short: 'Verbe' },
  cod: { text: 'text-blue-700 dark:text-blue-300 border-blue-500', tag: 'text-blue-600 dark:text-blue-400', short: 'COD' },
  coi: { text: 'text-green-700 dark:text-green-300 border-green-500', tag: 'text-green-600 dark:text-green-400', short: 'COI' },
  complement_prepositionnel: {
    text: 'text-orange-700 dark:text-orange-300 border-orange-500',
    tag: 'text-orange-600 dark:text-orange-400',
    short: 'Compl. prép.',
  },
  complement_circonstanciel: { text: 'text-amber-800 dark:text-amber-200 border-amber-400', tag: 'text-amber-700 dark:text-amber-300', short: 'Compl. circ.' },
  attribut: { text: 'text-teal-700 dark:text-teal-300 border-teal-500', tag: 'text-teal-600 dark:text-teal-400', short: 'Attribut' },
  pronom_reflechi: { text: 'text-pink-700 dark:text-pink-300 border-pink-400', tag: 'text-pink-600 dark:text-pink-400', short: 'Pronom réfl.' },
  autre: { text: 'text-slate-500 border-transparent', tag: 'text-slate-400', short: '' },
};

export type AlignedPiece = { text: string; segment: Segment | null };

/**
 * Lays the AI's segments back onto the real sentence, in order, so the
 * sentence is shown exactly as written with each component colored and its
 * tag underneath. Text the segments don't cover (spaces, punctuation the
 * model skipped) becomes an uncolored piece. If the segments don't line up
 * with the sentence (fewer than half found in order), returns null and the
 * caller falls back to "plain sentence + tag chips" instead of showing a
 * garbled sentence.
 */
export function alignSegments(sentence: string, segments: Segment[]): AlignedPiece[] | null {
  if (!sentence || segments.length === 0) return null;
  const pieces: AlignedPiece[] = [];
  const lower = sentence.toLowerCase();
  let cursor = 0;
  let matched = 0;
  for (const seg of segments) {
    const needle = seg.text.trim();
    if (!needle) continue;
    const at = lower.indexOf(needle.toLowerCase(), cursor);
    if (at < 0) continue;
    if (at > cursor) pieces.push({ text: sentence.slice(cursor, at), segment: null });
    pieces.push({ text: sentence.slice(at, at + needle.length), segment: seg });
    cursor = at + needle.length;
    matched++;
  }
  if (matched === 0 || matched * 2 < segments.length) return null;
  if (cursor < sentence.length) pieces.push({ text: sentence.slice(cursor), segment: null });
  return pieces;
}
