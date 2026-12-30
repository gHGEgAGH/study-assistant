export type Subject = string;
export type SubjectCategory =
  | 'math1'
  | 'math2'
  | 'math3'
  | 'english1'
  | 'english2'
  | 'cs408'
  | 'custom_major';
export type SubjectColorTheme = 'indigo' | 'emerald' | 'amber' | 'sky' | 'rose' | 'violet';
export type ExamMode = '单元测验' | '错题回顾' | '错题重练' | '全书考核' | '查漏验收';
export type ReviewStrategy = 'original' | 'variant';
export type ExamDifficulty = '基础' | '强化' | '真题';
export type MasteryStatus = '待巩固' | '已重练' | '已掌握';
export type ProviderChoice = 'auto' | 'gemini' | 'openai_compatible';

export interface QuestionTypeSpec {
  key: string;
  label: string;
  unit: '题' | '篇';
  max: number;
  defaultPoints: number;
  realExamNote: string;
  promptHint: string;
}

export interface SubjectConfig {
  id: string;
  name: string;
  category: SubjectCategory;
  enabled: boolean;
  subModules: string[];
  colorTheme: SubjectColorTheme;
  syllabusNotes?: string;
  customQuestionSpecs?: QuestionTypeSpec[];
}

export interface SubjectPreset {
  id: string;
  label: string;
  description: string;
  subjects: SubjectConfig[];
}

export interface PublicConfig {
  supabaseConfigured: boolean;
  supabaseClientConfigured: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  schemaReady: boolean;
  materialColsReady: boolean;
  gradingDraftsReady?: boolean;
  essayGradingsReady?: boolean;
  targetedReviewsReady?: boolean;
  pastExamsReady?: boolean;
  subjectProfilesReady?: boolean;
  flexibleSubjectsReady?: boolean;
  studyCenterReady?: boolean;
  srsReady?: boolean;
  schemaCheckError: string;
  llm: {
    geminiReady: boolean;
    customReady: boolean;
    customTextModel: string;
    customVisionModel?: string;
    customAudioModel?: string;
    defaultProvider: 'gemini' | 'openai_compatible';
  };
}

export interface StudyMaterial {
  id: string;
  filename: string;
  book_name?: string;
  subject: Subject;
  unit_tag: string;
  file_type: string;
  chunk_count: number;
  char_count?: number;
  summary: string;
  created_at: string;
}

export interface MaterialChapterChunk {
  id: string;
  chunk_index: number;
  content: string;
}

export interface MaterialChapterDetail {
  chapter: string;
  chunkCount: number;
  charCount: number;
  chunks: MaterialChapterChunk[];
}

export interface WebSource {
  title: string;
  url: string;
  snippet?: string;
}

export interface ExamRecord {
  id: string;
  title: string;
  subject: Subject;
  units: string;
  mode: ExamMode;
  difficulty: ExamDifficulty;
  duration_min: number;
  knowledge_checklist: Array<{ topic: string; requirement: string }>;
  web_sources: WebSource[];
  source_wrong_question_ids?: string[];
  created_at: string;
}

export interface VariantScheduleSyncResult {
  scheduleId: string;
  sourceType: 'wrong_question' | 'weak_point';
  matchedBy: 'source_wrong_question_id' | 'exam_single_source' | 'knowledge_point';
  practiceMode: 'variant' | 'original';
  rating: 'good' | 'hard' | 'again';
  nextDueDate: string;
  intervalDays: number;
  masteryLabel: string;
  overallMastery: number;
  status: string;
  syncedToMastered: boolean;
  idempotent: boolean;
}

// Batch 2：整张答题卡识别批改类型契约
export type SheetPageQuality = 'good' | 'blurry' | 'skewed' | 'low_light';
export type SheetRegionHint = 'top' | 'middle' | 'bottom' | 'full';
export type SheetAlignmentStatus = 'ok' | 'low_confidence' | 'duplicate' | 'missing';

export interface AlignedSheetItem {
  questionId: string;
  qNum: number;
  qType: string;
  scorePoints: number;
  knowledgePoint: string;
  isObjective: boolean;
  options: string[] | null;
  alignmentStatus: SheetAlignmentStatus;
  recognizedAnswer: string;
  normalizedObjective: string;
  confidence: number;
  hasStrikethrough: boolean;
  pageIndices: number[];
  regionHint: SheetRegionHint;
  warnings: string[];
  alternatives: Array<{
    recognizedAnswer: string;
    pageIndex: number;
    confidence: number;
    rawLabel: string;
  }>;
  selected: boolean;
}

export interface UnmatchedSheetItem {
  id: string;
  rawLabel: string;
  recognizedAnswer: string;
  pageIndex: number;
  confidence: number;
  hasStrikethrough: boolean;
  regionHint: SheetRegionHint;
  uncertainNote: string;
}

