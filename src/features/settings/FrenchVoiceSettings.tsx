import { useCallback, useEffect, useState } from 'react';
import { frenchVoiceStatus, loadVoices, playFrench, type FrenchAccent, type FrenchVoiceStatus } from '@/lib/speech';
import { loadListenPrefs } from '@/features/practice/listenPrefs';

function roleplayAccent(): FrenchAccent {
  try {
    const a = (JSON.parse(localStorage.getItem('roleplay:tts-prefs') ?? '{}') as { accent?: string }).accent;
    return a === 'fr-FR' ? 'fr-FR' : 'fr-CA';
  } catch {
    return 'fr-CA';
  }
}

const SAMPLE = "Bonjour! Je m'appelle Camille, et j'habite à Montréal depuis deux ans.";

/**
 * 설정 → 프랑스어 발음: which synthetic voice the app reads French with on
 * THIS device (name + language code), a check that a French voice is
 * installed, and what Forvo (human recordings) vs TTS (synthetic) are.
 */
export function FrenchVoiceSettings() {
  const supported = typeof window !== 'undefined' && !!window.speechSynthesis;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[] | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const contexts: { label: string; accent: FrenchAccent }[] = [
    { label: '단어·문장 탭 듣기, 역할극', accent: roleplayAccent() },
    { label: 'Écoute et prononciation', accent: loadListenPrefs().accent },
  ];

  const check = useCallback(async () => {
    if (!supported) return;
    setVoices(await loadVoices(2000));
    setCheckedAt(new Date());
  }, [supported]);

  useEffect(() => {
    void check();
  }, [check]);

  return (
    <section data-testid="voice-settings" className="flex flex-col gap-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
      <h2 className="font-semibold">프랑스어 발음</h2>

      {!supported ? (
        <p className="text-sm text-red-600">이 브라우저는 음성 합성(TTS)을 지원하지 않습니다. Forvo 원어민 발음만 사용할 수 있어요.</p>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {contexts.map((c) => (
              <VoiceRow key={c.label} label={c.label} accent={c.accent} status={voices ? frenchVoiceStatus(voices, c.accent) : null} />
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void check()} className="rounded-full border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">
              🔎 프랑스어 음성 설치 확인
            </button>
            <button
              type="button"
              disabled={!voices || frenchVoiceStatus(voices, contexts[0].accent).state === 'none'}
              onClick={() => playFrench(SAMPLE, { accent: contexts[0].accent, rate: 0.9, repeat: 1 })}
              className="rounded-full border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-slate-700"
            >
              ▶ 합성 음성 테스트
            </button>
          </div>
          {voices && <InstallReport status={frenchVoiceStatus(voices, 'fr-CA')} checkedAt={checkedAt} />}
        </>
      )}

      <div className="grid gap-2 text-xs sm:grid-cols-2">
        <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          <p className="font-semibold">🔊 Forvo 원어민 발음 = 실제 사람의 녹음</p>
          <p className="mt-1">원어민이 직접 녹음한 단어 발음입니다. 새 탭에서 Forvo 사이트가 열리고, 등록된 단어·표현만 들을 수 있어요. 발음 확인은 이쪽이 기준입니다.</p>
        </div>
        <div className="rounded-xl bg-slate-100 p-3 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
          <p className="font-semibold">▶ 듣기 = 기기의 합성 음성(TTS)</p>
          <p className="mt-1">이 기기에 설치된 음성 엔진이 글자를 읽는 소리입니다. 문장 전체·속도·반복이 자유롭지만, 억양·연음이 원어민과 다를 수 있고 발음 정확성은 보장되지 않아요. 프랑스어 음성이 없으면 영어 음성으로 읽지 않고 재생하지 않습니다.</p>
        </div>
      </div>
    </section>
  );
}

function VoiceRow({ label, accent, status }: { label: string; accent: FrenchAccent; status: FrenchVoiceStatus | null }) {
  return (
    <li data-testid="voice-row" className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-900">
      <p className="text-xs text-slate-500">
        {label} · 선택한 억양 <span className="font-mono">{accent}</span>
      </p>
      {!status ? (
        <p className="text-slate-400">확인 중...</p>
      ) : status.voice ? (
        <p>
          <span className="font-medium">{status.voice.name}</span> <span className="font-mono text-xs text-slate-500">({status.voice.lang})</span>
          {status.state === 'other_accent' && <span className="ml-1 text-xs text-amber-600">{accent} 음성이 없어 다른 프랑스어 음성 사용</span>}
        </p>
      ) : status.state === 'unknown' ? (
        <p className="text-amber-600">브라우저가 음성 목록을 알려주지 않습니다 (lang={accent}로 요청 — 실제 음성은 기기가 결정).</p>
      ) : (
        <p className="text-red-600">프랑스어 음성 없음 — 재생하지 않습니다.</p>
      )}
    </li>
  );
}

function InstallReport({ status, checkedAt }: { status: FrenchVoiceStatus; checkedAt: Date | null }) {
  return (
    <div data-testid="voice-install-report" className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">
      <p>
        프랑스어 음성 {status.frenchVoices.length}개 · fr-CA {status.hasCA ? '✅ 있음' : '❌ 없음'} · fr-FR {status.hasFR ? '✅ 있음' : '❌ 없음'}
        {checkedAt && <span className="text-slate-400"> · {checkedAt.toLocaleTimeString()} 확인</span>}
      </p>
      {status.frenchVoices.length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-slate-500">
          {status.frenchVoices.map((v) => (
            <li key={`${v.name}-${v.lang}`}>
              {v.name} <span className="font-mono">({v.lang})</span>
              {!v.local && ' · 온라인 음성'}
            </li>
          ))}
        </ul>
      )}
      {(!status.hasCA || !status.hasFR) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-blue-600">프랑스어 음성 설치 방법</summary>
          <ul className="mt-1 list-disc pl-4 text-slate-500">
            <li>Android: 설정 → 텍스트 음성 변환 → Google 음성 인식 및 합성 → 음성 데이터 설치 → 프랑스어(캐나다/프랑스)</li>
            <li>iPhone·iPad: 설정 → 손쉬운 사용 → 콘텐츠 말하기 → 음성 → 프랑스어</li>
            <li>Windows: 설정 → 시간 및 언어 → 음성 → 음성 추가 → 프랑스어(캐나다/프랑스), 설치 후 브라우저 재시작</li>
            <li>Mac: 시스템 설정 → 손쉬운 사용 → 콘텐츠 말하기 → 시스템 음성 → 음성 관리</li>
          </ul>
        </details>
      )}
    </div>
  );
}
