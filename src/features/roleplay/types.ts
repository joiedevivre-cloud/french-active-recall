// Row shapes for the Simulation orale tables (supabase/migrations/0023_roleplay.sql).

export type SourceType = 'original' | 'ai';

export interface DialogueRole {
  key: string;
  name: string;
  role_label: string;
  description_ko?: string | null;
}

export interface DialogueRow {
  id: string;
  user_id: string;
  title: string;
  topic: string | null;
  category: string | null;
  situation_ko: string | null;
  cefr_level: string | null;
  communicative_goals: string[];
  grammar_structures: { structure: string; note_ko: string }[];
  roles: DialogueRole[];
  input_kind: 'text' | 'image' | 'pdf' | 'mixed';
  original_text: string;
  was_reordered: boolean;
  reorder_note_ko: string | null;
  pronunciation: PronunciationNote[];
  status: 'draft' | 'confirmed';
  copied_from: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PronunciationNote {
  word: string;
  ipa: string;
  syllables: string;
  features_ko: string;
  liaison_ko: string | null;
  hangul: string;
  example_fr: string | null;
  source_type?: 'ai';
}

export interface TurnRow {
  id: string;
  dialogue_id: string;
  sequence: number;
  source_position: number | null;
  speaker_key: string;
  original_text: string | null;
  corrected_text: string | null;
  translation_ko: string | null;
  is_question: boolean;
  answer_turn_id: string | null;
  importance: number;
  required: boolean;
  needs_verification: boolean;
  source_type: SourceType;
  learned: boolean;
  reviewed_at?: string | null;
  review_note?: string | null;
}

export interface TurnRevisionRow {
  id: string;
  turn_id: string;
  field: 'original_text' | 'corrected_text' | 'translation_ko' | 'speaker_key' | 'is_question' | 'required';
  old_value: string | null;
  new_value: string | null;
  created_at: string;
}

export interface QuestionRow {
  id: string;
  dialogue_id: string;
  sequence: number;
  turn_id: string | null;
  asker_key: string | null;
  purpose_ko: string;
  question_fr: string | null;
  required: boolean;
  source_type: SourceType;
}

export interface KeyExpressionRow {
  id: string;
  user_id: string;
  dialogue_id: string | null;
  expression_fr: string;
  expression_ko: string | null;
  structure: string | null;
  source_sentence_fr: string | null;
  source_turn_id: string | null;
  grammar_note: string | null;
  collocations: string[];
  contrast_note_ko: string | null;
  cefr_level: string | null;
  priority: number;
  category: string | null;
  source_type: SourceType | 'user';
  mastery_level: number;
  difficult: boolean;
  listen_count: number;
  loop_count: number;
  speak_attempts: number;
  correct_count: number;
  hint_count: number;
  grammar_error_count: number;
  applied_success_count: number;
  applied_attempt_count: number;
  review_count: number;
  review_step: number;
  last_studied_at: string | null;
  next_review_date: string | null;
  linked_expression_id: string | null;
  /** 6-stage evidence (migration 0024); {} until studied */
  stage_progress?: import('./core/mastery').StageProgress | null;
}

export interface ExampleRow {
  id: string;
  key_expression_id: string | null;
  turn_id: string | null;
  kind: 'application' | 'variant' | 'contrast';
  text_fr: string;
  text_ko: string | null;
  structure: string | null;
  usage_ko: string | null;
  register_ko: string | null;
  difference_ko: string | null;
  level: string | null;
  topic: string | null;
  is_quebec: boolean;
  source_type: SourceType;
  created_at: string;
  /** 0026: independent AI review (null = not reviewed yet; never a native-speaker check) */
  review_status?: ExampleReviewStatus | null;
  review?: ExampleReview | null;
  reviewed_at?: string | null;
  details?: ExampleDetails | null;
}

export type ExampleReviewStatus = 'pass' | 'revise' | 'meaning_error' | 'grammar_error' | 'unnatural' | 'uncertain';

export interface ExampleReview {
  status: ExampleReviewStatus;
  /** review-v1 rows: 0-100 scores */
  scores?: Record<'grammar' | 'meaning' | 'naturalness' | 'collocation' | 'realism' | 'translation' | 'usage' | 'cefr', number>;
  /** review-v2 rows: categorical checks (naturalness 1-5) */
  checks?: {
    grammar: 'ok' | 'error';
    usage: 'ok' | 'wrong_sense' | 'wrong_construction';
    naturalness: number;
    collocation: 'ok' | 'odd';
    normative: 'standard' | 'nonstandard';
    ko_match: 'ok' | 'minor' | 'wrong';
  };
  sense_id?: string;
  pattern_hits?: string[];
  profile_version?: string | null;
  profile_status?: string | null;
  reason_ko: string;
  corrected_fr: string;
  corrected_ko: string;
  cefr_estimate: string;
  uncertain: boolean;
  duplicate_of: number;
  model: string;
  version: string;
  ko_fixed?: boolean;
  previous?: { text_fr: string; text_ko: string | null; reason_ko?: string; status?: ExampleReviewStatus | null };
  /** a reviewed replacement waiting for the learner's confirmation */
  proposal?: { text_fr: string; text_ko: string; structure_fr?: string; cefr_level?: string; source?: 'reviewer_correction' | 'regenerated'; review?: Omit<ExampleReview, 'proposal' | 'previous'> };
}

export interface ExampleDetails {
  expression_span?: string;
  /** usage-profile sense the sentence uses (review-v2) */
  sense_id?: string | null;
  expression_fr?: string;
  meaning_ko?: string;
  common_error_ko?: string;
  variety?: 'standard' | 'quebec' | 'both';
}

export interface ThematicVocabRow {
  id: string;
  category_key: string;
  category_label: string | null;
  section: VocabSection;
  text_fr: string;
  text_ko: string | null;
  example_fr: string | null;
  example_ko: string | null;
  source_type: 'original' | 'ai' | 'user';
  dialogue_id: string | null;
}

export type VocabSection = 'symptom' | 'condition' | 'treatment' | 'question' | 'other';

export interface StudyProgressRow {
  item_kind: 'vocab' | 'turn' | 'example' | 'expression' | 'grammar' | 'drill';
  item_key: string;
  learned: boolean;
  correct_count: number;
  wrong_count: number;
  review_step: number;
  next_review_date: string | null;
  last_studied_at: string | null;
}

export type RoleplayMode = 'lecture' | 'guided' | 'hints' | 'memorization' | 'adaptive' | 'exam';

export interface RoleplaySessionRow {
  id: string;
  dialogue_id: string;
  user_role: string;
  ai_role: string;
  mode: RoleplayMode;
  settings: Record<string, unknown>;
  state: unknown;
  status: 'active' | 'completed' | 'stopped' | 'time_up';
  elapsed_ms: number;
  evaluation: Evaluation | null;
  created_at: string;
  updated_at: string;
  ended_at: string | null;
}

export interface Criterion {
  score: number | null;
  max: number;
  comment_ko: string;
}

export interface Evaluation {
  evidence_sufficient: boolean;
  criteria: Record<'grammar' | 'vocabulary' | 'comprehension' | 'fluency' | 'interaction' | 'pronunciation', Criterion>;
  cefr_estimate: string | null;
  quebec_scale_estimate: number | null;
  rationale_ko: string;
  well_used_expressions: string[];
  recurring_errors: { type: string; example: string; fix: string }[];
  more_natural: { learner: string; better: string }[];
  corrections: { learner: string; corrected: string; explanation_ko: string }[];
  next_review_ko: string[];
  total: { score: number; max: number };
  disclaimer_ko: string;
}

export interface AnswerRow {
  id: string;
  session_id: string;
  dialogue_id: string;
  turn_id: string | null;
  question_id: string | null;
  prompt_fr: string | null;
  answer_text: string;
  transcript_raw: string | null;
  hint_level: number;
  attempt_no: number;
  memorization_score: number | null;
  communicative_ok: boolean | null;
  feedback: Feedback | null;
  used_expression_ids: string[];
  /** migration 0024 */
  context_kind?: 'original' | 'adapted' | 'extra';
  self_corrected?: boolean;
  created_at: string;
}

export interface FeedbackError {
  type: string;
  wrong: string;
  right: string;
  note_ko: string;
}

export interface Feedback {
  communicative_ok: boolean;
  is_correct_french: boolean;
  corrected_fr: string | null;
  closer_to_original_fr: string | null;
  natural_alternatives: { text_fr: string; text_ko: string }[];
  errors: FeedbackError[];
  explanation_ko: string;
  used_key_expressions: string[];
  new_expression: { text_fr: string; text_ko: string } | null;
}

export interface ErrorRow {
  id: string;
  dialogue_id: string | null;
  session_id: string | null;
  key_expression_id: string | null;
  origin: 'roleplay' | 'quiz' | 'manual';
  question_fr: string | null;
  user_answer: string;
  transcript_raw: string | null;
  corrected_fr: string | null;
  original_fr: string | null;
  natural_alternatives: { text_fr: string; text_ko?: string }[];
  meaning_ko: string | null;
  explanation_ko: string | null;
  expression_fr: string | null;
  examples: string[];
  error_type: string;
  review_step: number;
  review_count: number;
  next_review_date: string;
  review_history: { at: string; correct: boolean }[];
  resolved: boolean;
  linked_expression_id: string | null;
  /** migration 0024 */
  grammar_tag: string | null;
  asr_suspect: boolean;
  occurrence_count: number;
  last_seen_at: string | null;
  created_at: string;
}

/** display text of a turn: the corrected line if there is one, else the verbatim original */
export function turnText(t: Pick<TurnRow, 'corrected_text' | 'original_text'>): string {
  return (t.corrected_text || t.original_text || '').trim();
}
