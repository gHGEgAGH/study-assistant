import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Library,
  ListChecks,
  Loader2,
  Minus,
  Pause,
  Pencil,
  PenLine,
  Play,
  Plus,
  Printer,
  RotateCcw,
  ScrollText,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  ExamDifficulty,
  ExamGenPayload,
  ExamMode,
  ExamRecord,
  GlobalExamGenTask,
  GlobalPdfExportTask,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  ReviewStrategy,
  StudyMaterial,
  Subject,
  SubjectConfig,
  WrongQuestionRecord,
} from '../types';
import { apiFetch } from '../lib/api';
import { logManualStudySession } from '../lib/studyApi';
import {
  clampQuestionCounts,
  computeSmartQuestionCounts,
  getFullBookScopeDesc,
  getQuestionSpecsForSubject,
  getRealExamFullCounts,
  resolveExamDurationMin,
  sumQuestionCounts,
} from '../lib/examBlueprint';
import { MathText } from './MathText';
import {
  attachExamPrintContext,
  isCapacitorNativeWebView,
  printExamPaper,
} from '../lib/pdfExport';

interface ExamGeneratorTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  materials: StudyMaterial[];
  wrongQuestions: WrongQuestionRecord[];
  exams: ExamRecord[];
  activeExam: ExamRecord | null;
  activeQuestions: QuestionRecord[];
  examGenTask: GlobalExamGenTask | null;
  pdfExportTask: GlobalPdfExportTask | null;
  onOpenMaterialsTab?: () => void;
  onSelectExam: (examId: string) => Promise<void>;
  onStartGenerateExam: (payload: ExamGenPayload) => Promise<void>;
  onCancelGenerateExam: () => void;
  onRetryGenerateExam: () => void;
  onStartPdfExport: (
    element: HTMLElement,
    options: { examId: string; filename: string; headerText?: string }
  ) => Promise<void>;
  onDismissPdfExport?: () => void;
  onRenameExam: (examId: string, title: string) => Promise<void>;
  onBulkDeleteExams: (examIds: string[]) => Promise<void>;
  onDeleteExam: (examId: string) => Promise<void>;
  onMarkedWrongQuestions?: () => Promise<void>;
  onGoToGrader?: () => void;
  prefillRequest?: {
    subject: Subject;
    units: string;
    mode: ExamMode;
    seq: number;
  } | null;
}

const EXAM_MODES: Array<{ id: ExamMode; label: string }> = [
  { id: '单元测验', label: '单元测验' },
  { id: '错题回顾', label: '错题回顾' },
  { id: '全书考核', label: '全书考核' },
];

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const GRADING_DRAFT_STORAGE_PREFIX = 'day_in_day_out_grading_draft_v1_';
const CN_SECTION_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八'];

function extractOptionLetterForDraft(opt: string, idx: number): string {
  const m = opt.trim().match(/^([A-F])[\.\s、:：)）]/i);
  return m ? m[1].toUpperCase() : OPTION_LETTERS[idx] || String(idx + 1);
}

interface ExamSection {
  sectionIndex: number;
  qType: string;
  questions: QuestionRecord[];
  totalPoints: number;
  isUniformPoints: boolean;
  headerText: string;
  subNote?: string;
}

type AnswerSpaceMode = 'compact' | 'standard' | 'spacious';

const ANSWER_SPACE_OPTIONS: Array<{
  id: AnswerSpaceMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'compact',
    label: '纯卷紧凑',
    desc: '不留作答框，大题间保留清晰间距与淡分隔线，适合看屏或另配草稿纸',
  },
  {
    id: 'standard',
    label: '演草做题',
    desc: '常用打印档：解答/综合题预留 48–54mm 演草区（含图表大题约 44mm，尽量 2 题/页），选择题增加轻留白',
  },
  {
    id: 'spacious',
    label: '宽裕答题',
    desc: '综合题下方预留约 120mm 宽裕书写区（约 1 题/页），适合大段算法代码作答',
  },
];

function stripOptionPrefix(opt: string): string {
  return opt.trim().replace(/^\(?[A-F]\)?[\.\s、:：)）]+\s*/i, '');
}

function buildExamHeaderText(subject: string, title: string): string {
  const cleanSubj = (subject || '').trim();
  const cleanTitle = (title || '').trim();
  if (!cleanSubj) return cleanTitle;
  if (!cleanTitle) return cleanSubj;
  if (cleanTitle.toLowerCase().includes(cleanSubj.toLowerCase())) {
    return cleanTitle;
  }
  return `${cleanSubj} · ${cleanTitle}`;
}

function buildExamFilename(subject: string, title: string, suffix: string): string {
  const cleanSubj = (subject || '').trim();
  const cleanTitle = (title || '').trim();
  if (!cleanSubj || cleanTitle.toLowerCase().includes(cleanSubj.toLowerCase())) {
    return `${cleanTitle || cleanSubj || '模拟试卷'}${suffix}`;
  }
  return `${cleanSubj}_${cleanTitle}${suffix}`;
}

/**
 * Normalizes choice-question answer placeholder brackets `()` / `( )` / `（ ）` into uniform
 * full-width `（  ）` while strictly skipping fenced code blocks and inline math `$...$`.
 */
function normalizeChoiceStem(rawStem: string): string {
  if (!rawStem) return rawStem;
  const segments = rawStem.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(/[（(][\s\u3000]*[）)](?=\s*[。？！，、；：.,?!]?(\s|$|\n))/g, '（  ）');
    })
    .join('');
}

/**
 * Ensures fill-in-the-blank stems always render a visible blank underline `______`
 * even for stems ending directly with `为` / `=` / `则 $a=$。`.
 */
function normalizeFillStem(rawStem: string): string {
  const trimmed = String(rawStem || '').trim();
  if (!trimmed) return trimmed;
  if (/_{2,}/.test(trimmed) || /\\underline\b/.test(trimmed) || /[（(]\s{2,}[）)]/.test(trimmed)) {
    return trimmed;
  }
  const punctMatch = trimmed.match(/([。．.?？])$/);
  if (punctMatch) {
    return `${trimmed.slice(0, -1).trimEnd()} ______${punctMatch[1]}`;
  }
  return `${trimmed} ______`;
}

function estimateVisualWidth(rawOpt: string): number {
  const plain = rawOpt
    .replace(/\$\$[\s\S]*?\$\$/g, 'MMMMMMMMMM')
    .replace(/\$[^$\n]+\$/g, (m) => m.slice(1, -1).replace(/\\[a-zA-Z]+/g, 'x'))
    .replace(/[`*_]/g, '')
    .trim();
  let width = 0;
  for (const ch of plain) {
    width += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1 : 0.58;
  }
  return width;
}

function computeOptionColumns(options: string[]): 1 | 2 | 4 {
  if (!options || options.length === 0) return 2;
  const cleaned = options.map(stripOptionPrefix);
  const hasBlock = cleaned.some(
    (opt) =>
      opt.includes('\n') ||
      opt.includes('```') ||
      opt.includes('$$') ||
      opt.includes('|')
  );
  if (hasBlock) return 1;

  const maxWidth = cleaned.reduce((max, opt) => Math.max(max, estimateVisualWidth(opt)), 0);
  if (maxWidth <= 11 && cleaned.length >= 4) return 4;
  if (maxWidth <= 26) return 2;
  return 1;
}

function hasEmbeddedVisualBlock(stem: string): boolean {
  if (!stem) return false;
  if (/(?:```|~~~)\s*mermaid\b/i.test(stem)) return true;
  if (/!\[[^\]]*\]\([^)]+\)/.test(stem)) return true;
  // Detect Markdown table (header row with pipes followed by separator row)
  if (/\|[^\n]+\|\s*\n\s*\|?[\s:—–|-]{3,}\|/.test(stem)) return true;
  return false;
}

function getScratchSpaceSpec(
  qType: string,
  mode: AnswerSpaceMode,
  hasVisual: boolean
): { className: string; heightMm: number } {
  if (mode === 'spacious') {
    if (/作文|写作/.test(qType)) {
      return { className: 'min-h-[340px] print:min-h-[132mm]', heightMm: 132 };
    }
    return { className: 'min-h-[320px] print:min-h-[120mm]', heightMm: 120 };
  }
  // Default 'standard' (演草做题): Math 解答题 ~48mm, other text subjective ~54mm (2 per A4 page), table/Mermaid subjective ~44mm
  if (/小作文/.test(qType)) {
    return { className: 'min-h-[230px] print:min-h-[85mm]', heightMm: 85 };
  }
  if (/大作文|写作/.test(qType)) {
    return { className: 'min-h-[290px] print:min-h-[110mm]', heightMm: 110 };
  }
  if (hasVisual) {
    return { className: 'min-h-[145px] print:min-h-[44mm]', heightMm: 44 };
  }
  if (/解答/.test(qType)) {
    return { className: 'min-h-[155px] print:min-h-[48mm]', heightMm: 48 };
  }
  return { className: 'min-h-[170px] print:min-h-[54mm]', heightMm: 54 };
}

function getSectionSubNote(qType: string): string | undefined {
  if (/解答|证明|计算|分析|综合应用/.test(qType)) {
    return '解答应写出必要的文字说明、证明过程或演算步骤。';
  }
  if (/填空/.test(qType)) {
    return '请将最终结果填在对应题目的空白处。';
  }
  if (/作文|写作/.test(qType)) {
    return '请按题目要求规范作答，注意卷面整洁与字数要求。';
  }
  return undefined;
}

function groupQuestionsIntoSections(questions: QuestionRecord[]): ExamSection[] {
  if (questions.length === 0) return [];

  const grouped = new Map<string, QuestionRecord[]>();
  for (const q of questions) {
    const typeKey = (q.q_type || '综合题').trim();
    if (!grouped.has(typeKey)) {
      grouped.set(typeKey, []);
    }
    grouped.get(typeKey)!.push(q);
  }

  const sections: ExamSection[] = [];
  let idx = 0;
  for (const [qType, list] of grouped.entries()) {
    const cnNum = CN_SECTION_NUMS[idx] || String(idx + 1);
    const totalPoints = list.reduce((sum, item) => sum + (item.score_points || 0), 0);
    const firstNum = list[0].q_num;
    const lastNum = list[list.length - 1].q_num;
    const firstPts = list[0].score_points || 0;
    const isUniformPoints = list.every((item) => (item.score_points || 0) === firstPts);

    let headerText = '';
    if (list.length === 1) {
      headerText = `${cnNum}、${qType}（第 ${firstNum} 题，共 ${totalPoints} 分）`;
    } else if (isUniformPoints) {
      headerText = `${cnNum}、${qType}：${firstNum}～${lastNum} 小题，每小题 ${firstPts} 分，共 ${totalPoints} 分。`;
    } else {
      headerText = `${cnNum}、${qType}：${firstNum}～${lastNum} 小题，共 ${totalPoints} 分。`;
    }

    sections.push({
      sectionIndex: idx,
      qType,
      questions: list,
      totalPoints,
      isUniformPoints,
      headerText,
      subNote: getSectionSubNote(qType),
    });
    idx += 1;
  }

  return sections;
}

interface MockExamTimerProps {
  token: string;
  subject: string;
  durationMin: number;
  resetKey: string;
  pauseSignal: number;
}

const MockExamTimerInner: React.FC<MockExamTimerProps> = ({
  token,
  subject,
  durationMin,
  resetKey,
  pauseSignal,
}) => {
  const [timerRunning, setTimerRunning] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  // 计入今日模考时长提交状态
  const [loggingSession, setLoggingSession] = useState(false);
  const [loggedMinutes, setLoggedMinutes] = useState<number | null>(null);
  const [logError, setLogError] = useState('');

  useEffect(() => {
    setTimerRunning(false);
    setElapsedSeconds(0);
    setLoggedMinutes(null);
    setLogError('');
  }, [resetKey]);

  useEffect(() => {
    if (pauseSignal > 0) {
      setTimerRunning(false);
    }
  }, [pauseSignal]);

  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  // 将本次模考计时写入今日学习时长（不足 1 分钟按 1 分钟计入）
  const handleLogMockExamDuration = async () => {
    if (loggingSession || loggedMinutes !== null || elapsedSeconds <= 0) return;
    const minutes = Math.max(1, Math.round(elapsedSeconds / 60));
    setLoggingSession(true);
    setLogError('');
    try {
      await logManualStudySession(token, {
        subject: subject || '综合备考',
        activity_type: 'mock_exam',
        title: '全真模考计时',
        duration_minutes: minutes,
      });
      setLoggedMinutes(minutes);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '计入今日模考时长失败，请重试');
    } finally {
      setLoggingSession(false);
    }
  };

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <div className="min-h-[42px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-mono tabular-nums">
        <Clock className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
        <span className="text-[var(--text-primary)] font-semibold">
          {String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:
          {String(elapsedSeconds % 60).padStart(2, '0')}
        </span>
        <span className="text-[11px] text-[var(--text-muted)]">/{durationMin}m</span>
        <button
          type="button"
          onClick={() => setTimerRunning((r) => !r)}
          aria-label={timerRunning ? '暂停计时' : '开始计时'}
          className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--accent-text)]"
        >
          {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
        </button>
        {elapsedSeconds > 0 && (
          <button
            type="button"
            onClick={() => {
              setTimerRunning(false);
              setElapsedSeconds(0);
              setLoggedMinutes(null);
              setLogError('');
            }}
            aria-label="重置计时"
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        )}
      </div>

      {((elapsedSeconds > 0 && !timerRunning) || loggedMinutes !== null) && (
        <button
          type="button"
          disabled={loggingSession || loggedMinutes !== null}
          onClick={() => void handleLogMockExamDuration()}
          title={
            loggedMinutes !== null
              ? `本次模考已计入 ${loggedMinutes} 分钟`
              : elapsedSeconds < 60
              ? '不足 1 分钟将按 1 分钟计入今日模考时长'
              : `将本次 ${Math.max(1, Math.round(elapsedSeconds / 60))} 分钟计入今日模考时长`
          }
          className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-60 ${
            loggedMinutes !== null
              ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
              : 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:opacity-90'
          }`}
        >
          {loggingSession ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>计入中...</span>
            </>
          ) : loggedMinutes !== null ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>已计入 {loggedMinutes} 分钟</span>
            </>
          ) : (
            <>
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>计入今日模考时长</span>
            </>
          )}
        </button>
      )}

      {logError && (
        <span className="text-[11px] text-red-600 dark:text-red-400">{logError}</span>
      )}
    </div>
  );
};