export interface SheetParseMergedResult {
  alignedItems: AlignedSheetItem[];
  unmatchedItems: UnmatchedSheetItem[];
  pageSummaries: Array<{
    pageIndex: number;
    ok: boolean;
    pageQuality: SheetPageQuality;
    pageWarning: string;
    itemCount: number;
    error?: string;
    usedProvider?: string;
  }>;
  summary: {
    totalQuestions: number;
    alignedCount: number;
    okCount: number;
    needReviewCount: number;
    missingCount: number;
    unmatchedCount: number;
    failedPageCount: number;
  };
}

export interface SheetParseJob {
  id: string;
  examId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  totalPages: number;
  completedPages: number;
  pageStatuses: Record<number, 'pending' | 'running' | 'done' | 'error'>;
  stageLabel: string;
  exam?: { id: string; title: string; subject: string; mode: string };
  merged?: SheetParseMergedResult;
  usedProviders?: string[];
  error?: string;
  createdAt: string;
}

export interface SheetGradeItemResult {
  questionId: string;
  qNum: number;
  score: number;
  maxScore: number;
  isFullScore: boolean;
  gradingMode: 'objective_rule' | 'subjective_vision' | 'subjective_text';
  recognizedWork: string;
  stepFeedback: string;
  errorReason: string;
  knowledgePoint: string;
  pitfallNote: string;
  usedProvider: string;
  archivedWrongQuestion: unknown;
  variantScheduleSync?: VariantScheduleSyncResult | null;
}

export interface SheetGradeBatchSummary {
  examId: string;
  subject: string;
  totalSubmitted: number;
  gradedCount: number;
  failedCount: number;
  objectiveCount: number;
  subjectiveCount: number;
  earnedScore: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  variantSyncedCount: number;
  results: Record<string, SheetGradeItemResult>;
  errors: Record<string, string>;
  archivedSubmission: {
    id: string;
    totalScore: number;
    maxScore: number;
    source: string;
  } | null;
  archiveError?: string;
}

export interface SheetGradeJob {
  id: string;
  examId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  totalCount: number;
  gradedCount: number;
  stageLabel: string;
  summary?: SheetGradeBatchSummary;
  error?: string;
  createdAt: string;
}

// 模考交卷成绩单单题明细项
export interface ExamSubmissionPerQuestionItem {
  index: number;
  questionId?: string;
  score: number;
  maxScore: number;
  isCorrect: boolean;
  knowledgePoint?: string;
}

// 模考交卷成绩单归档记录
export interface ExamSubmissionRecord {
  id: string;
  user_id: string;
  exam_id: string | null;
  subject: Subject;
  source: string;
  total_questions: number;
  correct_count: number;
  total_score: number;
  max_score: number;
  accuracy_pct: number | null;
  duration_seconds: number | null;
  per_question_json: unknown[];
  created_at: string;
}

export interface QuestionRecord {
  id: string;
  exam_id: string;
  q_num: number;
  q_type: string;
  knowledge_point: string;
  difficulty: string;
  score_points: number;
  stem: string;
  options_json: string[] | null;
  answer: string;
  analysis: string;
  source_wrong_question_id?: string | null;
  created_at: string;
}

export interface WrongQuestionRecord {
  id: string;
  question_id: string;
  subject: Subject;
  unit_tag: string;
  user_image_path: string;
  signed_image_url?: string;
  score: number;
  max_score: number;
  ai_feedback: string;
  error_reason: string;
  thought_process?: string;
  mastery_status: MasteryStatus;
  created_at: string;
  questions?: QuestionRecord;
}

export interface BackgroundJobRecord {
  id: string;
  job_type: 'repractice';
  status: 'running' | 'done' | 'error';
  title: string;
  wrongQuestionIds?: string[];
  examId?: string;
  examTitle?: string;
  questionCount?: number;
  errorMessage?: string;
  created_at: string;
  updated_at: string;
}

export interface WeakPointRecord {
  id: string;
  subject: Subject;
  sub_module: string;
  knowledge_point: string;
  hit_count: number;
  ai_summary: string;
  mastery_score: number;
  last_reviewed_at: string;
  created_at: string;
}

export interface ProblemAnalysisResult {
  analysis: {
    transcribed_problem: string;
    sub_module: string;
    knowledge_point: string;
    difficulty_tag: string;
    solution_steps: string;
    key_takeaways: string;
    pitfall_note: string;
  };
  usedProvider: string;
  localRefsCount: number;
  webSources: WebSource[];
}

