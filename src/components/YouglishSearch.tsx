import { useState } from 'react';
import { youglishUrl } from '@/lib/speech';

interface YouglishSearchProps {
  /** Search candidates, most useful first (see youglishCandidates in src/lib/youglish.ts). */
  queries: string[];
  /** 'chip' = the existing rounded "🎬 YouGlish" button; 'inline' = a small text link inside cards. */
  variant?: 'chip' | 'inline';
}

/**
 * The one YouGlish entry point. Opens a small panel where the learner can
 * pick a candidate (base form or a conjugated form found in their own
 * sentences) or edit the query, then opens YouGlish in a new tab. No API
 * call -- it's just a link built by youglishUrl().
 */
export function YouglishSearch({ queries, variant = 'inline' }: YouglishSearchProps) {
  const candidates = queries.map((q) => q.trim()).filter(Boolean);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(candidates[0] ?? '');
  if (candidates.length === 0) return null;

  const trigger =
    variant === 'chip'
      ? 'rounded-full border border-slate-300 px-3 py-1 dark:border-slate-700'
      : 'text-xs text-slate-400 underline decoration-dotted';

  return (
    <span className="inline-flex flex-col">
      <button type="button" onClick={() => setOpen((v) => !v)} className={`self-start ${trigger}`} aria-expanded={open}>
        🎬 YouGlish
      </button>
      {open && (
        <span className="mt-1 flex flex-col gap-1.5 rounded-xl bg-slate-50 p-2 text-xs dark:bg-slate-900">
          {candidates.length > 1 && (
            <span className="flex flex-wrap gap-1">
              {candidates.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => setQuery(c)}
                  className={`rounded-full border px-2 py-0.5 italic ${
                    c === query ? 'border-blue-400 text-blue-600 dark:text-blue-400' : 'border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {c}
                </button>
              ))}
            </span>
          )}
          <span className="flex gap-1">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="YouGlish 검색어"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
            <a
              href={query.trim() ? youglishUrl(query) : undefined}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={!query.trim()}
              className={`shrink-0 rounded-lg bg-blue-600 px-3 py-1 text-sm font-medium text-white ${query.trim() ? '' : 'pointer-events-none opacity-40'}`}
            >
              검색
            </a>
          </span>
        </span>
      )}
    </span>
  );
}
