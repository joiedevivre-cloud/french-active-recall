import { useState } from 'react';
import type { Draft, DraftTurn } from '../core/draft';
import { expressionOccursIn } from '../core/draft';
import { Btn, Card, SourceBadge, speakerColor } from '../components/ui';

/**
 * Review screen for an analyzed (or plain-parsed) dialogue. Nothing is saved
 * until the learner confirms. Original lines are shown verbatim; a typo fix
 * goes into "교정 문장", never over the original. Lines the analyzer could not
 * read are empty and flagged -- the learner types them from the book.
 */
export function DraftEditor({ draft, onChange, onSave, saving, sourcePreview }: { draft: Draft; onChange: (d: Draft) => void; onSave: () => void; saving: boolean; sourcePreview?: string[] }) {
  const [showSource, setShowSource] = useState(false);
  const set = (p: Partial<Draft>) => onChange({ ...draft, ...p });
  const setTurn = (i: number, p: Partial<DraftTurn>) => set({ turns: draft.turns.map((t, j) => (j === i ? { ...t, ...p } : t)) });
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= draft.turns.length) return;
    const turns = [...draft.turns];
    [turns[i], turns[j]] = [turns[j], turns[i]];
    // keep index references pointing at the same lines
    const remap = (k: number | null) => (k === i ? j : k === j ? i : k);
    set({
      turns: turns.map((t) => ({ ...t, answerIndex: remap(t.answerIndex) })),
      required: draft.required.map((r) => ({ ...r, turnIndex: remap(r.turnIndex) })),
      expressions: draft.expressions.map((e) => ({ ...e, turnIndex: remap(e.turnIndex) })),
      wasReordered: true,
    });
  };
  const flagged = draft.turns.filter((t) => t.needsVerification).length;
  const lineOf = (i: number | null) => (i === null ? '' : draft.turns[i]?.correctedText || draft.turns[i]?.originalText || '');

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2">
        <h2 className="text-sm font-bold">1. 기본 정보</h2>
        <input value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="스크립트 제목" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950" />
        <div className="grid grid-cols-2 gap-2">
          <input value={draft.topic} onChange={(e) => set({ topic: e.target.value })} placeholder="주제 (Chez l'optométriste)" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950" />
          <input value={draft.category} onChange={(e) => set({ category: e.target.value })} placeholder="카테고리 키 (optometrist…)" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950" />
        </div>
        <textarea value={draft.situationKo} onChange={(e) => set({ situationKo: e.target.value })} placeholder="상황 설명 (한국어)" rows={2} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950" />
        <label className="text-xs text-slate-500">
          예상 CEFR{' '}
          <select value={draft.cefr} onChange={(e) => set({ cefr: e.target.value })} className="rounded border border-slate-300 dark:border-slate-700 dark:bg-slate-950">
            {['A1', 'A2', 'B1', 'B2', 'C1'].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-slate-500">등장인물 / 역할</span>
          {draft.roles.map((r, i) => (
            <div key={r.key} className="flex items-center gap-2">
              <span className="w-5 text-xs font-bold">{r.key}</span>
              <input value={r.name} onChange={(e) => set({ roles: draft.roles.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className="flex-1 rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
              <input value={r.role_label} onChange={(e) => set({ roles: draft.roles.map((x, j) => (j === i ? { ...x, role_label: e.target.value } : x)) })} placeholder="역할 (Patient…)" className="flex-1 rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
            </div>
          ))}
          <Btn variant="soft" className="self-start text-xs" onClick={() => set({ roles: [...draft.roles, { key: String.fromCharCode(65 + draft.roles.length), name: `Personne ${draft.roles.length + 1}`, role_label: '', description_ko: '' }] })}>
            + 역할 추가
          </Btn>
        </div>
      </Card>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold">2. 대사 ({draft.turns.length}) — 교재 원문</h2>
          {draft.inputKind !== 'text' && sourcePreview?.length ? (
            <Btn variant="soft" className="text-xs" onClick={() => setShowSource((v) => !v)}>
              {showSource ? '원본 이미지 닫기' : '원본 이미지와 대조'}
            </Btn>
          ) : null}
        </div>
        {showSource && sourcePreview && (
          <div className="flex gap-2 overflow-x-auto">
            {sourcePreview.map((src, i) => (
              <img key={i} src={src} alt={`원본 ${i + 1}`} className="max-h-96 rounded-lg border" />
            ))}
          </div>
        )}
        {draft.wasReordered && (
          <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            대화 순서를 재구성했어요{draft.reorderNote ? `: ${draft.reorderNote}` : ''}. 교재에 인쇄된 순서는 각 줄의 “교재 #”로 보존돼요.
          </p>
        )}
        {flagged > 0 && (
          <p className="rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
            ⚠️ {flagged}개 줄은 원문을 확실히 읽지 못했거나 붙여넣은 텍스트에서 찾을 수 없어요. 교재를 보고 직접 입력한 뒤 “원문 확인함”을 체크하세요. 체크하지 않으면 “확인 필요”로 저장돼요.
          </p>
        )}
        {draft.turns.map((t, i) => (
          <div key={i} className={`flex flex-col gap-1 rounded-xl border-l-4 p-2 ${speakerColor(draft.roles, t.speakerKey)} ${t.needsVerification ? 'ring-1 ring-red-300' : ''}`}>
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <span className="font-mono text-slate-400">{i + 1}</span>
              <select value={t.speakerKey} onChange={(e) => setTurn(i, { speakerKey: e.target.value })} className="rounded border border-slate-300 bg-white text-xs dark:border-slate-700 dark:bg-slate-900">
                {draft.roles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name || r.key}
                  </option>
                ))}
              </select>
              {t.sourcePosition !== null && <span className="text-slate-400">교재 #{t.sourcePosition}</span>}
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={t.isQuestion} onChange={(e) => setTurn(i, { isQuestion: e.target.checked })} />
                질문
              </label>
              <select value={t.importance} onChange={(e) => setTurn(i, { importance: Number(e.target.value) })} className="rounded border border-slate-300 bg-white text-xs dark:border-slate-700 dark:bg-slate-900">
                <option value={1}>중요도 낮음</option>
                <option value={2}>중요도 보통</option>
                <option value={3}>중요도 높음</option>
              </select>
              <span className="ml-auto flex gap-1">
                <button type="button" onClick={() => move(i, -1)} aria-label="위로">
                  ▲
                </button>
                <button type="button" onClick={() => move(i, 1)} aria-label="아래로">
                  ▼
                </button>
                <button
                  type="button"
                  aria-label="줄 삭제"
                  onClick={() =>
                    set({
                      turns: draft.turns.filter((_, j) => j !== i).map((x) => ({ ...x, answerIndex: x.answerIndex === null || x.answerIndex === i ? null : x.answerIndex > i ? x.answerIndex - 1 : x.answerIndex })),
                      required: draft.required.filter((r) => r.turnIndex !== i).map((r) => ({ ...r, turnIndex: r.turnIndex !== null && r.turnIndex > i ? r.turnIndex - 1 : r.turnIndex })),
                      expressions: draft.expressions.map((e) => ({ ...e, turnIndex: e.turnIndex === i ? null : e.turnIndex !== null && e.turnIndex > i ? e.turnIndex - 1 : e.turnIndex })),
                    })
                  }
                >
                  ✕
                </button>
              </span>
            </div>
            <textarea
              value={t.originalText ?? ''}
              placeholder="[판독 불가] 교재를 보고 원문을 입력하세요"
              onChange={(e) => setTurn(i, { originalText: e.target.value || null })}
              readOnly={!t.needsVerification && !!t.originalText}
              title={!t.needsVerification && t.originalText ? '추출 원문은 보존돼요. 잘못된 부분은 아래 검토본에 고치세요.' : undefined}
              rows={2}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
            {t.needsVerification && (
              <label className="flex items-center gap-1 text-xs text-red-600">
                <input type="checkbox" checked={false} onChange={() => t.originalText && setTurn(i, { needsVerification: false })} disabled={!t.originalText} />
                원문 확인함 (교재와 대조했어요)
              </label>
            )}
            <input
              value={t.correctedText ?? ''}
              onChange={(e) => setTurn(i, { correctedText: e.target.value || null })}
              placeholder="검토본 — 잘못 추출됐거나 오타가 있으면 여기에 고친 문장 (학습에는 검토본 사용)"
              className="rounded-lg border border-dashed border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input value={t.translationKo} onChange={(e) => setTurn(i, { translationKo: e.target.value })} placeholder="한국어 번역" className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-800 dark:bg-slate-950" />
          </div>
        ))}
        <Btn
          variant="soft"
          className="self-start text-xs"
          onClick={() => set({ turns: [...draft.turns, { speakerKey: draft.roles[draft.turns.length % Math.max(1, draft.roles.length)]?.key ?? 'A', sourcePosition: null, originalText: null, correctedText: null, translationKo: '', isQuestion: false, answerIndex: null, importance: 2, needsVerification: true }] })}
        >
          + 교재 대사 추가
        </Btn>
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="text-sm font-bold">3. 필수 질문 · 의사소통 목적 체크리스트</h2>
        <p className="text-[11px] text-slate-500">역할극은 이 목록의 교재 항목을 모두 실제로 답해야 완료돼요. “질문”으로 표시된 줄은 저장할 때 자동으로 추가돼요.</p>
        {draft.required.map((r, i) => (
          <div key={i} className="flex items-start gap-2 text-sm">
            <SourceBadge source={r.fromSource && r.turnIndex !== null ? 'original' : 'ai'} />
            <div className="flex-1">
              <input value={r.purposeKo} onChange={(e) => set({ required: draft.required.map((x, j) => (j === i ? { ...x, purposeKo: e.target.value } : x)) })} className="w-full rounded border border-slate-200 px-1 text-sm dark:border-slate-800 dark:bg-slate-950" />
              <p className="text-xs text-slate-500">{r.turnIndex !== null ? `대사 ${r.turnIndex + 1}: ${lineOf(r.turnIndex)}` : r.questionFr ?? ''}</p>
            </div>
            <button type="button" onClick={() => set({ required: draft.required.filter((_, j) => j !== i) })} aria-label="항목 삭제">
              ✕
            </button>
          </div>
        ))}
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="text-sm font-bold">4. 핵심 표현 ({draft.expressions.filter((e) => e.include).length}/{draft.expressions.length})</h2>
        <p className="text-[11px] text-slate-500">표현이 연결된 대사에 실제로 들어 있으면 “교재 원문”, 아니면 “AI 생성(추천)”으로 저장돼요.</p>
        {draft.expressions.map((e, i) => {
          const original = e.turnIndex !== null && expressionOccursIn(lineOf(e.turnIndex), e.expressionFr);
          return (
            <label key={i} className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={e.include} onChange={(ev) => set({ expressions: draft.expressions.map((x, j) => (j === i ? { ...x, include: ev.target.checked } : x)) })} />
              <span className="flex-1">
                <span className="font-semibold">{e.expressionFr}</span> <span className="text-slate-500">— {e.expressionKo}</span> <SourceBadge source={original ? 'original' : 'ai'} />
                {original && <span className="block text-xs text-slate-400">“{lineOf(e.turnIndex)}”</span>}
              </span>
            </label>
          );
        })}
        {!draft.expressions.length && <p className="text-xs text-slate-400">핵심 표현이 없어요. 저장한 뒤 Expressions clés에서 직접 추가할 수 있어요 (자동 분석을 쓰면 자동으로 추출돼요).</p>}
      </Card>

      <Btn variant="primary" className="py-3 text-base" onClick={onSave} disabled={saving || !draft.turns.length}>
        {saving ? '저장 중…' : '✅ 검토 완료 — 스크립트 확정 저장'}
      </Btn>
    </div>
  );
}
