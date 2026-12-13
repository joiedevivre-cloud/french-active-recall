// Supabase reads / writes for Shadowing (RLS: owner-only on every table).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { toNum, type LoopRow, type MaterialRow, type MaterialSettings, type SegmentRow, type TimingSource } from './types';
import type { Word } from './core/timing';

export const uuid = () => crypto.randomUUID();

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const material = (r: Record<string, unknown>): MaterialRow => ({
  ...(r as unknown as MaterialRow),
  file_size: toNum(r.file_size) ?? 0,
  duration_sec: toNum(r.duration_sec),
  last_position_sec: toNum(r.last_position_sec) ?? 0,
  total_study_sec: toNum(r.total_study_sec) ?? 0,
  settings: (r.settings as MaterialSettings) ?? {},
});

const segment = (r: Record<string, unknown>): SegmentRow => ({
  ...(r as unknown as SegmentRow),
  start_sec: toNum(r.start_sec),
  end_sec: toNum(r.end_sec),
  listen_count: toNum(r.listen_count) ?? 0,
  shadow_count: toNum(r.shadow_count) ?? 0,
});

const loop = (r: Record<string, unknown>): LoopRow => ({ ...(r as unknown as LoopRow), start_sec: toNum(r.start_sec) ?? 0, end_sec: toNum(r.end_sec) ?? 0 });

export const keys = {
  materials: (u?: string) => ['sh-materials', u] as const,
  material: (id: string) => ['sh-material', id] as const,
  segments: (id: string) => ['sh-segments', id] as const,
  loops: (id: string) => ['sh-loops', id] as const,
};

export function useMaterials() {
  const { user } = useAuth();
  return useQuery({
    queryKey: keys.materials(user?.id),
    enabled: !!user,
    queryFn: async () => (must(await supabase.from('shadowing_materials').select('*').is('deleted_at', null).order('updated_at', { ascending: false })) as Record<string, unknown>[]).map(material),
  });
}

export function useMaterial(id: string | undefined) {
  return useQuery({
    queryKey: keys.material(id ?? ''),
    enabled: !!id,
    queryFn: async () => {
      const row = must(await supabase.from('shadowing_materials').select('*').eq('id', id!).maybeSingle()) as Record<string, unknown> | null;
      return row ? material(row) : null;
    },
  });
}

export function useSegments(materialId: string | undefined) {
  return useQuery({
    queryKey: keys.segments(materialId ?? ''),
    enabled: !!materialId,
    queryFn: async () => (must(await supabase.from('shadowing_segments').select('*').eq('material_id', materialId!).order('position')) as Record<string, unknown>[]).map(segment),
  });
}

export function useLoops(materialId: string | undefined) {
  return useQuery({
    queryKey: keys.loops(materialId ?? ''),
    enabled: !!materialId,
    queryFn: async () => (must(await supabase.from('shadowing_loops').select('*').eq('material_id', materialId!).order('start_sec')) as Record<string, unknown>[]).map(loop),
  });
}

export function useInvalidate() {
  const qc = useQueryClient();
  return {
    materials: () => qc.invalidateQueries({ queryKey: ['sh-materials'] }),
    material: (id: string) => qc.invalidateQueries({ queryKey: keys.material(id) }),
    segments: (id: string) => qc.invalidateQueries({ queryKey: keys.segments(id) }),
    loops: (id: string) => qc.invalidateQueries({ queryKey: keys.loops(id) }),
    setSegments: (id: string, fn: (rows: SegmentRow[]) => SegmentRow[]) => qc.setQueryData<SegmentRow[]>(keys.segments(id), (old) => fn(old ?? [])),
    setMaterial: (id: string, fn: (m: MaterialRow) => MaterialRow) => qc.setQueryData<MaterialRow | null>(keys.material(id), (old) => (old ? fn(old) : old)),
  };
}

export interface NewMaterial {
  id: string;
  userId: string;
  title: string;
  topic: string | null;
  mediaKind: 'video' | 'audio';
  fileName: string;
  fileSize: number;
  mimeType: string | null;
  durationSec: number | null;
  fingerprint: string;
}

export async function createMaterial(m: NewMaterial): Promise<void> {
  must(
    await supabase
      .from('shadowing_materials')
      .upsert({ id: m.id, user_id: m.userId, title: m.title, topic: m.topic, media_kind: m.mediaKind, file_name: m.fileName, file_size: m.fileSize, mime_type: m.mimeType, duration_sec: m.durationSec, fingerprint: m.fingerprint })
      .select('id')
  );
}

export async function updateMaterial(id: string, patch: Partial<Omit<MaterialRow, 'id' | 'user_id' | 'created_at' | 'updated_at'>>): Promise<void> {
  must(await supabase.from('shadowing_materials').update(patch).eq('id', id).select('id'));
}

