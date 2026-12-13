import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import { useState } from 'react';
import { REVIEW_STATUS_KO, spanRange } from '../../../../supabase/functions/_shared/exampleReview';
import { describeRoleplayError, roleplayApi, type ExamplesMeta } from '../client';
import { deleteExample, useInvalidate } from '../data';
import type { ExampleRow, ExampleReviewStatus, KeyExpressionRow } from '../types';
import { Btn, ErrorNote, Select, SourceBadge, Spinner, SpeakBtn } from './ui';
import type { Tts } from './useTts';

export const EXAMPLE_TOPICS = ['병원', '학교', '직장', '금융', '주거', '쇼핑', '일상생활', '여행', '가족', '건강'] as const;
const TOPIC_FR: Record<string, string> = {
  병원: 'hôpital / clinique',
  학교: 'école',
  직장: 'travail',
  금융: 'banque / finances',
  주거: 'logement',
  쇼핑: 'magasin / achats',
  일상생활: 'vie quotidienne',
  여행: 'voyage',
  가족: 'famille',
  건강: 'santé',
};
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
type Level = (typeof LEVELS)[number];

const STATUS_STYLE: Record<ExampleReviewStatus, string> = {
  pass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200',
  revise: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200',
  meaning_error: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-200',
  grammar_error: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-200',
  unnatural: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200',
  uncertain: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
};
const SCORE_KO: Record<string, string> = {
  grammar: '문법',
  meaning: '의미',
  naturalness: '자연스러움',
  collocation: '어휘 결합',
  realism: '상황 현실성',
  translation: '번역',
  usage: '핵심 표현 용법',
  cefr: 'CEFR',
};

/**
 * Application sentences of one key expression + comparison card.
 * Every AI sentence shown here passed an independent AI review (Generate ->
 * Validate -> Regenerate -> Final validate) -- an AI estimate, never shown as
 * a native-speaker or dictionary check. Stored sentences can be re-reviewed;
 * a wrong one can be regenerated in place (same row: listening count kept).
 */
