// Turns what the learner gives us (SRT, VTT, a pasted script with or without
// timestamps, French + Korean lines) into cues. A cue's times come ONLY from
// the text itself (subtitle times, "02:02 ~ 02:29", "[00:12]"): when the text
// has none, start/end stay null. Nothing is ever estimated from text length.

export interface Cue {
  start: number | null;
  end: number | null;
  fr: string;
  ko: string | null;
}

export type ScriptFormat = 'srt' | 'vtt' | 'timestamped' | 'bilingual' | 'plain';

export interface ParsedScript {
  format: ScriptFormat;
  cues: Cue[];
  warnings: string[];
}

const HANGUL = /[가-힣ㄱ-ㆎ]/;
export const hasHangul = (s: string) => HANGUL.test(s);

/** "1:02:03,500" | "02:03.5" | "2:03" | "00:00:01,000" -> seconds; null if not a time. */
export function parseClock(raw: string): number | null {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?\s*$/.exec(raw);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const s = Number(m[3]);
  if (s >= 60 || (m[1] && min >= 60)) return null;
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) / 1000 : 0;
  return h * 3600 + min * 60 + s + frac;
}

/** 0:00:12.3 style label (tenths) for display. */
export function formatTime(sec: number | null | undefined, opts: { tenths?: boolean } = {}): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--:--';
  const t = Math.max(0, sec);
  const tenths = opts.tenths ?? true;
  const whole = tenths ? Math.floor(t * 10) / 10 : Math.floor(t);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

const stripTags = (s: string) =>
  s
    .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, '') // VTT karaoke timestamps
    .replace(/<\/?[a-zA-Z][^>]*>/g, '') // <i>, <c.x>, <v Name>
    .replace(/\{\\[^}]*\}/g, '') // SSA override tags sometimes left in SRT
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

const clean = (s: string) => stripTags(s).replace(/\s+/g, ' ').trim();

/** Split the text lines of one cue into French and Korean. */
function splitLangs(lines: string[]): { fr: string; ko: string | null } {
  const fr: string[] = [];
  const ko: string[] = [];
  for (const raw of lines) {
    const line = clean(raw);
    if (!line) continue;
    const label = /^(FR|KO|KR|프|한)\s*[:：]\s*(.*)$/i.exec(line);
    if (label) {
      const tag = label[1].toUpperCase();
      (tag === 'FR' || tag === '프' ? fr : ko).push(label[2]);
    } else (hasHangul(line) ? ko : fr).push(line);
  }
  return { fr: fr.join(' ').trim(), ko: ko.length ? ko.join(' ').trim() : null };
}

const ARROW = /^\s*(\S+)\s*-->\s*(\S+)/;

function parseSubtitleBlocks(text: string, format: 'srt' | 'vtt'): ParsedScript {
  const warnings: string[] = [];
  const cues: Cue[] = [];
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    if (format === 'vtt' && /^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0].trim())) continue;
    const ti = lines.findIndex((l) => ARROW.test(l));
    if (ti < 0) {
      if (format === 'srt' && lines.some((l) => !/^\d+$/.test(l.trim()))) warnings.push(`시간이 없는 블록을 건너뛰었습니다: "${lines.join(' ').slice(0, 40)}"`);
      continue;
    }
    const m = ARROW.exec(lines[ti])!;
    const start = parseClock(m[1]);
    const end = parseClock(m[2]);
    if (start === null || end === null || end <= start) {
      warnings.push(`시간 형식을 읽을 수 없습니다: "${lines[ti].trim()}"`);
      continue;
    }
    const { fr, ko } = splitLangs(lines.slice(ti + 1));
    if (!fr && !ko) continue;
    cues.push({ start, end, fr, ko });
  }
  return { format, cues: mergeSameTimes(cues), warnings };
}

/** Bilingual subtitle files often repeat the same time range for the FR and the KO line. */
function mergeSameTimes(cues: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const prev = out[out.length - 1];
    if (prev && prev.start === c.start && prev.end === c.end) {
      if (!prev.fr && c.fr) prev.fr = c.fr;
      else if (c.fr && !c.ko) prev.fr = `${prev.fr} ${c.fr}`.trim();
      if (c.ko) prev.ko = prev.ko ? `${prev.ko} ${c.ko}` : c.ko;
      continue;
    }
    out.push({ ...c });
  }
  return out;
}

const RANGE = /^\s*\[?\s*(\d{1,2}(?::\d{2}){1,2}(?:[.,]\d{1,3})?)\s*\]?\s*(?:~|–|—|-|à|to|-->)\s*\[?\s*(\d{1,2}(?::\d{2}){1,2}(?:[.,]\d{1,3})?)\s*\]?\s*(.*)$/;
const SINGLE = /^\s*[[(]?\s*(\d{1,2}(?::\d{2}){1,2}(?:[.,]\d{1,3})?)\s*[\])]?\s*(?:[-–—:]\s*)?(.*)$/;

