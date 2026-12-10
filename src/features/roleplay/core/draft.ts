// Analysis -> editable draft -> database rows. The learner reviews and
// edits the draft before anything is saved (spec 4.2), and draftToRows()
// is where provenance is decided -- once, mechanically:
//   * a key expression is 'original' only if it really occurs in the
//     textbook line it points to; otherwise it is saved as an AI
//     recommendation with no source sentence;
//   * a required item is 'original' only if it is tied to a textbook line;
//   * every question line gets a checklist item even if the analyzer forgot
//     it, so the role-play engine can't silently skip a question.

import type { AnalysisResult } from '../client';
import { blankExpression, expressionCore } from './quiz';
import { normalizeForMatch } from './textMatch';

export interface DraftTurn {
  speakerKey: string;
  sourcePosition: number | null;
  originalText: string | null;
  correctedText: string | null;
  translationKo: string;
  isQuestion: boolean;
  answerIndex: number | null;
  importance: number;
  needsVerification: boolean;
}

export interface DraftRequired {
  turnIndex: number | null;
  purposeKo: string;
  fromSource: boolean;
  questionFr: string | null;
}

export interface DraftExpression {
  expressionFr: string;
  expressionKo: string;
  structure: string;
  turnIndex: number | null;
  grammarNote: string;
  collocations: string[];
  contrastNote: string | null;
  cefr: string;
  priority: number;
  category: string;
  include: boolean;
}

export interface Draft {
  title: string;
  topic: string;
  category: string;
  situationKo: string;
  cefr: string;
  goals: string[];
  roles: { key: string; name: string; role_label: string; description_ko: string }[];
  inputKind: 'text' | 'image' | 'pdf' | 'mixed';
  sourceText: string;
  wasReordered: boolean;
  reorderNote: string | null;
  turns: DraftTurn[];
  required: DraftRequired[];
  expressions: DraftExpression[];
  vocabulary: { textFr: string; textKo: string; inSource: boolean }[];
  grammar: { structure: string; note_ko: string }[];
  pronunciationFocus: string[];
}

export function analysisToDraft(a: AnalysisResult, flags: boolean[], source: { text: string; inputKind: Draft['inputKind'] }): Draft {
  const turns: DraftTurn[] = a.turns.map((t, i) => ({
    speakerKey: t.speaker_key || 'A',
    sourcePosition: t.source_position ?? i + 1,
    originalText: t.illegible ? null : t.original_text,
    correctedText: t.corrected_text && t.corrected_text !== t.original_text ? t.corrected_text : null,
    translationKo: t.translation_ko ?? '',
    isQuestion: !!t.is_question,
    answerIndex: typeof t.answered_by_index === 'number' && t.answered_by_index >= 0 && t.answered_by_index < a.turns.length ? t.answered_by_index : null,
    importance: [1, 2, 3].includes(t.importance) ? t.importance : 2,
    needsVerification: !!flags[i] || !!t.illegible || t.original_text === null,
  }));
  // When the source is images/PDF the dialogue's "original text" is the analyzer's reading, in printed order.
  const sourceText =
    source.inputKind === 'text'
      ? source.text
      : [...turns]
          .sort((x, y) => (x.sourcePosition ?? 0) - (y.sourcePosition ?? 0))
          .map((t) => `${t.speakerKey}: ${t.originalText ?? '[판독 불가]'}`)
          .join('\n');
  return {
    title: a.title || '제목 없음',
    topic: a.topic || '',
    category: a.category || '',
    situationKo: a.situation_ko || '',
    cefr: a.cefr_level || 'B1',
    goals: a.communicative_goals_ko ?? [],
    roles: a.roles?.length ? a.roles : [{ key: 'A', name: 'A', role_label: 'A', description_ko: '' }, { key: 'B', name: 'B', role_label: 'B', description_ko: '' }],
    inputKind: source.inputKind,
    sourceText,
    wasReordered: !!a.was_reordered,
    reorderNote: a.reorder_note_ko ?? null,
    turns,
    required: (a.required_items ?? []).map((r) => ({
      turnIndex: typeof r.turn_index === 'number' && r.turn_index >= 0 && r.turn_index < turns.length ? r.turn_index : null,
      purposeKo: r.purpose_ko,
      fromSource: !!r.from_source,
      questionFr: r.question_fr ?? null,
    })),
    expressions: (a.key_expressions ?? []).map((e) => ({
      expressionFr: e.expression_fr,
      expressionKo: e.expression_ko,
      structure: e.structure,
      turnIndex: typeof e.turn_index === 'number' && e.turn_index >= 0 && e.turn_index < turns.length ? e.turn_index : null,
      grammarNote: e.grammar_note_ko,
      collocations: e.collocations ?? [],
      contrastNote: e.contrast_note_ko ?? null,
      cefr: e.cefr_level,
      priority: [1, 2, 3].includes(e.priority) ? e.priority : 2,
      category: e.category,
      include: true,
    })),
    vocabulary: (a.vocabulary ?? []).map((v) => ({ textFr: v.text_fr, textKo: v.text_ko, inSource: !!v.in_source })),
    grammar: a.grammar_structures ?? [],
    pronunciationFocus: a.pronunciation_focus ?? [],
  };
}