/** Soft delete: the row and its records stay in the database (recoverable); the local file is removed. */
export async function deleteMaterial(id: string): Promise<void> {
  must(await supabase.from('shadowing_materials').update({ deleted_at: new Date().toISOString() }).eq('id', id).select('id'));
}

export interface DraftSentence {
  text_fr: string;
  text_fr_original: string | null;
  text_ko: string | null;
  ko_source: 'user' | 'subtitle' | 'ai' | null;
  start_sec: number | null;
  end_sec: number | null;
  timing_source: TimingSource;
  words: Word[] | null;
  uncertain: boolean;
  uncertain_note: string | null;
}

/**
 * Replaces the whole script of a material (sentences; chunks go with their
 * sentence). Counts of the replaced sentences are lost -- the screen asks first.
 */
export async function replaceScript(materialId: string, userId: string, sentences: DraftSentence[], source: MaterialRow['transcript_source'], extra: { stt_model?: string | null } = {}): Promise<void> {
  must(await supabase.from('shadowing_segments').delete().eq('material_id', materialId).select('id'));
  const rows = sentences.map((s, i) => ({ id: uuid(), material_id: materialId, user_id: userId, parent_id: null, kind: 'sentence', position: i, ...s }));
  for (let i = 0; i < rows.length; i += 200) must(await supabase.from('shadowing_segments').insert(rows.slice(i, i + 200)).select('id'));
  await updateMaterial(materialId, { transcript_source: source, ...(extra.stt_model !== undefined ? { stt_model: extra.stt_model, stt_at: new Date().toISOString() } : {}) });
}

export async function updateSegment(id: string, patch: Partial<Omit<SegmentRow, 'id' | 'user_id' | 'material_id' | 'created_at' | 'updated_at'>>): Promise<void> {
  must(await supabase.from('shadowing_segments').update(patch).eq('id', id).select('id'));
}

export async function insertSentence(materialId: string, userId: string, position: number, s: DraftSentence): Promise<void> {
  must(await supabase.from('shadowing_segments').insert({ id: uuid(), material_id: materialId, user_id: userId, parent_id: null, kind: 'sentence', position, ...s }).select('id'));
}

export async function deleteSegment(id: string): Promise<void> {
  must(await supabase.from('shadowing_segments').delete().eq('id', id).select('id'));
}

export async function replaceChunks(materialId: string, userId: string, sentenceId: string, chunks: { text_fr: string; text_ko: string | null; start_sec: number | null; end_sec: number | null; timing_source: TimingSource; ko_source: 'user' | 'ai' | null }[]): Promise<void> {
  must(await supabase.from('shadowing_segments').delete().eq('parent_id', sentenceId).select('id'));
  if (!chunks.length) return;
  must(
    await supabase
      .from('shadowing_segments')
      .insert(chunks.map((c, i) => ({ id: uuid(), material_id: materialId, user_id: userId, parent_id: sentenceId, kind: 'chunk', position: i, text_fr_original: c.text_fr, ...c })))
      .select('id')
  );
}

export async function addLoop(materialId: string, userId: string, start: number, end: number, label: string | null): Promise<void> {
  must(await supabase.from('shadowing_loops').insert({ id: uuid(), material_id: materialId, user_id: userId, start_sec: start, end_sec: end, label }).select('id'));
}

export async function deleteLoop(id: string): Promise<void> {
  must(await supabase.from('shadowing_loops').delete().eq('id', id).select('id'));
}

/** Scripts already in the app: role-play dialogues (FR + KO per line). */
export async function importableDialogues(): Promise<{ id: string; title: string; lines: { fr: string; ko: string | null }[] }[]> {
  const dialogues = must(await supabase.from('dialogues').select('id, title').is('deleted_at', null).order('updated_at', { ascending: false }).limit(50)) as { id: string; title: string }[];
  if (!dialogues.length) return [];
  const turns = must(
    await supabase
      .from('dialogue_turns')
      .select('dialogue_id, sequence, original_text, corrected_text, translation_ko')
      .in(
        'dialogue_id',
        dialogues.map((d) => d.id)
      )
      .order('sequence')
  ) as { dialogue_id: string; sequence: number; original_text: string | null; corrected_text: string | null; translation_ko: string | null }[];
  return dialogues
    .map((d) => ({
      id: d.id,
      title: d.title,
      lines: turns
        .filter((t) => t.dialogue_id === d.id)
        .sort((a, b) => a.sequence - b.sequence)
        .map((t) => ({ fr: (t.corrected_text ?? t.original_text ?? '').trim(), ko: t.translation_ko }))
        .filter((l) => l.fr),
    }))
    .filter((d) => d.lines.length);
}
