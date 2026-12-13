// Calls to the `roleplay` Edge Function. The OpenAI key lives only in the
// function's secrets; this file never sees it.
import { supabase } from '@/lib/supabase';
import type { Evaluation, ExampleRow, Feedback, PronunciationNote, ThematicVocabRow } from './types';

export type Outcome<T> = { ok: true; data: T } | { ok: false; error: string };

async function describeInvokeError(response: Response | undefined): Promise<string> {
  if (!response) return 'network_error';
  try {
    const c = response.clone();
    const body = (c.headers.get('content-type') ?? '').includes('application/json') ? await c.json() : (await c.text()).slice(0, 300);
    const code = typeof body === 'string' ? body : body?.error ?? '';
    const msg = typeof body === 'string' ? '' : body?.message ?? '';
    return `${code || `HTTP ${response.status}`}${msg ? `: ${msg}` : ''}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

async function call<T>(action: string, body: Record<string, unknown>): Promise<Outcome<T>> {
  try {
    const { data, error, response } = await supabase.functions.invoke('roleplay', { body: { action, ...body } });
    if (error) return { ok: false, error: await describeInvokeError(response) };
    if (!data?.ok) return { ok: false, error: data?.error ?? 'invalid_response' };
    return { ok: true, data: data as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

/** Korean message for an error code from the function. */
export function describeRoleplayError(code: string): string {
  if (/ai_disabled/.test(code)) return 'AI 기능이 일시 중지되어 있어요. 프롬프트 복사 방식(Générateur de prompt)으로 외부 AI에서 연습할 수 있어요.';
  if (/word_daily_limit/.test(code)) return '오늘 단어 뜻 분석 한도를 다 썼어요 (역할극 AI 한도와는 별도). 이미 분석한 단어는 계속 볼 수 있어요.';
  if (/daily_limit|daily_budget/.test(code)) return '오늘 AI 사용량을 다 썼어요. 내일 다시 시도하거나 프롬프트 복사 방식을 이용하세요.';
  if (/monthly_budget/.test(code)) return '이번 달 AI 예산을 다 썼어요.';
  if (/concurrent/.test(code)) return '이전 AI 요청을 처리 중이에요. 잠시 후 다시 눌러 주세요.';
  if (/openai_key_not_configured/.test(code)) return '서버에 AI 키가 설정되어 있지 않아요 (Supabase Edge Function secret OPENAI_API_KEY).';
  if (/attachment_too_large/.test(code)) return '파일이 너무 커요 (한 파일 8MB 이하). 사진 해상도를 줄이거나 PDF를 나눠 주세요.';
  if (/too_many_attachments/.test(code)) return '한 번에 최대 8개 파일까지 분석할 수 있어요.';
  if (/unsupported_attachment/.test(code)) return '이미지(PNG/JPG/WebP) 또는 PDF만 올릴 수 있어요.';
  if (/input_too_long/.test(code)) return '텍스트가 너무 길어요 (2만 자 이하).';
  if (/output_truncated/.test(code)) return 'AI 응답이 너무 길어 잘렸어요. 대화문을 나눠서 분석해 주세요.';
  if (/unknown_action/.test(code)) return '서버의 roleplay 기능이 이 버전보다 오래됐어요 (supabase functions deploy roleplay 필요).';
  if (/not_found|Requested function was not found|404/.test(code)) return '서버에 roleplay 기능이 아직 배포되지 않았어요 (supabase functions deploy roleplay).';
  if (/network|Failed to fetch/i.test(code)) return '인터넷 연결을 확인해 주세요.';
  return `AI 요청 실패 (${code})`;
}

export interface Attachment {
  kind: 'image' | 'pdf';
  name: string;
  dataUrl: string;
}

export interface AnalysisResult {
  title: string;
  topic: string;
  category: string;
  situation_ko: string;
  cefr_level: string;
  communicative_goals_ko: string[];
  roles: { key: string; name: string; role_label: string; description_ko: string }[];
  was_reordered: boolean;
  reorder_note_ko: string | null;
  turns: {
    speaker_key: string;
    source_position: number | null;
    original_text: string | null;
    illegible: boolean;
    corrected_text: string | null;
    translation_ko: string;
    is_question: boolean;
    answered_by_index: number | null;
    importance: number;
  }[];
  required_items: { turn_index: number | null; purpose_ko: string; from_source: boolean; question_fr: string | null }[];
  key_expressions: {
    expression_fr: string;
    expression_ko: string;
    structure: string;
    turn_index: number | null;
    grammar_note_ko: string;
    collocations: string[];
    contrast_note_ko: string | null;
    cefr_level: string;
    priority: number;
    category: string;
  }[];
  vocabulary: { text_fr: string; text_ko: string; in_source: boolean }[];
  grammar_structures: { structure: string; note_ko: string }[];
  pronunciation_focus: string[];
}

export const roleplayApi = {
  analyze: (text: string, attachments: Attachment[]) =>
    call<{ analysis: AnalysisResult; needsVerification: boolean[]; model: string }>('analyze', { text, attachments }),
  examples: (keyExpressionId: string, opts: { level: string; topics: string[]; count: number; withContrast: boolean }) =>
    call<{ examples: ExampleRow[]; meta?: ExamplesMeta }>('examples', { keyExpressionId, ...opts }),
  reviewExamples: (keyExpressionId: string, exampleIds?: string[]) => call<{ examples: ExampleRow[]; skipped?: string }>('reviewExamples', { keyExpressionId, exampleIds }),
  /** makes a reviewed PROPOSAL; nothing changes until applyExampleProposal */
  replaceExample: (exampleId: string) => call<{ proposed: boolean; example: ExampleRow; message?: string; meta?: { regenerations?: number; rejected_summary?: string; ai_calls: number; duration_ms: number } | null }>('replaceExample', { exampleId }),
  applyExampleProposal: (exampleId: string) => call<{ example: ExampleRow }>('applyExampleProposal', { exampleId }),
  discardExampleProposal: (exampleId: string) => call<{ example: ExampleRow }>('discardExampleProposal', { exampleId }),
  variants: (turnId: string, count = 4) => call<{ variants: ExampleRow[] }>('variants', { turnId, count }),
  feedback: (input: { answer: string; promptFr: string | null; expectedFr: string | null; userRole: string; situation: string; keyExpressions: string[]; correctionMode: string }) =>
    call<{ feedback: Feedback }>('feedback', input),
  check: (input: { sentence: string; target: string; taskKo: string }) =>
    call<{ check: { uses_target: boolean; meaning_fits_task: boolean; is_correct_french: boolean; corrected_fr: string | null; explanation_ko: string; errors: Feedback['errors'] } }>('check', input),
  adapt: (dialogueId: string, aiRole: string, extraCount: number) =>
    call<{ adaptation: { scenario_ko: string; turns: { turn_id: string; text_fr: string; text_ko: string }[]; extra_questions: { text_fr: string; text_ko: string; purpose_ko: string }[] } }>('adapt', {
      dialogueId,
      aiRole,
      extraCount,
    }),
  evaluate: (sessionId: string) => call<{ evaluation: Evaluation }>('evaluate', { sessionId }),
  pronunciation: (dialogueId: string, words: string[]) => call<{ pronunciation: PronunciationNote[] }>('pronunciation', { dialogueId, words }),
  vocab: (input: { topic: string; categoryKey: string; existing: string[]; dialogueId: string | null }) =>
    call<{ items: ThematicVocabRow[]; categoryLabel: string }>('vocab', input),
  explain: (input: { question: string; promptFr: string | null; expectedFr: string | null; topic: string | null }) =>
    call<{ explanation: { answer_ko: string; examples: { text_fr: string; text_ko: string }[] } }>('explain', input),
  /** Meaning / POS / lemma of a word tapped in a sentence -- only when the learner asks; nothing stored server-side. */
  word: (word: string, sentence: string) => call<{ word: WordInfo; cached: boolean }>('word', { word, sentence }),
};

export interface WordInfo {
  lemma: string;
  part_of_speech: string;
  gender: 'm' | 'f' | null;
  meaning_ko: string;
  context_meaning_ko: string;
  form_note_ko: string | null;
}

/** Reads a File as a data URL; images are downscaled so a textbook photo stays well under the size cap. */
export async function fileToAttachment(file: File): Promise<Attachment> {
  if (file.type === 'application/pdf') return { kind: 'pdf', name: file.name, dataUrl: await readAsDataUrl(file) };
  if (!file.type.startsWith('image/')) throw new Error('unsupported_attachment');
  return { kind: 'image', name: file.name, dataUrl: await downscaleImage(file, 2200) };
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read_failed'));
    r.readAsDataURL(blob);
  });
}

async function downscaleImage(file: File, maxSide: number): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('image_decode_failed'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && file.size < 3_000_000) return await readAsDataUrl(file);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface ExamplesMeta {
  requested: number;
  kept: number;
  shortfall: number;
  regenerations: number;
  rejected: number;
  rejected_summary: string;
  contrast_dropped: number;
  topic_fit: { fits: boolean; reason_ko: string } | null;
  /** provenance of the shared usage profile used (never the learner's data) */
  profile: { version: string | null; verification_status: string; built_now: boolean } | null;
  truncation_retries?: number;
  ai_calls?: number;
  duration_ms?: number;
}
