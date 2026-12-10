import { NavLink, Outlet } from 'react-router-dom';
import { RoleplayProvider, useRoleplay } from './RoleplayContext';
import { useDialogues } from './data';

const MENU = [
  { to: '/roleplay', label: 'Mes dialogues', ko: '스크립트', end: true },
  { to: '/roleplay/expressions', label: 'Expressions clés', ko: '핵심 표현' },
  { to: '/roleplay/listen', label: 'Écoute et prononciation', ko: '듣기·발음' },
  { to: '/roleplay/variants', label: 'Expressions variées', ko: '표현 확장' },
  { to: '/roleplay/vocab', label: 'Vocabulaire thématique', ko: '주제 어휘' },
  { to: '/roleplay/play', label: 'Dialogue IA', ko: '역할극' },
  { to: '/roleplay/prompt', label: 'Générateur de prompt', ko: '외부 AI 프롬프트' },
  { to: '/roleplay/exam', label: 'Examen oral', ko: '모의시험' },
  { to: '/roleplay/errors', label: 'Mes erreurs', ko: '오답 노트' },
  { to: '/roleplay/progress', label: 'Progression', ko: '통계' },
];

function DialogueSelector() {
  const { dialogueId, setDialogueId } = useRoleplay();
  const { data } = useDialogues();
  if (!data) return null;
  const known = data.some((d) => d.id === dialogueId);
  return (
    <select
      value={known ? dialogueId! : ''}
      onChange={(e) => setDialogueId(e.target.value || null)}
      className="w-full rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
      aria-label="현재 스크립트"
    >
      <option value="">— 스크립트 선택 —</option>
      {data.map((d) => (
        <option key={d.id} value={d.id}>
          {d.title}
          {d.topic ? ` · ${d.topic}` : ''}
        </option>
      ))}
    </select>
  );
}

export default function RoleplayLayout() {
  return (
    <RoleplayProvider>
      <div className="flex min-h-full flex-col">
        <div className="sticky top-0 z-20 flex flex-col gap-2 border-b border-slate-200 bg-white/95 px-3 pb-2 pt-3 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
          <div className="flex items-center gap-2">
            <h1 className="shrink-0 text-base font-bold">🎭 Simulation orale</h1>
            <DialogueSelector />
          </div>
          <nav className="-mx-3 flex gap-1 overflow-x-auto px-3 pb-1" aria-label="Simulation orale 메뉴">
            {MENU.map((m) => (
              <NavLink
                key={m.to}
                to={m.to}
                end={m.end}
                className={({ isActive }) =>
                  `shrink-0 rounded-full px-3 py-1 text-xs ${isActive ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`
                }
              >
                <span className="font-semibold">{m.label}</span> <span className="opacity-70">{m.ko}</span>
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="flex-1 p-3">
          <Outlet />
        </div>
      </div>
    </RoleplayProvider>
  );
}

/** Shown by sub-menus that need a selected script. */
export function NeedDialogue() {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700">
      위에서 스크립트를 선택하거나 <NavLink to="/roleplay" className="text-indigo-600 underline">Mes dialogues</NavLink>에서 새 교재를 등록하세요.
    </div>
  );
}
