import { useState } from 'react';
import { applyAnalysisResult } from '@/features/ai-batch/applyAnalysisResult';
import { DETAILED_PROMPT_VERSION } from '../../../supabase/functions/_shared/prompts/detailedAnalysis';
import { buildManualDetailedPrompt, parseManualDetailedResult } from '@/features/ai-batch/manualDetailedAnalysis';

/**
 * "ChatGPT로 수동 분석" -- same prompt/schema/guard/save path as "AI 다시
 * 분석", but the model call happens in the learner's own ChatGPT tab, so it
 * uses no app AI quota. See manualDetailedAnalysis.ts.
 */
export function ManualDetailedAnalysisPanel({ expressionId, sentence, onSaved }: { expressionId: string; sentence: string; onSaved: () => void }) {
  const [pasted, setPasted] = useState('');
  const [copied, setCopied] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(buildManualDetailedPrompt(sentence));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setErrors(['클립보드 복사가 막혀 있어요. 브라우저의 클립보드 권한을 확인해 주세요.']);
    }
  }

  async function validateAndSave() {
    setSaved(false);
    const parsed = parseManualDetailedResult(pasted, sentence);
    setErrors(parsed.errors);
    setWarnings(parsed.warnings);
    if (!parsed.result) return;
    setSaving(true);
    try {
      // the prompt the learner copied is this bundle's prompt -> its version
      await applyAnalysisResult(expressionId, parsed.result, DETAILED_PROMPT_VERSION);
      setSaved(true);
      setPasted('');
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rounded-2xl border border-slate-200 p-4 text-sm dark:border-slate-800">
      <summary className="cursor-pointer font-medium">ChatGPT로 수동 분석 (앱 AI 사용량 없음)</summary>
      <ol className="mt-2 flex list-decimal flex-col gap-1 pl-5 text-xs text-slate-500">
        <li>프롬프트를 복사해 ChatGPT에 붙여넣으세요 (AI 분석과 같은 detailed-v4 프롬프트·스키마).</li>
        <li>ChatGPT의 ```json 답변 전체를 아래에 붙여넣고 검증 후 저장하세요. 기존 상세 분석을 덮어씁니다.</li>
      </ol>
      <div className="mt-2 flex gap-2">
        <button onClick={copyPrompt} className="rounded-full border border-slate-300 px-3 py-1 text-xs dark:border-slate-700">
          {copied ? '✓ 복사됨' : '📋 프롬프트 복사'}
        </button>
        <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer" className="rounded-full border border-slate-300 px-3 py-1 text-xs dark:border-slate-700">
          ChatGPT 열기
        </a>
      </div>
      <textarea
        value={pasted}
        onChange={(e) => setPasted(e.target.value)}
        rows={5}
        placeholder="ChatGPT 답변(JSON)을 붙여넣으세요"
        className="mt-2 w-full rounded-xl border border-slate-300 p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
      />
      <button
        onClick={validateAndSave}
        disabled={!pasted.trim() || saving}
        className="mt-2 w-full rounded-full bg-slate-800 py-2 text-xs font-semibold text-white disabled:opacity-40 dark:bg-slate-200 dark:text-slate-900"
      >
        {saving ? '저장 중...' : '검증 후 저장'}
      </button>
      {saved && <p className="mt-2 text-xs text-green-600">저장했습니다.</p>}
      {errors.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs text-red-500">
          {errors.slice(0, 12).map((e, i) => (
            <li key={i}>• {e}</li>
          ))}
          {errors.length > 12 && <li>… 외 {errors.length - 12}개</li>}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs text-amber-600">
          {warnings.map((w, i) => (
            <li key={i}>• {w}</li>
          ))}
        </ul>
      )}
    </details>
  );
}
