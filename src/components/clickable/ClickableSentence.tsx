import { useEffect, useId, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useQueryClient } from '@tanstack/react-query';
import { groupSelection, searchTextFr, stripElision, tokenizeFr, type SelectionGroup } from '@/lib/frTokens';
import { forvoUrl } from '@/lib/forvo';
import { speakFrench } from '@/lib/speech';
import { PLAY_RATES } from '@/features/roleplay/core/ttsPlaylist';
import type { Tts } from '@/features/roleplay/components/useTts';
import { useSharedTts } from './SharedTts';
import { useWordSelection, wordSelection } from './selectionStore';
import { addWordToVocabulary, cachedWordInfo, lookupWord, type WordInfo } from './wordClient';

interface ClickableSentenceProps {
  /** The French sentence, shown exactly as given (spacing, line breaks, punctuation). */
  text: string;
  /** The page's player (role-play screens: speaker voices, speed...). Defaults to the app-wide one. */
  tts?: Tts | null;
  /** Speaker key, so a word is said in that speaker's voice. */
  role?: string;
  /** Stable id for this sentence instance when the same sentence can appear twice on a page. */
  selKey?: string;
  className?: string;
  /** false = no AI meaning button (e.g. the front of a flashcard, where it would give the answer away). */
  allowLookup?: boolean;
  /** [start, end) character range to emphasize (the key expression inside an example). */
  highlight?: [number, number] | null;
}

/**
 * Every word of a French sentence is tappable: one tap plays that word (TTS)
 * and opens a small panel under the sentence -- repeat / pause / stop /
 * speed, Forvo (form as written first, base form as fallback), meaning and
 * grammar on request (one AI call, cached), "단어장에 추가". In multi mode
 * several words are selected; neighbouring words play as one phrase.
 * Selecting never saves anything.
 */
export function ClickableSentence({ text, tts: pageTts, role, selKey, className = '', allowLookup = true, highlight = null }: ClickableSentenceProps) {
  const autoKey = useId();
  const key = selKey ?? autoKey;
  const shared = useSharedTts();
  const tts = pageTts ?? shared;
  const tokens = useMemo(() => tokenizeFr(text), [text]);
  const { sel, multi } = useWordSelection(key, text);
  const selected = useMemo(() => new Set(sel?.indexes ?? []), [sel]);
  const groups = useMemo(() => (sel ? groupSelection(text, tokens, sel.indexes) : []), [sel, text, tokens]);
  const [rate, setRate] = useState<number>(() => tts?.prefs.rate ?? 0.9);

  const say = (t: string, rounds = 1) => {
    if (!t) return;
    if (tts) void tts.play([{ key: `word:${t}`, text: t, role }], { rounds, rate });
    else speakFrench(t);
  };

  const tap = (wordIndex: number, wordText: string) => {
    const on = wordSelection.tap(key, text, wordIndex);
    if (on) say(searchTextFr(wordText));
    else tts?.stop();
  };

  const onWord = (wordIndex: number, wordText: string) => (e: MouseEvent | KeyboardEvent) => {
    if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    tap(wordIndex, wordText);
  };

  return (
    <>
      <span className={className} data-testid="clickable-sentence">
        {tokens.map((t) =>
          t.wordIndex === undefined ? (
            t.text
          ) : (
            <span
              key={t.start}
              role="button"
              tabIndex={0}
              aria-pressed={selected.has(t.wordIndex)}
              onClick={onWord(t.wordIndex, t.text)}
              onKeyDown={onWord(t.wordIndex, t.text)}
              className={`cursor-pointer touch-manipulation rounded-sm [box-decoration-break:clone] [-webkit-box-decoration-break:clone] ${
                selected.has(t.wordIndex) ? 'bg-amber-200 text-slate-900 dark:bg-amber-600 dark:text-white' : 'hover:bg-indigo-100 dark:hover:bg-indigo-900/50'
              }${highlight && t.start < highlight[1] && t.end > highlight[0] ? ' font-semibold text-indigo-700 underline decoration-indigo-300 decoration-2 underline-offset-2 dark:text-indigo-300' : ''}`}
              data-key-expression={highlight && t.start < highlight[1] && t.end > highlight[0] ? '' : undefined}
            >
              {t.text}
            </span>
          )
        )}
      </span>
      {sel && groups.length > 0 && (
        <WordPanel
          sentence={text}
          groups={groups}
          multi={multi}
          tts={tts}
          role={role}
          rate={rate}
          setRate={setRate}
          allowLookup={allowLookup}
          onSay={say}
        />
      )}
    </>
  );
}

const REPEATS = [3, 5, 10, 0] as const;

