/**
 * Chrome/Android MediaRecorder writes webm files without a duration header,
 * so <audio> reports duration = Infinity (shown as 0:00) until the whole
 * file has been scanned. We measure the recording length ourselves while
 * recording and use it whenever the media element can't tell.
 */
export function effectiveDurationSec(mediaDuration: number | null | undefined, knownMs: number | null | undefined): number | null {
  if (typeof mediaDuration === 'number' && Number.isFinite(mediaDuration) && mediaDuration > 0) return mediaDuration;
  if (typeof knownMs === 'number' && knownMs > 0) return knownMs / 1000;
  return null;
}

export function formatClock(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '-:--';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
