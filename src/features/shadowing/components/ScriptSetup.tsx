import { useRef, useState } from 'react';
import { Btn, ErrorNote, Spinner } from '@/features/roleplay/components/ui';
import { checkCueTimes, formatTime, parseScript, type ParsedScript } from '../core/scriptParse';
import { importableDialogues, type DraftSentence } from '../data';
import { alignScript, sentencesFromResult, transcribeFile, type SttProgress, type SttResult } from '../transcribe';
import type { MaterialRow, SegmentRow } from '../types';

type Tab = 'stt' | 'paste' | 'file' | 'import';

const FORMAT_LABEL: Record<ParsedScript['format'], string> = {
  srt: 'SRT 자막',
  vtt: 'VTT 자막',
  timestamped: '타임스탬프가 있는 스크립트',
  bilingual: '프랑스어 + 한국어 (시간 없음)',
  plain: '프랑스어 (시간 없음)',
};

export function ScriptSetup({
  material,
  file,
  sentences,
  onReplace,
  onAlign,
}: {
  material: MaterialRow;
  file: Blob | null;
  sentences: SegmentRow[];
  onReplace: (rows: DraftSentence[], source: MaterialRow['transcript_source'], sttModel?: string) => Promise<void>;
  onAlign: (times: { id: string; start: number | null; end: number | null; words: { w: string; s: number; e: number }[]; matchRatio: number }[], sttModel: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>(sentences.length ? 'paste' : 'stt');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | undefined>();
  const [parsed, setParsed] = useState<ParsedScript | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<SttProgress | null>(null);
  const [partial, setPartial] = useState<SttResult | null>(null);
  const [dialogues, setDialogues] = useState<Awaited<ReturnType<typeof importableDialogues>> | null>(null);
  const cancelRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const durationMin = (material.duration_sec ?? 0) / 60;
  const hasScript = sentences.length > 0;

  function preview(t: string, name?: string) {
    setText(t);
    setFileName(name);
    setParsed(t.trim() ? parseScript(t, name) : null);
  }

  const confirmReplace = () => !hasScript || window.confirm(`지금 스크립트(${sentences.length}문장)를 새 스크립트로 바꿀까요?\n문장별 듣기·따라 말하기 횟수, 분석 결과, Chunk가 함께 지워집니다.`);

  async function saveParsed() {
    if (!parsed?.cues.length || !confirmReplace()) return;
    setBusy(true);
    setError(null);
    try {
      const subtitle = parsed.format === 'srt' || parsed.format === 'vtt' || parsed.format === 'timestamped';
      await onReplace(
        parsed.cues.map((c) => ({
          text_fr: c.fr,
          text_fr_original: c.fr,
          text_ko: c.ko,
          ko_source: c.ko ? (subtitle ? 'subtitle' : 'user') : null,
          start_sec: c.start,
          end_sec: c.start !== null && c.end !== null ? c.end : null,
          timing_source: c.start !== null && c.end !== null ? 'subtitle' : 'none',
          words: null,
          uncertain: false,
          uncertain_note: null,
        })),
        tab === 'import' ? 'import' : subtitle ? 'subtitle' : 'paste'
      );
      setParsed(null);
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runStt(kind: 'new' | 'align') {
    if (!file) return;
    if (kind === 'new' && !confirmReplace()) return;
    setBusy(true);
    setError(null);
    setPartial(null);
    cancelRef.current = false;
    try {
      const r = await transcribeFile(file, { title: material.title, onProgress: setProgress, isCancelled: () => cancelRef.current });
      if (r.error) {
        setError(`${r.error} (${formatTime(r.coveredSec, { tenths: false })}까지 처리됨)`);
        if (r.words.length || r.segments.length) setPartial(r);
        return;
      }
      await applyStt(r, kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function applyStt(r: SttResult, kind: 'new' | 'align') {
    if (kind === 'new') {
      const rows = sentencesFromResult(r, material.duration_sec);
      if (!rows.length) {
        setError('음성에서 문장을 찾지 못했어요. 말소리가 없는 파일이거나 프랑스어가 아닐 수 있어요.');
        return;
      }
      await onReplace(rows, 'stt', r.model);
    } else {
      const times = alignScript(
        sentences.map((s) => s.text_fr),
        r,
        material.duration_sec
      );
      await onAlign(
        times.map((t, i) => ({ id: sentences[i].id, ...t })),
        r.model
      );
    }
    setPartial(null);
  }

  const timedCount = parsed?.cues.filter((c) => c.start !== null && c.end !== null).length ?? 0;
  const warnings = parsed ? [...parsed.warnings, ...checkCueTimes(parsed.cues, material.duration_sec)] : [];

  return (
    <div className="flex flex-col gap-3" data-testid="sh-setup">
      <div className="flex flex-wrap gap-1">
        {(
          [
            ['stt', '자동 받아쓰기 (AI)'],
            ['paste', '붙여넣기'],
            ['file', 'TXT · SRT · VTT 파일'],
            ['import', '앱의 스크립트 가져오기'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <Btn key={t} variant={tab === t ? 'primary' : 'soft'} onClick={() => setTab(t)}>
            {label}
          </Btn>
        ))}
      </div>

      {tab === 'stt' && (
        <div className="flex flex-col gap-2 text-xs">
          <p className="text-slate-600 dark:text-slate-300">
            원본 오디오를 AI 음성 인식(STT, whisper-1)으로 받아써서 <b>단어별 실제 타임스탬프</b>와 함께 문장으로 나눠요. 퀘벡 구어체를 표준어로 고치지 않고 들린 그대로 적도록 요청하고, 인식이 불확실한 문장은 ⚠로 표시해요. 틀린 부분은 문장 편집에서 직접 고칠 수 있어요.
          </p>
          <p className="text-slate-500">
            예상 비용 약 ${(durationMin * 0.006).toFixed(3)} ({durationMin.toFixed(1)}분 × $0.006/분) · 하루 한도 기본 60분 · 영상의 화면은 보내지 않고 오디오만 16kHz로 줄여 보내요.
          </p>
          {!file && <ErrorNote>원본 파일이 열려 있어야 받아쓰기를 할 수 있어요.</ErrorNote>}
          <div className="flex flex-wrap gap-1">
            <Btn variant="primary" onClick={() => void runStt('new')} disabled={!file || busy}>
              {hasScript ? '새로 받아쓰기 (지금 스크립트 교체)' : '자동 받아쓰기 시작'}
            </Btn>
            {hasScript && (
              <Btn onClick={() => void runStt('align')} disabled={!file || busy} title="지금 스크립트의 글자는 그대로 두고, 음성 인식 단어 시간에 맞춰 문장 시작·끝만 정해요">
                지금 스크립트를 음성에 맞추기
              </Btn>
            )}
            {busy && (
              <Btn variant="danger" onClick={() => (cancelRef.current = true)}>
                취소
              </Btn>
            )}
          </div>
          {progress && (
            <Spinner label={progress.phase === 'decode' ? '오디오를 추출하는 중… (긴 파일은 시간이 걸려요)' : progress.phase === 'send' ? `음성 인식 중 ${progress.piece}/${progress.pieces} (${formatTime(progress.seconds, { tenths: false })} / ${formatTime(progress.totalSeconds, { tenths: false })})` : '정리 중…'} />
          )}
          {partial && (
            <div className="flex flex-wrap gap-1">
              <Btn onClick={() => void applyStt(partial, hasScript ? 'align' : 'new')}>처리된 부분까지 저장</Btn>
            </div>
          )}
        </div>
      )}

      {(tab === 'paste' || tab === 'file') && (
        <div className="flex flex-col gap-2 text-xs">
          {tab === 'paste' ? (
            <>
              <p className="text-slate-500">
                프랑스어만, 프랑스어+한국어(FR: / KO: 또는 줄 바꿈), 타임스탬프(02:02 ~ 02:29, [00:12]) 형식을 모두 읽어요. 시간이 없으면 문장 시간을 비워 두고, 나중에 직접 지정하거나 &quot;음성에 맞추기&quot;로 정할 수 있어요.
              </p>
              <textarea
                value={text}
                onChange={(e) => preview(e.target.value)}
                rows={8}
                data-testid="sh-paste"
                placeholder={"02:02 ~ 02:29\nFR: Finalement, c'est important aussi de prendre un peu de recul…\nKO: 마지막으로 한발 물러서서 살펴볼 필요가 있습니다…"}
                className="rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </>
          ) : (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.srt,.vtt,text/plain,text/vtt"
                data-testid="sh-script-file"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) preview(await f.text(), f.name);
                }}
              />
              {fileName && <span className="text-slate-500">{fileName}</span>}
            </>
          )}
        </div>
      )}

      {tab === 'import' && (
        <div className="flex flex-col gap-2 text-xs">
          <p className="text-slate-500">Simulation orale에 등록한 스크립트(프랑스어 + 한국어)를 가져와요. 시간 정보는 없으므로 &quot;음성에 맞추기&quot;나 직접 지정이 필요해요.</p>
          {!dialogues ? (
            <Btn onClick={() => void importableDialogues().then(setDialogues).catch((e) => setError(String(e)))}>스크립트 목록 불러오기</Btn>
          ) : dialogues.length ? (
            <ul className="flex flex-col gap-1">
              {dialogues.map((d) => (
                <li key={d.id}>
                  <button type="button" className="text-left text-indigo-600 underline" onClick={() => preview(d.lines.map((l) => (l.ko ? `FR: ${l.fr}\nKO: ${l.ko}` : l.fr)).join('\n'))}>
                    {d.title} ({d.lines.length}줄)
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-slate-400">가져올 스크립트가 없어요.</p>
          )}
        </div>
      )}

      {parsed && tab !== 'stt' && (
        <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-2 text-xs dark:bg-slate-800/50" data-testid="sh-preview">
          <div>
            <b>{FORMAT_LABEL[parsed.format]}</b> · {parsed.cues.length}문장 · 시간 있음 {timedCount} · 한국어 {parsed.cues.filter((c) => c.ko).length}
          </div>
          {warnings.map((w, i) => (
            <div key={i} className="text-amber-700 dark:text-amber-400">
              ⚠ {w}
            </div>
          ))}
          <ol className="max-h-40 list-decimal overflow-y-auto pl-5">
            {parsed.cues.slice(0, 50).map((c, i) => (
              <li key={i}>
                <span className="font-mono text-slate-400">{c.start !== null ? `${formatTime(c.start)}–${formatTime(c.end)} ` : '시간 없음 '}</span>
                {c.fr}
                {c.ko && <span className="text-slate-500"> / {c.ko}</span>}
              </li>
            ))}
          </ol>
          <Btn variant="primary" onClick={() => void saveParsed()} disabled={busy || !parsed.cues.length}>
            이 스크립트로 저장
          </Btn>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
