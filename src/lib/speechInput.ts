// Web Speech API wiring for the speaking-practice card. Every consumer
// must render a working text-input fallback unconditionally and only
// ADD the mic button when isSpeechInputSupported() -- so an unsupported
// browser still gets a fully functional text-only experience, never a
// broken or missing input. No pronunciation score is ever produced here
// (or anywhere in this app) -- recognized text is just text, like typing.

// Reads off globalThis (not `window` directly) -- in a real browser
// globalThis IS window, so production behavior is identical, but this
// makes the feature-detection branch testable in plain Node/Vitest
// without needing a jsdom dependency just for this one check.
function getSpeechRecognitionCtor(): any {
  return (globalThis as any).SpeechRecognition || (globalThis as any).webkitSpeechRecognition;
}

export function isSpeechInputSupported(): boolean {
  return Boolean(getSpeechRecognitionCtor());
}

export interface SpeechInputHandle {
  stop: () => void;
}

/**
 * Starts browser speech recognition (fr-FR). onResult fires with the
 * final transcript text once recognition ends; onError fires on any
 * failure (including "not supported", so callers don't need to call
 * isSpeechInputSupported() themselves before calling this -- though the
 * UI should still hide the mic button when unsupported, per the module
 * doc comment above). Returns a handle to stop early, or null if speech
 * recognition could not be started at all.
 */
export function startSpeechInput(onResult: (text: string) => void, onError: (message: string) => void): SpeechInputHandle | null {
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  if (!SpeechRecognitionCtor) {
    onError('speech_recognition_not_supported');
    return null;
  }

  const recognition = new SpeechRecognitionCtor();
  recognition.lang = frenchRecognitionLang();
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: any) => {
    const transcript = event.results?.[0]?.[0]?.transcript ?? '';
    onResult(transcript);
  };
  recognition.onerror = (event: any) => {
    onError(event?.error ?? 'speech_recognition_error');
  };

  try {
    recognition.start();
  } catch (err) {
    onError(err instanceof Error ? err.message : 'speech_recognition_start_failed');
    return null;
  }

  return { stop: () => recognition.stop() };
}

/** Korean message for a SpeechRecognition / getUserMedia error code. */
export function describeSpeechError(code: string): string {
  if (/not-allowed|NotAllowed|permission|service-not-allowed/i.test(code)) return '마이크 권한이 거부됐어요. 브라우저 설정에서 마이크를 허용하거나, 아래에 직접 입력해 주세요.';
  if (/no-speech/i.test(code)) return '말소리가 들리지 않았어요. 다시 녹음해 보세요.';
  if (/network/i.test(code)) return '음성 인식 서버에 연결하지 못했어요(네트워크). 녹음은 들어볼 수 있고, 문장은 직접 입력해 주세요.';
  if (/audio-capture|NotFound/i.test(code)) return '마이크를 찾지 못했어요.';
  if (/not_supported/i.test(code)) return '이 브라우저는 음성 인식을 지원하지 않아요. 직접 입력해 주세요.';
  return `음성 인식 오류(${code}). 다시 녹음하거나 직접 입력해 주세요.`;
}

export interface ContinuousSpeechHandle {
  stop: () => void;
}

/**
 * Continuous fr-FR recognition for the practice speaking mode: keeps
 * listening until stop() (so a learner can pause mid-sentence), reports
 * interim text live and the final full transcript on end.
 */
export function startContinuousSpeech(handlers: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (code: string) => void;
}): ContinuousSpeechHandle | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    handlers.onError('speech_recognition_not_supported');
    return null;
  }
  const rec = new Ctor();
  rec.lang = frenchRecognitionLang();
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  let finalText = '';
  let stoppedByUser = false;
  rec.onresult = (event: any) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const r = event.results[i];
      if (r.isFinal) finalText += (finalText ? ' ' : '') + r[0].transcript.trim();
      else interim += r[0].transcript;
    }
    handlers.onInterim((finalText + ' ' + interim).trim());
  };
  rec.onerror = (event: any) => {
    if (event?.error === 'aborted' && stoppedByUser) return;
    handlers.onError(event?.error ?? 'speech_recognition_error');
  };
  rec.onend = () => handlers.onFinal(finalText.trim());
  try {
    rec.start();
  } catch (err) {
    handlers.onError(err instanceof Error ? err.message : 'speech_recognition_start_failed');
    return null;
  }
  return {
    stop: () => {
      stoppedByUser = true;
      rec.stop();
    },
  };
}

/**
 * fr-CA when the device lists Canadian French among its languages, else
 * fr-FR (both understand the other's speech fine; this only nudges spelling
 * of regional words).
 */
export function frenchRecognitionLang(languages: readonly string[] | undefined = (globalThis as any).navigator?.languages): 'fr-CA' | 'fr-FR' {
  return (languages ?? []).some((l) => /^fr[-_]CA$/i.test(l)) ? 'fr-CA' : 'fr-FR';
}

/**
 * Best MediaRecorder mime type the server transcriber accepts: opus/webm
 * (Android Chrome, desktop Chrome/Firefox), else mp4/aac (iOS Safari).
 * Returns undefined to let the browser choose.
 */
export function pickRecorderMimeType(isSupported: (t: string) => boolean): string | undefined {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    try {
      if (isSupported(t)) return t;
    } catch {
      /* some browsers throw instead of returning false */
    }
  }
  return undefined;
}

/** Recordings shorter than this are treated as accidental taps. */
export const MIN_RECORDING_MS = 600;
/** Auto-stop so a forgotten recording can't run on (one spoken sentence is the goal). */
export const MAX_RECORDING_MS = 120_000;

/** Korean message for a server transcription failure code. */
export function describeTranscribeError(code: string): string {
  if (/no_speech/.test(code)) return '녹음에서 말소리를 찾지 못했어요. 조금 더 크게, 마이크 가까이에서 다시 녹음해 보세요.';
  if (/too_short/.test(code)) return '녹음이 너무 짧아요. 버튼을 누른 뒤 말하고, 다 말한 다음 종료를 눌러 주세요.';
  if (/daily_limit|budget/.test(code)) return '오늘 음성 인식 사용량을 다 썼어요. 문장을 직접 입력해서 제출해 주세요.';
  if (/audio_too_large/.test(code)) return '녹음이 너무 길어요. 한 문장만 짧게 다시 녹음해 주세요.';
  if (/concurrent/.test(code)) return '이전 요청을 처리 중이에요. 잠시 후 다시 음성 인식을 눌러 주세요.';
  if (/Failed to fetch|NetworkError|network|load failed/i.test(code)) return '인터넷 연결이 불안정해서 음성 인식에 실패했어요. 다시 음성 인식을 눌러 주세요.';
  return `음성 인식에 실패했어요 (${code}). 다시 음성 인식을 누르거나 직접 입력해 주세요.`;
}
