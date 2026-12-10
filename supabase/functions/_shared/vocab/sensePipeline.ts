// 단어장 v3: the deterministic part of the preview, in order:
//   verification patches -> code rules -> merge decisions -> summary.
// Pure; the Edge Function and scripts/eval-sense-analysis.ts both call it.
import { applyCodeRules, applyVerification, type PreviewSense, type RejectedItem, type VerifyPayload } from './senseRules.ts';
import { decideMerges, summarize, type ExistingEntry, type ExistingUpdate, type PreviewSummary } from './senseMerge.ts';
import type { ResearchResult } from './senseTypes.ts';

export interface SensePreview {
  word: { lemma: string; part_of_speech: string; pronunciation_ipa: string; core_meaning_ko: string; core_meaning_fr: string };
  senses: PreviewSense[];
  existing_updates: ExistingUpdate[];
  rejected: RejectedItem[];
  summary: PreviewSummary;
  /** true when the verification call failed: everything is UNCERTAIN and unselected */
  verification_missing: boolean;
}

export function buildSensePreview(research: ResearchResult, verify: VerifyPayload | null, existing: ExistingEntry, lemma: string): SensePreview {
  const verified = applyVerification(research, verify);
  const ruled = applyCodeRules(verified, lemma);
  const { senses, existingUpdates } = decideMerges(ruled.senses, verify, existing, lemma);
  return {
    word: {
      lemma,
      part_of_speech: research.part_of_speech,
      pronunciation_ipa: research.pronunciation_ipa,
      core_meaning_ko: research.core_meaning_ko,
      core_meaning_fr: research.core_meaning_fr,
    },
    senses,
    existing_updates: existingUpdates,
    rejected: ruled.rejected,
    summary: summarize(senses, existingUpdates, ruled.rejected, existing.senses.length),
    verification_missing: verify === null,
  };
}

/** Stable short hash of the existing entry: the verified preview is cached per fingerprint. */
export function existingFingerprint(existing: ExistingEntry): string {
  const canon = JSON.stringify({
    s: existing.senses.map((s) => [s.id, s.meaning_ko]).sort(),
    u: existing.usages.map((u) => [u.id, u.sense_id ?? '', u.pattern ?? '', u.meaning_ko ?? '', u.examples.length]).sort(),
  });
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let i = 0; i < canon.length; i++) {
    const c = canon.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = (Math.imul(h2, 31) + c) >>> 0;
  }
  return `${h1.toString(16)}${h2.toString(16)}`;
}
