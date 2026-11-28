import type { AnalyzedSentence } from '../../../../supabase/functions/_shared/reviewFollowup';
import { alignSegments, ROLE_STYLES } from './segments';

function speak(text: string) {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  const voices = window.speechSynthesis.getVoices();
  const v = voices.find((x) => x.lang === 'fr-CA') ?? voices.find((x) => x.lang.startsWith('fr'));
  u.voice = v ?? null;
  u.lang = v?.lang ?? 'fr-FR';
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}

/** A French sentence with each component colored by role and its French grammar tag right under it. */
export function SegmentedSentence({ sentence }: { sentence: AnalyzedSentence }) {
  const pieces = alignSegments(sentence.sentence_fr, sentence.segments);
  const notes = sentence.segments.filter((s) => s.role !== 'autre' && (s.label_fr || s.note_ko));

  return (
    <div className="flex flex-col gap-1">
      {pieces ? (
        <p className="flex flex-wrap items-start gap-y-1 text-base">
          {pieces.map((p, i) =>
            p.segment && p.segment.role !== 'autre' ? (
              <span key={i} className="inline-flex flex-col items-center">
                <span className={`border-b-2 font-medium ${ROLE_STYLES[p.segment.role].text}`}>{p.text}</span>
                <span className={`text-[10px] leading-tight ${ROLE_STYLES[p.segment.role].tag}`}>{ROLE_STYLES[p.segment.role].short}</span>
              </span>
            ) : (
              <span key={i} className="whitespace-pre">
                {p.text}
              </span>
            )
          )}
        </p>
      ) : (
        <p className="text-base font-medium">{sentence.sentence_fr}</p>
      )}
      <div className="flex items-center gap-2">
        <button onClick={() => speak(sentence.sentence_fr)} className="text-xs text-slate-400" aria-label="발음 듣기">
          🔊
        </button>
        {sentence.translation_ko && <p className="text-sm text-slate-500">{sentence.translation_ko}</p>}
      </div>
      {notes.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs">
          {notes.map((s, i) => (
            <li key={i}>
              <span className={`font-medium ${ROLE_STYLES[s.role].tag}`}>{s.text.trim()}</span>
              <span className="text-slate-500"> : {s.label_fr || ROLE_STYLES[s.role].short}</span>
              {s.note_ko && <span className="text-slate-400"> — {s.note_ko}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