export function ExamplesBlock({ expr, examples, tts, showKo, showFr, canGenerate = true }: { expr: KeyExpressionRow; examples: ExampleRow[]; tts: Tts; showKo: boolean; showFr: boolean; canGenerate?: boolean }) {
  const invalidate = useInvalidate();
  const [level, setLevel] = useState<Level>('B1');
  const [topics, setTopics] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [meta, setMeta] = useState<ExamplesMeta | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const apps = examples.filter((e) => e.kind === 'application');
  const contrast = examples.filter((e) => e.kind === 'contrast');
  const aiExamples = examples.filter((e) => e.source_type === 'ai');

  async function gen(withContrast: boolean) {
    setBusy('gen');
    setErr(null);
    setNotice(null);
    const r = await roleplayApi.examples(expr.id, { level, topics: topics.map((t) => TOPIC_FR[t] ?? t), count: 5, withContrast });
    setBusy(null);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    setMeta(r.data.meta ?? null);
    void invalidate('rp-examples');
  }

  async function review(ids?: string[]) {
    setBusy(ids?.length === 1 ? `review:${ids[0]}` : 'review');
    setErr(null);
    setNotice(null);
    const r = await roleplayApi.reviewExamples(expr.id, ids);
    setBusy(null);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    const n = r.data.examples.length;
    const bad = r.data.examples.filter((e) => e.review_status && e.review_status !== 'pass').length;
    setNotice(n ? `${n}개 예문을 다시 검수했습니다${bad ? ` — ${bad}개는 수정이 필요합니다` : ' — 모두 통과'}. (AI 검수 결과이며 원어민·사전 검증이 아닙니다)` : '검수할 AI 예문이 없습니다 (교재 원문은 검수하지 않습니다).');
    void invalidate('rp-examples');
  }

  async function replace(id: string) {
    setBusy(`replace:${id}`);
    setErr(null);
    setNotice(null);
    const r = await roleplayApi.replaceExample(id);
    setBusy(null);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    setNotice(r.data.proposed ? '검수를 통과한 교체 문장을 만들었습니다. 아래에서 비교한 뒤 적용 여부를 선택하세요 (아직 바뀌지 않았습니다).' : r.data.message ?? '기존 문장을 그대로 두었습니다.');
    void invalidate('rp-examples');
  }

  async function decide(id: string, apply: boolean) {
    setBusy(`decide:${id}`);
    setErr(null);
    const r = apply ? await roleplayApi.applyExampleProposal(id) : await roleplayApi.discardExampleProposal(id);
    setBusy(null);
    if (!r.ok) return setErr(describeRoleplayError(r.error));
    setNotice(apply ? '제안 문장으로 교체했습니다 (듣기 기록은 그대로).' : '제안을 취소하고 기존 문장을 유지했습니다.');
    void invalidate('rp-examples');
  }

  const items = (list: ExampleRow[]) => list.map((e) => ({ key: e.id, text: e.text_fr }));

  return (
    <div className="flex flex-col gap-1" data-testid="examples-block">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-500">응용 예문 ({apps.length})</span>
        {apps.length > 0 && (
          <>
            <Btn variant="soft" className="text-[11px]" onClick={() => void tts.play(items(apps))}>
              ▶ 전체 예문 연속
            </Btn>
            <Btn variant="soft" className="text-[11px]" disabled={!sel.size} onClick={() => void tts.play(items(apps.filter((a) => sel.has(a.id))), { rounds: 0 })}>
              🔁 선택 예문 무제한 반복 ({sel.size})
            </Btn>
          </>
        )}
        {canGenerate && aiExamples.length > 0 && (
          <Btn variant="soft" className="text-[11px]" disabled={!!busy} onClick={() => void review()}>
            🔍 전체 AI 예문 검수
          </Btn>
        )}
      </div>
      <ul className="flex flex-col gap-1">
        {apps.map((e) => (
          <li key={e.id} data-testid="example-item" className={`flex items-start gap-1 rounded-lg bg-slate-50 p-1.5 text-sm dark:bg-slate-800 ${tts.current?.key === e.id ? 'ring-2 ring-indigo-400' : ''}`}>
            <input type="checkbox" className="mt-1" checked={sel.has(e.id)} onChange={() => setSel((s) => new Set(s.has(e.id) ? [...s].filter((x) => x !== e.id) : [...s, e.id]))} aria-label="반복 선택" />
            <SpeakBtn tts={tts} text={e.text_fr} />
            <span className="flex-1">
              {showFr ? <ClickableSentence text={e.text_fr} tts={tts} selKey={`example:${e.id}`} highlight={spanRange(e.text_fr, e.details?.expression_span)} /> : '• • •'}{' '}
              {e.is_quebec && <span className="rounded bg-sky-100 px-1 text-[10px] text-sky-800">Québec</span>}
              {showKo && e.text_ko && <span className="block text-xs text-slate-500">{e.text_ko}</span>}
              <span className="block text-[10px] text-slate-400">
                <SourceBadge source={e.source_type} /> {e.level} {e.topic} {e.source_type === 'ai' && <ReviewBadge e={e} />}
                {e.structure && <span className="block font-mono text-[10px] text-indigo-500">{e.structure}</span>}
              </span>
              {e.source_type === 'ai' && <ReviewDetails e={e} showKo={showKo} />}
              {e.review?.proposal && (
                <span data-testid="proposal" className="mt-1 block rounded border border-indigo-200 bg-indigo-50 p-1.5 text-[11px] dark:border-indigo-800 dark:bg-indigo-950/40">
                  <span className="block font-semibold text-indigo-700 dark:text-indigo-300">교체 제안 (검수 통과 · 아직 적용 안 됨)</span>
                  <span className="mt-1 grid gap-1 sm:grid-cols-2">
                    <span className="block rounded bg-white p-1 dark:bg-slate-900">
                      <span className="block text-[10px] text-slate-500">현재 문장</span>
                      {e.text_fr}
                      {showKo && e.text_ko && <span className="block text-slate-500">{e.text_ko}</span>}
                    </span>
                    <span className="block rounded bg-white p-1 dark:bg-slate-900">
                      <span className="block text-[10px] text-emerald-700">제안 문장</span>
                      {e.review.proposal.text_fr}
                      {showKo && <span className="block text-slate-500">{e.review.proposal.text_ko}</span>}
                    </span>
                  </span>
                  {e.review.reason_ko && <span className="mt-1 block text-slate-600 dark:text-slate-300">교체 이유: {e.review.reason_ko}</span>}
                  {canGenerate && (
                    <span className="mt-1 flex gap-1">
                      <button type="button" disabled={!!busy} onClick={() => void decide(e.id, true)} className="rounded bg-indigo-600 px-2 py-0.5 text-white disabled:opacity-40">
                        이 문장으로 교체
                      </button>
                      <button type="button" disabled={!!busy} onClick={() => void decide(e.id, false)} className="rounded border border-slate-300 px-2 py-0.5 disabled:opacity-40 dark:border-slate-600">
                        취소 (기존 유지)
                      </button>
                    </span>
                  )}
                </span>
              )}
              {canGenerate && e.source_type === 'ai' && (
                <span className="mt-1 flex flex-wrap gap-1">
                  <button type="button" disabled={!!busy} onClick={() => void review([e.id])} className="rounded border border-slate-300 px-1.5 text-[10px] text-slate-600 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300">
                    {busy === `review:${e.id}` ? '검수 중…' : '재검수'}
                  </button>
                  {e.review_status && e.review_status !== 'pass' && !e.review?.proposal && (
                    <button type="button" disabled={!!busy} onClick={() => void replace(e.id)} className="rounded border border-red-300 px-1.5 text-[10px] text-red-600 disabled:opacity-40">
                      {busy === `replace:${e.id}` ? '다시 생성 중…' : '잘못된 예문 다시 생성'}
                    </button>
                  )}
                </span>
              )}
            </span>
            <button type="button" className="text-xs text-slate-400" aria-label="예문 삭제" onClick={() => void deleteExample(e.id).then(() => invalidate('rp-examples'))}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      {contrast.length > 0 && <ContrastCard rows={contrast} tts={tts} showKo={showKo} />}
      {meta && <GenerationNotice meta={meta} />}
      {notice && (
        <p data-testid="examples-notice" className="text-[11px] text-emerald-700 dark:text-emerald-300">
          {notice}
        </p>
      )}
      {canGenerate && (
        <div className="flex flex-col gap-1 rounded-lg border border-dashed border-slate-300 p-2 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <Select label="난이도" value={level} onChange={setLevel} options={LEVELS.map((l) => ({ value: l, label: l }))} />
            <Btn variant="primary" className="text-xs" disabled={!!busy} onClick={() => void gen(false)}>
              {apps.length ? '＋ 예문 5개 더 생성' : '🤖 응용 예문 5개 생성'}
            </Btn>
            {!contrast.length && (
              <Btn className="text-xs" disabled={!!busy} onClick={() => void gen(true)}>
                비교 카드 포함 생성
              </Btn>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {EXAMPLE_TOPICS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTopics((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))}
                className={`rounded-full px-2 py-0.5 text-[11px] ${topics.includes(t) ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
              >
                {t}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-slate-400">생성 → 별도 AI 검수 → 기준 미달 문장 재생성(최대 3회) 순서로 처리하고, 검수를 통과한 문장만 저장합니다. 점수는 AI의 추정이며 원어민·사전 검증이 아닙니다.</p>
          {busy === 'gen' && <Spinner label="생성·검수 중 (최대 1~2분)" />}
          {busy === 'review' && <Spinner label="검수 중" />}
          {err && <ErrorNote>{err}</ErrorNote>}
        </div>
      )}
    </div>
  );
}

function ReviewBadge({ e }: { e: ExampleRow }) {
  if (!e.review_status) return <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500 dark:bg-slate-700 dark:text-slate-300">검수 전</span>;
  return (
    <span data-testid="review-badge" className={`rounded px-1 text-[10px] ${STATUS_STYLE[e.review_status]}`} title="AI 검수 결과 (원어민·사전 검증 아님)">
      {REVIEW_STATUS_KO[e.review_status]}
    </span>
  );
}

function ReviewDetails({ e, showKo }: { e: ExampleRow; showKo: boolean }) {
  const r = e.review;
  if (!r) return null;
  const needsFix = e.review_status !== 'pass';
  const hasFix = !!r.corrected_fr && r.corrected_fr !== e.text_fr;
  return (
    <details className="mt-0.5 text-[11px]" open={needsFix && (hasFix || !!r.reason_ko)}>
      <summary className="cursor-pointer text-slate-400">AI 검수 내용</summary>
      <div data-testid="review-details" className="mt-1 flex flex-col gap-1 rounded border border-slate-200 bg-white p-1.5 dark:border-slate-700 dark:bg-slate-900">
        {r.reason_ko && <p className="text-slate-600 dark:text-slate-300">이유: {r.reason_ko}</p>}
        {hasFix && (
          <div className="grid gap-1 sm:grid-cols-2" data-testid="review-compare">
            <div className="rounded bg-red-50 p-1 dark:bg-red-950/40">
              <p className="text-[10px] text-red-600">원본</p>
              <p>{e.text_fr}</p>
              {showKo && e.text_ko && <p className="text-slate-500">{e.text_ko}</p>}
            </div>
            <div className="rounded bg-emerald-50 p-1 dark:bg-emerald-950/40">
              <p className="text-[10px] text-emerald-700">수정안</p>
              <p>{r.corrected_fr}</p>
              {showKo && r.corrected_ko && <p className="text-slate-500">{r.corrected_ko}</p>}
            </div>
          </div>
        )}
        {r.previous && (
          <div className="rounded bg-slate-50 p-1 dark:bg-slate-800" data-testid="review-previous">
            <p className="text-[10px] text-slate-500">다시 생성하기 전 문장{r.previous.status ? ` (${REVIEW_STATUS_KO[r.previous.status]})` : ''}</p>
            <p className="line-through decoration-red-400">{r.previous.text_fr}</p>
            {r.previous.reason_ko && <p className="text-slate-500">이유: {r.previous.reason_ko}</p>}
          </div>
        )}
        {r.ko_fixed && <p className="text-slate-500">한국어 번역은 검수 단계에서 수정됐습니다.</p>}
        <p className="flex flex-wrap gap-x-2 text-[10px] text-slate-400">
          {Object.entries(r.scores ?? {}).map(([k, v]) => (
            <span key={k}>
              {SCORE_KO[k] ?? k} {v}
            </span>
          ))}
          {r.checks && (
            <span data-testid="review-checks">
              문법 {r.checks.grammar === 'ok' ? '✓' : '✗'} · 용법 {r.checks.usage === 'ok' ? '✓' : '✗'} · 자연스러움 {r.checks.naturalness}/5 · 번역 {r.checks.ko_match === 'ok' ? '✓' : r.ko_fixed ? '수정됨' : '✗'}
              {r.checks.normative === 'nonstandard' ? ' · 규범상 비권장' : ''}
            </span>
          )}
          {r.cefr_estimate && <span>추정 {r.cefr_estimate}</span>}
        </p>
        <p className="text-[10px] text-slate-400">AI({r.model}) 내부 평가입니다{r.profile_status === 'ai_cross_checked' ? ' (기준 용법 데이터: AI 교차 검증)' : ''}. 원어민 검증이나 사전 대조를 거친 결과가 아닙니다.</p>
      </div>
    </details>
  );
}

function ContrastCard({ rows, tts, showKo }: { rows: ExampleRow[]; tts: Tts; showKo: boolean }) {
  return (
    <div data-testid="contrast-card" className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
      <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">비교 학습: {rows[0].topic}</p>
      <ul className="mt-1 flex flex-col gap-1.5">
        {rows.map((c) => (
          <li key={c.id} className="rounded bg-white/70 p-1.5 dark:bg-slate-900/50">
            {c.details?.expression_fr && (
              <p className="text-xs">
                <span className="font-semibold text-amber-900 dark:text-amber-200">{c.details.expression_fr}</span>
                {c.details.meaning_ko && <span className="text-slate-600 dark:text-slate-300"> — {c.details.meaning_ko}</span>}
                {c.details.variety && c.details.variety !== 'both' && (
                  <span className="ml-1 rounded bg-sky-100 px-1 text-[10px] text-sky-800">{c.details.variety === 'quebec' ? 'Québec' : 'France / standard'}</span>
                )}
              </p>
            )}
            {c.structure && <p className="font-mono text-[10px] text-indigo-500">{c.structure}</p>}
            <p className="mt-0.5">
              <SpeakBtn tts={tts} text={c.text_fr} /> <ClickableSentence text={c.text_fr} tts={tts} selKey={`contrast:${c.id}`} />
            </p>
            {showKo && c.text_ko && <p className="pl-6 text-xs text-slate-500">{c.text_ko}</p>}
            <div className="pl-6 text-[11px] text-slate-600 dark:text-slate-300">
              {c.usage_ko && <p>상황: {c.usage_ko}</p>}
              {c.difference_ko && <p>차이: {c.difference_ko}</p>}
              {c.details?.common_error_ko && <p className="text-red-600">자주 하는 오류: {c.details.common_error_ko}</p>}
              {c.register_ko && <p>격식: {c.register_ko}</p>}
              {c.source_type === 'ai' && <ReviewBadge e={c} />}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GenerationNotice({ meta }: { meta: ExamplesMeta }) {
  return (
    <div data-testid="generation-notice" className="rounded-lg bg-slate-50 p-2 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      <p>
        검수 통과 {meta.kept}/{meta.requested}개 저장
        {meta.regenerations > 0 && ` · 재생성 ${meta.regenerations}회`}
        {meta.rejected > 0 && ` · 제외 ${meta.rejected}개 (${meta.rejected_summary})`}
        {meta.contrast_dropped > 0 && ` · 비교 카드 문장 ${meta.contrast_dropped}개 제외`}
        {meta.ai_calls != null && ` · AI 호출 ${meta.ai_calls}회`}
        {meta.duration_ms != null && `, ${(meta.duration_ms / 1000).toFixed(1)}초`}
      </p>
      {meta.shortfall > 0 && (
        <p className="text-amber-700 dark:text-amber-300">
          {meta.shortfall}개가 부족합니다: 최대 재생성 후에도 검수 기준(문법·의미 오류 없음, 자연스러움·용법 90점 이상)을 통과하지 못했습니다. 기준에 못 미친 문장은 보여주지도 저장하지도 않습니다.
        </p>
      )}
      {meta.topic_fit && !meta.topic_fit.fits && meta.topic_fit.reason_ko && <p className="text-amber-700 dark:text-amber-300">선택한 주제: {meta.topic_fit.reason_ko}</p>}
    </div>
  );
}
