import { forvoUrl } from '@/lib/forvo';

interface ForvoButtonProps {
  /** The card's word or expression; notation like "+ infinitif" is dropped (forvoTerm). */
  word: string | null | undefined;
  className?: string;
}

/**
 * "🔊 Forvo 원어민 발음": opens the word's Forvo page in a new tab (mobile and
 * desktop). A plain link -- no API, no key, nothing downloaded. Clicks don't
 * bubble, so it can sit inside a clickable card without opening the card.
 */
export function ForvoButton({ word, className = '' }: ForvoButtonProps) {
  const href = forvoUrl(word);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      title="Forvo에서 원어민 발음 듣기 (새 탭)"
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 ${className}`}
    >
      🔊 Forvo 원어민 발음
    </a>
  );
}
