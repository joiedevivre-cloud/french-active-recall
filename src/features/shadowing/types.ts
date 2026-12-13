import type { ShadowingAnalysis } from '../../../supabase/functions/_shared/shadowing';
import type { StudyMode } from './core/playPlan';
import type { Word } from './core/timing';

export type { ShadowingAnalysis };

export type SubtitleMode = 'fr_ko' | 'fr' | 'ko' | 'none' | 'current' | 'chunk';

export const SUBTITLE_MODES: { value: SubtitleMode; label: string }[] = [
  { value: 'fr_ko', label: '프랑스어 + 한국어' },
  { value: 'fr', label: '프랑스어만' },
  { value: 'ko', label: '한국어만' },
  { value: 'none', label: '자막 숨기기' },
  { value: 'current', label: '재생 중인 문장만' },
  { value: 'chunk', label: '재생 중인 Chunk 강조' },
];

export interface MaterialSettings {
  rate?: number;
  repeat?: number | null; // null = Infinity (JSON)
  gap?: { kind: 'fixed'; sec: number } | { kind: 'ratio'; ratio: number };
  speak?: { kind: 'fixed'; sec: number } | { kind: 'ratio'; ratio: number };
  mode?: StudyMode;
  subtitles?: SubtitleMode;
  loopList?: boolean;
}

export interface MaterialRow {
  id: string;
  user_id: string;
  title: string;
  topic: string | null;
  media_kind: 'video' | 'audio';
  file_name: string;
  file_size: number;
  mime_type: string | null;
  duration_sec: number | null;
  fingerprint: string;
  transcript_source: 'manual' | 'subtitle' | 'paste' | 'stt' | 'import' | null;
  stt_model: string | null;
  stt_at: string | null;
  last_position_sec: number;
  total_study_sec: number;
  completed: boolean;
  favorite: boolean;
  settings: MaterialSettings;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type TimingSource = 'none' | 'stt' | 'subtitle' | 'manual' | 'aligned';

export interface SegmentRow {
  id: string;
  material_id: string;
  user_id: string;
  parent_id: string | null;
  kind: 'sentence' | 'chunk';
  position: number;
  start_sec: number | null;
  end_sec: number | null;
  timing_source: TimingSource;
  text_fr: string;
  text_fr_original: string | null;
  text_ko: string | null;
  ko_source: 'user' | 'subtitle' | 'ai' | null;
  words: Word[] | null;
  uncertain: boolean;
  uncertain_note: string | null;
  listen_count: number;
  shadow_count: number;
  favorite: boolean;
  hard: boolean;
  done: boolean;
  analysis: ShadowingAnalysis | null;
  analysis_model: string | null;
  analyzed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoopRow {
  id: string;
  material_id: string;
  user_id: string;
  label: string | null;
  start_sec: number;
  end_sec: number;
  created_at: string;
}

export const TIMING_LABEL: Record<TimingSource, string> = {
  none: '시간 미지정',
  stt: '음성 인식 시간',
  subtitle: '자막 시간',
  manual: '직접 지정',
  aligned: '음성에 맞춤',
};

/** numeric columns come back from PostgREST as strings sometimes */
export function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
