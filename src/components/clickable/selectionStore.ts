// Which words are selected, app-wide: only ONE sentence holds a selection at
// a time (tapping a word elsewhere clears the old one). Kept in
// sessionStorage so the selection is still there after visiting Forvo in
// another tab or if the mobile browser reloads the page on return.
import { useSyncExternalStore } from 'react';

export interface WordSelection {
  /** which sentence instance (ClickableSentence selKey) */
  key: string;
  /** the sentence text, so a stale key never highlights a different sentence */
  text: string;
  indexes: number[];
}

interface State {
  multi: boolean;
  sel: WordSelection | null;
}

const STORAGE_KEY = 'word-selection:v1';

function load(): State {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as State | null;
    if (s && typeof s.multi === 'boolean') return s;
  } catch {
    /* ignore */
  }
  return { multi: false, sel: null };
}

let state: State = typeof window === 'undefined' ? { multi: false, sel: null } : load();
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
  for (const l of listeners) l();
}

export const wordSelection = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** Single mode: this word only. Multi mode: toggle it (in this sentence; other sentences are cleared). Returns true when the word is now selected. */
  tap(key: string, text: string, index: number): boolean {
    const same = state.sel && state.sel.key === key && state.sel.text === text ? state.sel : null;
    if (!state.multi) {
      set({ ...state, sel: { key, text, indexes: [index] } });
      return true;
    }
    const cur = same?.indexes ?? [];
    const on = !cur.includes(index);
    const indexes = on ? [...cur, index].sort((a, b) => a - b) : cur.filter((i) => i !== index);
    set({ ...state, sel: indexes.length ? { key, text, indexes } : null });
    return on;
  },
  clear() {
    if (state.sel) set({ ...state, sel: null });
  },
  setMulti(multi: boolean) {
    // leaving multi mode keeps only the first selected word
    const sel = !multi && state.sel && state.sel.indexes.length > 1 ? { ...state.sel, indexes: [state.sel.indexes[0]] } : state.sel;
    set({ multi, sel });
  },
};

/** The selection if it belongs to this sentence instance, else null; plus the global mode. */
export function useWordSelection(key: string, text: string): { sel: WordSelection | null; multi: boolean } {
  const s = useSyncExternalStore(wordSelection.subscribe, wordSelection.get, wordSelection.get);
  return { sel: s.sel && s.sel.key === key && s.sel.text === text ? s.sel : null, multi: s.multi };
}