function WordPanel({
  sentence,
  groups,
  multi,
  tts,
  role,
  rate,
  setRate,
  allowLookup,
  onSay,
}: {
  sentence: string;
  groups: SelectionGroup[];
  multi: boolean;
  tts: Tts | null;
  role?: string;
  rate: number;
  setRate: (r: number) => void;
  allowLookup: boolean;
  onSay: (t: string, rounds?: number) => void;
}) {
  const [repeat, setRepeat] = useState<number>(3);
  const single = groups.length === 1 ? groups[0] : null;
  const playAll = (rounds: number) => {
    if (!tts) return onSay(groups.map((g) => g.speak).join(', '));
    // a phrase = ONE utterance (natural liaison / intonation); separate words one after another
    void tts.play(
      groups.map((g, i) => ({ key: `word:${i}:${g.speak}`, text: g.speak, role })),
      { rounds, rate }
    );
  };
  const stop = (e: MouseEvent) => (e.stopPropagation(), tts?.stop());

  return (
    <span
      className="my-1 block rounded-xl border border-amber-300 bg-amber-50 p-2 text-left text-sm font-normal not-italic text-slate-800 dark:border-amber-700 dark:bg-slate-900 dark:text-slate-100"
      data-testid="word-panel"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold" data-testid="word-panel-selection">
          {groups.map((g) => g.display).join(' · ')}
        </span>
        {groups.length > 1 && <span className="text-[11px] text-slate-500">({groups.length}개 · 순서대로 재생)</span>}
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => wordSelection.setMulti(!multi)}
            aria-pressed={multi}
            className={`rounded-full border px-2 py-0.5 text-[11px] ${multi ? 'border-indigo-500 bg-indigo-600 text-white' : 'border-slate-300 dark:border-slate-600'}`}
            title="여러 단어를 눌러 선택/해제 — 붙어 있는 단어는 하나의 구문으로 재생"
          >
            {multi ? '복수 선택 켜짐' : '복수 선택'}
          </button>
          <button type="button" onClick={() => (tts?.stop(), wordSelection.clear())} className="rounded-full border border-slate-300 px-2 py-0.5 text-[11px] dark:border-slate-600">
            선택 초기화
          </button>
        </span>
      </span>

      {/* player */}
      <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <PanelBtn onClick={() => playAll(1)}>▶ {groups.length > 1 ? '선택 순서대로 듣기' : '듣기'}</PanelBtn>
        <PanelBtn onClick={() => playAll(repeat)}>🔁 반복 듣기</PanelBtn>
        <select
          aria-label="반복 횟수"
          value={repeat}
          onChange={(e) => setRepeat(Number(e.target.value))}
          className="rounded-lg border border-slate-300 bg-white px-1 py-0.5 text-xs dark:border-slate-600 dark:bg-slate-950"
        >
          {REPEATS.map((r) => (
            <option key={r} value={r}>
              {r === 0 ? '무한 반복' : `${r}회`}
            </option>
          ))}
        </select>
        <select
          aria-label="재생 속도"
          value={rate}
          onChange={(e) => setRate(Number(e.target.value))}
          className="rounded-lg border border-slate-300 bg-white px-1 py-0.5 text-xs dark:border-slate-600 dark:bg-slate-950"
        >
          {PLAY_RATES.map((r) => (
            <option key={r} value={r}>
              {r}x
            </option>
          ))}
        </select>
        {tts?.playing && (
          <>
            {tts.paused ? <PanelBtn onClick={() => tts.resume()}>▶ 이어 듣기</PanelBtn> : <PanelBtn onClick={() => tts.pause()}>⏸ 일시정지</PanelBtn>}
            <button type="button" onClick={stop} className="rounded-full bg-red-500 px-2.5 py-0.5 text-xs font-semibold text-white">
              ⏹ 중지
            </button>
          </>
        )}
        {tts && !tts.supported && <span className="text-[11px] text-red-500">이 브라우저는 음성 합성(TTS)을 지원하지 않아요.</span>}
        {tts?.supported && tts.voices && tts.voices.length === 0 && (
          <span className="block text-[11px] text-red-600" data-testid="no-french-voice">
            이 기기에서 프랑스어 음성을 찾지 못해 재생하지 않아요 (영어 음성으로 잘못 읽히는 것을 막기 위해). 기기 설정의 텍스트 음성 변환에서 프랑스어(캐나다·프랑스) 음성을 설치하세요. Forvo 원어민 발음은 그대로 쓸 수 있어요.
          </span>
        )}
      </span>

      {single ? (
        <SingleDetails key={single.speak} group={single} sentence={sentence} allowLookup={allowLookup} />
      ) : (
        <span className="mt-1.5 flex flex-wrap gap-1.5">
          {groups.map((g) => (
            <ForvoLink key={g.display} term={g.speak} label={`Forvo: ${g.speak}`} />
          ))}
        </span>
      )}
      {multi && <span className="mt-1 block text-[11px] text-slate-500">복수 선택: 단어를 누를 때마다 선택/해제돼요. 붙어 있는 단어는 하나의 구문으로, 떨어진 단어는 하나씩 차례로 읽어요.</span>}
    </span>
  );
}

