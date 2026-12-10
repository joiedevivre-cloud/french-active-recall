import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

/** The script currently selected in Simulation orale, shared by every sub-menu and kept across reloads. */
interface Ctx {
  dialogueId: string | null;
  setDialogueId: (id: string | null) => void;
}

const RoleplayCtx = createContext<Ctx>({ dialogueId: null, setDialogueId: () => {} });
const KEY = 'roleplay:selected-dialogue';

export function RoleplayProvider({ children }: { children: ReactNode }) {
  const [dialogueId, setId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (dialogueId) localStorage.setItem(KEY, dialogueId);
      else localStorage.removeItem(KEY);
    } catch {
      /* convenience only */
    }
  }, [dialogueId]);
  return <RoleplayCtx.Provider value={{ dialogueId, setDialogueId: setId }}>{children}</RoleplayCtx.Provider>;
}

export function useRoleplay() {
  return useContext(RoleplayCtx);
}
