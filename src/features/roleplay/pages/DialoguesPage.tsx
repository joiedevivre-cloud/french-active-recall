import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useRoleplay } from '../RoleplayContext';
import { bundleToDraft, fillIllegibleTurn, saveDraft, saveReviewedText, softDeleteDialogue, updateTurn, useDialogueBundle, useDialogues, useInvalidate, useTurnRevisions } from '../data';
import { describeRoleplayError, fileToAttachment, roleplayApi, type Attachment } from '../client';
import { analysisToDraft, parseDialogueText, type Draft } from '../core/draft';
import { DraftEditor } from './DraftEditor';
import { Btn, Card, ErrorNote, SourceBadge, Spinner, roleLabelOf, speakerColor } from '../components/ui';
import type { TurnRow } from '../types';

type View = { kind: 'list' } | { kind: 'new' } | { kind: 'review'; draft: Draft; preview: string[]; copiedFrom: string | null };

export default function DialoguesPage() {
  const { user } = useAuth();
  const { dialogueId, setDialogueId } = useRoleplay();
  const { data: list, isLoading } = useDialogues();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const { data: bundle } = useDialogueBundle(dialogueId);

  async function save(draft: Draft, copiedFrom: string | null) {
    if (!user) return;
    setSaving(true);
    setError(null);
    try {
      const id = await saveDraft(user.id, draft, { copiedFrom });
      await invalidate('rp-dialogues', 'rp-bundle');
      setDialogueId(id);
      setView({ kind: 'list' });
    } catch (err) {
      setError(`저장 실패: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (view.kind === 'new') return <NewDialogue onCancel={() => setView({ kind: 'list' })} onDraft={(draft, preview) => setView({ kind: 'review', draft, preview, copiedFrom: null })} />;
  if (view.kind === 'review')
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-bold">분석 결과 검토</h2>
          <Btn onClick={() => setView({ kind: 'list' })}>취소</Btn>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <DraftEditor draft={view.draft} onChange={(d) => setView({ ...view, draft: d })} onSave={() => void save(view.draft, view.copiedFrom)} saving={saving} sourcePreview={view.preview} />
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      <Btn variant="primary" className="py-3" onClick={() => setView({ kind: 'new' })}>
        ＋ 교재 · 스크립트 등록 (이미지 · PDF · 텍스트)
      </Btn>
      {isLoading && <Spinner label="불러오는 중" />}
      {list && !list.length && <p className="text-sm text-slate-500">아직 등록한 스크립트가 없어요.</p>}
      <ul className="flex flex-col gap-2">
        {list?.map((d) => (
          <li key={d.id}>
            <button
              type="button"
              onClick={() => setDialogueId(d.id)}
              className={`w-full rounded-2xl border p-3 text-left ${d.id === dialogueId ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40' : 'border-slate-200 dark:border-slate-800'}`}
            >
              <span className="block text-sm font-semibold">{d.title}</span>
              <span className="block text-xs text-slate-500">
                {d.topic ?? '주제 없음'} · {d.roles.map((r) => r.name).join(' / ')} · {d.cefr_level ?? '—'} · {d.input_kind}
                {d.status === 'draft' && ' · ⚠️ 저장 미완료'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {error && <ErrorNote>{error}</ErrorNote>}
      {bundle && (
        <ScriptManager
          key={bundle.dialogue.id}
          bundle={bundle}
          onDuplicate={() => setView({ kind: 'review', draft: { ...bundleToDraft(bundle), title: `${bundle.dialogue.title} (복제)` }, preview: [], copiedFrom: bundle.dialogue.id })}
          onDelete={async () => {
            if (!confirm(`“${bundle.dialogue.title}”을(를) 삭제할까요? (학습 기록은 남아요)`)) return;
            await softDeleteDialogue(bundle.dialogue.id);
            setDialogueId(null);
            await invalidate('rp-dialogues');
          }}
          onChanged={() => void invalidate('rp-bundle')}
        />
      )}
    </div>
  );
}

function NewDialogue({ onCancel, onDraft }: { onCancel: () => void; onDraft: (d: Draft, preview: string[]) => void }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function addFiles(list: FileList | null) {
    if (!list) return;
    setError(null);
    try {
      const out: Attachment[] = [];
      for (const f of Array.from(list)) out.push(await fileToAttachment(f));
      setFiles((old) => [...old, ...out].slice(0, 8));
    } catch (err) {
      setError(describeRoleplayError(err instanceof Error ? err.message : String(err)));
    }
  }

  async function analyze() {
    setBusy(true);
    setError(null);
    const res = await roleplayApi.analyze(text, files);
    setBusy(false);
    if (!res.ok) return setError(describeRoleplayError(res.error));
    const kind = files.length === 0 ? 'text' : files.every((f) => f.kind === 'image') && !text.trim() ? 'image' : files.every((f) => f.kind === 'pdf') && !text.trim() ? 'pdf' : 'mixed';
    const draft = analysisToDraft(res.data.analysis, res.data.needsVerification, { text, inputKind: kind });
    onDraft(draft, files.filter((f) => f.kind === 'image').map((f) => f.dataUrl));
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="font-bold">교재 · 스크립트 등록</h2>
        <Btn onClick={onCancel}>취소</Btn>
      </div>
      <Card className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">📷 교재 이미지 / 📄 PDF</h3>
        <input ref={inputRef} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
        <Btn variant="soft" onClick={() => inputRef.current?.click()}>
          파일 선택 (여러 장 가능, 최대 8개)
        </Btn>
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {files.map((f, i) => (
              <li key={i} className="relative">
                {f.kind === 'image' ? <img src={f.dataUrl} alt={f.name} className="h-20 rounded border object-cover" /> : <span className="block rounded border p-2 text-xs">📄 {f.name}</span>}
                <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} className="absolute -right-1 -top-1 rounded-full bg-slate-800 px-1.5 text-xs text-white" aria-label="삭제">
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-slate-500">읽을 수 없는 줄은 AI가 추측하지 않고 “판독 불가 · 확인 필요”로 표시해요. 저장 전에 원본과 대조할 수 있어요.</p>
      </Card>
      <Card className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">📝 텍스트 붙여넣기</h3>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          placeholder={'Optométriste : Bonjour, qu’est-ce qui vous amène ?\nPatient : J’ai remarqué que j’ai tendance à plisser les yeux…'}
          className="rounded-lg border border-slate-300 p-2 text-sm dark:border-slate-700 dark:bg-slate-950"
        />
        <div className="flex flex-wrap gap-2">
          <Btn variant="primary" onClick={() => void analyze()} disabled={busy || (!text.trim() && !files.length)}>
            🤖 자동 분석
          </Btn>
          <Btn onClick={() => onDraft(parseDialogueText(text), [])} disabled={busy || !text.trim()} title="AI 없이 '이름: 대사' 줄을 나눠 저장 화면으로">
            💾 AI 없이 저장
          </Btn>
        </div>
        {busy && <Spinner label="AI가 대화문을 분석하고 있어요 (30초~1분)" />}
        {error && <ErrorNote>{error}</ErrorNote>}
      </Card>
    </div>
  );
}

function ScriptManager({ bundle, onDuplicate, onDelete, onChanged }: { bundle: NonNullable<ReturnType<typeof useDialogueBundle>['data']>; onDuplicate: () => void; onDelete: () => void; onChanged: () => void }) {
  const navigate = useNavigate();
  const { dialogue, turns, questions } = bundle;
  const [showOriginal, setShowOriginal] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [fill, setFill] = useState('');

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-sm font-bold">{dialogue.title}</h2>
        <Btn variant="soft" className="text-xs" onClick={() => navigate('/roleplay/listen')}>
          🎧 듣기
        </Btn>
        <Btn variant="soft" className="text-xs" onClick={() => navigate('/roleplay/play')}>
          🎭 역할극
        </Btn>
        <Btn variant="soft" className="text-xs" onClick={onDuplicate}>
          복제·수정
        </Btn>
        <Btn variant="danger" className="text-xs" onClick={onDelete}>
          삭제
        </Btn>
      </div>
      {dialogue.situation_ko && <p className="text-xs text-slate-500">{dialogue.situation_ko}</p>}
      {dialogue.was_reordered && <p className="text-xs text-amber-700">순서 재구성됨{dialogue.reorder_note_ko ? `: ${dialogue.reorder_note_ko}` : ''}</p>}
      <Btn variant="soft" className="self-start text-xs" onClick={() => setShowOriginal((v) => !v)}>
        {showOriginal ? '교재 원문 닫기' : '등록한 교재 원문 보기 (수정 불가)'}
      </Btn>
      {showOriginal && <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-xs dark:bg-slate-950">{dialogue.original_text}</pre>}
      <ol className="flex flex-col gap-1">
        {turns.map((t) => (
          <li key={t.id} className={`rounded-xl border-l-4 p-2 text-sm ${speakerColor(dialogue.roles, t.speaker_key)}`}>
            <div className="flex items-start gap-2">
              <span className="font-mono text-xs text-slate-400">{t.sequence}</span>
              <div className="flex-1">
                <span className="text-xs font-semibold text-slate-500">{roleLabelOf(dialogue.roles, t.speaker_key)}</span> {t.is_question && <span className="text-xs text-indigo-600">질문</span>}{' '}
                <SourceBadge source={t.source_type} /> {t.needs_verification && <span className="text-xs font-semibold text-red-600">확인 필요</span>}
                <p>{t.original_text ?? <span className="italic text-red-500">[판독 불가]</span>}</p>
                {t.corrected_text && <p className="text-xs text-emerald-700">검토본(학습에 사용): {t.corrected_text}</p>}
                {t.reviewed_at && !t.corrected_text && <p className="text-[11px] text-emerald-700">✓ 추출문 확인함</p>}
                {t.translation_ko && <p className="text-xs text-slate-500">{t.translation_ko}</p>}
                {editing === t.id && (
                  <div className="mt-1 flex flex-col gap-1">
                    {t.original_text === null && (
                      <>
                        <input value={fill} onChange={(e) => setFill(e.target.value)} placeholder="교재를 보고 원문 입력" className="rounded border px-1 text-sm dark:bg-slate-950" />
                        <Btn
                          variant="primary"
                          className="self-start text-xs"
                          disabled={!fill.trim()}
                          onClick={async () => {
                            await fillIllegibleTurn(t.id, fill.trim());
                            setEditing(null);
                            onChanged();
                          }}
                        >
                          원문 저장
                        </Btn>
                      </>
                    )}
                    <TurnFields turn={t} onSaved={() => (setEditing(null), onChanged())} />
                  </div>
                )}
              </div>
              <div className="flex flex-col items-end gap-1">
                <label className="flex items-center gap-1 text-[11px]">
                  <input
                    type="checkbox"
                    checked={t.learned}
                    onChange={async (e) => {
                      await updateTurn(t.id, { learned: e.target.checked });
                      onChanged();
                    }}
                  />
                  암기
                </label>
                <button type="button" className="text-[11px] text-indigo-600" onClick={() => (setEditing(editing === t.id ? null : t.id), setFill(''))}>
                  {editing === t.id ? '닫기' : '편집'}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <h3 className="mt-2 text-xs font-bold text-slate-500">필수 질문 · 대사 체크리스트 ({questions.filter((q) => q.source_type === 'original').length})</h3>
      <ul className="flex flex-col gap-1 text-xs">
        {questions.map((q) => (
          <li key={q.id} className="flex gap-2">
            <SourceBadge source={q.source_type} /> {q.purpose_ko}
            {q.question_fr && <span className="text-slate-400">— {q.question_fr}</span>}
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-slate-400">turn은 대사 고유 ID, 번호는 대화 순서예요. AI/OCR이 추출한 원문 줄은 그대로 보존되고, 잘못 추출된 문장은 “검토본”으로 고쳐요 — 학습·역할극·프롬프트에는 검토본이 쓰이고 모든 수정은 이력에 남아 되돌릴 수 있어요. 원문을 고치려면 “복제·수정”으로 새 스크립트를 만드세요.</p>
    </Card>
  );
}

function TurnFields({ turn, onSaved }: { turn: TurnRow; onSaved: () => void }) {
  const [corrected, setCorrected] = useState(turn.corrected_text ?? turn.original_text ?? '');
  const [showHist, setShowHist] = useState(false);
  const { data: revisions = [] } = useTurnRevisions(showHist ? turn.id : null);
  const [ko, setKo] = useState(turn.translation_ko ?? '');
  const [isQ, setIsQ] = useState(turn.is_question);
  const [imp, setImp] = useState(turn.importance);
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-white/70 p-1 dark:bg-slate-900/70">
      {turn.original_text !== null && <p className="text-[11px] text-slate-500">추출 원문(보존): {turn.original_text}</p>}
      <textarea value={corrected} onChange={(e) => setCorrected(e.target.value)} rows={2} placeholder="검토본 — 잘못 추출된 부분을 고치세요" className="rounded border px-1 text-xs dark:bg-slate-950" data-testid="reviewed-text" />
      <input value={ko} onChange={(e) => setKo(e.target.value)} placeholder="한국어 번역" className="rounded border px-1 text-xs dark:bg-slate-950" />
      <div className="flex items-center gap-2 text-xs">
        <label>
          <input type="checkbox" checked={isQ} onChange={(e) => setIsQ(e.target.checked)} /> 질문
        </label>
        <select value={imp} onChange={(e) => setImp(Number(e.target.value))} className="rounded border dark:bg-slate-950">
          <option value={1}>중요도 낮음</option>
          <option value={2}>보통</option>
          <option value={3}>높음 (어려운 대사)</option>
        </select>
        <Btn
          variant="primary"
          className="text-xs"
          onClick={async () => {
            if (turn.original_text !== null) await saveReviewedText(turn.id, corrected, turn.original_text);
            await updateTurn(turn.id, { translation_ko: ko.trim() || null, is_question: isQ, importance: imp });
            onSaved();
          }}
        >
          저장
        </Btn>
        <button type="button" className="text-[11px] text-indigo-600" onClick={() => setShowHist((v) => !v)}>
          {showHist ? '이력 닫기' : '수정 이력'}
        </button>
      </div>
      {showHist && (
        <ul className="flex flex-col gap-0.5 text-[11px]" data-testid="revision-history">
          {!revisions.length && <li className="text-slate-400">수정 이력이 없어요.</li>}
          {revisions.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-1">
              <span className="text-slate-400">{new Date(r.created_at).toLocaleString()}</span>
              <span>{r.field}:</span>
              <span className="text-red-600 line-through">{r.old_value ?? '(없음)'}</span>→<span className="text-emerald-700">{r.new_value ?? '(없음)'}</span>
              {r.field === 'corrected_text' && (
                <button type="button" className="text-indigo-600" onClick={() => setCorrected(r.old_value ?? turn.original_text ?? '')}>
                  이전 값으로 되돌리기
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
