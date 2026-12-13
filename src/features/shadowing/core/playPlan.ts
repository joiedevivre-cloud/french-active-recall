// What the player does, step by step, for each study mode. A plan is a lazy
// generator so "무한 반복" is just a plan that never ends; the player stops it.
// Pure: no media element, no timers.

export type StudyMode = 'listen' | 'repeat' | 'shadow' | 'dictation' | 'expand';

export const STUDY_MODES: { value: StudyMode; label: string; hint: string }[] = [
  { value: 'listen', label: '반복 듣기', hint: '원본만 정한 횟수만큼 반복합니다.' },
  { value: 'repeat', label: 'Listen & Repeat', hint: '원본을 들은 뒤 멈춘 시간 동안 따라 말합니다.' },
  { value: 'shadow', label: 'Shadowing', hint: '원본을 들으면서 동시에 또는 조금 늦게 따라 말합니다.' },
  { value: 'dictation', label: 'Dictée', hint: '프랑스어 자막을 숨기고 들은 문장을 입력해 원문과 비교합니다.' },
  { value: 'expand', label: '문장 확장 듣기', hint: '짧은 구간부터 점점 문장 전체로 늘려 듣습니다. 실제 음성 구간 정보가 있을 때만 쓸 수 있습니다.' },
];

export const SPEEDS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5] as const;
export const REPEAT_CHOICES = [1, 2, 3, 5, 10, 20, Infinity] as const;
export const GAP_CHOICES = [0, 0.5, 1, 2, 3, 5] as const;

/** Pause between repeats: fixed seconds, or proportional to the clip length (e.g. 1.0 = as long as the clip). */
export type Gap = { kind: 'fixed'; sec: number } | { kind: 'ratio'; ratio: number };

export interface Clip {
  /** segment id (sentence / chunk) or a pseudo id ('ab', 'expand:3') */
  id: string;
  start: number;
  end: number;
  label?: string;
}

export type Step =
  | { kind: 'play'; clip: Clip; round: number; of: number }
  /** reason 'gap' = pause between repeats, 'speak' = time to repeat aloud (Listen & Repeat) */
  | { kind: 'wait'; ms: number; reason: 'gap' | 'speak'; clip: Clip };

export interface PlanOptions {
  mode: StudyMode;
  repeat: number; // Infinity = endless
  gap: Gap;
  /** Listen & Repeat: speaking time (default: as long as the clip, at the current speed) */
  speak?: Gap;
  /** playback rate: a clip of 4 s at 0.5x lasts 8 s, and so does its proportional pause */
  rate: number;
  /** go back to the first clip after the last one ("선택 문장 무한 반복") */
  loopList?: boolean;
}

export const gapMs = (g: Gap, clip: Clip, rate: number) => Math.round(1000 * (g.kind === 'fixed' ? g.sec : ((clip.end - clip.start) / Math.max(0.1, rate)) * g.ratio));

/** Endless plans must still yield something real: a list with no playable clip gives nothing. */
export function* planSteps(clips: Clip[], o: PlanOptions): Generator<Step, void, undefined> {
  const playable = clips.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start);
  if (!playable.length) return;
  const rounds = o.repeat >= 1 ? o.repeat : 1;
  do {
    for (let ci = 0; ci < playable.length; ci++) {
      const clip = playable[ci];
      for (let r = 1; r <= rounds; r++) {
        yield { kind: 'play', clip, round: r, of: rounds };
        if (o.mode === 'repeat') {
          const ms = gapMs(o.speak ?? { kind: 'ratio', ratio: 1 }, clip, o.rate);
          if (ms > 0) yield { kind: 'wait', ms, reason: 'speak', clip };
        }
        const lastOfAll = r === rounds && ci === playable.length - 1 && !o.loopList;
        if (!lastOfAll) {
          const ms = gapMs(o.gap, clip, o.rate);
          if (ms > 0) yield { kind: 'wait', ms, reason: 'gap', clip };
        }
      }
    }
  } while (o.loopList);
}

/** Label of a repeat count. */
export const repeatLabel = (n: number) => (Number.isFinite(n) ? `${n}회` : '무한 반복');
export const gapLabel = (g: Gap) => (g.kind === 'fixed' ? `${g.sec}초` : g.ratio === 1 ? '문장 길이만큼' : `문장 길이 × ${g.ratio}`);