export interface ExamGenPayload {
  subject: Subject;
  units: string;
  materialIds?: string[];
  durationMin: number;
  difficulty: ExamDifficulty;
  allocationMode: 'auto' | 'custom';
  questionCounts: Record<string, number>;
  useWeb: boolean;
  mode: ExamMode;
  reviewStrategy?: ReviewStrategy;
  wrongQuestionIds?: string[];
  usePastExams?: boolean;
  pastExamYears?: number[];
  providerChoice: ProviderChoice;
}

export interface GlobalExamGenTask {
  id: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  subject: Subject;
  mode: ExamMode;
  title: string;
  stageIndex: number;
  stageLabel: string;
  pct: number;
  examId?: string;
  examTitle?: string;
  questionCount?: number;
  usedProvider?: string;
  ragChunkCount?: number;
  error?: string;
  lastPayload?: ExamGenPayload;
  completedAt?: number;
}

export interface GlobalPdfExportTask {
  id: string;
  status: 'running' | 'done' | 'error';
  examId: string;
  filename: string;
  stageLabel: string;
  pct: number;
  blobUrl?: string;
  pageCount?: number;
  error?: string;
  completedAt?: number;
}

export interface AdvisorAnalyzePayload {
  subject: Subject;
  problemText?: string;
  imageBase64?: string;
  mimeType?: string;
  usePastExams?: boolean;
  providerChoice: ProviderChoice;
}

export interface GlobalAdvisorTask {
  id: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  subject: Subject;
  hasImage: boolean;
  stepIndex: number;
  stageLabel: string;
  pct: number;
  result?: ProblemAnalysisResult;
  error?: string;
  lastPayload?: AdvisorAnalyzePayload;
  completedAt?: number;
}

export interface TargetedReviewQuizItem {
  q_num: number;
  knowledge_point: string;
  stem: string;
  options: string[] | null;
  answer: string;
  analysis: string;
}

export interface TargetedReviewResult {
  review: {
    review_title: string;
    lecture_markdown: string;
    verification_quiz: TargetedReviewQuizItem[];
  };
  webSources: WebSource[];
  usedProvider: string;
  targetWeakPoints: WeakPointRecord[];
  archiveRecord?: TargetedReviewArchiveRecord | null;
}

export interface TargetedReviewPayload {
  subject: Subject;
  weakPointIds: string[];
  providerChoice: ProviderChoice;
}

export interface GlobalTargetedReviewTask {
  id: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  subject: Subject;
  weakCount: number;
  stepIndex: number;
  stageLabel: string;
  pct: number;
  result?: TargetedReviewResult;
  error?: string;
  lastPayload?: TargetedReviewPayload;
  completedAt?: number;
}

export type EssayType = 'small' | 'large';
export type EnglishVariant = '英语一' | '英语二';

export interface EssaySubScoreItem {
  score: number;
  max: number;
  comment: string;
}

export interface EssayClicheWarning {
  phrase: string;
  risk_level: 'high' | 'medium';
  reason: string;
  upgrade_suggestion: string;
}

export interface EssaySentenceDeduction {
  sentence: string;
  issue_type: string;
  deduction: string;
  correction: string;
  explanation: string;
}

export interface EssayGrammarFix {
  original: string;
  corrected: string;
  category: string;
  note: string;
}

export interface EssayGradingRecord {
  id: string;
  essay_type: EssayType;
  english_variant?: EnglishVariant;
  prompt_title: string;
  essay_text: string;
  score: number;
  max_score: number;
  tier_label: string;
  sub_scores_json: {
    content?: EssaySubScoreItem;
    language?: EssaySubScoreItem;
    coherence?: EssaySubScoreItem;
    format_and_prompt?: EssaySubScoreItem;
  };
  cliche_warnings_json: EssayClicheWarning[];
  sentence_deductions_json: EssaySentenceDeduction[];
  grammar_fixes_json: EssayGrammarFix[];
  polished_rewrite: string;
  overall_feedback: string;
  used_provider: string;
  created_at: string;
}

export interface TargetedReviewArchiveRecord {
  id: string;
  subject: Subject;
  review_title: string;
  lecture_markdown: string;
  verification_quiz_json: TargetedReviewQuizItem[];
  weak_point_ids: string[];
  weak_points_snapshot_json: Array<{
    id: string;
    sub_module: string;
    knowledge_point: string;
    mastery_score: number;
  }>;
  web_sources_json: WebSource[];
  used_provider: string;
  status: 'pending' | 'passed';
  quiz_answers_json: Record<string, number | string>;
  pass_score: number;
  verified_at: string | null;
  created_at: string;
}

export interface TargetedReviewVerifyQuestionEval {
  q_num: number;
  isObjective: boolean;
  expectedAnswer: string;
  userSelected?: string;
  correct: boolean;
}

