import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useTts, type Tts } from '@/features/roleplay/components/useTts';

const SharedTtsContext = createContext<Tts | null>(null);

/**
 * One TTS player for the screens that don't have their own (단어장, 표현장,
 * 복습...): clickable sentences use it, so the voice list is loaded once and
 * only one thing plays. Stops when the route changes.
 */
export function SharedTtsProvider({ children }: { children: ReactNode }) {
  const tts = useTts();
  const { pathname } = useLocation();
  const stop = tts.stop;
  useEffect(() => stop(), [pathname, stop]);
  return <SharedTtsContext.Provider value={tts}>{children}</SharedTtsContext.Provider>;
}

export function useSharedTts(): Tts | null {
  return useContext(SharedTtsContext);
}
