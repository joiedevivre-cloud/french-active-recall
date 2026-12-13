import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { Btn, Card, ErrorNote, Spinner } from '@/features/roleplay/components/ui';
import { validChunks } from '../../../supabase/functions/_shared/shadowing';
import { ACCEPT_ATTR, fileFingerprint, formatBytes } from './core/media';
import { planSteps, type Clip, type Gap, type StudyMode } from './core/playPlan';
import { formatTime } from './core/scriptParse';
import { expandingSteps, neighbourSpan, round1, round3, spanAt, timeTexts } from './core/timing';
import { peaks } from './core/audioPrep';
import { analyzeSentence, chunkSentences, describeShadowingError, translateLines } from './client';
import { addLoop, deleteLoop, deleteSegment, insertSentence, replaceChunks, replaceScript, updateMaterial, updateSegment, useInvalidate, useLoops, useMaterial, useSegments, type DraftSentence } from './data';
import { deviceFile, rememberSessionFile, saveOnDevice, sessionFile } from './mediaStore';
import { usePlayer } from './usePlayer';
import { decodeMono16k } from './transcribe';
import { ABPanel, Timeline, TransportBar } from './components/Transport';
import { ScriptSetup } from './components/ScriptSetup';
import { ScriptList, type RowActions } from './components/ScriptList';
import { AnalysisPanel, DictationPanel, ExpressionSaver, RecorderPanel, StatsPanel, StudySettings } from './components/StudyPanels';
import { STT_SAMPLE_RATE } from './core/audioPrep';
import type { MaterialRow, MaterialSettings, SegmentRow, SubtitleMode } from './types';