export interface TargetedReviewVerifyResponse {
  passed: boolean;
  alreadyPassed?: boolean;
  passScore: number;
  correctCount: number;
  totalObjective: number;
  message: string;
  questionEvaluations: TargetedReviewVerifyQuestionEval[];
  archiveRecord: TargetedReviewArchiveRecord;
  updatedWeakPointsCount: number;
  updatedWrongCount: number;
}

export interface PastExamPracticeLog {
  id: string;
  round: 1 | 2 | 3;
  date: string;
  score: number;
  max_score: number;
  duration_minutes: number;
  note: string;
}

export interface PastExamPaperRecord {
  id: string;
  subject: Subject;
  exam_year: number;
  title: string;
  source_type: 'manual' | 'file' | 'ocr';
  paper_content: string;
  answer_content: string;
  tags: string[];
  char_count: number;
  practice_logs_json?: PastExamPracticeLog[];
  created_at: string;
}

// =============================================================================
// Stepwise 2.0: Study Center Types (All DB fields snake_case + English enums)
// =============================================================================

export type StudyPlanSource = 'manual' | 'ai_confirmed';
export type StudyPlanStatus = 'active' | 'completed' | 'archived';

export type StudyTaskType = 'study' | 'review' | 'practice' | 'mock_exam' | 'summary';
export type StudyTaskStatus = 'pending' | 'in_progress' | 'completed' | 'skipped';

export type StudySessionActivityType = 'deep_study' | 'review' | 'practice' | 'mock_exam';
export type StudySessionStatus = 'running' | 'paused' | 'completed' | 'aborted';
export type StudySessionTransitionAction = 'pause' | 'resume' | 'complete' | 'abort';

export type ReviewSourceType = 'wrong_question' | 'weak_point';
export type ReviewScheduleStatus = 'active' | 'paused' | 'completed' | 'archived';
export type MasteryLabel =
  | 'insufficient_data'
  | 'not_mastered'
  | 'unstable'
  | 'fragile_application'
  | 'mastered';

export type ReviewPracticeMode = 'original' | 'variant' | 'recall';
export type ReviewAttemptKind = 'attempt' | 'correction';
export type ReviewAttemptOutcome = 'completed' | 'skipped';
export type ReviewRating = 'again' | 'hard' | 'good' | 'easy' | 'skipped';

