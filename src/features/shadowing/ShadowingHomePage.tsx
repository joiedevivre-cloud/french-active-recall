import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { Btn, Card, ErrorNote, Spinner } from '@/features/roleplay/components/ui';
import { ACCEPT_ATTR, fileFingerprint, formatBytes } from './core/media';
import { formatTime } from './core/scriptParse';
import { createMaterial, deleteMaterial, useInvalidate, useMaterials, uuid } from './data';
import { deleteMaterialLocal, deviceMaterialIds, rememberSessionFile, requestPersistence, saveOnDevice, storageEstimate } from './mediaStore';
import { probeMedia, type ProbeResult } from './probeMedia';

export function formatStudy(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}시간 ${m}분` : m ? `${m}분 ${s % 60}초` : `${s}초`;
}

function NewMaterial() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const inv = useInvalidate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [keep, setKeep] = useState<'device' | 'session'>('device');
  const [drag, setDrag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(f: File | null | undefined) {
    if (!f) return;
    setError(null);
    setFile(f);
    setProbe(null);
    setTitle(f.name.replace(/\.[^.]+$/, ''));
    setChecking(true);
    setProbe(await probeMedia(f));
    setChecking(false);
  }

  async function create() {
    if (!file || !probe?.ok || !user) return;
    setSaving(true);
    setError(null);
    try {
      const id = uuid();
      const fingerprint = await fileFingerprint(file);
      await createMaterial({ id, userId: user.id, title: title.trim() || file.name, topic: topic.trim() || null, mediaKind: probe.kind, fileName: file.name, fileSize: file.size, mimeType: probe.mime || null, durationSec: probe.durationSec, fingerprint });
      rememberSessionFile(id, file);
      if (keep === 'device') {
        try {
          await requestPersistence();
          await saveOnDevice(id, file, file.name);
        } catch (err) {
          // the material exists; the file just plays from this tab
          setError(`이 기기에 저장하지 못했어요 (${err instanceof Error ? err.message : String(err)}). 이 탭에서는 재생할 수 있어요.`);
        }
      }
      await inv.materials();
      navigate(`/shadowing/${id}`);
    } catch (err) {
      setError(`학습 자료를 만들지 못했어요: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card testId="sh-new">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void pick(e.dataTransfer.files?.[0]);
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed p-5 text-center text-sm ${drag ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950' : 'border-slate-300 dark:border-slate-700'}`}
      >
        <span className="text-2xl">🎬</span>
        <span className="font-medium">원어민 영상·음성 파일을 끌어다 놓거나 눌러서 선택</span>
        <span className="text-xs text-slate-500">MP4 · WEBM · MOV · MP3 · WAV · M4A · OGG — 파일은 서버로 올라가지 않아요</span>
        <input ref={inputRef} data-testid="sh-file" type="file" accept={ACCEPT_ATTR} className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
      </div>

      {checking && <div className="mt-3"><Spinner label="이 브라우저에서 재생할 수 있는지 확인 중…" /></div>}
      {file && probe && !probe.ok && <div className="mt-3"><ErrorNote>{probe.error}</ErrorNote></div>}
      {file && probe?.ok && (
        <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="sh-probe">
          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-slate-500">파일명</dt>
            <dd className="break-all">{file.name}</dd>
            <dt className="text-slate-500">유형</dt>
            <dd>{probe.kind === 'video' ? `영상 (${probe.width}×${probe.height})` : '음성'}</dd>
            <dt className="text-slate-500">재생 시간</dt>
            <dd data-testid="sh-probe-duration">{probe.durationSec ? formatTime(probe.durationSec, { tenths: false }) : '알 수 없음'}</dd>
            <dt className="text-slate-500">파일 크기</dt>
            <dd>{formatBytes(file.size)}</dd>
          </dl>
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            학습 제목
            <input value={title} onChange={(e) => setTitle(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            학습 주제 (선택)
            <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="예: 영양, 뉴스, 인터뷰" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
          </label>
          <fieldset className="flex flex-col gap-1 text-xs">
            <legend className="mb-1 text-slate-500">파일 보관</legend>
            <label className="flex items-start gap-2">
              <input type="radio" checked={keep === 'device'} onChange={() => setKeep('device')} />
              <span>
                <b>이 기기에 저장</b> — 새로고침해도 다시 재생돼요. 브라우저 저장 공간을 사용하고, 다른 기기에서는 파일을 다시 선택해야 해요.
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" checked={keep === 'session'} onChange={() => setKeep('session')} />
              <span>
                <b>임시 재생</b> — 이 탭에서만 재생돼요. 다음에 열 때 파일을 다시 선택해야 해요.
              </span>
            </label>
            <span className="text-slate-400">어느 쪽이든 스크립트·구간·학습 기록은 계정에 저장돼요.</span>
          </fieldset>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Btn variant="primary" onClick={() => void create()} disabled={saving || !title.trim()}>
            {saving ? '만드는 중…' : '학습 시작'}
          </Btn>
        </div>
      )}
    </Card>
  );
}

export default function ShadowingHomePage() {
  const { data, isLoading, error } = useMaterials();
  const inv = useInvalidate();
  const [onDevice, setOnDevice] = useState<Set<string>>(new Set());
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);

  useEffect(() => {
    void deviceMaterialIds().then(setOnDevice);
    void storageEstimate().then(setEstimate);
  }, [data]);

  async function remove(id: string, title: string) {
    if (!window.confirm(`"${title}" 학습 자료를 목록에서 지울까요?\n이 기기에 저장된 파일과 녹음도 지워집니다. (스크립트와 학습 기록은 계정에 보관돼요)`)) return;
    await deleteMaterial(id);
    await deleteMaterialLocal(id);
    await inv.materials();
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4" data-testid="shadowing-home">
      <div>
        <h1 className="text-lg font-bold">Shadowing — 원어민 듣기</h1>
        <p className="text-xs text-slate-500">실제 원어민 영상·음성의 원본 소리를 문장·구간별로 반복해 듣고 따라 말해요. 기계 음성(TTS)은 쓰지 않아요.</p>
      </div>
      <NewMaterial />
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-slate-500">내 학습 자료</h2>
        {isLoading && <Spinner label="불러오는 중…" />}
        {error && <ErrorNote>{String(error)}</ErrorNote>}
        {data && !data.length && <p className="text-sm text-slate-400">아직 학습 자료가 없어요. 위에서 파일을 선택해 시작하세요.</p>}
        <ul className="flex flex-col gap-2">
          {data?.map((m) => (
            <li key={m.id}>
              <Card className="flex items-start gap-3" testId="sh-material">
                <span className="text-2xl">{m.media_kind === 'video' ? '🎬' : '🎧'}</span>
                <Link to={`/shadowing/${m.id}`} className="min-w-0 flex-1">
                  <div className="truncate font-medium">{m.title}</div>
                  <div className="text-xs text-slate-500">
                    {m.topic ? `${m.topic} · ` : ''}
                    {m.media_kind === 'video' ? '영상' : '음성'} · {formatTime(m.duration_sec, { tenths: false })} · {formatBytes(m.file_size)} · 등록 {new Date(m.created_at).toLocaleDateString('ko-KR')}
                  </div>
                  <div className="truncate text-xs text-slate-400">{m.file_name}</div>
                  <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                    <span className={`rounded-full px-2 py-0.5 ${onDevice.has(m.id) ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}`}>
                      {onDevice.has(m.id) ? '이 기기에 저장됨' : '열 때 파일 다시 선택'}
                    </span>
                    {m.total_study_sec > 0 && <span className="rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">학습 {formatStudy(m.total_study_sec)}</span>}
                    {m.completed && <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">학습 완료</span>}
                  </div>
                </Link>
                <Btn variant="danger" onClick={() => void remove(m.id, m.title)}>
                  삭제
                </Btn>
              </Card>
            </li>
          ))}
        </ul>
        {estimate && (
          <p className="text-xs text-slate-400">
            이 사이트가 쓰는 브라우저 저장 공간: {formatBytes(estimate.usage)} / 사용 가능 {formatBytes(estimate.quota)}
          </p>
        )}
      </section>
    </div>
  );
}
