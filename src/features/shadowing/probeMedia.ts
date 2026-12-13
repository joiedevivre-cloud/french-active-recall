// Can THIS browser play the file? Load its metadata in a hidden media element:
// loadedmetadata = playable (duration, video or audio only), error = a clear
// message. canPlayType alone only answers "maybe".
import { describeMediaError, guessKind, isAcceptedFile, mimeOf } from './core/media';

export interface ProbeResult {
  ok: boolean;
  kind: 'video' | 'audio';
  durationSec: number | null;
  width: number;
  height: number;
  mime: string;
  canPlayType: string;
  error: string | null;
}

export function probeMedia(file: File, timeoutMs = 20000): Promise<ProbeResult> {
  const mime = mimeOf(file);
  const base = { kind: guessKind(file), durationSec: null, width: 0, height: 0, mime } as const;
  if (!isAcceptedFile(file)) {
    return Promise.resolve({ ...base, ok: false, canPlayType: '', error: '지원하지 않는 파일 형식이에요. MP4 · WEBM · MOV · MP3 · WAV · M4A · OGG 파일을 선택해 주세요.' });
  }
  return new Promise((resolve) => {
    // a <video> element also loads audio-only files and tells us if there is a picture
    const el = document.createElement('video');
    const url = URL.createObjectURL(file);
    const canPlayType = mime ? el.canPlayType(mime) : '';
    let done = false;
    const finish = (r: ProbeResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = window.setTimeout(() => finish({ ...base, ok: false, canPlayType, error: '파일 정보를 읽는 데 너무 오래 걸려요. 파일이 손상되었거나 이 브라우저가 형식을 지원하지 않을 수 있어요.' }), timeoutMs);
    el.preload = 'metadata';
    el.muted = true;
    el.onloadedmetadata = () => {
      const w = el.videoWidth;
      const h = el.videoHeight;
      const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
      finish({ ok: true, kind: w > 0 && h > 0 ? 'video' : 'audio', durationSec: d, width: w, height: h, mime, canPlayType, error: null });
    };
    el.onerror = () => finish({ ...base, ok: false, canPlayType, error: describeMediaError(el.error?.code ?? 4, file) });
    el.src = url;
  });
}