const MockExamTimer = React.memo(MockExamTimerInner);
MockExamTimer.displayName = 'MockExamTimer';

export const ExamGeneratorTab: React.FC<ExamGeneratorTabProps> = ({
  token,
  config,
  subjects,
  materials,
  wrongQuestions,
  exams,
  activeExam,
  activeQuestions,
  examGenTask,
  pdfExportTask,
  onOpenMaterialsTab,
  onSelectExam,
  onStartGenerateExam,
  onCancelGenerateExam,
  onRetryGenerateExam,
  onStartPdfExport,
  onDismissPdfExport,
  onRenameExam,
  onBulkDeleteExams,
  onDeleteExam,
  onMarkedWrongQuestions,
  onGoToGrader,
  prefillRequest,
}) => {
  const paperRef = useRef<HTMLElement>(null);

  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  // Exam Generation States
  const [subject, setSubject] = useState<Subject>(() => enabledSubjectNames[0] || '数学一');
  const [units, setUnits] = useState('');
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([]);
  const [mode, setMode] = useState<ExamMode>('单元测验');
  const [difficulty, setDifficulty] = useState<ExamDifficulty>('强化');
  const [durationMin, setDurationMin] = useState(90);
  const [allocationMode, setAllocationMode] = useState<'auto' | 'custom'>('auto');
  const [customCounts, setCustomCounts] = useState<Record<string, number>>(() =>
    computeSmartQuestionCounts({
      subject: enabledSubjectNames[0] || '数学一',
      durationMin: 90,
      mode: '单元测验',
      subjectConfigs: subjects,
    })
  );
  const [reviewStrategy, setReviewStrategy] = useState<ReviewStrategy>('original');
  const [selectedWrongIds, setSelectedWrongIds] = useState<string[]>([]);
  const [useWeb, setUseWeb] = useState(true);
  const [usePastExams, setUsePastExams] = useState(false);
  const [pastExamYearsInput, setPastExamYearsInput] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [deletingExam, setDeletingExam] = useState(false);
  const [confirmDeleteCurrent, setConfirmDeleteCurrent] = useState(false);
  const [genError, setGenError] = useState('');

  // Inline Exam Title Editing States
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleError, setTitleError] = useState('');

  // Batch Exam Manager States
  const [batchManageOpen, setBatchManageOpen] = useState(false);
  const [batchSelectedExamIds, setBatchSelectedExamIds] = useState<string[]>([]);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [bulkDeletingExams, setBulkDeletingExams] = useState(false);
  const [batchNotice, setBatchNotice] = useState('');
  const [batchError, setBatchError] = useState('');

  // Paper View, PDF Export & Bulk Wrong-Book Marking States
  const [showAnswers, setShowAnswers] = useState(false);
  const [answerSpaceMode, setAnswerSpaceMode] = useState<AnswerSpaceMode>('standard');
  const [preparingPrint, setPreparingPrint] = useState(false);
  const [showPrintTip, setShowPrintTip] = useState(false);
  const isNativeWebView = useMemo(() => isCapacitorNativeWebView(), []);
  const [selectedPracticeOptions, setSelectedPracticeOptions] = useState<Record<string, number>>(
    {}
  );
  const [selectedMarkQuestionIds, setSelectedMarkQuestionIds] = useState<string[]>([]);
  const [markingWrongs, setMarkingWrongs] = useState(false);
  const [quickMarkingId, setQuickMarkingId] = useState<string | null>(null);
  const [markNotice, setMarkNotice] = useState('');
  const [markError, setMarkError] = useState('');
  // Batch 2：可选配套 A4 空白答题卡 PDF 模板导出
  const [exportingAnswerSheet, setExportingAnswerSheet] = useState(false);
  const answerSheetRef = useRef<HTMLDivElement>(null);

  // Instant objective MCQ self-check & signal to pause isolated mock-exam timer
  const [timerPauseSignal, setTimerPauseSignal] = useState(0);
  const [mcqChecked, setMcqChecked] = useState(false);
  const lastPrefillSeqRef = useRef<number>(0);

  // GAP-08：从学习分析考纲热力矩阵跳转预填科目 + 考纲模块 + 单元测验模式
  useEffect(() => {
    if (!prefillRequest || prefillRequest.seq === lastPrefillSeqRef.current) return;
    lastPrefillSeqRef.current = prefillRequest.seq;
    const nextSubject = enabledSubjectNames.includes(prefillRequest.subject)
      ? prefillRequest.subject
      : enabledSubjectNames[0] || prefillRequest.subject;
    const nextMode: ExamMode = prefillRequest.mode || '单元测验';
    setSubject(nextSubject);
    setMode(nextMode);
    setUnits(prefillRequest.units || '');
    setSelectedMaterialIds([]);
    setSelectedWrongIds([]);
    setCustomCounts(
      computeSmartQuestionCounts({
        subject: nextSubject,
        durationMin,
        mode: nextMode,
        units: prefillRequest.units || '',
        subjectConfigs: subjects,
      })
    );
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [prefillRequest, enabledSubjectNames, durationMin, subjects]);

  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(activeExam?.title || '');
    setTitleError('');
    setConfirmDeleteCurrent(false);
    setMcqChecked(false);
  }, [activeExam?.id, activeExam?.title]);

  // Also scope native Ctrl+P / Cmd+P when viewing an exam paper
  useEffect(() => {
    if (!activeExam) return;
    let detachNativePrint: (() => void) | null = null;
    const onBeforePrint = () => {
      if (document.body.classList.contains('printing-exam')) return;
      const suffix = showAnswers ? '_含答案解析' : '_纯试卷';
      detachNativePrint = attachExamPrintContext({
        title: buildExamFilename(activeExam.subject, activeExam.title, suffix),
        runningHeader: buildExamHeaderText(activeExam.subject, activeExam.title),
      });
    };
    const onAfterPrint = () => {
      detachNativePrint?.();
      detachNativePrint = null;
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      detachNativePrint?.();
    };
  }, [activeExam, showAnswers]);

  useEffect(() => {
    setBatchSelectedExamIds((prev) => prev.filter((id) => exams.some((e) => e.id === id)));
  }, [exams]);

  useEffect(() => {
    if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(subject)) {
      const nextSubj = enabledSubjectNames[0];
      setSubject(nextSubj);
      setSelectedMaterialIds([]);
      setSelectedWrongIds([]);
      setCustomCounts(
        computeSmartQuestionCounts({
          subject: nextSubj,
          durationMin,
          mode,
          units,
          subjectConfigs: subjects,
        })
      );
    }
  }, [enabledSubjectNames, subject, durationMin, mode, units, subjects]);

  const generating = examGenTask?.status === 'running';
  const exportingPdf = pdfExportTask?.status === 'running';

  const subjectMaterials = materials.filter((m) => m.subject === subject);
  const subjectWrongQuestions = wrongQuestions.filter((w) => w.subject === subject);
  const typeSpecs = getQuestionSpecsForSubject(subject, subjects);
  const effectiveDifficulty: ExamDifficulty = mode === '全书考核' ? '真题' : difficulty;
  const smartCounts = computeSmartQuestionCounts({
    subject,
    durationMin,
    mode,
    units,
    subjectConfigs: subjects,
  });
  const activeCounts =
    allocationMode === 'custom'
      ? clampQuestionCounts(subject, customCounts, subjects)
      : smartCounts;
  const totalSelectedCount = sumQuestionCounts(activeCounts);
  const estimatedPoints = typeSpecs.reduce(
    (sum, spec) => sum + (activeCounts[spec.key] || 0) * spec.defaultPoints,
    0
  );

  const examSections = useMemo(
    () => groupQuestionsIntoSections(activeQuestions),
    [activeQuestions]
  );
  const totalPaperPoints = useMemo(
    () => activeQuestions.reduce((sum, q) => sum + (q.score_points || 0), 0),
    [activeQuestions]
  );
  const displayDurationMin = useMemo(() => {
    if (!activeExam) return 90;
    const rawDur = Number(activeExam.duration_min) || 90;
    if (rawDur >= 150) return rawDur;
    if (totalPaperPoints >= 150 || activeExam.mode === '全书考核') {
      return 180;
    }
    return rawDur;
  }, [activeExam, totalPaperPoints]);

  const mcqEvalSummary = useMemo(() => {
    const objectiveQuestions = activeQuestions.filter(
      (q) => Array.isArray(q.options_json) && q.options_json.length > 0
    );
    const answered = objectiveQuestions.filter((q) => selectedPracticeOptions[q.id] !== undefined);
    const wrongIds: string[] = [];
    let correctCount = 0;
    let earnedPoints = 0;

    for (const q of answered) {
      const selIdx = selectedPracticeOptions[q.id];
      const selLetter = OPTION_LETTERS[selIdx] || '';
      const rawAns = String(q.answer || '').trim();
      const letterMatch = rawAns.match(/^([A-F])\b/i) || rawAns.match(/\b([A-F])\b/i);
      const expectedLetter = letterMatch ? letterMatch[1].toUpperCase() : '';
      const optText = stripOptionPrefix(q.options_json?.[selIdx] || '').toLowerCase();
      const isCorrect = expectedLetter
        ? selLetter === expectedLetter
        : optText.includes(rawAns.toLowerCase()) || rawAns.toLowerCase().includes(optText);
      if (isCorrect) {
        correctCount += 1;
        earnedPoints += Number(q.score_points) || 0;
      } else {
        wrongIds.push(q.id);
      }
    }

    return {
      totalObjective: objectiveQuestions.length,
      answeredCount: answered.length,
      correctCount,
      earnedPoints,
      wrongIds,
    };
  }, [activeQuestions, selectedPracticeOptions]);

  const toggleMaterial = (id: string) => {
    setSelectedMaterialIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubjectSwitch = (nextSubject: Subject) => {
    setSubject(nextSubject);
    setSelectedMaterialIds([]);
    setSelectedWrongIds([]);
    setCustomCounts(
      computeSmartQuestionCounts({
        subject: nextSubject,
        durationMin,
        mode,
        units,
        subjectConfigs: subjects,
      })
    );
  };

  const handleModeSwitch = (nextMode: ExamMode) => {
    setMode(nextMode);
    if (nextMode === '全书考核') {
      setDifficulty('真题');
      setDurationMin(180);
      setCustomCounts(
        computeSmartQuestionCounts({
          subject,
          durationMin: 180,
          mode: '全书考核',
          subjectConfigs: subjects,
        })
      );
    } else {
      const nextDur = durationMin === 180 ? 90 : durationMin;
      if (durationMin === 180) setDurationMin(90);
      setCustomCounts(
        computeSmartQuestionCounts({
          subject,
          durationMin: nextDur,
          mode: nextMode,
          units,
          subjectConfigs: subjects,
        })
      );
    }
  };

  const handleCountChange = (key: string, nextVal: number, max: number) => {
    const safeVal = Number.isFinite(nextVal) ? Math.max(0, Math.min(max, Math.round(nextVal))) : 0;
    setCustomCounts((prev) => ({
      ...prev,
      [key]: safeVal,
    }));
  };

  const toggleWrongSelection = (id: string) => {
    setSelectedWrongIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectUnmasteredWrongs = () => {
    const unmastered = subjectWrongQuestions
      .filter((w) => w.mastery_status !== '已掌握')
      .map((w) => w.id);
    setSelectedWrongIds(
      unmastered.length > 0 ? unmastered : subjectWrongQuestions.map((w) => w.id)
    );
  };

  const syncPracticeOptionsToGradingDraft = useCallback(
    (optionsMap: Record<string, number>, syncCloud = false) => {
      if (!activeExam?.id) return;
      const entriesToSync = Object.entries(optionsMap);
      if (entriesToSync.length === 0) return;

      const storageKey = `${GRADING_DRAFT_STORAGE_PREFIX}${activeExam.id}`;
      let existing: {
        focusedQuestionId?: string;
        checkedIds?: string[];
        entries?: Record<
          string,
          {
            selectedOptionIdx: number | null;
            answerText: string;
            imagePreview?: string;
            imageBase64?: string;
            imageMime?: string;
          }
        >;
        results?: Record<string, unknown>;
      } = {};

      try {
        const raw = sessionStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            existing = parsed;
          }
        }
      } catch {
        // Ignore malformed local draft
      }

      const nextEntries = { ...(existing.entries || {}) };
      const checkedSet = new Set<string>(
        Array.isArray(existing.checkedIds) ? existing.checkedIds : []
      );
      let firstSyncedQId = existing.focusedQuestionId || '';

      for (const [qId, optIdx] of entriesToSync) {
        const q = activeQuestions.find((item) => item.id === qId);
        if (!q || !Array.isArray(q.options_json) || !q.options_json[optIdx]) continue;
        const letter = extractOptionLetterForDraft(q.options_json[optIdx], optIdx);
        const prevEntry = nextEntries[qId];
        nextEntries[qId] = {
          ...(prevEntry || {}),
          selectedOptionIdx: optIdx,
          answerText: `选择 ${letter}`,
        };
        checkedSet.add(qId);
        if (!firstSyncedQId) firstSyncedQId = qId;
      }

      const nextDraft = {
        focusedQuestionId: firstSyncedQId,
        checkedIds: Array.from(checkedSet),
        entries: nextEntries,
        results: existing.results || {},
      };

      try {
        sessionStorage.setItem(storageKey, JSON.stringify(nextDraft));
      } catch {
        // Ignore sessionStorage quota issues
      }

      if (syncCloud && token) {
        const cloudSafeEntries: Record<
          string,
          { selectedOptionIdx: number | null; answerText: string }
        > = {};
        for (const [qId, item] of Object.entries(nextEntries)) {
          cloudSafeEntries[qId] = {
            selectedOptionIdx: item.selectedOptionIdx,
            answerText: item.answerText,
          };
        }
        void apiFetch('/api/grading-drafts', token, {
          method: 'PUT',
          body: JSON.stringify({
            examId: activeExam.id,
            draft: {
              focusedQuestionId: nextDraft.focusedQuestionId,
              checkedIds: nextDraft.checkedIds,
              entries: cloudSafeEntries,
              results: nextDraft.results,
            },
          }),
        }).catch(() => {});
      }
    },
    [activeExam?.id, activeQuestions, token]
  );

  // GAP-09 残项：试卷预览页点选的选择题实时同步到批改草稿，确保无论从哪切换批改页都不丢答案
  useEffect(() => {
    if (Object.keys(selectedPracticeOptions).length > 0) {
      syncPracticeOptionsToGradingDraft(selectedPracticeOptions, false);
    }
  }, [selectedPracticeOptions, syncPracticeOptionsToGradingDraft]);

  const handleExportAnswerSheetPdf = async () => {
    if (!activeExam || activeQuestions.length === 0 || exportingAnswerSheet) return;
    setExportingAnswerSheet(true);
    setGenError('');
    try {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      if (!answerSheetRef.current) {
        throw new Error('答题卡模板容器未就绪，请重试。');
      }
      const { exportExamElementToPdf } = await import('../lib/pdfExport');
      const safeTitle = (activeExam.title || activeExam.subject || '模拟试卷')
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim()
        .slice(0, 60);
      await exportExamElementToPdf(answerSheetRef.current, {
        filename: `${safeTitle}_A4答题卡模板`,
        headerText: `${activeExam.title} · A4 配套答题卡`,
      });
    } catch (err) {
      setGenError(err instanceof Error ? err.message : '生成答题卡 PDF 模板失败');
    } finally {
      setExportingAnswerSheet(false);
    }
  };

  const handleToggleOption = (questionId: string, idx: number) => {
    setSelectedPracticeOptions((prev) => {
      if (prev[questionId] === idx) {
        const next = { ...prev };
        delete next[questionId];
        return next;
      }
      return { ...prev, [questionId]: idx };
    });
  };

  const runGenerateExam = async () => {
    setGenError('');

    if (mode === '错题回顾' && subjectWrongQuestions.length === 0) {
      setGenError(`当前科目「${subject}」暂无历史错题记录，请先在「作答批改」归档错题后再回顾。`);
      return;
    }

    if (
      allocationMode === 'custom' &&
      totalSelectedCount <= 0 &&
      !(mode === '错题回顾' && reviewStrategy === 'original' && selectedWrongIds.length > 0)
    ) {
      setGenError('请至少将一种题型的数量设为 1 以上，或切换为智能生成题量。');
      return;
    }

    const payloadUnits =
      mode === '全书考核'
        ? getFullBookScopeDesc(subject, subjects)
        : units.trim() || (mode === '错题回顾' ? '历史错题回顾' : '');

    setSelectedPracticeOptions({});
    setShowAnswers(false);

    const parsedPastYears = pastExamYearsInput
      .split(/[,，、\s]+/)
      .map((s) => Number(s.trim()))
      .filter((y) => Number.isInteger(y) && y >= 1995 && y <= 2035);

    const allowPastExamRef = !(mode === '错题回顾' && reviewStrategy === 'original') && usePastExams;

    const effectiveDurationMin = resolveExamDurationMin({
      subject,
      mode,
      counts: activeCounts,
      requestedDurationMin: durationMin,
      subjectConfigs: subjects,
    });

    await onStartGenerateExam({
      subject,
      units: payloadUnits,
      materialIds: selectedMaterialIds.length > 0 ? selectedMaterialIds : undefined,
      durationMin: effectiveDurationMin,
      difficulty: effectiveDifficulty,
      allocationMode,
      questionCounts: activeCounts,
      useWeb: mode === '错题回顾' && reviewStrategy === 'original' ? false : useWeb,
      usePastExams: allowPastExamRef,
      pastExamYears: allowPastExamRef && parsedPastYears.length > 0 ? parsedPastYears : undefined,
      mode,
      reviewStrategy: mode === '错题回顾' ? reviewStrategy : undefined,
      wrongQuestionIds:
        mode === '错题回顾' && selectedWrongIds.length > 0 ? selectedWrongIds : undefined,
      providerChoice,
    });
  };

  const handleGenerateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    await runGenerateExam();
  };

  const handleDeleteCurrentExam = async (examId: string) => {
    setDeletingExam(true);
    try {
      await onDeleteExam(examId);
      setConfirmDeleteCurrent(false);
    } finally {
      setDeletingExam(false);
    }
  };

  const handleStartEditTitle = () => {
    if (!activeExam) return;
    setTitleDraft(activeExam.title);
    setTitleError('');
    setEditingTitle(true);
  };

  const handleSaveTitle = async () => {
    if (!activeExam) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleError('试卷大标题不能为空');
      return;
    }
    if (trimmed === activeExam.title) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    setTitleError('');
    try {
      await onRenameExam(activeExam.id, trimmed);
      setEditingTitle(false);
    } catch (err) {
      setTitleError(err instanceof Error ? err.message : '重命名失败，请重试');
    } finally {
      setSavingTitle(false);
    }
  };

  const toggleBatchSelectExam = (examId: string) => {
    setConfirmBatchDelete(false);
    setBatchSelectedExamIds((prev) =>
      prev.includes(examId) ? prev.filter((id) => id !== examId) : [...prev, examId]
    );
  };

  const handleToggleSelectAllExams = () => {
    setConfirmBatchDelete(false);
    if (batchSelectedExamIds.length === exams.length) {
      setBatchSelectedExamIds([]);
    } else {
      setBatchSelectedExamIds(exams.map((e) => e.id));
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (batchSelectedExamIds.length === 0) return;
    setBulkDeletingExams(true);
    setBatchError('');
    setBatchNotice('');
    try {
      const targetCount = batchSelectedExamIds.length;
      await onBulkDeleteExams(batchSelectedExamIds);
      setBatchSelectedExamIds([]);
      setConfirmBatchDelete(false);
      setBatchNotice(`已批量删除 ${targetCount} 份试卷并级联清理关联试题与草稿。`);
      if (exams.length <= targetCount) {
        setBatchManageOpen(false);
      }
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : '批量删除失败，请重试');
    } finally {
      setBulkDeletingExams(false);
    }
  };

  const handlePrintPdf = async () => {
    if (!paperRef.current || !activeExam || preparingPrint) return;
    setShowPrintTip(true);
    setPreparingPrint(true);
    try {
      const suffix = showAnswers ? '_含答案解析' : '_纯试卷';
      await printExamPaper(paperRef.current, {
        title: buildExamFilename(activeExam.subject, activeExam.title, suffix),
        runningHeader: buildExamHeaderText(activeExam.subject, activeExam.title),
      });
    } finally {
      setPreparingPrint(false);
    }
  };

  const handleClientPdfDownload = async () => {
    if (!paperRef.current || !activeExam) return;
    const suffix = showAnswers ? '_含答案解析' : '_纯试卷';
    await onStartPdfExport(paperRef.current, {
      examId: activeExam.id,
      filename: buildExamFilename(activeExam.subject, activeExam.title, suffix),
      headerText: buildExamHeaderText(activeExam.subject, activeExam.title),
    });
  };

  const toggleMarkQuestion = (qId: string) => {
    setSelectedMarkQuestionIds((prev) =>
      prev.includes(qId) ? prev.filter((id) => id !== qId) : [...prev, qId]
    );
  };

  const handleBulkMarkWrongQuestions = async () => {
    if (!activeExam || selectedMarkQuestionIds.length === 0) return;
    setMarkingWrongs(true);
    setMarkError('');
    setMarkNotice('');
    try {
      const res = await apiFetch<{ addedCount: number; skippedCount: number }>(
        '/api/wrong-questions/bulk-from-exam',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            examId: activeExam.id,
            questionIds: selectedMarkQuestionIds,
            errorReason: '纸质作答直接标错',
          }),
        }
      );
      setSelectedMarkQuestionIds([]);
      setMarkNotice(
        res.addedCount > 0
          ? `已将 ${res.addedCount} 道题免填答案直接加入错题本（自动带出科目与考点标签）${
              res.skippedCount > 0 ? `，跳过 ${res.skippedCount} 道已存在错题` : ''
            }。`
          : `选中的 ${res.skippedCount} 道题此前已存在于错题本中。`
      );
      if (onMarkedWrongQuestions) {
        await onMarkedWrongQuestions();
      }
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : '批量加入错题本失败');
    } finally {
      setMarkingWrongs(false);
    }
  };

  const handleQuickMarkSingleQuestion = async (questionId: string, qNum: number) => {
    if (!activeExam) return;
    setQuickMarkingId(questionId);
    setMarkError('');
    setMarkNotice('');
    try {
      const res = await apiFetch<{ addedCount: number; skippedCount: number }>(
        '/api/wrong-questions/bulk-from-exam',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            examId: activeExam.id,
            questionIds: [questionId],
            errorReason: '纸质作答直接标错',
          }),
        }
      );
      setSelectedMarkQuestionIds((prev) => prev.filter((id) => id !== questionId));
      setMarkNotice(
        res.addedCount > 0
          ? `第 ${qNum} 题已免填答案直接加入错题本，可在「错题本」中补充解题思路获取 AI 诊断。`
          : `第 ${qNum} 题此前已收录在错题本中。`
      );
      if (onMarkedWrongQuestions) {
        await onMarkedWrongQuestions();
      }
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : '加入错题本失败');
    } finally {
      setQuickMarkingId(null);
    }
  };

  return (
    <div className="exam-print-layout grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
      {/* Left Column: Exam Parameters */}
      <div className="lg:col-span-5 space-y-6 no-print">
        <section className="academic-card rounded-2xl p-6 sm:p-7">
          <form onSubmit={handleGenerateExam} className="space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  阶段模拟卷定制
                </h2>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  自动结合资料库检索命题 + 分科考纲隔离与审题验算
                </p>
              </div>
              {onOpenMaterialsTab && (
                <button
                  type="button"
                  onClick={onOpenMaterialsTab}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline whitespace-nowrap shrink-0"
                >
                  <Library className="w-3.5 h-3.5" />
                  资料库 ({materials.length})
                </button>
              )}
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-[var(--text-secondary)]">目标科目</label>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                {enabledSubjectNames.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSubjectSwitch(s)}
                    className={`flex-1 min-w-[76px] py-2 px-2.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                      subject === s
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-[var(--text-secondary)]">测验模式</label>
              <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                {EXAM_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleModeSwitch(m.id)}
                    className={`flex-1 py-2 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                      mode === m.id
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Full-Book Real-Exam Calibration Notice */}
            {mode === '全书考核' && (
              <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                <div className="text-xs font-semibold text-[var(--accent-text)]">
                  全书考核 · 对标考研真题标准
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-[1.7]">
                  {getFullBookScopeDesc(subject, subjects)}。无需手动填写局部范围，系统将跨章节抽取全书知识体系并锁定「真题模拟」难度出题。
                </p>
              </div>
            )}

            {/* Wrong-Question Review Mode Controls */}
            {mode === '错题回顾' && (
              <div className="p-4 rounded-xl academic-subtle space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    错题回顾配置（{subject} · 共{' '}
                    <span className="font-mono tabular-nums">
                      {subjectWrongQuestions.length}
                    </span>{' '}
                    道历史错题）
                  </span>
                </div>

                <div className="flex items-center gap-1 p-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl">
                  <button
                    type="button"
                    onClick={() => setReviewStrategy('original')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      reviewStrategy === 'original'
                        ? 'bg-[var(--accent)] text-white shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    原题重做（历史原题）
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewStrategy('variant')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      reviewStrategy === 'variant'
                        ? 'bg-[var(--accent)] text-white shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    同源变式重做
                  </button>
                </div>

                {subjectWrongQuestions.length === 0 ? (
                  <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                    当前科目「{subject}」暂无历史错题记录。请先在「作答批改」中完成一次作答批改，未满分题目会自动归档到这里供回顾重做。
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--text-muted)]">
                        勾选指定错题（不选则按下方题量优先抽取待巩固错题）
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={selectUnmasteredWrongs}
                          className="text-[var(--accent-text)] hover:underline font-medium"
                        >
                          全选待巩固
                        </button>
                        {selectedWrongIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedWrongIds([])}
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            清空
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                      {subjectWrongQuestions.map((wq) => {
                        const checked = selectedWrongIds.includes(wq.id);
                        return (
                          <label
                            key={wq.id}
                            className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                              checked
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleWrongSelection(wq.id)}
                              className="mt-0.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                                {wq.questions?.knowledge_point || wq.unit_tag || '错题记录'}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span>{wq.questions?.q_type || '综合题'}</span>
                                <span aria-hidden="true">·</span>
                                <span>{wq.mastery_status}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  {wq.score}/{wq.max_score} 分
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">{wq.error_reason}</span>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode !== '全书考核' && (
              <div className="space-y-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  考查单元与核心考点范围（选填，留空默认按全书已入库全部内容）
                </label>
                <input
                  type="text"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                  placeholder={
                    mode === '错题回顾'
                      ? '选填：留空则覆盖所选历史错题考点'
                      : '留空即默认覆盖全书已入库全部内容；填写后可限定具体单元如：中值定理 / 线性表与栈 / 机构自由度'
                  }
                  className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                />
              </div>
            )}

            {/* Compact Reference Book Scope Picker (managed in 资料库管理) */}
            {subjectMaterials.length > 0 && !(mode === '错题回顾' && reviewStrategy === 'original') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[var(--text-secondary)]">
                    指定参考教辅书目（选填，不勾默认检索本科全部）
                  </span>
                  {selectedMaterialIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedMaterialIds([])}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      恢复全选
                    </button>
                  )}
                </div>
                <div className="max-h-32 overflow-y-auto border border-[var(--border-subtle)] rounded-xl divide-y divide-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                  {subjectMaterials.map((mat) => {
                    const checked = selectedMaterialIds.includes(mat.id);
                    const title = mat?.book_name || mat?.filename || '未命名资料';
                    return (
                      <label
                        key={mat.id}
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5 cursor-pointer hover:bg-[var(--bg-surface)] transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMaterial(mat.id)}
                            className="rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
                          />
                          <span className="text-xs text-[var(--text-primary)] truncate">{title}</span>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                          {mat.chunk_count} 块
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">难度梯度</label>
                {mode === '全书考核' ? (
                  <div className="px-3.5 py-2.5 text-sm academic-subtle rounded-xl text-[var(--text-primary)] font-medium">
                    真题模拟（固定对标）
                  </div>
                ) : (
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as ExamDifficulty)}
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                  >
                    <option value="基础">基础巩固</option>
                    <option value="强化">强化综合</option>
                    <option value="真题">真题模拟</option>
                  </select>
                )}
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  作答时长（<span className="font-mono tabular-nums">{durationMin}</span> 分钟）
                </label>
                <input
                  type="range"
                  min={30}
                  max={180}
                  step={15}
                  value={durationMin}
                  onChange={(e) => setDurationMin(Number(e.target.value))}
                  className="w-full accent-[var(--accent)] mt-2.5"
                />
              </div>
            </div>

            {/* Per-Type Real Exam Question Allocation */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  分题型题量设置（对齐真题上限）
                </label>
                <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                  共 {totalSelectedCount} 项 · 约 {estimatedPoints} 分
                </span>
              </div>

              <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                <button
                  type="button"
                  onClick={() => setAllocationMode('auto')}
                  className={`flex-1 py-2 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                    allocationMode === 'auto'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  智能生成适合题量
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomCounts(activeCounts);
                    setAllocationMode('custom');
                  }}
                  className={`flex-1 py-2 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                    allocationMode === 'custom'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  自定义各题型数量
                </button>
              </div>

              {allocationMode === 'auto' ? (
                <div className="p-3.5 rounded-xl academic-subtle space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--text-secondary)]">
                      已按 <span className="font-mono tabular-nums">{durationMin}</span> 分钟与真题比例智能配比：
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomCounts(smartCounts);
                        setAllocationMode('custom');
                      }}
                      className="text-[var(--accent-text)] hover:underline font-medium shrink-0"
                    >
                      微调题量
                    </button>
                  </div>
                  <div className="text-xs text-[var(--text-primary)] font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
                    {typeSpecs.map((spec, idx) => (
                      <React.Fragment key={spec.key}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-[var(--text-muted)]">
                            ·
                          </span>
                        )}
                        <span>
                          {spec.label} {smartCounts[spec.key] || 0} {spec.unit}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-xl academic-subtle space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                    <span className="text-[11px] text-[var(--text-muted)]">
                      各项上限与最新考研「{subject}」真题完全一致
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCustomCounts(smartCounts)}
                        className="text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                      >
                        智能推荐
                      </button>
                      <span aria-hidden="true" className="text-[var(--border-strong)]">
                        |
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCustomCounts(getRealExamFullCounts(subject, subjects));
                          setDurationMin(180);
                        }}
                        className="text-[11px] font-medium text-[var(--text-primary)] hover:underline"
                      >
                        真题全卷上限
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {typeSpecs.map((spec) => {
                      const val = activeCounts[spec.key] || 0;
                      return (
                        <div
                          key={spec.key}
                          className="flex items-center justify-between gap-3 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3.5 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--text-primary)]">
                              {spec.label}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate">
                              {spec.realExamNote}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCountChange(spec.key, val - 1, spec.max)}
                              disabled={val <= 0}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors"
                              aria-label={`减少${spec.label}`}
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={spec.max}
                              value={val}
                              onChange={(e) =>
                                handleCountChange(spec.key, Number(e.target.value), spec.max)
                              }
                              className="w-12 min-h-[40px] py-1 text-center text-xs font-mono tabular-nums academic-input rounded-lg"
                            />
                            <button
                              type="button"
                              onClick={() => handleCountChange(spec.key, val + 1, spec.max)}
                              disabled={val >= spec.max}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors"
                              aria-label={`增加${spec.label}`}
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                            <span className="text-xs text-[var(--text-muted)] w-5 text-right">
                              {spec.unit}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {config.llm.customReady && !(mode === '错题回顾' && reviewStrategy === 'original') && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">命题推理引擎</label>
                <select
                  value={providerChoice}
                  onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                  className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                >
                  <option value="auto">
                    自动优选（当前：{config.llm.defaultProvider === 'openai_compatible' ? config.llm.customTextModel : 'Gemini'}）
                  </option>
                  <option value="openai_compatible">
                    第三方接口（{config.llm.customTextModel}）
                  </option>
                  {config.llm.geminiReady && <option value="gemini">Gemini 引擎</option>}
                </select>
              </div>
            )}

            {!(mode === '错题回顾' && reviewStrategy === 'original') && (
              <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl academic-subtle cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                <div className="flex items-center gap-2.5">
                  <Globe className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      开启联网考纲与真题校准
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      结合最新考试大纲与近年命题风向
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={useWeb}
                  onChange={(e) => setUseWeb(e.target.checked)}
                  className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                />
              </label>
            )}

            {!(mode === '错题回顾' && reviewStrategy === 'original') && (
              <div className="space-y-2 p-3.5 rounded-xl academic-subtle">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <ScrollText className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    <div>
                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        参考「历年真题库」命题风格
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        从独立真题库调取【{subject}】历年真题风格与设问深度
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={usePastExams}
                    onChange={(e) => setUsePastExams(e.target.checked)}
                    className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                  />
                </label>

                {usePastExams && (
                  <div className="pt-1">
                    <input
                      type="text"
                      value={pastExamYearsInput}
                      onChange={(e) => setPastExamYearsInput(e.target.value)}
                      placeholder="可选指定参考年份（如 2022, 2023, 2024），留空则自动引用近几年真题"
                      className="w-full px-3 py-2 text-xs academic-input rounded-lg"
                    />
                  </div>
                )}
              </div>
            )}

            {genError && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {genError}
              </div>
            )}

            {examGenTask && examGenTask.status === 'running' && (
              <div className="p-3.5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--accent-text)] flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    {examGenTask.stageLabel}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                      {examGenTask.pct}%
                    </span>
                    <button
                      type="button"
                      onClick={onCancelGenerateExam}
                      className="text-red-600 dark:text-red-400 hover:underline font-medium"
                    >
                      取消
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                    style={{ width: `${Math.max(8, examGenTask.pct)}%` }}
                  />
                </div>
                <div className="grid grid-cols-4 gap-1 text-[10px] text-center">
                  {['检索资料', '生成题目', '审题验算', '写入试卷'].map((label, idx) => (
                    <span
                      key={label}
                      className={
                        examGenTask.stageIndex >= idx
                          ? 'text-[var(--accent-text)] font-semibold'
                          : 'text-[var(--text-muted)]'
                      }
                    >
                      {label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {examGenTask && (examGenTask.status === 'error' || examGenTask.status === 'cancelled') && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
                <span>
                  {examGenTask.status === 'cancelled'
                    ? '已取消试卷生成。'
                    : examGenTask.error || '智能出卷失败'}
                </span>
                {examGenTask.lastPayload && (
                  <button
                    type="button"
                    onClick={onRetryGenerateExam}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/30 font-medium shrink-0 hover:bg-[var(--bg-hover)]"
                  >
                    <RotateCcw className="w-3 h-3" />
                    一键重试
                  </button>
                )}
              </div>
            )}

            {examGenTask && examGenTask.status === 'done' && (
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  命题完成（引擎：{examGenTask.usedProvider} · 检索讲义 {examGenTask.ragChunkCount ?? 0} 段 · 共 {examGenTask.questionCount ?? 0} 题，切换标签页后仍可通过右下角通知一键回到本卷）
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={generating || (mode === '错题回顾' && subjectWrongQuestions.length === 0)}
              className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-sm font-medium transition-all inline-flex items-center justify-center gap-2 shadow-xs"
            >
              {generating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    正在{examGenTask?.stageLabel || '生成试卷'}（{examGenTask?.pct ?? 15}%）
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  {mode === '错题回顾'
                    ? reviewStrategy === 'original'
                      ? '生成错题回顾重做卷'
                      : '生成错题同源变式卷'
                    : '生成阶段模拟试卷'}
                </>
              )}
            </button>
          </form>
        </section>
      </div>

      {/* Right Column: Authentic Kaoyan Exam Paper Preview & Print Export */}
      <div className="exam-print-root lg:col-span-7 space-y-5">
        {/* Paper Toolbar (Mobile-first responsive layout, touch targets >= 44px, zero clipping) */}
        <div className="academic-card rounded-2xl p-4 sm:px-5 space-y-3 no-print">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-1 min-w-0">
              <FileText className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
              <select
                value={activeExam?.id || ''}
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedMarkQuestionIds([]);
                    setMarkNotice('');
                    setMarkError('');
                    onSelectExam(e.target.value);
                  }
                }}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm academic-input rounded-xl"
              >
                <option value="" disabled>
                  选择历史阶段试卷（共 {exams.length} 份）
                </option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    [{ex.subject}] {ex.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 shrink-0 self-end sm:self-auto">
              {exams.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setBatchManageOpen((v) => !v);
                    setConfirmBatchDelete(false);
                    setConfirmDeleteCurrent(false);
                    setBatchError('');
                  }}
                  className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap ${
                    batchManageOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ListChecks className="w-4 h-4 shrink-0" />
                  <span>{batchManageOpen ? '收起列表' : `批量管理 (${exams.length})`}</span>
                </button>
              )}

              {activeExam &&
                (confirmDeleteCurrent ? (
                  <div className="min-h-[42px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-red-500/35 bg-red-500/10 shrink-0">
                    <span className="text-xs font-medium text-red-700 dark:text-red-300 whitespace-nowrap">
                      确认删除？
                    </span>
                    <button
                      type="button"
                      disabled={deletingExam}
                      onClick={() => void handleDeleteCurrentExam(activeExam.id)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      {deletingExam && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      确认
                    </button>
                    <button
                      type="button"
                      disabled={deletingExam}
                      onClick={() => setConfirmDeleteCurrent(false)}
                      className="min-h-[32px] px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={deletingExam}
                    onClick={() => setConfirmDeleteCurrent(true)}
                    title="删除当前试卷"
                    className="min-h-[42px] min-w-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 rounded-xl border border-[var(--border-subtle)] hover:border-red-500/35 hover:bg-red-500/10 disabled:opacity-50 transition-colors shrink-0"
                  >
                    {deletingExam ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                    <span className="sm:hidden">删除试卷</span>
                  </button>
                ))}
            </div>
          </div>

          {batchNotice && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2 flex items-center justify-between gap-2">
              <span>{batchNotice}</span>
              <button type="button" onClick={() => setBatchNotice('')} aria-label="关闭通知">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {batchManageOpen && exams.length > 0 && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 text-xs">
                  <button
                    type="button"
                    onClick={handleToggleSelectAllExams}
                    className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] font-medium whitespace-nowrap"
                  >
                    {batchSelectedExamIds.length === exams.length ? '取消全选' : '全选所有'}
                  </button>
                  <span className="text-[var(--text-secondary)] tabular-nums">
                    已勾选 <strong className="text-[var(--text-primary)]">{batchSelectedExamIds.length}</strong> / {exams.length} 份
                  </span>
                </div>

                {batchSelectedExamIds.length > 0 && !confirmBatchDelete && (
                  <button
                    type="button"
                    onClick={() => setConfirmBatchDelete(true)}
                    className="min-h-[34px] px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    批量删除所选 ({batchSelectedExamIds.length})
                  </button>
                )}
              </div>

              {confirmBatchDelete && batchSelectedExamIds.length > 0 && (
                <div className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <span className="text-red-700 dark:text-red-300 font-medium">
                    确认删除选中的 {batchSelectedExamIds.length} 份试卷？将级联清理关联试题及批改草稿。
                  </span>
                  <div className="flex items-center gap-2 shrink-0 ml-auto">
                    <button
                      type="button"
                      disabled={bulkDeletingExams}
                      onClick={() => setConfirmBatchDelete(false)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={bulkDeletingExams}
                      onClick={handleConfirmBulkDelete}
                      className="min-h-[32px] px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold inline-flex items-center gap-1.5"
                    >
                      {bulkDeletingExams && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      确认永久删除
                    </button>
                  </div>
                </div>
              )}

              {batchError && (
                <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">
                  {batchError}
                </div>
              )}

              <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                {exams.map((ex) => {
                  const checked = batchSelectedExamIds.includes(ex.id);
                  const isCurrent = activeExam?.id === ex.id;
                  return (
                    <div
                      key={ex.id}
                      className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg border text-xs transition-colors ${
                        checked
                          ? 'border-red-500/35 bg-red-500/5'
                          : isCurrent
                          ? 'border-[var(--accent)]/40 bg-[var(--bg-surface)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBatchSelectExam(ex.id)}
                        aria-label={`选择试卷 ${ex.title}`}
                        className="w-4 h-4 rounded accent-red-600 cursor-pointer shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMarkQuestionIds([]);
                          onSelectExam(ex.id);
                        }}
                        className="flex-1 min-w-0 text-left flex items-center justify-between gap-2 hover:text-[var(--accent-text)]"
                      >
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          [{ex.subject}] {ex.title}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] shrink-0 tabular-nums">
                          {ex.mode} · {ex.created_at ? ex.created_at.slice(0, 10) : ''}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeExam && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-subtle)]">
              <div
                role="group"
                aria-label="作答留白档位"
                className="col-span-2 sm:col-span-1 inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 min-h-[42px]"
              >
                {ANSWER_SPACE_OPTIONS.map((opt) => {
                  const active = answerSpaceMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.desc}
                      onClick={() => setAnswerSpaceMode(opt.id)}
                      className={`flex-1 sm:flex-none min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs border border-[var(--accent)]/35'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setShowAnswers((v) => !v)}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap ${
                  showAnswers
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {showAnswers ? (
                  <EyeOff className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Eye className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{showAnswers ? '隐藏答案考点' : '显示答案考点'}</span>
              </button>

              <button
                type="button"
                disabled={selectedMarkQuestionIds.length === 0 || markingWrongs}
                onClick={handleBulkMarkWrongQuestions}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                {markingWrongs ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>加入错题本 ({selectedMarkQuestionIds.length})</span>
              </button>

              {isNativeWebView ? (
                <>
                  <button
                    type="button"
                    disabled={exportingPdf}
                    onClick={handleClientPdfDownload}
                    className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white transition-colors whitespace-nowrap shadow-xs"
                  >
                    {exportingPdf ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>生成 PDF 中...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>{showAnswers ? '导出含答案 PDF' : '导出纯试卷 PDF'}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={preparingPrint}
                    onClick={() => void handlePrintPdf()}
                    className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60 transition-colors whitespace-nowrap"
                  >
                    {preparingPrint ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <Printer className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>系统打印</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={preparingPrint}
                    onClick={() => void handlePrintPdf()}
                    title="推荐：浏览器矢量打印导出，公式与文字高清可选中、无位图压缩"
                    className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white transition-colors whitespace-nowrap shadow-xs"
                  >
                    {preparingPrint ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>准备矢量排版...</span>
                      </>
                    ) : (
                      <>
                        <Printer className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {showAnswers ? '导出含答案矢量 PDF' : '导出矢量 PDF（推荐）'}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={exportingPdf}
                    onClick={handleClientPdfDownload}
                    title="直接生成并下载 .pdf 文件（按题块分页，适合一键保存）"
                    className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60 transition-colors whitespace-nowrap"
                  >
                    {exportingPdf ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>生成中...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>直接下载 .pdf</span>
                      </>
                    )}
                  </button>
                </>
              )}

              {activeQuestions.length > 0 && (
                <button
                  type="button"
                  disabled={exportingAnswerSheet}
                  onClick={() => void handleExportAnswerSheetPdf()}
                  title="生成本卷专属 A4 空白答题卡 PDF（带题号格与分区框线，打印手写后配合「整张答题卡识别」识别率最高）"
                  className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  {exportingAnswerSheet ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>生成答题卡...</span>
                    </>
                  ) : (
                    <>
                      <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--accent-text)]" />
                      <span>下载答题卡 PDF</span>
                    </>
                  )}
                </button>
              )}

              {onGoToGrader && (
                <button
                  type="button"
                  onClick={() => {
                    syncPracticeOptionsToGradingDraft(selectedPracticeOptions, true);
                    onGoToGrader();
                  }}
                  title={
                    mcqEvalSummary.answeredCount > 0
                      ? `携带已选的 ${mcqEvalSummary.answeredCount} 道选择题答案前往作答批改`
                      : '前往作答批改'
                  }
                  className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors whitespace-nowrap"
                >
                  <PenLine className="w-3.5 h-3.5 shrink-0 text-[var(--accent-text)]" />
                  <span>
                    {mcqEvalSummary.answeredCount > 0
                      ? `带答案去批改 (${mcqEvalSummary.answeredCount})`
                      : '作答批改'}
                  </span>
                </button>
              )}

              {/* Mock Exam Timer + Instant Objective Self-Check */}
              <div className="col-span-2 sm:col-span-1 flex flex-wrap items-center gap-1.5 sm:ml-auto">
                <MockExamTimer
                  token={token}
                  subject={activeExam.subject || subject}
                  durationMin={displayDurationMin}
                  resetKey={`${activeExam.id}::${activeExam.title}`}
                  pauseSignal={timerPauseSignal}
                />

                {mcqEvalSummary.totalObjective > 0 && (
                  <button
                    type="button"
                    disabled={mcqEvalSummary.answeredCount === 0}
                    onClick={() => {
                      setMcqChecked((v) => !v);
                      setTimerPauseSignal((n) => n + 1);
                    }}
                    className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap disabled:opacity-45 ${
                      mcqChecked
                        ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {mcqChecked
                        ? '收起客观核对'
                        : `核对选择题 (${mcqEvalSummary.answeredCount}/${mcqEvalSummary.totalObjective})`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {activeExam && mcqChecked && mcqEvalSummary.answeredCount > 0 && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-primary)]">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  客观题即时核对：已作答 <strong>{mcqEvalSummary.answeredCount}</strong> 题，答对{' '}
                  <strong className="text-emerald-700 dark:text-emerald-300">
                    {mcqEvalSummary.correctCount}
                  </strong>{' '}
                  题（获{' '}
                  <strong className="font-mono">{mcqEvalSummary.earnedPoints}</strong> 分）
                </span>
              </div>
              {mcqEvalSummary.wrongIds.length > 0 && (
                <button
                  type="button"
                  disabled={markingWrongs}
                  onClick={async () => {
                    if (!activeExam) return;
                    setMarkingWrongs(true);
                    setMarkError('');
                    try {
                      const res = await apiFetch<{ addedCount: number; skippedCount: number }>(
                        '/api/wrong-questions/bulk-from-exam',
                        token,
                        {
                          method: 'POST',
                          body: JSON.stringify({
                            examId: activeExam.id,
                            questionIds: mcqEvalSummary.wrongIds,
                            errorReason: '客观题模考自测错选',
                          }),
                        }
                      );
                      setMarkNotice(
                        `已将本次做错的 ${res.addedCount} 道选择题免填答案写入错题本${
                          res.skippedCount > 0 ? `（${res.skippedCount} 道已在错题本中）` : ''
                        }。`
                      );
                      await onMarkedWrongQuestions?.();
                    } catch (err) {
                      setMarkError(err instanceof Error ? err.message : '导入错题本失败');
                    } finally {
                      setMarkingWrongs(false);
                    }
                  }}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  将错选 {mcqEvalSummary.wrongIds.length} 题入错题本
                </button>
              )}
            </div>
          )}

          {activeExam && showPrintTip && !isNativeWebView && (
            <div className="no-print text-xs text-[var(--text-secondary)] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl px-3.5 py-2 flex items-start justify-between gap-2">
              <span>
                矢量导出提示：在打印弹窗中将目标打印机选为<strong>「另存为 PDF」</strong>，并在「更多设置」里<strong>取消勾选浏览器默认的「页眉和页脚」</strong>（试卷已自带页眉与页码）。
              </span>
              <button
                type="button"
                onClick={() => setShowPrintTip(false)}
                aria-label="关闭矢量导出提示"
                className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {pdfExportTask && pdfExportTask.status === 'running' && (
            <div className="text-xs text-[var(--accent-text)] bg-[var(--accent-soft)] border border-[var(--accent)]/25 rounded-xl px-3.5 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{pdfExportTask.stageLabel}</span>
                </span>
                <span className="font-mono tabular-nums font-semibold shrink-0">
                  {pdfExportTask.pct}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${Math.max(8, pdfExportTask.pct)}%` }}
                />
              </div>
            </div>
          )}

          {pdfExportTask &&
            pdfExportTask.status === 'done' &&
            pdfExportTask.examId === activeExam?.id && (
              <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    PDF 已完成导出并触发下载：{pdfExportTask.filename}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {pdfExportTask.blobUrl && (
                    <a
                      href={pdfExportTask.blobUrl}
                      download={pdfExportTask.filename}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                    >
                      <Download className="w-3 h-3" />
                      重新下载
                    </a>
                  )}
                  {onDismissPdfExport && (
                    <button
                      type="button"
                      onClick={onDismissPdfExport}
                      aria-label="关闭 PDF 提示"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

          {pdfExportTask && pdfExportTask.status === 'error' && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span>{pdfExportTask.error || 'PDF 生成失败，请重试。'}</span>
              {onDismissPdfExport && (
                <button type="button" onClick={onDismissPdfExport} aria-label="关闭错误">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {markNotice && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span>{markNotice}</span>
              <button type="button" onClick={() => setMarkNotice('')} aria-label="关闭提示">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {markError && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span>{markError}</span>
              <button type="button" onClick={() => setMarkError('')} aria-label="关闭错误">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Paper Canvas: Real Kaoyan Exam Typesetting */}
        {activeExam ? (
          <article
            ref={paperRef}
            data-exam-spacing={answerSpaceMode}
            className="exam-print-paper academic-card rounded-2xl p-6 sm:p-10 md:px-12 print:border-none print:p-0 print:shadow-none"
          >
            <div className="exam-print-body max-w-3xl mx-auto space-y-7">
              {/* Formal Kaoyan Exam Masthead (Zero spoilers / zero knowledge points on front paper) */}
              <header className="exam-masthead space-y-4 pb-5 border-b-2 border-[var(--text-primary)] print:border-slate-900">
                <div className="text-center space-y-2">
                  <div className="text-xs tracking-[0.2em] text-[var(--text-muted)] font-medium">
                    全国硕士研究生招生考试 · 阶段模拟试题
                  </div>
                  {editingTitle ? (
                    <div className="no-print pdf-exclude max-w-xl mx-auto space-y-2 pt-1">
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <input
                          type="text"
                          value={titleDraft}
                          onChange={(e) => setTitleDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleSaveTitle();
                            } else if (e.key === 'Escape') {
                              setEditingTitle(false);
                              setTitleError('');
                            }
                          }}
                          maxLength={160}
                          autoFocus
                          placeholder="输入新的试卷大标题（如：高数上册第3章阶段测验）"
                          className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 text-sm sm:text-base font-bold text-center academic-input rounded-xl"
                        />
                        <div className="flex items-center gap-1.5 shrink-0 mx-auto sm:mx-0">
                          <button
                            type="button"
                            disabled={savingTitle}
                            onClick={() => void handleSaveTitle()}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-60"
                          >
                            {savingTitle ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            保存
                          </button>
                          <button
                            type="button"
                            disabled={savingTitle}
                            onClick={() => {
                              setEditingTitle(false);
                              setTitleError('');
                            }}
                            className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                      {titleError && (
                        <p className="text-xs text-red-600 dark:text-red-400">{titleError}</p>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <h1 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tracking-wide leading-snug font-serif">
                        {activeExam.title}
                      </h1>
                      <button
                        type="button"
                        onClick={handleStartEditTitle}
                        title="修改试卷大标题（按章节或阶段自定义命名）"
                        className="no-print pdf-exclude min-h-[30px] px-2 py-0.5 rounded-lg border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <Pencil className="w-3 h-3" />
                        重命名
                      </button>
                    </div>
                  )}
                  <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-0.5">
                    <span>科目：{activeExam.subject}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">考试时间：{displayDurationMin} 分钟</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">满分：{totalPaperPoints} 分</span>
                  </div>
                </div>

                {/* Candidate Strip & Exam Instructions */}
                <div className="exam-candidate-strip pt-3 border-t border-[var(--border-subtle)] grid grid-cols-2 gap-x-6 gap-y-2 text-xs text-[var(--text-secondary)] font-serif">
                  <div className="exam-candidate-field flex items-baseline gap-1.5 whitespace-nowrap">
                    <span className="shrink-0">考生姓名：</span>
                    <span className="exam-fill-line flex-1 border-b border-[var(--text-secondary)]/70 min-w-[80px] h-[0.95em] translate-y-[1px]" />
                  </div>
                  <div className="exam-candidate-field flex items-baseline gap-1.5 whitespace-nowrap">
                    <span className="shrink-0">准考证号：</span>
                    <span className="exam-fill-line flex-1 border-b border-[var(--text-secondary)]/70 min-w-[90px] h-[0.95em] translate-y-[1px]" />
                  </div>
                </div>

                <div className="exam-instructions-box rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--text-primary)]">考生注意事项：</span>
                  1. 答题前请认真核对科目名称与试题数量，保持卷面整洁；2. 选择题请将正确选项字母填入题干括号内；3. 综合应用与解答题须写出必要的分析、推导、算法或演算步骤。
                </div>
              </header>

              {/* Sectioned Real-Exam Questions (Grouped by Question Type, NO knowledge_point leaked) */}
              <section className="exam-sections space-y-8">
                {examSections.map((sec) => (
                  <div key={sec.qType} className="exam-section-block space-y-5">
                    {/* Formal Section Header */}
                    <div className="section-header print-avoid-break pb-2 border-b border-[var(--border-subtle)] space-y-0.5">
                      <h2 className="text-[15px] font-bold text-[var(--text-primary)] font-serif tracking-wide">
                        {sec.headerText}
                      </h2>
                      {sec.subNote && (
                        <p className="text-xs text-[var(--text-muted)]">{sec.subNote}</p>
                      )}
                    </div>

                    <div className="exam-questions-list space-y-6">
                      {sec.questions.map((q) => {
                        const selectedIdx = selectedPracticeOptions[q.id];
                        const hasOptions =
                          Array.isArray(q.options_json) && q.options_json.length > 0;
                        const isChoiceQuestion =
                          hasOptions || /选择|单选|多选/.test(q.q_type || '');
                        const isFillBlank = /填空/.test(q.q_type || '');
                        const isSubjective = !isChoiceQuestion && !isFillBlank;
                        const displayStem = isChoiceQuestion
                          ? normalizeChoiceStem(q.stem)
                          : isFillBlank
                          ? normalizeFillStem(q.stem)
                          : q.stem;
                        const optionCols = hasOptions
                          ? computeOptionColumns(q.options_json!)
                          : 2;
                        const screenOptionGridClass =
                          optionCols === 4
                            ? 'grid-cols-2 sm:grid-cols-4'
                            : optionCols === 1
                            ? 'grid-cols-1'
                            : 'grid-cols-1 sm:grid-cols-2';

                        const scratchSpec = isSubjective
                          ? getScratchSpaceSpec(
                              q.q_type || '',
                              answerSpaceMode,
                              hasEmbeddedVisualBlock(q.stem || '')
                            )
                          : null;

                        const isMarked = selectedMarkQuestionIds.includes(q.id);

                        return (
                          <div
                            key={q.id}
                            className={`question-item print-avoid-break space-y-3 pb-4 border-b border-[var(--border-subtle)]/50 last:border-b-0 print:border-b-0 print:pb-2 ${
                              isSubjective
                                ? 'question-item--subjective'
                                : 'question-item--objective'
                            }`}
                          >
                            {/* Strict DOM Block 1: Question Number + Stem (+ embedded code/table/diagram in natural order) */}
                            <div className="question-stem flex items-start gap-2.5">
                              <div className="question-num shrink-0 pt-[2px] flex items-baseline gap-1 font-serif">
                                <span className="text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                                  {q.q_num}.
                                </span>
                                {!isChoiceQuestion && !(isFillBlank && sec.isUniformPoints) && (
                                  <span className="question-score text-[11px] text-[var(--text-muted)] font-sans tabular-nums">
                                    ({q.score_points}分)
                                  </span>
                                )}
                              </div>
                              <div className="question-stem-body flex-1 min-w-0">
                                <MathText content={displayStem} className="text-[15px]" />
                              </div>
                              <div className="no-print pdf-exclude shrink-0 flex items-center gap-1.5">
                                <label
                                  title="勾选多道题批量加入错题本（免填答案）"
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] cursor-pointer transition-colors select-none ${
                                    isMarked
                                      ? 'border-amber-500/50 bg-amber-500/12 text-amber-800 dark:text-amber-300 font-medium'
                                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isMarked}
                                    onChange={() => toggleMarkQuestion(q.id)}
                                    className="rounded border-[var(--border-strong)] accent-amber-600"
                                  />
                                  <span className="hidden sm:inline">多选</span>
                                </label>
                                <button
                                  type="button"
                                  disabled={quickMarkingId === q.id}
                                  onClick={() => handleQuickMarkSingleQuestion(q.id, q.q_num)}
                                  title="免填答案，直接将本题加入错题本"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 text-[11px] font-medium transition-colors"
                                >
                                  {quickMarkingId === q.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <BookmarkPlus className="w-3 h-3" />
                                  )}
                                  <span className="hidden sm:inline">标错本</span>
                                </button>
                              </div>
                            </div>

                            {/* Strict DOM Block 2: Row-major CSS Grid Options (4 / 2 / 1 cols adaptive, zero column-count) */}
                            {hasOptions && (
                              <div
                                data-cols={optionCols}
                                className={`question-options grid ${screenOptionGridClass} gap-2.5 pl-6 print:gap-y-1.5 print:gap-x-5 print:pt-0.5`}
                              >
                                {q.options_json!.map((opt, idx) => {
                                  const isSelected = selectedIdx === idx;
                                  const letter = OPTION_LETTERS[idx] || String(idx + 1);
                                  const cleanOpt = stripOptionPrefix(opt);
                                  const rawAns = String(q.answer || '').trim();
                                  const ansMatch =
                                    rawAns.match(/^([A-F])\b/i) || rawAns.match(/\b([A-F])\b/i);
                                  const expectedLetter = ansMatch ? ansMatch[1].toUpperCase() : '';
                                  const isRightOption = expectedLetter
                                    ? letter === expectedLetter
                                    : cleanOpt.toLowerCase().includes(rawAns.toLowerCase());
                                  const showMcqFeedback = mcqChecked && selectedIdx !== undefined;
                                  const stateClass = showMcqFeedback
                                    ? isRightOption
                                      ? 'border-emerald-500 bg-emerald-500/12 ring-1 ring-emerald-500/30'
                                      : isSelected
                                      ? 'border-red-500 bg-red-500/12 ring-1 ring-red-500/30'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] opacity-75'
                                    : isSelected
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30 shadow-xs'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]';

                                  return (
                                    <button
                                      key={idx}
                                      type="button"
                                      onClick={() => handleToggleOption(q.id, idx)}
                                      aria-pressed={isSelected}
                                      className={`pdf-clean-option group text-left px-3.5 py-2.5 rounded-xl border transition-all flex items-start gap-2.5 print:border-0 print:bg-transparent print:p-0 print:ring-0 print:shadow-none print:rounded-none print:gap-1.5 ${stateClass}`}
                                    >
                                      {/* Screen interactive badge */}
                                      <span
                                        className={`no-print w-5 h-5 rounded-md text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                                          showMcqFeedback && isRightOption
                                            ? 'bg-emerald-600 text-white'
                                            : showMcqFeedback && isSelected && !isRightOption
                                            ? 'bg-red-600 text-white'
                                            : isSelected
                                            ? 'bg-[var(--accent)] text-white'
                                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] group-hover:text-[var(--accent-text)]'
                                        }`}
                                      >
                                        {isSelected ? <Check className="w-3 h-3" /> : letter}
                                      </span>
                                      {/* Print / PDF authentic option letter */}
                                      <span className="hidden print:inline pdf-only font-serif text-sm font-medium text-slate-900 shrink-0">
                                        ({letter})
                                      </span>
                                      <div className="flex-1 min-w-0">
                                        <MathText content={cleanOpt} className="text-sm" />
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {/* Strict DOM Block 3: Print-friendly lined scratch / answer area (shown in 演草做题 / 宽裕答题) */}
                            {isSubjective && answerSpaceMode !== 'compact' && scratchSpec && (
                              <div
                                data-scratch-mm={scratchSpec.heightMm}
                                className={`pdf-workbook-box exam-scratch-box print-avoid-break relative ml-6 mt-3 rounded-lg border border-dashed border-[#bbbbbb] p-2.5 flex flex-col justify-between ${scratchSpec.className}`}
                              >
                                <span className="exam-scratch-label self-end text-[10px] tracking-wider text-[#9ca3af] select-none font-serif">
                                  作答 / 演算区
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </section>

              {/* Formal Paper End Marker */}
              <div className="exam-end-marker clear-both pt-4 text-center text-xs tracking-[0.25em] text-[var(--text-muted)] font-serif">
                — 试题部分到此结束 —
              </div>

              {/* Answer, Knowledge Focus & Rubric Section (Completely hidden & excluded from print when showAnswers is false) */}
              {showAnswers && activeQuestions.length > 0 && (
                <section className="exam-answers-section print-page-break pt-7 border-t-2 border-[var(--border-subtle)] space-y-6">
                  <div className="exam-answers-header space-y-1.5">
                    <h2 className="text-lg font-bold text-[var(--text-primary)] font-serif">
                      参考答案、考查重点与采分点解析
                    </h2>
                    <p className="exam-answers-subtitle text-xs text-[var(--text-muted)]">
                      {buildExamHeaderText(activeExam.subject, activeExam.title)} · {activeExam.difficulty}难度
                      <span className="no-print pdf-exclude print:hidden">
                        （点击顶部「隐藏答案与考点」后打印将不包含本页）
                      </span>
                    </p>
                  </div>

                  {/* Moved Here: Exam Scope & Knowledge Self-Assessment Checklist */}
                  <div className="exam-scope-box print-avoid-break academic-subtle rounded-xl p-4 sm:p-5 space-y-3.5">
                    <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      <span className="font-semibold text-[var(--text-primary)]">考查重点范围：</span>
                      {activeExam.units}
                    </div>

                    {Array.isArray(activeExam.knowledge_checklist) &&
                      activeExam.knowledge_checklist.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-[var(--text-primary)]">
                            单元知识点与考纲自评表
                          </div>
                          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-surface)]">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-b border-[var(--border-subtle)]">
                                <tr>
                                  <th className="py-2 px-3 font-medium">核心考查重点</th>
                                  <th className="py-2 px-3 font-medium">考纲要求</th>
                                  <th className="py-2 px-3 font-medium text-right">掌握自评</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border-subtle)]">
                                {activeExam.knowledge_checklist.map((item, idx) => (
                                  <tr key={idx}>
                                    <td className="py-2 px-3 text-[var(--text-primary)] font-medium">
                                      {item.topic}
                                    </td>
                                    <td className="py-2 px-3 text-[var(--text-secondary)]">
                                      {item.requirement}
                                    </td>
                                    <td className="py-2 px-3 text-right text-[var(--text-muted)] font-mono">
                                      [ ] 熟练 [ ] 待巩固
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                  </div>

                  {/* Per-question Answers, Knowledge Point & Rubric */}
                  <div className="exam-answers-list space-y-6">
                    {activeQuestions.map((q) => {
                      const hasAnsOptions =
                        Array.isArray(q.options_json) && q.options_json.length > 0;
                      const isSubjectiveAns =
                        !hasAnsOptions && !/选择|单选|多选|填空/.test(q.q_type || '');
                      return (
                        <div
                          key={`ans-${q.id}`}
                          className={`exam-answer-item pb-5 border-b border-[var(--border-subtle)] last:border-b-0 space-y-3 ${
                            isSubjectiveAns
                              ? 'exam-answer-item--subjective'
                              : 'exam-answer-item--objective print-avoid-break'
                          }`}
                        >
                          <div className="exam-answer-head text-xs font-semibold text-[var(--text-primary)] flex flex-wrap items-center gap-2">
                            <span className="font-mono tabular-nums">第 {q.q_num} 题</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[var(--text-secondary)] font-normal">{q.q_type}</span>
                            {q.knowledge_point && (
                              <span className="exam-answer-kp-badge px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium">
                                考查重点：{q.knowledge_point}
                              </span>
                            )}
                          </div>
                          <div className="exam-answer-box academic-subtle rounded-xl p-4 space-y-1.5 text-sm">
                            <div className="exam-answer-subheading text-xs font-semibold text-[var(--accent-text)]">
                              参考答案
                            </div>
                            <MathText content={q.answer} className="text-sm" />
                          </div>
                          <div className="exam-analysis-box text-sm text-[var(--text-secondary)] pl-1 space-y-1.5">
                            <div className="exam-answer-subheading text-xs font-semibold text-[var(--text-secondary)]">
                              详细解析与采分点
                            </div>
                            <MathText content={q.analysis} className="text-sm" />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {Array.isArray(activeExam.web_sources) && activeExam.web_sources.length > 0 && (
                    <div className="no-print pt-4 border-t border-[var(--border-subtle)] space-y-1.5">
                      <div className="text-xs font-semibold text-[var(--text-secondary)]">
                        联网考纲校准参考来源
                      </div>
                      <ul className="space-y-1 text-xs text-[var(--accent-text)]">
                        {activeExam.web_sources
                          .filter((src) => /^https?:\/\//i.test(src.url || ''))
                          .map((src, idx) => (
                            <li key={idx} className="truncate">
                              <a
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:underline"
                              >
                                {src.title || src.url}
                              </a>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}
            </div>
          </article>
        ) : (
          <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5">
            <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
              <BookOpen className="w-6 h-6" />
            </div>
            <div className="space-y-2 max-w-md mx-auto">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                尚未生成或选择模拟试卷
              </h3>
              <p className="text-xs text-[var(--text-secondary)] leading-[1.75]">
                在左侧选择目标科目、测验模式与真题对标题量配比，即可生成真实考卷排版的模拟试题，并支持隐藏答案与考查重点后直接打印纯试卷 PDF。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                disabled={generating || (mode === '错题回顾' && subjectWrongQuestions.length === 0)}
                onClick={runGenerateExam}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors"
              >
                {generating ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在智能出卷...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    按当前配置立即生成试卷
                  </>
                )}
              </button>
              {onOpenMaterialsTab && (
                <button
                  type="button"
                  onClick={onOpenMaterialsTab}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <Library className="w-3.5 h-3.5" />
                  管理本地教辅资料库
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 隐藏 A4 配套空白答题卡 PDF 导出容器（仅在点击「下载答题卡 PDF」时短暂挂载） */}
      {exportingAnswerSheet && activeExam && activeQuestions.length > 0 && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-100000px',
            top: 0,
            width: '794px',
            background: '#ffffff',
            color: '#111827',
            padding: '32px 36px',
            zIndex: -9999,
            fontFamily:
              'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
          }}
        >
          <div ref={answerSheetRef} style={{ background: '#ffffff', color: '#111827' }}>
            <div
              className="print-avoid-break"
              style={{
                borderBottom: '2px solid #111827',
                paddingBottom: '12px',
                marginBottom: '18px',
              }}
            >
              <div style={{ fontSize: '18px', fontWeight: 700, textAlign: 'center' }}>
                {activeExam.title} · A4 配套答题卡
              </div>
              <div
                style={{
                  marginTop: '8px',
                  fontSize: '11.5px',
                  color: '#374151',
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <span>科目：{activeExam.subject}</span>
                <span>
                  共 {activeQuestions.length} 题 · 满分{' '}
                  {Math.round(
                    activeQuestions.reduce((sum, q) => sum + (Number(q.score_points) || 0), 0) * 10
                  ) / 10}{' '}
                  分
                </span>
                <span>作答日期：____年__月__日</span>
                <span>实得分数：______</span>
              </div>
              <div
                style={{
                  marginTop: '6px',
                  padding: '5px 8px',
                  borderRadius: '4px',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  fontSize: '10.5px',
                  color: '#475569',
                }}
              >
                拍照识别提示：请将最终答案清晰写在对应题号框内；写错请直接画一道横线划掉；如需跨页请在下一页顶部注明“续第X题”。
              </div>
            </div>

            {(() => {
              const objectiveQs = activeQuestions.filter(
                (q) => Array.isArray(q.options_json) && q.options_json.length > 0
              );
              const subjectiveQs = activeQuestions.filter(
                (q) => !Array.isArray(q.options_json) || q.options_json.length === 0
              );
              return (
                <>
                  {objectiveQs.length > 0 && (
                    <div className="print-avoid-break" style={{ marginBottom: '20px' }}>
                      <div
                        style={{
                          fontSize: '13px',
                          fontWeight: 700,
                          marginBottom: '8px',
                          paddingBottom: '4px',
                          borderBottom: '1px solid #94a3b8',
                        }}
                      >
                        一、客观题作答区（请直接填写或圈选选项字母 A / B / C / D）
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                          gap: '8px',
                        }}
                      >
                        {objectiveQs.map((q) => (
                          <div
                            key={q.id}
                            style={{
                              border: '1px solid #64748b',
                              borderRadius: '4px',
                              padding: '7px 9px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: '12px',
                            }}
                          >
                            <span style={{ fontWeight: 700 }}>{q.q_num}.</span>
                            <span style={{ color: '#94a3b8', letterSpacing: '3px', fontSize: '11px' }}>
                              [&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;]
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {subjectiveQs.length > 0 && (
                    <div>
                      <div
                        className="print-avoid-break"
                        style={{
                          fontSize: '13px',
                          fontWeight: 700,
                          marginBottom: '10px',
                          paddingBottom: '4px',
                          borderBottom: '1px solid #94a3b8',
                        }}
                      >
                        {objectiveQs.length > 0 ? '二、' : '一、'}非选择题作答区（请在对应题号框内工整书写推导过程）
                      </div>
                      {subjectiveQs.map((q) => {
                        const isShortFill = /填空/.test(q.q_type || '');
                        return (
                          <div
                            key={q.id}
                            className="print-avoid-break"
                            style={{
                              border: '1px solid #64748b',
                              borderRadius: '6px',
                              marginBottom: '12px',
                              padding: '8px 12px',
                              minHeight: isShortFill ? '64px' : '168px',
                              pageBreakInside: 'avoid',
                              breakInside: 'avoid',
                            }}
                          >
                            <div
                              style={{
                                fontSize: '12px',
                                fontWeight: 700,
                                color: '#111827',
                                paddingBottom: '4px',
                                borderBottom: '1px dashed #cbd5e1',
                              }}
                            >
                              第 {q.q_num} 题（{q.q_type} · {q.score_points} 分）
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
