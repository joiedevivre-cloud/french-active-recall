import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { useRoleplay } from '../RoleplayContext';
import { NeedDialogue } from '../RoleplayLayout';
import { deleteExample, useDialogueBundle, useExamples, useInvalidate } from '../data';
import { describeRoleplayError, roleplayApi } from '../client';
import { useTts } from '../components/useTts';
import { Btn, Card, ErrorNote, Select, SourceBadge, SpeakBtn, Spinner, Toggle, TtsControls, roleLabelOf, speakerColor } from '../components/ui';
import { ExamplesBlock } from '../components/ExamplesBlock';
import { turnText } from '../types';

export default function VariantsPage() {
  const { dialogueId } = useRoleplay();
  const { data: bundle, isLoading } = useDialogueBundle(dialogueId);
  const turns = bundle?.turns ?? [];
  const exprs = bundle?.expressions ?? [];
  const { data: examples = [] } = useExamples(exprs.map((e) => e.id), turns.map((t) => t.id));
  const tts = useTts({ dialogueId, roleKeys: bundle?.dialogue.roles.map((r) => r.key) });
  const invalidate = useInvalidate();
  const [tab, setTab] = useState<'variants' | 'apply'>('variants');
  const [role, setRole] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [exprId, setExprId] = useState<string>('');
  const [showKo, setShowKo] = useState(true);

  if (!dialogueId) return <NeedDialogue />;
  if (isLoading || !bundle) return <Spinner label="불러오는 중" />;
  const roles = bundle.dialogue.roles;
  const learnerRole = role || roles[roles.length - 1]?.key || 'B';
  const selectedExpr = exprs.find((e) => e.id === exprId) ?? exprs[0];

  async function gen(turnId: string) {
    setBusy(turnId);
    setErr(null);
    const r = await roleplayApi.variants(turnId, 4);
    setBusy(null);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    void invalidate('rp-examples');
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1">
        <Btn variant={tab === 'variants' ? 'primary' : 'soft'} className="text-xs" onClick={() => setTab('variants')}>
          🔀 같은 의미 · 다른 표현
        </Btn>
        <Btn variant={tab === 'apply' ? 'primary' : 'soft'} className="text-xs" onClick={() => setTab('apply')}>
          🧩 표현 응용 문장
        </Btn>
      </div>
      <Card className="flex flex-col gap-2">
        <TtsControls tts={tts} compact />
        <Toggle checked={showKo} onChange={setShowKo} label="한국어 표시" />
        <p className="text-[11px] text-slate-500">교재 표현을 먼저 익히고, 아래 AI 표현은 선택적으로 확장 학습하세요. 맞는 문장은 모두 정답이에요 — 사용 빈도에 대한 근거 없는 단정은 하지 않아요.</p>
      </Card>
      {err && <ErrorNote>{err}</ErrorNote>}

      {tab === 'variants' ? (
        <>
          <Select label="내 역할" value={learnerRole} onChange={setRole} options={roles.map((r) => ({ value: r.key, label: roleLabelOf(roles, r.key) }))} />
          {turns
            .filter((t) => t.speaker_key === learnerRole && turnText(t))
            .map((t) => {
              const prev = turns.filter((x) => x.sequence < t.sequence).slice(-1)[0];
              const vs = examples.filter((x) => x.turn_id === t.id && x.kind === 'variant');
              return (
                <Card key={t.id} className="flex flex-col gap-1">
                  {prev && prev.speaker_key !== learnerRole && (
                    <p className="text-xs text-slate-500">
                      {roleLabelOf(roles, prev.speaker_key)}: {turnText(prev)}
                    </p>
                  )}
                  <div className={`flex items-start gap-1 rounded-lg border-l-4 p-2 ${speakerColor(roles, t.speaker_key)}`}>
                    <SpeakBtn tts={tts} text={turnText(t)} role={t.speaker_key} />
                    <span className="flex-1 text-sm font-semibold">
                      {turnText(t)}
                      {showKo && t.translation_ko && <span className="block text-xs font-normal text-slate-500">{t.translation_ko}</span>}
                    </span>
                    <SourceBadge source="original" />
                  </div>
                  {vs.map((v) => (
                    <div key={v.id} className="ml-3 flex items-start gap-1 rounded-lg bg-slate-50 p-2 text-sm dark:bg-slate-800">
                      <SpeakBtn tts={tts} text={v.text_fr} role={t.speaker_key} />
                      <span className="flex-1">
                        <ClickableSentence text={v.text_fr} tts={tts} role={t.speaker_key} /> {v.is_quebec && <span className="rounded bg-sky-100 px-1 text-[10px] text-sky-800">Québec</span>}
                        {showKo && v.text_ko && <span className="block text-xs text-slate-500">{v.text_ko}</span>}
                        <span className="block text-[11px] text-slate-500">
                          {v.structure && <>구조: {v.structure} · </>}
                          {v.level && <>{v.level} · </>}
                          {v.register_ko}
                        </span>
                        {v.usage_ko && <span className="block text-[11px] text-slate-500">사용 상황: {v.usage_ko}</span>}
                        {v.difference_ko && <span className="block text-[11px] text-indigo-600">원문과 차이: {v.difference_ko}</span>}
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        <SourceBadge source="ai" />
                        <button type="button" className="text-xs text-slate-400" aria-label="삭제" onClick={() => void deleteExample(v.id).then(() => invalidate('rp-examples'))}>
                          ✕
                        </button>
                      </span>
                    </div>
                  ))}
                  <Btn variant="soft" className="self-start text-xs" disabled={busy !== null} onClick={() => void gen(t.id)}>
                    {busy === t.id ? '생성 중…' : vs.length ? '＋ 다른 표현 더 보기' : '🤖 다른 자연스러운 표현 보기'}
                  </Btn>
                </Card>
              );
            })}
        </>
      ) : (
        <>
          {!exprs.length && <p className="text-sm text-slate-500">핵심 표현이 없어요.</p>}
          {exprs.length > 0 && (
            <select value={selectedExpr?.id ?? ''} onChange={(e) => setExprId(e.target.value)} className="rounded-lg border px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950">
              {exprs.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.expression_fr} — {e.expression_ko}
                </option>
              ))}
            </select>
          )}
          {selectedExpr && (
            <Card className="flex flex-col gap-2">
              <p className="font-bold">
                {selectedExpr.expression_fr} <SourceBadge source={selectedExpr.source_type} />
              </p>
              {selectedExpr.source_sentence_fr && (
                <p className="text-sm">
                  <SpeakBtn tts={tts} text={selectedExpr.source_sentence_fr} /> 교재 문장: {selectedExpr.source_sentence_fr}
                </p>
              )}
              {selectedExpr.grammar_note && <p className="text-xs text-slate-600">{selectedExpr.grammar_note}</p>}
              <ExamplesBlock expr={selectedExpr} examples={examples.filter((x) => x.key_expression_id === selectedExpr.id)} tts={tts} showKo={showKo} showFr />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