function SingleDetails({ group, sentence, allowLookup }: { group: SelectionGroup; sentence: string; allowLookup: boolean }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [info, setInfo] = useState<WordInfo | null>(() => cachedWordInfo(group.speak, sentence));
  const [busy, setBusy] = useState<'lookup' | 'add' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState<{ lemmaId: string; created: boolean } | null>(null);
  useEffect(() => setAdded(null), [group.speak]);

  const elisionBase = group.wordIndexes.length === 1 ? stripElision(group.speak) : null;
  const bases = [...new Set([info?.lemma, elisionBase].filter((b): b is string => !!b && b.toLowerCase() !== group.speak.toLowerCase()))];

  const lookup = async (): Promise<WordInfo | null> => {
    setBusy('lookup');
    setErr(null);
    const r = await lookupWord(group.speak, sentence);
    setBusy(null);
    if (!r.ok) {
      setErr(r.message);
      return null;
    }
    setInfo(r.info);
    return r.info;
  };

  const add = async () => {
    if (!user) return;
    const i = info ?? (await lookup());
    if (!i) return;
    setBusy('add');
    setErr(null);
    try {
      const out = await addWordToVocabulary(user.id, i, group.speak);
      setAdded(out);
      void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('vocabulary') });
    } catch (e) {
      setErr(`단어장 저장 실패: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <ForvoLink term={group.speak} label={`🔊 Forvo 원어민 발음: ${group.speak}`} primary />
        {bases.map((b) => (
          <ForvoLink key={b} term={b} label={`원형 “${b}”으로 Forvo 검색`} />
        ))}
      </span>
      <span data-testid="voice-kind-note" className="mt-0.5 block text-[11px] text-slate-400">Forvo = 원어민 실제 녹음 · ▶ 듣기 = 기기 합성 음성(TTS)</span>
      {bases.length === 0 && !info && allowLookup && group.wordIndexes.length === 1 && (
        <span className="mt-0.5 block text-[11px] text-slate-500">Forvo에 이 형태가 없으면 “뜻·classe·lemme 보기”로 원형(lemme)을 확인한 뒤 원형으로 검색할 수 있어요.</span>
      )}

      {allowLookup && (
        <span className="mt-1.5 block">
          {info ? (
            <span className="block rounded-lg bg-white p-1.5 text-xs dark:bg-slate-800" data-testid="word-info">
              <span className="mr-1 rounded bg-violet-100 px-1 text-[10px] text-violet-800 dark:bg-violet-950 dark:text-violet-300">AI 분석</span>
              {/* grammar terms in French only */}
              <b>lemme</b> {info.lemma} · <b>classe</b> {info.part_of_speech}
              {info.gender && ` · ${info.gender === 'm' ? 'masculin' : 'féminin'}`}
              <span className="block">
                <b>뜻</b> {info.meaning_ko}
              </span>
              <span className="block">
                <b>이 문장에서</b> {info.context_meaning_ko}
              </span>
              {info.form_note_ko && <span className="block text-slate-500">{info.form_note_ko}</span>}
            </span>
          ) : (
            <PanelBtn onClick={() => void lookup()} disabled={!!busy}>
              {busy === 'lookup' ? '분석 중…' : '🤖 뜻·classe·lemme 보기 (AI)'}
            </PanelBtn>
          )}
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {added ? (
              <span className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="word-added">
                {added.created ? '단어장에 추가했어요.' : '이미 단어장에 있는 단어예요 (이 형태를 기록했어요).'}{' '}
                <Link to={`/vocabulary/${added.lemmaId}`} className="underline">
                  단어장에서 보기
                </Link>
              </span>
            ) : (
              <PanelBtn onClick={() => void add()} disabled={!!busy || !user}>
                {busy === 'add' ? '저장 중…' : info ? `＋ 단어장에 추가 (${info.lemma})` : '＋ 단어장에 추가'}
              </PanelBtn>
            )}
          </span>
          {err && <span className="mt-1 block text-xs text-red-600">{err}</span>}
        </span>
      )}
    </>
  );
}

function ForvoLink({ term, label, primary }: { term: string; label: string; primary?: boolean }) {
  const href = forvoUrl(term);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs ${
        primary ? 'border-sky-500 bg-sky-600 text-white' : 'border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200'
      }`}
    >
      {label}
    </a>
  );
}

function PanelBtn({ onClick, children, disabled }: { onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-xs disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800"
    >
      {children}
    </button>
  );
}