function Section({ title, children, defaultOpen = true, testId }: { title: string; children: ReactNode; defaultOpen?: boolean; testId?: string }) {
  return (
    <details open={defaultOpen} className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900" data-testid={testId}>
      <summary className="cursor-pointer select-none text-sm font-semibold">{title}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
};

/** The material's file is not in this tab nor on this device: ask for it again. */
function Relink({ material, onFile }: { material: MaterialRow; onFile: (f: File, keep: boolean) => void }) {
  const [keep, setKeep] = useState(true);
  const [warn, setWarn] = useState<string | null>(null);
  const [pending, setPending] = useState<File | null>(null);
  async function pick(f: File | undefined) {
    if (!f) return;
    const fp = await fileFingerprint(f);
    if (fp !== material.fingerprint) {
      setPending(f);
      setWarn(`선택한 파일(${f.name}, ${formatBytes(f.size)})이 처음 등록한 파일(${material.file_name}, ${formatBytes(material.file_size)})과 달라 보여요. 다른 파일이면 문장 시간이 맞지 않아요.`);
      return;
    }
    onFile(f, keep);
  }
  return (
    <Card testId="sh-relink" className="flex flex-col gap-2 text-sm">
      <p>
        이 기기에는 원본 파일이 없어요. 처음 등록한 파일 <b>{material.file_name}</b> ({formatBytes(material.file_size)})을 다시 선택해 주세요. 스크립트와 학습 기록은 그대로 있어요.
      </p>
      <input type="file" accept={ACCEPT_ATTR} onChange={(e) => void pick(e.target.files?.[0])} data-testid="sh-relink-file" />
      <label className="inline-flex items-center gap-1 text-xs">
        <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />이 기기에 저장 (다음부터 자동으로 열기)
      </label>
      {warn && (
        <div className="flex flex-col gap-1">
          <ErrorNote>{warn}</ErrorNote>
          <Btn onClick={() => pending && onFile(pending, keep)}>그래도 이 파일 사용</Btn>
        </div>
      )}
    </Card>
  );
}

export default function ShadowingStudyPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { data: material, isLoading, error: loadError } = useMaterial(id);
  const { data: segments = [] } = useSegments(id);
  const { data: loops = [] } = useLoops(id);
  const inv = useInvalidate();
  const player = usePlayer();

  // ---- the original file -------------------------------------------------------
  const [media, setMedia] = useState<{ url: string; blob: Blob; where: 'session' | 'device' } | null>(null);
  const [needFile, setNeedFile] = useState(false);
  useEffect(() => {
    if (!id) return;
    let url: string | null = null;
    let cancelled = false;
    void (async () => {
      const s = sessionFile(id);
      const stored = await deviceFile(id);
      const blob = s ?? stored?.blob ?? null;
      if (cancelled) return;
      if (!blob) return setNeedFile(true);
      url = URL.createObjectURL(blob);
      setMedia({ url, blob, where: stored ? 'device' : 'session' });
      setNeedFile(false);
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);

  function takeFile(f: File, keep: boolean) {
    if (!id) return;
    rememberSessionFile(id, f);
    if (keep) void saveOnDevice(id, f, f.name).catch(() => undefined);
    setMedia({ url: URL.createObjectURL(f), blob: f, where: keep ? 'device' : 'session' });
    setNeedFile(false);
  }

  // ---- settings (saved with the material) -------------------------------------------
  const [mode, setMode] = useState<StudyMode>('listen');
  const [repeat, setRepeat] = useState<number>(3);
  const [gap, setGap] = useState<Gap>({ kind: 'fixed', sec: 1 });
  const [speak, setSpeak] = useState<Gap>({ kind: 'ratio', ratio: 1 });
  const [subtitles, setSubtitles] = useState<SubtitleMode>('fr_ko');
  const [loopList, setLoopList] = useState(false);
  const settingsLoaded = useRef(false);
  useEffect(() => {
    if (!material || settingsLoaded.current) return;
    settingsLoaded.current = true;
    const st = material.settings ?? {};
    if (st.mode) setMode(st.mode);
    if (st.repeat !== undefined) setRepeat(st.repeat === null ? Infinity : st.repeat);
    if (st.gap) setGap(st.gap);
    if (st.speak) setSpeak(st.speak);
    if (st.subtitles) setSubtitles(st.subtitles);
    if (st.loopList !== undefined) setLoopList(st.loopList);
    if (st.rate) player.setRate(st.rate);
  }, [material, player]);
  useEffect(() => {
    if (!id || !settingsLoaded.current) return;
    const settings: MaterialSettings = { mode, repeat: Number.isFinite(repeat) ? repeat : null, gap, speak, subtitles, loopList, rate: player.rate };
    const t = window.setTimeout(() => void updateMaterial(id, { settings }).catch(() => undefined), 800);
    return () => window.clearTimeout(t);
  }, [id, mode, repeat, gap, speak, subtitles, loopList, player.rate]);

  // ---- script ---------------------------------------------------------------------
  const sentences = useMemo(() => segments.filter((s) => s.kind === 'sentence').sort((a, b) => a.position - b.position), [segments]);
  const chunkMap = useMemo(() => {
    const m = new Map<string, SegmentRow[]>();
    for (const s of segments) if (s.kind === 'chunk' && s.parent_id) m.set(s.parent_id, [...(m.get(s.parent_id) ?? []), s]);
    for (const list of m.values()) list.sort((a, b) => a.position - b.position);
    return m;
  }, [segments]);
  const chunksOf = useCallback((sid: string) => chunkMap.get(sid) ?? [], [chunkMap]);
  const byId = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);
  const spans = useMemo(() => sentences.map((s) => ({ id: s.id, start: s.start_sec, end: s.end_sec })), [sentences]);

  const runClip = player.run?.clip ?? null;
  const runSeg = runClip ? byId.get(runClip.id.replace(/^expand:\d+:/, '')) ?? null : null;
  const activeSentence = runSeg ? (runSeg.kind === 'chunk' ? byId.get(runSeg.parent_id!) ?? null : runSeg) : byId.get(spanAt(spans, player.time)?.id ?? '') ?? null;
  const activeChunk = runSeg?.kind === 'chunk' ? runSeg : activeSentence ? spanAt(chunksOf(activeSentence.id).map((c) => ({ ...c, start: c.start_sec, end: c.end_sec })), player.time) : null;

  // ---- counts + study time (local first, saved in batches) -------------------------------
  const dirty = useRef(new Set<string>());
  const bump = useCallback(
    (segId: string, field: 'listen_count' | 'shadow_count') => {
      if (!id || !byId.has(segId)) return;
      inv.setSegments(id, (rows) => rows.map((r) => (r.id === segId ? { ...r, [field]: r[field] + 1 } : r)));
      dirty.current.add(segId);
      // save soon (a closed tab or a full page load never runs React clean-up)
      if (flushTimer.current) window.clearTimeout(flushTimer.current);
      flushTimer.current = window.setTimeout(() => void flushRef.current(), 2000);
    },
    [byId, id, inv]
  );
  const flushTimer = useRef<number | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const studyBase = useRef<number | null>(null);
  const [studyDelta, setStudyDelta] = useState(0);
  const studyDeltaRef = useRef(0);
  const savedDelta = useRef(0);
  if (material && studyBase.current === null) studyBase.current = material.total_study_sec;
  const activeRef = useRef(false);
  activeRef.current = player.playing || !!player.run;
  const timeRef = useRef(0);
  timeRef.current = player.time;

  const flush = useCallback(async () => {
    if (!id) return;
    const ids = [...dirty.current];
    dirty.current.clear();
    for (const sid of ids) {
      const row = segmentsRef.current.find((r) => r.id === sid);
      if (row) await updateSegment(sid, { listen_count: row.listen_count, shadow_count: row.shadow_count }).catch(() => dirty.current.add(sid));
    }
    const d = studyDeltaRef.current;
    if (d !== savedDelta.current && studyBase.current !== null) {
      savedDelta.current = d;
      await updateMaterial(id, { total_study_sec: studyBase.current + d, last_position_sec: round3(timeRef.current) }).catch(() => undefined);
    } else if (ids.length) await updateMaterial(id, { last_position_sec: round3(timeRef.current) }).catch(() => undefined);
  }, [id]);

  flushRef.current = flush;
  useEffect(() => {
    const onPageHide = () => void flush();
    window.addEventListener('pagehide', onPageHide);
    const tick = window.setInterval(() => {
      if (activeRef.current && document.visibilityState === 'visible') {
        studyDeltaRef.current += 1;
        setStudyDelta(studyDeltaRef.current);
      }
    }, 1000);
    const save = window.setInterval(() => void flush(), 15000);
    const onHide = () => document.visibilityState === 'hidden' && void flush();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(save);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      void flush();
    };
  }, [flush]);

  // resume where the learner stopped (once, when the file is ready)
  const resumed = useRef(false);
  useEffect(() => {
    if (!player.el || !material || resumed.current || player.duration === null) return;
    resumed.current = true;
    if (material.last_position_sec > 1 && material.last_position_sec < player.duration - 1) player.seek(material.last_position_sec);
  }, [player, material]);

  // ---- playing ------------------------------------------------------------------------
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dictTarget, setDictTarget] = useState<SegmentRow | null>(null);
  const timed = (s: SegmentRow) => s.start_sec !== null && s.end_sec !== null;

  const clipsFor = useCallback(
    (s: SegmentRow): Clip[] => {
      if (!timed(s)) return [];
      if (mode === 'expand' && s.kind === 'sentence') {
        const steps = expandingSteps({ start: s.start_sec, end: s.end_sec, text: s.text_fr, words: s.words }, chunksOf(s.id).map((c) => ({ start: c.start_sec, end: c.end_sec, text: c.text_fr })));
        if (steps) return steps.map((st, i) => ({ id: i === steps.length - 1 ? s.id : `expand:${i}:${s.id}`, start: st.start, end: st.end, label: st.text }));
      }
      return [{ id: s.id, start: s.start_sec!, end: s.end_sec!, label: s.text_fr }];
    },
    [chunksOf, mode]
  );

  const callbacks = useMemo(
    () => ({
      onPlayed: (c: Clip) => {
        bump(c.id, 'listen_count');
        if (mode === 'shadow') bump(c.id, 'shadow_count');
      },
      onSpoke: (c: Clip) => bump(c.id, 'shadow_count'),
    }),
    [bump, mode]
  );

  const playClips = useCallback(
    (clips: Clip[], label: string, loop = false) => {
      if (!clips.length) return;
      // dictation: the clip plays the chosen number of times, then the learner types
      void player.runPlan(planSteps(clips, { mode, repeat, gap, speak, rate: player.rate, loopList: loop }), label, callbacks);
    },
    [callbacks, gap, mode, player, repeat, speak]
  );

  const playSegment = useCallback(
    (s: SegmentRow) => {
      if (mode === 'dictation') setDictTarget(s);
      const n = sentences.findIndex((x) => x.id === (s.parent_id ?? s.id)) + 1;
      playClips(clipsFor(s), s.kind === 'chunk' ? `${n}번 문장 Chunk` : `${n}번 문장`);
    },
    [clipsFor, mode, playClips, sentences]
  );

  const orderedSelection = useCallback(() => {
    const out: SegmentRow[] = [];
    for (const s of sentences) {
      if (selected.has(s.id)) out.push(s);
      for (const c of chunksOf(s.id)) if (selected.has(c.id)) out.push(c);
    }
    return out;
  }, [chunksOf, selected, sentences]);

  const playSelected = () => {
    const list = orderedSelection().filter(timed);
    if (mode === 'dictation' && list[0]) setDictTarget(list[0]);
    playClips(list.flatMap(clipsFor), `선택한 ${list.length}개`, loopList);
  };
  const playAllSentences = () => playClips(sentences.filter(timed).flatMap(clipsFor), '전체 문장', loopList);

  const goNeighbour = (dir: -1 | 1) => {
    const target = neighbourSpan(spans, player.time, dir);
    const s = target ? byId.get(target.id) : null;
    if (!s) return;
    if (player.run) playSegment(s);
    else {
      player.seek(s.start_sec!);
    }
  };

  // ---- A-B ----------------------------------------------------------------------------
  const [ab, setAb] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const abLooping = player.run?.label === 'A-B 구간';
  const toggleAb = () => {
    if (abLooping) return player.pause();
    if (ab.a === null || ab.b === null || ab.b <= ab.a) return;
    void player.runPlan(planSteps([{ id: 'ab', start: ab.a, end: ab.b }], { mode: 'listen', repeat: Infinity, gap, rate: player.rate }), 'A-B 구간');
  };

  // ---- keyboard -------------------------------------------------------------------------
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyRef.current = (e: KeyboardEvent) => {
    if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === ' ') {
      e.preventDefault();
      if (player.playing || player.run) player.pause();
      else void player.play();
    } else if (k === 'ArrowLeft') {
      e.preventDefault();
      goNeighbour(-1);
    } else if (k === 'ArrowRight') {
      e.preventDefault();
      goNeighbour(1);
    } else if (k === 'a' || k === 'A') setAb({ a: round1(player.time), b: ab.b !== null && ab.b > player.time ? ab.b : null });
    else if (k === 'b' || k === 'B') {
      if (ab.a !== null && player.time > ab.a + 0.1) setAb({ ...ab, b: round1(player.time) });
    } else if (k === 'r' || k === 'R') toggleAb();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // ---- AI tools, editing ------------------------------------------------------------------
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toolMsg, setToolMsg] = useState<string | null>(null);
  const [toolBusy, setToolBusy] = useState(false);
  const [analysisId, setAnalysisId] = useState<string | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [expr, setExpr] = useState<{ text: string; context: string } | null>(null);
  const [recTarget, setRecTarget] = useState<{ id: string | null; label: string; start: number; end: number } | null>(null);
  const [origPeaks, setOrigPeaks] = useState<number[] | null>(null);
  const samplesRef = useRef<Float32Array | null>(null);
  const refresh = () => id && inv.segments(id);

  const chunkRows = (s: SegmentRow, texts: { fr: string; ko: string | null; ai: boolean }[]) => {
    const times = s.words?.length ? timeTexts(texts.map((t) => t.fr), s.words) : texts.map(() => null);
    return texts.map((t, k) => {
      const tm = times[k];
      const ok = tm && tm.start !== null && tm.end !== null;
      return { text_fr: t.fr, text_ko: t.ko, ko_source: t.ko ? (t.ai ? ('ai' as const) : ('user' as const)) : null, start_sec: ok ? tm!.start : null, end_sec: ok ? tm!.end : null, timing_source: ok ? ('stt' as const) : ('none' as const) };
    });
  };

  const actions: RowActions = {
    play: playSegment,
    seek: (s) => player.seek(s.start_sec ?? 0),
    toggleSelect: (sid) =>
      setSelected((prev) => {
        const n = new Set(prev);
        if (n.has(sid)) n.delete(sid);
        else n.add(sid);
        return n;
      }),
    update: async (s, patch) => {
      if (!id) return;
      inv.setSegments(id, (rows) => rows.map((r) => (r.id === s.id ? { ...r, ...patch } : r)));
      await updateSegment(s.id, patch);
    },
    remove: async (s) => {
      await deleteSegment(s.id);
      await refresh();
    },
    setChunks: async (s, texts) => {
      if (!id || !user) return;
      if (texts.length && !validChunks(s.text_fr, texts.map((fr) => ({ fr })))) {
        setToolMsg('Chunk를 이어 붙인 글이 원문 문장과 달라요. 원문 단어를 그대로 쓰고 " / "로만 나눠 주세요.');
        return;
      }
      setBusyId(s.id);
      try {
        await replaceChunks(id, user.id, s.id, chunkRows(s, texts.map((fr) => ({ fr, ko: null, ai: false }))));
        await refresh();
        setToolMsg(null);
      } finally {
        setBusyId(null);
      }
    },
    aiChunks: async (s) => {
      if (!id || !user) return;
      setBusyId(s.id);
      setToolMsg(null);
      try {
        const r = await chunkSentences([{ i: 0, fr: s.text_fr }]);
        if (!r.ok) return setToolMsg(describeShadowingError(r.error));
        const got = r.data.sentences.find((x) => x.i === 0);
        if (!got) return setToolMsg('AI가 원문과 다른 Chunk를 만들어 저장하지 않았어요. 직접 " / "로 나눠 주세요.');
        await replaceChunks(id, user.id, s.id, chunkRows(s, got.chunks.map((c) => ({ fr: c.fr, ko: c.ko || null, ai: true }))));
        await refresh();
      } finally {
        setBusyId(null);
      }
    },
    analyze: (s) => {
      setAnalysisId(s.id);
      setAnalysisError(null);
    },
    record: (s) => s.start_sec !== null && s.end_sec !== null && setRecTarget({ id: s.id, label: `${sentences.findIndex((x) => x.id === s.id) + 1}번 문장`, start: s.start_sec, end: s.end_sec }),
    saveExpression: (s) => setExpr({ text: s.text_fr, context: `${material?.title ?? 'Shadowing'}: ${s.text_fr}` }),
    now: () => player.time,
    duration: player.duration,
  };

  async function runAnalysis() {
    const s = analysisId ? byId.get(analysisId) : null;
    if (!s || s.analysis) return;
    setAnalysisLoading(true);
    setAnalysisError(null);
    const i = sentences.findIndex((x) => x.id === s.id);
    const r = await analyzeSentence({ sentence: s.text_fr, previous: sentences[i - 1]?.text_fr ?? null, next: sentences[i + 1]?.text_fr ?? null, title: material?.title ?? null });
    setAnalysisLoading(false);
    if (!r.ok) return setAnalysisError(describeShadowingError(r.error));
    await actions.update(s, { analysis: r.data.analysis, analysis_model: r.data.model, analyzed_at: new Date().toISOString() });
  }

  async function translateMissing() {
    const missing = sentences.filter((s) => !s.text_ko && s.text_fr.trim());
    if (!missing.length) return setToolMsg('번역이 비어 있는 문장이 없어요.');
    setToolBusy(true);
    setToolMsg(null);
    let done = 0;
    try {
      for (let k = 0; k < missing.length; k += 40) {
        const batch = missing.slice(k, k + 40);
        const r = await translateLines(
          batch.map((s, i) => ({ i, fr: s.text_fr })),
          material?.title
        );
        if (!r.ok) return setToolMsg(`${describeShadowingError(r.error)} (${done}문장 번역됨)`);
        for (const it of r.data.items) {
          const s = batch[it.i];
          if (s) await updateSegment(s.id, { text_ko: it.ko, ko_source: 'ai' });
        }
        done += r.data.items.length;
      }
      setToolMsg(`${done}문장을 AI로 번역했어요. 틀린 번역은 문장 편집에서 고칠 수 있어요.`);
    } finally {
      setToolBusy(false);
      await refresh();
    }
  }

  async function chunkMany() {
    if (!id || !user) return;
    const pool = (selected.size ? sentences.filter((s) => selected.has(s.id)) : sentences).filter((s) => !chunksOf(s.id).length && s.text_fr.split(/\s+/).length > 5);
    if (!pool.length) return setToolMsg('나눌 문장이 없어요 (이미 Chunk가 있거나 5단어 이하인 문장은 건너뛰어요).');
    setToolBusy(true);
    setToolMsg(null);
    let ok = 0;
    let rejected = 0;
    try {
      for (let k = 0; k < pool.length; k += 25) {
        const batch = pool.slice(k, k + 25);
        const r = await chunkSentences(batch.map((s, i) => ({ i, fr: s.text_fr })));
        if (!r.ok) return setToolMsg(`${describeShadowingError(r.error)} (${ok}문장 처리됨)`);
        for (const x of r.data.sentences) {
          const s = batch[x.i];
          if (!s) continue;
          await replaceChunks(id, user.id, s.id, chunkRows(s, x.chunks.map((c) => ({ fr: c.fr, ko: c.ko || null, ai: true }))));
          ok++;
        }
        rejected += r.data.rejected.length;
      }
      setToolMsg(`${ok}문장을 Chunk로 나눴어요.${rejected ? ` ${rejected}문장은 AI가 원문을 바꿔서 저장하지 않았어요.` : ''} 단어 시간이 없는 문장의 Chunk는 시간이 비어 있어요.`);
    } finally {
      setToolBusy(false);
      await refresh();
    }
  }

  async function addSentenceHere() {
    if (!id || !user) return;
    const draft: DraftSentence = { text_fr: '(새 문장 — 편집에서 프랑스어와 시간을 입력하세요)', text_fr_original: null, text_ko: null, ko_source: null, start_sec: null, end_sec: null, timing_source: 'none', words: null, uncertain: false, uncertain_note: null };
    await insertSentence(id, user.id, sentences.length ? Math.max(...sentences.map((s) => s.position)) + 1 : 0, draft);
    await refresh();
  }

  async function loadOriginalPeaks() {
    if (!media || !recTarget) return;
    try {
      samplesRef.current ??= await decodeMono16k(media.blob);
      setOrigPeaks(peaks(samplesRef.current, 160, recTarget.start * STT_SAMPLE_RATE, recTarget.end * STT_SAMPLE_RATE));
    } catch (err) {
      setToolMsg(err instanceof Error ? err.message : String(err));
    }
  }
  useEffect(() => {
    if (recTarget && samplesRef.current) setOrigPeaks(peaks(samplesRef.current, 160, recTarget.start * STT_SAMPLE_RATE, recTarget.end * STT_SAMPLE_RATE));
    else setOrigPeaks(null);
  }, [recTarget]);

  // ---- render ---------------------------------------------------------------------------
  if (isLoading) return <div className="p-4"><Spinner label="불러오는 중…" /></div>;
  if (loadError) return <div className="p-4"><ErrorNote>{String(loadError)}</ErrorNote></div>;
  if (!material || !id) return <div className="p-4 text-sm">학습 자료를 찾을 수 없어요. <Link to="/shadowing" className="text-indigo-600 underline">목록으로</Link></div>;

  const studySec = (studyBase.current ?? material.total_study_sec) + studyDelta;
  const expandAvailable = sentences.some((s) => expandingSteps({ start: s.start_sec, end: s.end_sec, text: s.text_fr, words: s.words }, chunksOf(s.id).map((c) => ({ start: c.start_sec, end: c.end_sec, text: c.text_fr }))) !== null);
  const analysisSeg = analysisId ? byId.get(analysisId) ?? null : null;
  const waiting = player.run?.waiting;
  const overlay = activeSentence && subtitles !== 'none' && (
    <div className="rounded-xl bg-slate-900/90 p-2 text-center text-white" data-testid="sh-overlay">
      {subtitles !== 'ko' && mode !== 'dictation' && (
        <p className="text-base">
          {subtitles === 'chunk' && chunksOf(activeSentence.id).length
            ? chunksOf(activeSentence.id).map((c) => (
                <span key={c.id} className={c.id === activeChunk?.id ? 'rounded bg-amber-400 px-0.5 text-slate-900' : ''}>
                  {c.text_fr}{' '}
                </span>
              ))
            : activeSentence.text_fr}
        </p>
      )}
      {(subtitles === 'fr_ko' || subtitles === 'ko' || subtitles === 'current') && activeSentence.text_ko && <p className="text-sm text-slate-300">{activeSentence.text_ko}</p>}
    </div>
  );

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-3 p-3" data-testid="shadowing-study">
      <div className="flex items-center gap-2">
        <Link to="/shadowing" className="text-sm text-indigo-600">
          ← 목록
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-base font-bold">{material.title}</h1>
        <span className={`rounded-full px-2 py-0.5 text-[11px] ${media?.where === 'device' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}`} data-testid="sh-storage">
          {media ? (media.where === 'device' ? '이 기기에 저장된 파일' : '임시 재생 (이 탭에서만)') : '파일 없음'}
        </span>
      </div>
      <p className="-mt-2 text-xs text-slate-500">
        {material.topic ? `${material.topic} · ` : ''}
        {material.media_kind === 'video' ? '영상' : '음성'} · {formatTime(material.duration_sec, { tenths: false })} · {formatBytes(material.file_size)} · {material.file_name} · 등록 {new Date(material.created_at).toLocaleDateString('ko-KR')}
      </p>

      {needFile && <Relink material={material} onFile={takeFile} />}

      <div className="flex flex-col gap-3 lg:grid lg:grid-cols-2 lg:items-start">
        {/* top: player */}
        <div className="flex flex-col gap-3 lg:sticky lg:top-0">
          <Card className="flex flex-col gap-2">
            {media &&
              (material.media_kind === 'video' ? (
                <video ref={player.attach} src={media.url} playsInline preload="auto" className="max-h-[45vh] w-full rounded-xl bg-black" data-testid="sh-media" />
              ) : (
                <>
                  <audio ref={player.attach} src={media.url} preload="auto" data-testid="sh-media" />
                  <div className="flex items-center justify-center rounded-xl bg-slate-100 py-6 text-3xl dark:bg-slate-800">🎧</div>
                </>
              ))}
            {overlay}
            <Timeline player={player} spans={spans} ab={ab} activeId={activeSentence?.id ?? null} />
            <TransportBar player={player} onPrev={() => goNeighbour(-1)} onNext={() => goNeighbour(1)} />
            {player.run && (
              <p className="text-center text-xs text-indigo-700 dark:text-indigo-300" data-testid="sh-run" aria-live="polite">
                {player.run.label}
                {player.run.of ? ` · ${player.run.round}/${Number.isFinite(player.run.of) ? player.run.of : '∞'}회` : ''}
                {waiting ? (waiting.reason === 'speak' ? ` · 🗣 따라 말해 보세요 (${(waiting.ms / 1000).toFixed(1)}초)` : ` · 잠시 쉬어요 (${(waiting.ms / 1000).toFixed(1)}초)`) : ''}
              </p>
            )}
            <p className="text-center text-[11px] text-slate-400">단축키: Space 재생·일시정지 · ← → 이전·다음 문장 · A / B 반복 시작·끝 · R A-B 반복</p>
          </Card>
          <Section title="A-B 구간 반복" testId="sh-ab-section">
            <ABPanel
              player={player}
              ab={ab}
              setAb={setAb}
              looping={abLooping}
              onLoop={toggleAb}
              onSave={() => user && ab.a !== null && ab.b !== null && void addLoop(id, user.id, ab.a, ab.b, window.prompt('구간 이름 (선택)') || null).then(() => inv.loops(id))}
              loops={loops}
              onLoadLoop={(l) => setAb({ a: l.start_sec, b: l.end_sec })}
              onDeleteLoop={(l) => void deleteLoop(l.id).then(() => inv.loops(id))}
            />
            {ab.a !== null && ab.b !== null && ab.b > ab.a && (
              <button type="button" className="mt-2 text-xs text-indigo-600 underline" onClick={() => setRecTarget({ id: null, label: 'A-B 구간', start: ab.a!, end: ab.b! })}>
                이 구간으로 녹음·비교
              </button>
            )}
          </Section>
        </div>

        {/* middle: modes + script */}
        <div className="flex flex-col gap-3">
          <Section title="학습 모드 · 반복 · 자막">
            <StudySettings
              mode={mode}
              setMode={setMode}
              repeat={repeat}
              setRepeat={setRepeat}
              gap={gap}
              setGap={setGap}
              speak={speak}
              setSpeak={setSpeak}
              subtitles={subtitles}
              setSubtitles={setSubtitles}
              loopList={loopList}
              setLoopList={setLoopList}
              selectedCount={selected.size}
              onPlaySelected={playSelected}
              onPlayAllSentences={playAllSentences}
              onSelectAll={() => setSelected(new Set(sentences.filter(timed).map((s) => s.id)))}
              onClearSelection={() => setSelected(new Set())}
              expandAvailable={expandAvailable}
            />
          </Section>
          {mode === 'dictation' && (
            <Section title="Dictée — 받아쓰기">
              <DictationPanel target={dictTarget} onReplay={() => dictTarget && playSegment(dictTarget)} />
            </Section>
          )}
          <Section title={sentences.length ? `스크립트 등록·교체 (${sentences.length}문장)` : '스크립트 등록'} defaultOpen={!sentences.length} testId="sh-setup-section">
            <ScriptSetup
              material={material}
              file={media?.blob ?? null}
              sentences={sentences}
              onReplace={async (rows, source, sttModel) => {
                if (!user) return;
                await replaceScript(id, user.id, rows, source, sttModel ? { stt_model: sttModel } : {});
                await refresh();
                await inv.material(id);
              }}
              onAlign={async (times, sttModel) => {
                let matched = 0;
                for (const t of times) {
                  const s = byId.get(t.id);
                  if (!s) continue;
                  if (t.start !== null && t.end !== null) {
                    matched++;
                    await updateSegment(t.id, { start_sec: t.start, end_sec: t.end, timing_source: 'aligned', words: t.words, uncertain: t.matchRatio < 0.8, uncertain_note: t.matchRatio < 0.8 ? `음성 인식 단어와 ${Math.round(t.matchRatio * 100)}%만 일치합니다` : null });
                  } else await updateSegment(t.id, { uncertain: true, uncertain_note: '음성에서 이 문장을 찾지 못해 시간을 바꾸지 않았습니다' });
                }
                await updateMaterial(id, { stt_model: sttModel, stt_at: new Date().toISOString() });
                setToolMsg(`${times.length}문장 중 ${matched}문장의 시간을 음성에 맞췄어요. 찾지 못한 문장은 ⚠로 표시했어요.`);
                await refresh();
              }}
            />
          </Section>
          <Section title={`스크립트 (${sentences.length}문장)`} testId="sh-script-section">
            {sentences.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1 text-xs">
                <Btn onClick={() => void translateMissing()} disabled={toolBusy}>
                  한국어 번역 채우기 (AI)
                </Btn>
                <Btn onClick={() => void chunkMany()} disabled={toolBusy}>
                  Chunk 자동 나누기 (AI{selected.size ? `, 선택 ${selected.size}` : ', 전체'})
                </Btn>
                <Btn onClick={() => void addSentenceHere()}>+ 문장 추가</Btn>
                {toolBusy && <Spinner label="AI 처리 중…" />}
              </div>
            )}
            {toolMsg && <p className="mb-2 text-xs text-slate-600 dark:text-slate-300" role="status">{toolMsg}</p>}
            {sentences.length === 0 ? (
              <p className="text-sm text-slate-500">스크립트가 아직 없어요. 위에서 자동 받아쓰기·붙여넣기·자막 파일 중 하나로 등록하세요. 스크립트 없이도 재생·속도·A-B 반복은 바로 쓸 수 있어요.</p>
            ) : (
              <ScriptList sentences={sentences} chunksOf={chunksOf} selected={selected} activeId={activeSentence?.id ?? null} activeChunkId={activeChunk?.id ?? null} mode={mode === 'dictation' ? 'ko' : subtitles} actions={actions} busyId={busyId} />
            )}
          </Section>
        </div>
      </div>

      {/* bottom: recording, analysis, record */}
      <div className="flex flex-col gap-3 lg:grid lg:grid-cols-2 lg:items-start">
        <Section title="내 발음 녹음 · 원본 비교" testId="sh-rec-section">
          <RecorderPanel
            materialId={id}
            target={recTarget}
            originalPeaks={origPeaks}
            onLoadOriginalPeaks={media && recTarget ? () => void loadOriginalPeaks() : null}
            onPlayOriginal={(then) => recTarget && void player.runPlan(planSteps([{ id: recTarget.id ?? 'rec', start: recTarget.start, end: recTarget.end }], { mode: 'listen', repeat: 1, gap: { kind: 'fixed', sec: 0 }, rate: player.rate }), '원본 듣기', { onPlayed: (c) => bump(c.id, 'listen_count'), onDone: then })}
            onSaved={(sid) => sid && bump(sid, 'shadow_count')}
          />
        </Section>
        <Section title="문장 분석 · 표현장" testId="sh-analysis-section">
          <AnalysisPanel s={analysisSeg} loading={analysisLoading} error={analysisError} onAnalyze={() => void runAnalysis()} onSave={(text) => setExpr({ text, context: `${material.title}: ${analysisSeg?.text_fr ?? ''}` })} />
          {expr && (
            <div className="mt-2">
              <ExpressionSaver initial={expr.text} context={expr.context} onClose={() => setExpr(null)} />
            </div>
          )}
        </Section>
        <Section title="학습 기록" testId="sh-stats-section">
          <StatsPanel material={material} sentences={sentences} studySec={studySec} onPlay={playSegment} onToggleCompleted={() => void updateMaterial(id, { completed: !material.completed }).then(() => inv.material(id))} />
        </Section>
      </div>
    </div>
  );
}
