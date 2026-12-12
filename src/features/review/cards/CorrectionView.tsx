import { ClickableSentence } from '@/components/clickable/ClickableSentence';
import type { CorrectionResult } from '@/features/today/writingPracticeClient';
import { SegmentedSentence } from '@/features/review/followup/SegmentedSentence';
import { SEGMENT_ROLES, type SegmentRole } from '../../../../supabase/functions/_shared/reviewFollowup';

const CRITERIA: { key: keyof NonNullable<CorrectionResult['criteria']>; fr: string; ko: string }[] = [
  { key: 'respect_consigne', fr: 'Respect de la consigne', ko: '문제 요구사항' },
  { key: 'structure_grammaticale', fr: 'Structure grammaticale', ko: '목표 문법 사용' },
  { key: 'grammaire', fr: 'Grammaire', ko: '문법 정확성' },
  { key: 'vocabulaire', fr: 'Vocabulaire', ko: '어휘' },
  { key: 'naturel', fr: 'Naturel', ko: '자연스러움' },
];
const LEVEL_STYLE: Record<string, { label: string; cls: string }> = {
  bien: { label: '✓ Bien', cls: 'text-green-600 dark:text-green-400' },
  partiel: { label: '△ Partiel', cls: 'text-amber-600 dark:text-amber-400' },
  a_revoir: { label: '✗ À revoir', cls: 'text-red-500' },
};

/**
 * Display of one AI correction (shared by /today writing cards and practice
 * sessions). Every v2 field is optional, so older stored corrections still
 * render. `measured` rows (fluency, response time) come from real client
 * measurements only -- the AI never estimates them.
 */
export function CorrectionView({
  answer,
  correction,
  modelAnswerFr,
  measured,
  onSpeakModel,
}: {
  answer: string;
  correction: CorrectionResult;
  modelAnswerFr?: string | null;
  measured?: { label: string; value: string }[];
  onSpeakModel?: (text: string) => void;
}) {
  const errors = [...correction.grammar_errors, ...correction.vocab_preposition_errors, ...correction.tense_conjugation_errors];
  const sentenceForSegments = correction.corrected_fr ?? answer;
  const segments = (correction.analysis_segments ?? []).map((s) => ({
    ...s,
    role: ((SEGMENT_ROLES as readonly string[]).includes(s.role) ? s.role : 'autre') as SegmentRole,
  }));

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
        <p className="text-sm text-slate-400">내 답변</p>
        <p className="mt-1">{answer}</p>
      </div>

      {correction.corrected_fr && (
        <div className="rounded-2xl border border-green-200 p-4 dark:border-green-800">
          <p className="text-sm text-slate-400">교정된 문장</p>
          <p className="mt-1 font-medium"><ClickableSentence text={correction.corrected_fr} /></p>
        </div>
      )}

      {modelAnswerFr && modelAnswerFr !== correction.corrected_fr && (
        <div className="rounded-2xl border border-blue-200 p-4 dark:border-blue-900">
          <p className="text-sm text-slate-400">AI 모범 답안 (여러 정답 중 하나)</p>
          <p className="mt-1 font-medium"><ClickableSentence text={modelAnswerFr} /></p>
          {onSpeakModel && (
            <button onClick={() => onSpeakModel(modelAnswerFr)} className="mt-1 text-xs text-blue-600 dark:text-blue-400">
              🔊 듣기
            </button>
          )}
        </div>
      )}

      <p className="text-sm text-slate-600 dark:text-slate-300">{correction.explanation_ko}</p>

      {(correction.stt_suspected_errors ?? []).length > 0 && (
        <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-900">
          <p className="text-xs font-semibold text-slate-400">🎙️ 음성 인식 오류로 보이는 부분 (문법 오류로 치지 않음)</p>
          <ul className="mt-1 flex flex-col gap-1">
            {correction.stt_suspected_errors!.map((e, i) => (
              <li key={i}>
                <span className="line-through">{e.heard}</span> → <span className="font-medium">{e.likely_intended}</span>
                {e.note_ko && <span className="text-xs text-slate-500"> — {e.note_ko}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {errors.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-amber-600">
          {errors.map((e, i) => (
            <li key={i}>
              ⚠ {e.text}: {e.note_ko}
            </li>
          ))}
        </ul>
      )}

      {correction.naturalness_notes_ko && <p className="text-xs text-slate-400">{correction.naturalness_notes_ko}</p>}

      {(correction.criteria || (measured && measured.length > 0)) && (
        <dl className="flex flex-col gap-1 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800">
          {correction.criteria &&
            CRITERIA.map((c) => {
              const v = correction.criteria![c.key];
              if (!v) return null;
              const st = LEVEL_STYLE[v.level] ?? LEVEL_STYLE.partiel;
              return (
                <div key={c.key} className="flex flex-col">
                  <div className="flex items-baseline justify-between gap-2">
                    <dt className="font-medium">
                      {c.fr} <span className="text-xs font-normal text-slate-400">{c.ko}</span>
                    </dt>
                    <dd className={`shrink-0 text-xs font-semibold ${st.cls}`}>{st.label}</dd>
                  </div>
                  {v.note_ko && <p className="text-xs text-slate-500">{v.note_ko}</p>}
                </div>
              );
            })}
          {(measured ?? []).map((m) => (
            <div key={m.label} className="flex items-baseline justify-between gap-2">
              <dt className="font-medium">{m.label}</dt>
              <dd className="text-xs text-slate-500">{m.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {segments.length > 0 && (
        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
          <p className="mb-1 text-xs font-semibold text-slate-400">문장 구성 분석</p>
          <SegmentedSentence sentence={{ sentence_fr: sentenceForSegments, translation_ko: '', segments }} />
        </div>
      )}
    </div>
  );
}
