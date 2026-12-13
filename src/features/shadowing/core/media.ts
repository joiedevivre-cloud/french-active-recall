// File checks for the original video / audio. The final word on "can this
// browser play it" is the media element itself (loadedmetadata vs error):
// canPlayType only says "maybe".

export const ACCEPTED_EXTENSIONS = ['mp4', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg', 'oga', 'ogv'] as const;
export const ACCEPT_ATTR = '.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.oga,.ogv,video/*,audio/*';

const EXT_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  ogv: 'video/ogg',
};

export const extOf = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');

export function isAcceptedFile(file: { name: string; type: string }): boolean {
  return (ACCEPTED_EXTENSIONS as readonly string[]).includes(extOf(file.name)) || /^(audio|video)\//.test(file.type);
}

/** Mime type to try: the browser's, or one inferred from the extension (Windows often gives '' for .m4a / .mov). */
export function mimeOf(file: { name: string; type: string }): string {
  return file.type || EXT_MIME[extOf(file.name)] || '';
}

/** First guess before metadata: a video container may still carry audio only (decided by videoWidth later). */
export function guessKind(file: { name: string; type: string }): 'video' | 'audio' {
  const m = mimeOf(file);
  return m.startsWith('video/') ? 'video' : 'audio';
}

/** Readable message for a media element error or a refused file. */
export function describeMediaError(code: number | null | undefined, file: { name: string; type: string }): string {
  const ext = extOf(file.name).toUpperCase() || '이';
  switch (code) {
    case 1:
      return '재생을 중단했습니다. 다시 시도해 주세요.';
    case 2:
      return '파일을 읽는 중 오류가 났습니다. 파일이 손상되지 않았는지 확인해 주세요.';
    case 3:
      return `${ext} 파일의 코덱을 이 브라우저가 해독하지 못했습니다. 다른 브라우저(Chrome·Edge·Safari)로 열거나 MP4(H.264/AAC) 또는 MP3로 변환해 주세요.`;
    case 4:
      return `이 브라우저는 ${ext} 형식(${mimeOf(file) || '알 수 없는 형식'})을 재생할 수 없습니다. ${ext === 'MOV' ? 'MOV는 Safari에서만 재생되는 코덱일 수 있습니다. ' : ''}${ext === 'OGG' || ext === 'OGA' ? 'iPhone·Safari는 OGG를 재생하지 못하는 경우가 많습니다. ' : ''}MP4(H.264/AAC) 또는 MP3로 변환하면 대부분의 브라우저에서 재생됩니다.`;
    default:
      return '이 파일을 재생할 수 없습니다.';
  }
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** Same file on another device? size + duration + hash of the first and last 64 KB. */
export async function fileFingerprint(file: Blob & { size: number }): Promise<string> {
  const part = 64 * 1024;
  const head = await file.slice(0, part).arrayBuffer();
  const tail = await file.slice(Math.max(0, file.size - part)).arrayBuffer();
  const buf = new Uint8Array(head.byteLength + tail.byteLength);
  buf.set(new Uint8Array(head), 0);
  buf.set(new Uint8Array(tail), head.byteLength);
  let hex: string;
  try {
    const d = await crypto.subtle.digest('SHA-256', buf);
    hex = [...new Uint8Array(d)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
  } catch {
    // no SubtleCrypto (insecure context): FNV-1a
    let h = 0x811c9dc5;
    for (const x of buf) h = Math.imul(h ^ x, 0x01000193) >>> 0;
    hex = h.toString(16);
  }
  return `${file.size}:${hex}`;
}

/** Does this browser keep the pitch when slowing down? (preservesPitch, with old prefixes) */
export function pitchSupport(el: HTMLMediaElement | null): 'standard' | 'prefixed' | 'none' {
  if (!el) return 'none';
  if ('preservesPitch' in el) return 'standard';
  if ('webkitPreservesPitch' in el || 'mozPreservesPitch' in el) return 'prefixed';
  return 'none';
}

export function setPreservesPitch(el: HTMLMediaElement, on = true): void {
  const anyEl = el as HTMLMediaElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
  if ('preservesPitch' in el) el.preservesPitch = on;
  if ('webkitPreservesPitch' in anyEl) anyEl.webkitPreservesPitch = on;
  if ('mozPreservesPitch' in anyEl) anyEl.mozPreservesPitch = on;
}