/** Plain-text paste without AI: "A: ..." / "Nom : ..." lines become turns (needs no API). */
export function parseDialogueText(text: string): Draft {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const speakers: string[] = [];
  const turns: DraftTurn[] = [];
  for (const line of lines) {
    const m = line.match(/^[-–—•]?\s*([A-Za-zÀ-ÿ'’ .]{1,30}?)\s*[:：]\s*(.+)$/);
    let name: string;
    let said: string;
    if (m) {
      name = m[1].trim();
      said = m[2].trim();
    } else if (/^[-–—]\s*/.test(line)) {
      // dash-dialogue: alternate speakers
      name = speakers.length ? speakers[turns.length % Math.max(2, speakers.length)] ?? `Personne ${(turns.length % 2) + 1}` : 'Personne 1';
      said = line.replace(/^[-–—]\s*/, '');
    } else if (turns.length) {
      turns[turns.length - 1].originalText += ` ${line}`;
      continue;
    } else continue;
    if (!speakers.includes(name)) speakers.push(name);
    const key = String.fromCharCode(65 + speakers.indexOf(name));
    turns.push({ speakerKey: key, sourcePosition: turns.length + 1, originalText: said, correctedText: null, translationKo: '', isQuestion: /\?\s*$/.test(said), answerIndex: null, importance: 2, needsVerification: false });
  }
  return {
    title: '새 대화문',
    topic: '',
    category: '',
    situationKo: '',
    cefr: 'B1',
    goals: [],
    roles: speakers.map((n, i) => ({ key: String.fromCharCode(65 + i), name: n, role_label: n, description_ko: '' })),
    inputKind: 'text',
    sourceText: text,
    wasReordered: false,
    reorderNote: null,
    turns,
    required: [],
    expressions: [],
    vocabulary: [],
    grammar: [],
    pronunciationFocus: [],
  };
}

/** Does the expression literally occur in the line (conjugation allowed)? */
export function expressionOccursIn(line: string, expression: string): boolean {
  if (blankExpression(line, expression)) return true;
  const core = normalizeForMatch(expressionCore(expression));
  return !!core && normalizeForMatch(line).includes(core);
}

export interface RowBundle {
  dialogue: Record<string, unknown>;
  turns: Record<string, unknown>[];
  questions: Record<string, unknown>[];
  expressions: Record<string, unknown>[];
}

export function draftToRows(d: Draft, userId: string, newId: () => string, opts: { dialogueId?: string; copiedFrom?: string | null } = {}): RowBundle {
  const dialogueId = opts.dialogueId ?? newId();
  const turnIds = d.turns.map(() => newId());
  const lineOf = (t: DraftTurn) => (t.correctedText || t.originalText || '').trim();

  const turns = d.turns.map((t, i) => ({
    id: turnIds[i],
    dialogue_id: dialogueId,
    user_id: userId,
    sequence: i + 1,
    source_position: t.sourcePosition,
    speaker_key: t.speakerKey,
    original_text: t.originalText,
    corrected_text: t.correctedText && t.correctedText !== t.originalText ? t.correctedText : null,
    translation_ko: t.translationKo || null,
    is_question: t.isQuestion,
    answer_turn_id: null as string | null, // set in a second pass (self-reference)
    importance: t.importance,
    required: true,
    needs_verification: t.needsVerification || t.originalText === null,
    source_type: 'original',
    learned: false,
  }));
  d.turns.forEach((t, i) => {
    if (t.answerIndex !== null && turnIds[t.answerIndex] && t.answerIndex !== i) turns[i].answer_turn_id = turnIds[t.answerIndex];
  });

  // checklist: analyzer items + any question line it forgot
  const items: DraftRequired[] = [...d.required];
  d.turns.forEach((t, i) => {
    if (t.isQuestion && !items.some((r) => r.turnIndex === i)) items.push({ turnIndex: i, purposeKo: `질문: ${lineOf(t).slice(0, 60)}`, fromSource: true, questionFr: null });
  });
  const ordered = [...items].sort((a, b) => (a.turnIndex ?? 1e9) - (b.turnIndex ?? 1e9));
  const questions = ordered
    .filter((r) => r.purposeKo.trim())
    .map((r, i) => {
      const original = r.fromSource && r.turnIndex !== null;
      return {
        id: newId(),
        dialogue_id: dialogueId,
        user_id: userId,
        sequence: i + 1,
        turn_id: original ? turnIds[r.turnIndex!] : null,
        asker_key: original ? d.turns[r.turnIndex!].speakerKey : null,
        purpose_ko: r.purposeKo.trim(),
        question_fr: original ? null : r.questionFr,
        required: original,
        source_type: original ? 'original' : 'ai',
      };
    })
    .filter((q) => q.source_type === 'original' || q.question_fr);

  const expressions = d.expressions
    .filter((e) => e.include && e.expressionFr.trim())
    .map((e) => {
      const t = e.turnIndex !== null ? d.turns[e.turnIndex] : null;
      const line = t ? lineOf(t) : '';
      const original = !!t && !!line && expressionOccursIn(line, e.expressionFr);
      return {
        id: newId(),
        user_id: userId,
        dialogue_id: dialogueId,
        expression_fr: e.expressionFr.trim(),
        expression_ko: e.expressionKo || null,
        structure: e.structure || null,
        source_sentence_fr: original ? line : null,
        source_turn_id: original ? turnIds[e.turnIndex!] : null,
        grammar_note: e.grammarNote || null,
        collocations: e.collocations,
        contrast_note_ko: e.contrastNote,
        cefr_level: e.cefr || null,
        priority: e.priority,
        category: e.category || null,
        source_type: original ? 'original' : 'ai',
      };
    });

  return {
    dialogue: {
      id: dialogueId,
      user_id: userId,
      title: d.title.trim() || '제목 없음',
      topic: d.topic || null,
      category: d.category || null,
      situation_ko: d.situationKo || null,
      cefr_level: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(d.cefr) ? d.cefr : null,
      communicative_goals: d.goals,
      grammar_structures: d.grammar,
      roles: d.roles,
      input_kind: d.inputKind,
      original_text: d.sourceText,
      was_reordered: d.wasReordered,
      reorder_note_ko: d.reorderNote,
      status: 'confirmed',
      copied_from: opts.copiedFrom ?? null,
      // focus words only; IPA etc. are generated later on demand (AI, labeled)
      pronunciation: [...new Set(d.pronunciationFocus.map((w) => w.trim()).filter(Boolean))].map((word) => ({ word, ipa: '', syllables: '', features_ko: '', liaison_ko: null, hangul: '', example_fr: null })),
    },
    turns,
    questions,
    expressions,
  };
}
