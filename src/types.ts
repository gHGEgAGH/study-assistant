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
  created_at: string;
}