export interface StudyTaskRecord {
  id: string;
  user_id: string;
  plan_id: string;
  review_schedule_id: string | null;
  subject: Subject;
  title: string;
  task_type: StudyTaskType;
  planned_minutes: number;
  completed_minutes: number;
  priority: number;
  sort_order: number;
  status: StudyTaskStatus;
  notes: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudyPlanRecord {
  id: string;
  user_id: string;
  plan_date: string;
  title: string;
  goal_summary: string;
  target_minutes: number;
  source: StudyPlanSource;
  status: StudyPlanStatus;
  created_at: string;
  updated_at: string;
  tasks?: StudyTaskRecord[];
}

export interface StudySessionRecord {
  id: string;
  user_id: string;
  task_id: string | null;
  subject: Subject;
  activity_type: StudySessionActivityType;
  title: string;
  study_date: string;
  status: StudySessionStatus;
  started_at: string;
  segment_started_at: string | null;
  ended_at: string | null;
  accumulated_seconds: number;
  focus_score: number | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface DailyReviewRecord {
  id: string;
  user_id: string;
  review_date: string;
  study_minutes: number;
  completed_tasks: number;
  reviewed_items: number;
  mood_score: number | null;
  efficiency_score: number | null;
  summary_text: string;
  blockers_text: string;
  tomorrow_focus: string;
  ai_draft_json: Record<string, unknown>;
  source: StudyPlanSource;
  created_at: string;
  updated_at: string;
}

export interface DailyReviewLiveStats {
  review_date: string;
  study_minutes: number;
  completed_tasks: number;
  reviewed_items: number;
}

export interface DailyReviewWrongQuestionItem {
  id: string;
  subject: string;
  unit_tag: string;
  score: number;
  max_score: number;
  error_reason: string;
  mastery_status: string;
  created_at: string;
  questions?:
    | {
        id: string;
        stem: string;
        q_type: string;
        knowledge_point: string;
      }
    | Array<{
        id: string;
        stem: string;
        q_type: string;
        knowledge_point: string;
      }>
    | null;
}

export interface DailyReviewWeakPointItem {
  id: string;
  subject: string;
  sub_module: string;
  knowledge_point: string;
  hit_count: number;
  ai_summary?: string;
  mastery_score: number;
  last_reviewed_at: string;
  created_at?: string;
}

export interface DailyReviewRepeatedWrongPoint {
  subject: string;
  knowledge_point: string;
  total_count: number;
  pending_count: number;
  error_reasons: string[];
}

export interface DailyReviewDayContext {
  review_date: string;
  total_seconds: number;
  activity_seconds: Record<StudySessionActivityType, number>;
  sessions: StudySessionRecord[];
  plan: StudyPlanRecord | null;
  tasks: StudyTaskRecord[];
  wrong_questions_today: DailyReviewWrongQuestionItem[];
  weak_points_today: DailyReviewWeakPointItem[];
  repeated_weak_points: DailyReviewWeakPointItem[];
  repeated_wrong_knowledge_points: DailyReviewRepeatedWrongPoint[];
  attempts_today: ReviewAttemptRecord[];
  due_schedules_count: number;
  srs_today?: SrsDailySummary | null;
  srs_due_tomorrow_count?: number;
}

export interface DailyReviewMasteredPoint {
  key: string;
  subject: string;
  knowledge_point: string;
  source?: string;
  confirmed_at: string;
}

export interface DailyReviewAiTomorrowTaskDraft {
  id?: string;
  subject: string;
  title: string;
  task_type: StudyTaskType;
  planned_minutes: number;
  priority: number;
  notes: string;
}

export interface DailyReviewAiTomorrowPlanDraft {
  plan_date: string;
  title: string;
  goal_summary: string;
  target_minutes: number;
  tasks: DailyReviewAiTomorrowTaskDraft[];
}

export interface DailyReviewAiAnalysis {
  sufficient_data: boolean;
  data_status_label: string;
  overall_diagnosis: string;
  lecture_vs_practice_status: 'balanced' | 'lecture_heavy' | 'practice_heavy' | 'insufficient_data';
  lecture_vs_practice_warning: string;
  untested_points: Array<{
    subject: string;
    knowledge_point: string;
    reason: string;
  }>;
  repeated_error_alerts: Array<{
    subject: string;
    knowledge_point: string;
    repeat_count: number;
    suggestion: string;
  }>;
  tomorrow_plan_draft: DailyReviewAiTomorrowPlanDraft | null;
}

export interface DailyReviewAiAnalyzeResponse {
  sufficient_data: boolean;
  usedProvider: string;
  srs_today?: SrsDailySummary | null;
  analysis: DailyReviewAiAnalysis;
}

export interface DailyReviewAiDraftPayload {
  confirmed_mastered_points?: DailyReviewMasteredPoint[];
  custom_points?: Array<{ key: string; subject: string; knowledge_point: string }>;
  ai_analysis?: DailyReviewAiAnalysis | null;
  editable_tomorrow_plan?: DailyReviewAiTomorrowPlanDraft | null;
  confirmed_tomorrow_plan_date?: string | null;
}

export interface ReviewScheduleRecord {
  id: string;
  user_id: string;
  wrong_question_id: string | null;
  weak_point_id: string | null;
  subject: Subject;
  knowledge_point: string;
  source_title: string;
  source_type: ReviewSourceType;
  status: ReviewScheduleStatus;
  archived_reason: string;
  step_index: number;
  interval_days: number;
  due_date: string;
  next_review_at_iso?: string;
  consecutive_correct: number;
  repeat_error_count: number;
  schedule_epoch_at: string;
  last_reviewed_at: string | null;
  understanding_score: number;
  application_score: number;
  stability_score: number;
  overall_mastery: number;
  mastery_label: MasteryLabel;
  created_at: string;
  updated_at: string;
  wrong_questions?: {
    id: string;
    subject: string;
    unit_tag: string;
    error_reason: string;
    mastery_status: string;
    questions?: {
      id: string;
      q_type?: string;
      stem: string;
      options_json?: string[] | null;
      answer: string;
      analysis: string;
      knowledge_point: string;
      score_points?: number;
    } | null;
  } | null;
  weak_points?: {
    id: string;
    subject: string;
    sub_module: string;
    knowledge_point: string;
    hit_count?: number;
    mastery_score: number;
    ai_summary: string;
  } | null;
}

export interface OverdueStudyTaskItem {
  id: string;
  plan_id: string;
  subject: string;
  title: string;
  task_type: StudyTaskType;
  planned_minutes: number;
  status: StudyTaskStatus;
  priority: number;
  plan_date: string;
  plan_title: string;
}

export interface ReviewQueueTodaySummary {
  today: string;
  completed_today_count: number;
  objective_pass_today_count: number;
}

export interface VerifyReviewAnswerResponse {
  objective_score: number;
  objective_max_score: number;
  is_correct: boolean;
  feedback: string;
  usedProvider: string;
}

export interface ReviewAttemptRecord {
  id: string;
  user_id: string;
  schedule_id: string | null;
  session_id: string | null;
  wrong_question_id: string | null;
  weak_point_id: string | null;
  question_id: string | null;
  subject: Subject;
  knowledge_point: string;
  attempt_kind: ReviewAttemptKind;
  correction_of_attempt_id: string | null;
  practice_mode: ReviewPracticeMode;
  outcome: ReviewAttemptOutcome;
  rating: ReviewRating;
  is_correct: boolean | null;
  objective_verified: boolean;
  objective_score: number | null;
  objective_max_score: number | null;
  duration_seconds: number;
  client_attempt_id: string;
  note: string;
  study_date: string;
  answered_at: string;
  created_at: string;
}

export interface ExamGoalConfig {
  exam_year: number;
  target_school: string;
  target_major: string;
  target_score: number | null;
  estimated_retest_line: number | null;
  subject_target_scores: Record<string, number>;
  weekly_target_minutes: number;
  daily_target_minutes: number;
  subject_notes: string;
  updated_at: string;
}

export interface MasteryDimensionMetric {
  key: 'understanding' | 'application' | 'stability';
  label: string;
  score: number | null;
  sufficientData: boolean;
  sampleCount: number;
  formulaDescription: string;
  evidenceSources: string[];
  missingDataNotes: string[];
}

export interface RepeatedErrorAlertItem {
  id: string;
  alertType: 'same_knowledge_point' | 'same_error_reason' | 'relapse_after_correction';
  alertLabel: string;
  subject: string;
  title: string;
  count: number;
  detail: string;
  lastOccurredDate: string;
}

export interface DailyTrendPoint {
  date: string;
  minutes: number;
  inputMinutes: number;
  outputMinutes: number;
  deepStudyMinutes: number;
  practiceMinutes: number;
  reviewMinutes: number;
  mockExamMinutes: number;
  completedTasks: number;
  reviewAttempts: number;
}

export interface SubjectTimeDistribution {
  subject: string;
  minutes: number;
  inputMinutes: number;
  outputMinutes: number;
  sharePct: number;
  avgFocusScore: number | null;
}

export interface StudyAnalyticsResponse {
  days: number;
  sinceDate: string;
  today?: string;
  totalMinutes: number;
  dueTodayCount: number;
  overdueCount?: number;
  totalScheduleCount: number;
  taskStats: {
    total: number;
    completed: number;
    completionRatePct?: number;
  };
  dailyMinutes: Array<{ date: string; minutes: number }>;
  subjectMinutes: Array<{ subject: string; minutes: number }>;
  masteryDistribution: Record<MasteryLabel, number>;
  inputOutput?: {
    totalMinutes: number;
    inputMinutes: number;
    outputMinutes: number;
    deepStudyMinutes: number;
    practiceMinutes: number;
    reviewMinutes: number;
    mockExamMinutes: number;
    inputRatioPct: number;
    outputRatioPct: number;
    weeklyMinutes7d: number;
    weeklyTargetMinutes: number | null;
    weeklyCompletionPct: number | null;
  };
  trend7d?: DailyTrendPoint[];
  trend30d?: DailyTrendPoint[];
  subjectBreakdown?: SubjectTimeDistribution[];
  dimensions?: {
    understanding: MasteryDimensionMetric;
    application: MasteryDimensionMetric;
    stability: MasteryDimensionMetric;
    overallCompositeScore: number | null;
    overallSufficientData: boolean;
  };
  repeatedErrorAlerts?: RepeatedErrorAlertItem[];
  dataSufficiency?: {
    hasAnyData: boolean;
    hasSessions: boolean;
    hasReviewAttempts: boolean;
    hasDailyReviews: boolean;
    hasWrongOrWeakPoints: boolean;
    summaryNote: string;
  };
  goalConfig?: ExamGoalConfig | null;
  srsOverview?: SrsAnalyticsOverview | null;
  streakDays?: number;
  longestStreakDays?: number;
  heatmap180d?: Heatmap180dCell[];
}

export interface StudyQualityAiReport {
  sufficient_data: boolean;
  data_status_label: string;
  learningAnalyst: {
    summary: string;
    time_io_diagnosis: string;
    mastery_3d_diagnosis: string;
    evidence_citations: string[];
  };
  reviewScheduler: {
    schedule_pressure_note: string;
    priority_review_items: Array<{
      subject: string;
      knowledge_point: string;
      reason: string;
      recommended_mode: ReviewPracticeMode;
    }>;
  };
  studyPlanner: {
    alignment_with_goal: string;
    draft_disclaimer: string;
    unconfirmed_plan_draft: {
      plan_date: string;
      title: string;
      goal_summary: string;
      target_minutes: number;
      tasks: Array<{
        subject: string;
        title: string;
        task_type: StudyTaskType;
        planned_minutes: number;
        priority: number;
        notes: string;
      }>;
    } | null;
  };
}

export interface StudyQualityAiReportResponse {
  sufficient_data: boolean;
  usedProvider: string;
  analytics: StudyAnalyticsResponse;
  report: StudyQualityAiReport;
  savedReportId?: string | null;
}

export interface GoalGapSubjectRow {
  subject: string;
  target_score: number | null;
  study_minutes_30d: number;
  objective_accuracy_pct: number | null;
  wrong_mastered_pct: number | null;
  essay_avg_pct: number | null;
  sample_count: number;
  gap_status: string;
  feedback: string;
}

export interface GoalGapEvaluationReport {
  sufficient_data: boolean;
  data_status_label: string;
  positive_feedback: string;
  score_gap_summary: string;
  school_reference_note: string;
  reference_disclaimer: string;
  subject_gaps: GoalGapSubjectRow[];
  next_milestone_actions: string[];
  evidence_citations: string[];
}

export interface GoalGapEvaluationResponse {
  sufficient_data: boolean;
  usedProvider: string;
  webSearchUsed: boolean;
  webSources: WebSource[];
  goal: ExamGoalConfig;
  report: GoalGapEvaluationReport;
  savedReportId?: string | null;
}

export const STUDY_UI_LABELS = {
  planStatus: {
    active: '进行中',
    completed: '已完成',
    archived: '已归档',
  } as Record<StudyPlanStatus, string>,
  taskType: {
    study: '新学',
    review: '复习',
    practice: '刷题',
    mock_exam: '模考',
    summary: '总结',
  } as Record<StudyTaskType, string>,
  taskStatus: {
    pending: '待开始',
    in_progress: '进行中',
    completed: '已完成',
    skipped: '已跳过',
  } as Record<StudyTaskStatus, string>,
  sessionStatus: {
    running: '计时中',
    paused: '已暂停',
    completed: '已完成',
    aborted: '已中止',
  } as Record<StudySessionStatus, string>,
  activityType: {
    deep_study: '深度学习',
    review: '错题复习',
    practice: '专项刷题',
    mock_exam: '全真模考',
  } as Record<StudySessionActivityType, string>,
  scheduleStatus: {
    active: '待复习',
    paused: '已暂停',
    completed: '已完成',
    archived: '已归档',
  } as Record<ReviewScheduleStatus, string>,
  masteryLabel: {
    insufficient_data: '数据不足',
    not_mastered: '未掌握',
    unstable: '掌握不稳',
    fragile_application: '迁移薄弱',
    mastered: '已掌握',
  } as Record<MasteryLabel, string>,
  practiceMode: {
    original: '原题重做',
    variant: '变式迁移',
    recall: '回忆复述',
  } as Record<ReviewPracticeMode, string>,
  rating: {
    again: '完全忘记',
    hard: '比较吃力',
    good: '顺利想起',
    easy: '非常熟练',
    skipped: '已跳过',
  } as Record<ReviewRating, string>,
} as const;

// =============================================================================
// Stepwise SRS Phase 1: 知识点间隔重复记忆卡类型定义（与数据库列名 snake_case 对齐）
// =============================================================================

/** 知识点翻卡三档评分：忘了 / 模糊 / 记得 */
export type SrsRating = 'again' | 'hard' | 'good';

/** 知识点记忆卡调度状态机 */
export type SrsState = 'new' | 'learning' | 'review' | 'relearning';

/** 记忆卡题型分类 */
export type KnowledgeCardType = 'qa' | 'cloze' | 'contrast' | 'formula';

/** 记忆卡来源类型 */
export type KnowledgeCardSourceType =
  | 'manual'
  | 'material_ai'
  | 'wrong_question'
  | 'weak_point'
  | 'import';

/** 记忆卡生命周期状态 */
export type KnowledgeCardStatus = 'draft' | 'active' | 'suspended' | 'archived';

/** 知识点记忆卡记录（对应 public.knowledge_cards） */
export interface KnowledgeCard {
  id: string;
  user_id: string;
  subject: Subject;
  sub_module: string;
  chapter: string;
  card_type: KnowledgeCardType;
  front: string;
  back: string;
  hint: string;
  tags: string[];
  content_hash: string;
  source_type: KnowledgeCardSourceType;
  source_material_id: string | null;
  source_chunk_id: string | null;
  source_wrong_question_id: string | null;
  source_weak_point_id: string | null;
  source_excerpt: string;
  card_status: KnowledgeCardStatus;
  srs_state: SrsState;
  learning_step: number;
  ease_factor: number;
  interval_days: number;
  reps: number;
  lapses: number;
  is_leech: boolean;
  due_date: string;
  due_at: string;
  last_reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  /** 可选：前端/队列排序附带的实时记忆保持率估算 R(t) ∈ [0, 1] */
  estimated_retention?: number;
}

/** 知识点翻卡复习日志记录（对应 public.knowledge_card_reviews） */
export interface KnowledgeCardReview {
  id: string;
  user_id: string;
  card_id: string;
  subject: Subject;
  rating: SrsRating;
  prev_state: SrsState;
  next_state: SrsState;
  prev_interval_days: number;
  next_interval_days: number;
  elapsed_days: number;
  prev_ease: number;
  next_ease: number;
  duration_ms: number;
  study_date: string;
  client_review_id: string;
  reviewed_at: string;
}

/** 用户知识点 SRS 每日限额与偏好配置（存 user_metadata.knowledge_srs_prefs） */
export interface SrsPrefs {
  daily_new_limit: number;
  daily_review_limit: number;
  leech_threshold: number;
  mix_mode?: 'interleaved' | 'sequential';
}

/** 今日复习队列计数汇总 */
export interface SrsQueueCounts {
  due_learning: number;
  overdue_review: number;
  due_review: number;
  due_new: number;
  reviewed_today: number;
  new_introduced_today: number;
  total_in_queue: number;
  total_overdue: number;
}

/** GET /api/srs/queue 响应体 */
export interface SrsQueueResponse {
  today: string;
  cards: KnowledgeCard[];
  counts: SrsQueueCounts;
  prefs: SrsPrefs;
  has_more_review?: boolean;
  has_more_new?: boolean;
}

/** POST /api/srs/reviews 单条提交请求体 */
export interface SrsSubmitReviewPayload {
  card_id: string;
  rating: SrsRating;
  duration_ms?: number;
  client_review_id?: string;
  reviewed_at?: string;
}

/** 卡库章节树聚合节点（GET /api/srs/cards 统计用） */
export interface SrsChapterTreeNode {
  subject: Subject;
  sub_module: string;
  chapter: string;
  total: number;
  due: number;
  new_count: number;
  leech_count: number;
  mature_count: number;
}

// =============================================================================
// Stepwise SRS Phase 3: 督学站 / 每日复盘 / 学习分析联动类型定义
// =============================================================================

/** 每日复盘注入的单日 SRS 翻卡聚合统计 */
export interface SrsDailySummary {
  reviewedCount: number;
  againCount: number;
  hardCount: number;
  goodCount: number;
  totalDurationMin: number;
  leechHitCount: number;
}

/** 学习分析 srsOverview 中的分科卡片统计 */
export interface SrsAnalyticsSubjectItem {
  subject: string;
  active: number;
  mature: number;
  maturePct: number;
  due: number;
  leech: number;
  newCount: number;
}

/** 学习分析 srsOverview 中的顽固卡 Top 5 条目 */
export interface SrsAnalyticsTopLeechItem {
  id: string;
  subject: string;
  sub_module: string;
  chapter: string;
  front: string;
  lapses: number;
  reps: number;
  due_date: string;
}

/** GET /api/study/analytics 可选块 srsOverview（缺表或异常为 null） */
export interface SrsAnalyticsOverview {
  totalActive: number;
  matureCount: number;
  newCount: number;
  dueToday: number;
  leechCount: number;
  retention7d: number | null;
  retention30d: number | null;
  reviews7d: number;
  reviews30d: number;
  bySubject: SrsAnalyticsSubjectItem[];
  topLeeches: SrsAnalyticsTopLeechItem[];
}

// =============================================================================
// Batch 5: GAP-08 考纲热力矩阵 + GAP-10 打卡热力图与报告持久化
// =============================================================================

export type SyllabusHeatmapStatus = 'blind_spot' | 'weak' | 'stale' | 'solid' | 'normal';

export interface SyllabusHeatmapModuleItem {
  subject: Subject;
  subModule: string;
  status: SyllabusHeatmapStatus;
  questionCount: number;
  wrongCount: number;
  unmasteredWrongCount: number;
  weakPointCount: number;
  avgMastery: number | null;
  wrongRatePct: number | null;
  lastReviewedDate: string | null;
  daysSinceLastPractice: number | null;
  cardCount: number;
  matureCardCount: number;
}

export interface SyllabusHeatmapSubjectGroup {
  subject: Subject;
  colorTheme: SubjectColorTheme;
  modules: SyllabusHeatmapModuleItem[];
}

export interface SyllabusHeatmapResponse {
  today: string;
  subjects: SyllabusHeatmapSubjectGroup[];
  summary: {
    totalModules: number;
    blindSpotCount: number;
    weakCount: number;
    staleCount: number;
    solidCount: number;
    normalCount: number;
  };
}

export interface Heatmap180dCell {
  date: string;
  minutes: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export type StudyReportType = 'quality_weekly' | 'goal_gap';

export interface StudyReportRecord {
  id: string;
  user_id: string;
  report_type: StudyReportType;
  period_start: string | null;
  period_end: string | null;
  title: string;
  snapshot_json: Record<string, unknown>;
  report_json: Record<string, unknown>;
  created_at: string;
}