/** "02:02 ~ 02:29" / "[00:12]" lines followed by FR / KO lines. */
function parseTimestamped(text: string): ParsedScript {
  const warnings: string[] = [];
  const groups: { start: number; end: number | null; lines: string[] }[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const r = RANGE.exec(line);
    if (r) {
      const start = parseClock(r[1]);
      const end = parseClock(r[2]);
      if (start !== null && end !== null && end > start) {
        groups.push({ start, end, lines: r[3] ? [r[3]] : [] });
        continue;
      }
    }
    const s = SINGLE.exec(line);
    if (s && parseClock(s[1]) !== null && (s[2] === '' || /\D/.test(s[2]))) {
      groups.push({ start: parseClock(s[1])!, end: null, lines: s[2] ? [s[2]] : [] });
      continue;
    }
    if (!groups.length) {
      warnings.push(`첫 타임스탬프 앞의 줄을 건너뛰었습니다: "${line.slice(0, 40)}"`);
      continue;
    }
    groups[groups.length - 1].lines.push(line);
  }
  const cues: Cue[] = [];
  groups.forEach((g, i) => {
    const { fr, ko } = splitLangs(g.lines);
    if (!fr && !ko) return;
    // a start-only line ends where the next timestamp starts (a time written in the script, not a guess)
    const nextStart = groups[i + 1]?.start ?? null;
    const end = g.end ?? (nextStart !== null && nextStart > g.start ? nextStart : null);
    cues.push({ start: g.start, end, fr, ko });
  });
  if (cues.some((c) => c.end === null)) warnings.push('마지막 구간처럼 끝 시간이 없는 문장은 끝 위치를 직접 지정해 주세요.');
  return { format: 'timestamped', cues, warnings };
}

const ABBREV = /\b(?:M|Mme|Mlle|Dr|St|Ste|etc|p\.ex|cf|vol|no|art|av|bd|ch|env|max|min|tél|c\.-à-d)\.$/i;

/** French sentence split on . ! ? … (keeps the punctuation; respects common abbreviations). */
export function splitSentencesFr(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const out: string[] = [];
  let buf = '';
  const parts = t.split(/(?<=[.!?…](?:\s?[»"”)])?)\s+(?=[«"“(A-ZÀ-ÖØ-Þ0-9¿¡-])/u);
  for (const p of parts) {
    buf = buf ? `${buf} ${p}` : p;
    if (ABBREV.test(buf)) continue;
    out.push(buf);
    buf = '';
  }
  if (buf) out.push(buf);
  return out;
}

/** Lines with FR / KO (labelled or detected by Hangul), no timestamps. */
function parseUntimed(text: string): ParsedScript {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => clean(l)).filter(Boolean);
  const anyKo = lines.some((l) => hasHangul(l) || /^(KO|KR|한)\s*[:：]/i.test(l));
  if (!anyKo) {
    return { format: 'plain', cues: splitSentencesFr(lines.join(' ')).map((fr) => ({ start: null, end: null, fr, ko: null })), warnings: [] };
  }
  // pair each French line with the Korean line(s) that follow it
  const cues: Cue[] = [];
  for (const line of lines) {
    const { fr, ko } = splitLangs([line]);
    if (fr) cues.push({ start: null, end: null, fr, ko: null });
    else if (ko && cues.length) {
      const last = cues[cues.length - 1];
      last.ko = last.ko ? `${last.ko} ${ko}` : ko;
    }
  }
  const warnings = cues.some((c) => !c.ko) ? ['한국어 번역이 없는 문장이 있습니다.'] : [];
  return { format: 'bilingual', cues, warnings };
}

export function detectFormat(text: string, fileName?: string): ScriptFormat {
  const ext = (fileName ?? '').toLowerCase().split('.').pop();
  const t = text.trimStart();
  if (ext === 'vtt' || /^WEBVTT/.test(t)) return 'vtt';
  if (ext === 'srt' || /^\d+\s*\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/m.test(t)) return 'srt';
  if (/-->/.test(t) && /\d{1,2}:\d{2}[,.]\d{1,3}\s*-->/.test(t)) return 'srt';
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  const timed = lines.filter((l) => RANGE.test(l) || (SINGLE.test(l) && parseClock(SINGLE.exec(l)![1]) !== null)).length;
  if (timed > 0 && (timed >= 2 || timed / Math.max(1, lines.length) >= 0.2)) return 'timestamped';
  return lines.some((l) => hasHangul(l) || /^(FR|KO|KR)\s*[:：]/i.test(l.trim())) ? 'bilingual' : 'plain';
}

export function parseScript(text: string, fileName?: string): ParsedScript {
  const body = text.replace(/^﻿/, '');
  const format = detectFormat(body, fileName);
  if (format === 'srt' || format === 'vtt') return parseSubtitleBlocks(body, format);
  if (format === 'timestamped') return parseTimestamped(body);
  return parseUntimed(body);
}

/** Times inside the media? Cues beyond the end are reported, never silently moved. */
export function checkCueTimes(cues: Cue[], durationSec: number | null): string[] {
  const out: string[] = [];
  if (!durationSec) return out;
  cues.forEach((c, i) => {
    if (c.start !== null && c.start >= durationSec) out.push(`${i + 1}번 문장의 시작(${formatTime(c.start)})이 파일 길이(${formatTime(durationSec)})보다 뒤입니다.`);
  });
  for (let i = 1; i < cues.length; i++) {
    const a = cues[i - 1];
    const b = cues[i];
    if (a.start !== null && b.start !== null && b.start < a.start) out.push(`${i + 1}번 문장의 시작 시간이 앞 문장보다 빠릅니다.`);
  }
  return out;
}
