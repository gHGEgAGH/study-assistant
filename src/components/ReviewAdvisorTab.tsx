import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BookmarkPlus,
  BookOpen,
  BrainCircuit,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crop,
  Download,
  History,
  Layers,
  Loader2,
  Lock,
  MessageSquare,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import {
  AdvisorAnalyzePayload,
  GlobalAdvisorTask,
  GlobalTargetedReviewTask,
  ProviderChoice,
  PublicConfig,
  Subject,
  SubjectConfig,
  TargetedReviewArchiveRecord,
  TargetedReviewPayload,
  TargetedReviewVerifyResponse,
  WeakPointRecord,
} from '../types';
import { apiFetch } from '../lib/api';
import { srsCardFromWeakPoint } from '../lib/srsApi';
import { compressImageToBase64 } from '../lib/imageUtils';
import { MathText } from './MathText';
import { ImageCropperModal } from './ImageCropperModal';
import { VoiceInputControl } from './VoiceInputControl';
import { QuestionTutorDrawer } from './QuestionTutorDrawer';

interface ReviewAdvisorTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  weakPoints: WeakPointRecord[];
  targetedReviews: TargetedReviewArchiveRecord[];
  advisorTask: GlobalAdvisorTask | null;
  targetedReviewTask: GlobalTargetedReviewTask | null;
  reviewLectureJumpSeq: number;
  onStartAnalyzeProblem: (payload: AdvisorAnalyzePayload) => Promise<void>;
  onCancelAnalyzeProblem: () => void;
  onRetryAnalyzeProblem: () => void;
  onDismissAdvisorTask: () => void;
  onStartTargetedReview: (payload: TargetedReviewPayload) => Promise<void>;
  onCancelTargetedReview: () => void;
  onRetryTargetedReview: () => void;
  onDismissTargetedReview: () => void;
  onRefreshTargetedReviews: () => Promise<void>;
  onDeleteTargetedReview: (id: string) => Promise<void>;
  onVerificationSuccess: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  prefillRequest?: {
    subject: Subject;
    problemText: string;
    seq: number;
  } | null;
  focusWeakPointRequest?: {
    weakPointId: string;
    subject: Subject;
    seq: number;
  } | null;
  focusArchiveRequest?: {
    archiveId: string;
    subject?: Subject;
    seq: number;
  } | null;
}

const ADVISOR_DRAFT_KEY = 'day_in_day_out_advisor_draft_v1';
const ADVISOR_HISTORY_KEY = 'day_in_day_out_advisor_history_v1';
const ADVISOR_HISTORY_MAX = 20;
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// 导出讲义 PDF 隐藏容器强制浅色纸面 CSS 变量，确保深色主题下文字与公式清晰可读
const ARCHIVE_PDF_LIGHT_VARS = {
  '--bg-canvas': '#ffffff',
  '--bg-surface': '#ffffff',
  '--bg-subtle': '#f8fafc',
  '--bg-hover': '#f8fafc',
  '--text-primary': '#111827',
  '--text-secondary': '#374151',
  '--text-muted': '#4b5563',
  '--border-subtle': '#d1d5db',
  '--border-strong': '#9ca3af',
  '--accent': '#2563eb',
  '--accent-soft': '#eff6ff',
  '--accent-text': '#1d4ed8',
  '--code-bg': '#f1f5f9',
  '--code-text': '#0f172a',
} as unknown as React.CSSProperties;

// 格式化本地日期为 YYYYMMDD（用于 PDF 文件名）
function formatDateYYYYMMDD(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// 格式化本地日期为 YYYY-MM-DD（用于讲义 PDF 页眉）
function formatDateDisplay(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// 将单篇串讲归档的讲稿正文与验收微测验拼接为标准 Markdown
function buildArchiveMarkdown(archive: TargetedReviewArchiveRecord): string {
  const sections: string[] = [];
  sections.push(`# ${archive.review_title || '专题串讲讲义'}`);

  const metaParts: string[] = [`科目：${archive.subject}`];
  if (archive.created_at) {
    metaParts.push(`生成时间：${new Date(archive.created_at).toLocaleString('zh-CN')}`);
  }
  if (
    Array.isArray(archive.weak_points_snapshot_json) &&
    archive.weak_points_snapshot_json.length > 0
  ) {
    const kps = archive.weak_points_snapshot_json
      .map((w) => w.knowledge_point)
      .filter(Boolean)
      .join('、');
    if (kps) metaParts.push(`涵盖知识点：${kps}`);
  }
  sections.push(`> ${metaParts.join(' | ')}`);

  if (archive.lecture_markdown?.trim()) {
    sections.push(archive.lecture_markdown.trim());
  }

  const quizList = Array.isArray(archive.verification_quiz_json)
    ? archive.verification_quiz_json
    : [];
  if (quizList.length > 0) {
    const quizBlocks: string[] = ['## 验收微测验'];
    quizList.forEach((q, idx) => {
      const qNum = q.q_num || idx + 1;
      const lines: string[] = [
        `### 第 ${qNum} 题${q.knowledge_point ? `（${q.knowledge_point}）` : ''}`,
      ];
      if (q.stem?.trim()) {
        lines.push(q.stem.trim());
      }
      if (Array.isArray(q.options) && q.options.length > 0) {
        const optLines = q.options.map((opt, optIdx) => {
          const letter = OPTION_LETTERS[optIdx] || String(optIdx + 1);
          return `- ${letter}. ${opt}`;
        });
        lines.push(optLines.join('\n'));
      }
      if (q.answer?.trim()) {
        lines.push(`**参考答案：** ${q.answer.trim()}`);
      }
      if (q.analysis?.trim()) {
        lines.push(`**解析：** ${q.analysis.trim()}`);
      }
      quizBlocks.push(lines.join('\n\n'));
    });
    sections.push(quizBlocks.join('\n\n'));
  }

  return sections.join('\n\n');
}

// 本地难题剖析历史记录结构（不含任何账号敏感信息）
interface AdvisorHistoryItem {
  id: string;
  subject: Subject;
  knowledgePoint: string;
  subModule: string;
  transcribedProblem: string;
  solutionSteps: string;
  keyTakeaways: string;
  pitfallNote: string;
  completedAt: number;
}

function readAdvisorHistory(): AdvisorHistoryItem[] {
  try {
    const raw = localStorage.getItem(ADVISOR_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AdvisorHistoryItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.transcribedProblem === 'string'
      )
      .slice(0, ADVISOR_HISTORY_MAX);
  } catch {
    return [];
  }
}

function writeAdvisorHistory(items: AdvisorHistoryItem[]): void {
  try {
    localStorage.setItem(
      ADVISOR_HISTORY_KEY,
      JSON.stringify(items.slice(0, ADVISOR_HISTORY_MAX))
    );
  } catch {
    // 忽略本地存储不可用或配额溢出
  }
}

// 拼接外部难题剖析上下文供 AI 助教随题追问使用
function buildAdvisorTutorContext(params: {
  transcribedProblem: string;
  solutionSteps: string;
  keyTakeaways: string;
  pitfallNote: string;
}): string {
  return [
    params.transcribedProblem ? `【题目还原】\n${params.transcribedProblem}` : '',
    params.solutionSteps ? `【分步拆解与解答】\n${params.solutionSteps}` : '',
    params.keyTakeaways ? `【关键结论】\n${params.keyTakeaways}` : '',
    params.pitfallNote ? `【避坑提醒】\n${params.pitfallNote}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function readAdvisorDraft(): {
  subject?: Subject;
  problemText?: string;
  imagePreview?: string;
  imageBase64?: string;
  imageMime?: string;
  selectedWeakIds?: string[];
  updatedAt?: number;
} {
  try {
    const raw = sessionStorage.getItem(ADVISOR_DRAFT_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export const ReviewAdvisorTab: React.FC<ReviewAdvisorTabProps> = ({
  token,
  config,
  subjects,
  weakPoints,
  targetedReviews,
  advisorTask,
  targetedReviewTask,
  reviewLectureJumpSeq,
  onStartAnalyzeProblem,
  onCancelAnalyzeProblem,
  onRetryAnalyzeProblem,
  onDismissAdvisorTask,
  onStartTargetedReview,
  onCancelTargetedReview,
  onRetryTargetedReview,
  onDismissTargetedReview,
  onRefreshTargetedReviews,
  onDeleteTargetedReview,
  onVerificationSuccess,
  onNotify,
  prefillRequest,
  focusWeakPointRequest,
  focusArchiveRequest,
}) => {
  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  const archiveSubjects = useMemo<Array<'全部' | Subject>>(() => {
    const extra = targetedReviews
      .map((r) => r.subject)
      .filter((s) => s && !enabledSubjectNames.includes(s));
    return ['全部', ...Array.from(new Set([...enabledSubjectNames, ...extra]))];
  }, [enabledSubjectNames, targetedReviews]);

  const initialDraft = useRef(readAdvisorDraft());
  const [subject, setSubject] = useState<Subject>(() => {
    const draftSubj = initialDraft.current.subject;
    if (draftSubj && enabledSubjectNames.includes(draftSubj)) return draftSubj;
    return enabledSubjectNames[0] || '数学一';
  });
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [usePastExams, setUsePastExams] = useState(false);

  useEffect(() => {
    if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(subject)) {
      setSubject(enabledSubjectNames[0]);
      setSelectedWeakIds([]);
      setSelectedQuizOptions({});
    }
  }, [enabledSubjectNames, subject]);

  // Left: External problem, image cropper & draft states
  const [problemText, setProblemText] = useState(initialDraft.current.problemText || '');
  const [imagePreview, setImagePreview] = useState(initialDraft.current.imagePreview || '');
  const [imageBase64, setImageBase64] = useState(initialDraft.current.imageBase64 || '');
  const [imageMime, setImageMime] = useState(initialDraft.current.imageMime || 'image/jpeg');
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [lastRawImageFile, setLastRawImageFile] = useState<File | null>(null);
  const [compressingImage, setCompressingImage] = useState(false);
  const [localFormError, setLocalFormError] = useState('');
  const lastPrefillSeqRef = useRef<number>(0);

  // GAP-06：从历年真题库划选「送剖析」预填科目与题干
  useEffect(() => {
    if (!prefillRequest || prefillRequest.seq === lastPrefillSeqRef.current) return;
    lastPrefillSeqRef.current = prefillRequest.seq;
    const targetSubject = enabledSubjectNames.includes(prefillRequest.subject)
      ? prefillRequest.subject
      : enabledSubjectNames[0] || prefillRequest.subject;
    setSubject(targetSubject);
    setProblemText(prefillRequest.problemText || '');
    setLocalFormError('');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [prefillRequest, enabledSubjectNames]);
  const [highlightResult, setHighlightResult] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(
    initialDraft.current.updatedAt || null
  );

  const analysisResultRef = useRef<HTMLDivElement>(null);
  const lectureResultRef = useRef<HTMLDivElement>(null);
  const lastCompletedAtRef = useRef<number | undefined>(undefined);
  const lastLectureCompletedAtRef = useRef<number | undefined>(undefined);
  const lastFocusWeakSeqRef = useRef<number>(0);
  const lastFocusArchiveSeqRef = useRef<number>(0);

  // Right: Weak points selection + Dedicated Archive states
  const [selectedWeakIds, setSelectedWeakIds] = useState<string[]>(
    Array.isArray(initialDraft.current.selectedWeakIds)
      ? initialDraft.current.selectedWeakIds
      : []
  );
  const [localReviewError, setLocalReviewError] = useState('');
  const [archiveSubjectFilter, setArchiveSubjectFilter] = useState<'全部' | Subject>('全部');
  const [archiveStatusFilter, setArchiveStatusFilter] = useState<'all' | 'pending' | 'passed'>(
    'all'
  );
  // 串讲归档关键词搜索、Markdown 复制与讲义 PDF 导出状态
  const [archiveKeyword, setArchiveKeyword] = useState('');
  const [copiedArchiveId, setCopiedArchiveId] = useState<string | null>(null);
  const [archiveActionNotice, setArchiveActionNotice] = useState('');
  const [archiveActionError, setArchiveActionError] = useState('');
  const [exportingArchivePdf, setExportingArchivePdf] = useState(false);
  const [archivePdfProgress, setArchivePdfProgress] = useState('');
  const [archivePdfTarget, setArchivePdfTarget] = useState<TargetedReviewArchiveRecord | null>(
    null
  );
  const [lastArchivePdf, setLastArchivePdf] = useState<{
    filename: string;
    blobUrl: string;
    pageCount: number;
  } | null>(null);
  const archiveExportRef = useRef<HTMLDivElement>(null);
  const archivePdfBlobUrlRef = useRef<string | null>(null);
  const copyNoticeTimerRef = useRef<number | null>(null);

  const [activeArchiveId, setActiveArchiveId] = useState<string | null>(null);
  const [selectedQuizOptions, setSelectedQuizOptions] = useState<Record<number, number>>({});
  const [selfCheckCompleted, setSelfCheckCompleted] = useState(false);
  const [showQuizAnswers, setShowQuizAnswers] = useState(false);
  const [passingQuiz, setPassingQuiz] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<TargetedReviewVerifyResponse | null>(null);
  const [deletingArchiveId, setDeletingArchiveId] = useState<string | null>(null);
  const [confirmDeleteArchiveId, setConfirmDeleteArchiveId] = useState<string | null>(null);
  const [highlightLecture, setHighlightLecture] = useState(false);

  // 随题追问 AI 助教抽屉状态
  const [tutorOpen, setTutorOpen] = useState(false);
  const [tutorTitle, setTutorTitle] = useState('');
  const [tutorContextText, setTutorContextText] = useState('');

  // 一键收入错题本状态（按剖析记录键防重）
  const [savingWrongKey, setSavingWrongKey] = useState<string | null>(null);
  const [savedWrongKeys, setSavedWrongKeys] = useState<Record<string, boolean>>({});
  const [saveWrongError, setSaveWrongError] = useState('');

  // 薄弱点一键转 SRS 记忆卡状态
  const [convertingWeakId, setConvertingWeakId] = useState<string | null>(null);
  const [convertedWeakIds, setConvertedWeakIds] = useState<Record<string, boolean>>({});
  const [weakCardNotice, setWeakCardNotice] = useState('');

  // 最近剖析历史（localStorage 本地保存，最多 20 条）
  const [advisorHistory, setAdvisorHistory] = useState<AdvisorHistoryItem[]>(() =>
    readAdvisorHistory()
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  const analyzing = advisorTask?.status === 'running';
  const analysisResult =
    advisorTask?.status === 'done' && advisorTask.result ? advisorTask.result : null;
  const reviewing = targetedReviewTask?.status === 'running';
  const reviewResult =
    targetedReviewTask?.status === 'done' && targetedReviewTask.result
      ? targetedReviewTask.result
      : null;
  const reviewError =
    localReviewError ||
    (targetedReviewTask?.status === 'error'
      ? targetedReviewTask.error || '生成串讲与微测验失败'
      : '');
  const subjectWeakPoints = weakPoints.filter((w) => w.subject === subject);
  const hasAnyDraft = Boolean(problemText.trim() || imageBase64);

  // Auto-persist text, image, subject, and selectedWeakIds draft to sessionStorage
  useEffect(() => {
    const now = Date.now();
    try {
      sessionStorage.setItem(
        ADVISOR_DRAFT_KEY,
        JSON.stringify({
          subject,
          problemText,
          imagePreview,
          imageBase64,
          imageMime,
          selectedWeakIds,
          updatedAt: now,
        })
      );
      if (problemText.trim() || imageBase64 || selectedWeakIds.length > 0) {
        setDraftSavedAt(now);
      }
    } catch {
      try {
        sessionStorage.setItem(
          ADVISOR_DRAFT_KEY,
          JSON.stringify({ subject, problemText, selectedWeakIds, updatedAt: now })
        );
        if (problemText.trim() || selectedWeakIds.length > 0) {
          setDraftSavedAt(now);
        }
      } catch {
        // Ignore quota error
      }
    }
  }, [subject, problemText, imagePreview, imageBase64, imageMime, selectedWeakIds]);

  // 外部难题剖析完成时清空草稿、高亮结果，并写入最近剖析历史（最多保留 20 条）
  useEffect(() => {
    if (
      advisorTask?.status === 'done' &&
      advisorTask.completedAt &&
      advisorTask.completedAt !== lastCompletedAtRef.current
    ) {
      lastCompletedAtRef.current = advisorTask.completedAt;
      setProblemText('');
      setImagePreview('');
      setImageBase64('');
      setLastRawImageFile(null);
      setDraftSavedAt(null);
      setSaveWrongError('');
      setHighlightResult(true);

      const doneAnalysis = advisorTask.result?.analysis;
      if (doneAnalysis) {
        const completedAt = advisorTask.completedAt;
        const recordId = `${advisorTask.id || 'advisor'}_${completedAt}`;
        const historySubject = advisorTask.subject || subject;
        setAdvisorHistory((prev) => {
          if (
            prev.some((item) => item.id === recordId || item.completedAt === completedAt)
          ) {
            return prev;
          }
          const nextItem: AdvisorHistoryItem = {
            id: recordId,
            subject: historySubject,
            knowledgePoint: doneAnalysis.knowledge_point || '',
            subModule: doneAnalysis.sub_module || '',
            transcribedProblem: doneAnalysis.transcribed_problem || '',
            solutionSteps: doneAnalysis.solution_steps || '',
            keyTakeaways: doneAnalysis.key_takeaways || '',
            pitfallNote: doneAnalysis.pitfall_note || '',
            completedAt,
          };
          const next = [nextItem, ...prev].slice(0, ADVISOR_HISTORY_MAX);
          writeAdvisorHistory(next);
          return next;
        });
      }

      requestAnimationFrame(() => {
        analysisResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      const timer = setTimeout(() => setHighlightResult(false), 3200);
      return () => clearTimeout(timer);
    }
  }, [advisorTask?.status, advisorTask?.completedAt, advisorTask?.id, advisorTask?.subject, advisorTask?.result, subject]);

  // Sync active archive selection when targetedReviews list changes or new review finishes
  useEffect(() => {
    if (targetedReviews.length === 0) {
      setActiveArchiveId(null);
      return;
    }
    if (!activeArchiveId || !targetedReviews.some((r) => r.id === activeArchiveId)) {
      setActiveArchiveId(targetedReviews[0].id);
    }
  }, [targetedReviews, activeArchiveId]);

  // 组件卸载时清理 PDF Blob URL 与复制提示定时器
  useEffect(() => {
    return () => {
      if (archivePdfBlobUrlRef.current) {
        URL.revokeObjectURL(archivePdfBlobUrlRef.current);
        archivePdfBlobUrlRef.current = null;
      }
      if (copyNoticeTimerRef.current) {
        window.clearTimeout(copyNoticeTimerRef.current);
        copyNoticeTimerRef.current = null;
      }
    };
  }, []);

  // Scroll & highlight targeted review archive when background job finishes or user clicks toast CTA
  useEffect(() => {
    if (!reviewResult) return;
    const completedAt = targetedReviewTask?.completedAt;
    const isFreshCompletion =
      completedAt && completedAt !== lastLectureCompletedAtRef.current;
    if (isFreshCompletion) {
      lastLectureCompletedAtRef.current = completedAt;
      if (reviewResult.archiveRecord?.id) {
        setActiveArchiveId(reviewResult.archiveRecord.id);
        setSelectedQuizOptions({});
        setVerifyFeedback(null);
        setShowQuizAnswers(false);
        setSelfCheckCompleted(false);
      }
      void onRefreshTargetedReviews();
    }
    if (isFreshCompletion || reviewLectureJumpSeq > 0) {
      setHighlightLecture(true);
      requestAnimationFrame(() => {
        lectureResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      const timer = setTimeout(() => setHighlightLecture(false), 3200);
      return () => clearTimeout(timer);
    }
  }, [
    reviewResult,
    targetedReviewTask?.completedAt,
    reviewLectureJumpSeq,
    onRefreshTargetedReviews,
  ]);

  useEffect(() => {
    if (!focusWeakPointRequest || focusWeakPointRequest.seq === lastFocusWeakSeqRef.current) return;
    lastFocusWeakSeqRef.current = focusWeakPointRequest.seq;
    if (focusWeakPointRequest.subject) {
      setSubject(focusWeakPointRequest.subject);
    }
    setSelectedWeakIds((prev) =>
      prev.includes(focusWeakPointRequest.weakPointId)
        ? prev
        : [...prev, focusWeakPointRequest.weakPointId]
    );
  }, [focusWeakPointRequest]);

  useEffect(() => {
    if (!focusArchiveRequest || focusArchiveRequest.seq === lastFocusArchiveSeqRef.current) return;
    lastFocusArchiveSeqRef.current = focusArchiveRequest.seq;
    setArchiveSubjectFilter('全部');
    setArchiveStatusFilter('all');
    setArchiveKeyword('');
    setActiveArchiveId(focusArchiveRequest.archiveId);
    setHighlightLecture(true);
    const scrollTimer = window.setTimeout(() => {
      lectureResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 120);
    const clearTimer = window.setTimeout(() => setHighlightLecture(false), 3200);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusArchiveRequest]);

  const handleAppendTranscript = (spokenText: string) => {
    const cleaned = spokenText.trim();
    if (!cleaned) return;
    setProblemText((prev) => {
      if (!prev.trim()) return cleaned;
      const sep = /[\s，。！？；：、\n]$/.test(prev) ? '' : ' ';
      return `${prev}${sep}${cleaned}`;
    });
  };

  const handleClearDraft = () => {
    setProblemText('');
    setImagePreview('');
    setImageBase64('');
    setLastRawImageFile(null);
    setLocalFormError('');
    setDraftSavedAt(null);
    try {
      sessionStorage.setItem(
        ADVISOR_DRAFT_KEY,
        JSON.stringify({ subject, selectedWeakIds })
      );
    } catch {
      // Ignore storage error
    }
  };

  const processImageFile = async (targetFile: File) => {
    setPendingCropFile(null);
    setLocalFormError('');
    setCompressingImage(true);
    try {
      const compressed = await compressImageToBase64(targetFile);
      setImagePreview(compressed.dataUrl);
      setImageBase64(compressed.base64);
      setImageMime(compressed.mimeType);
    } catch (err) {
      setLocalFormError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setCompressingImage(false);
    }
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalFormError('');
    setLastRawImageFile(file);
    setPendingCropFile(file);
  };

  const handleAnalyzeProblem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!problemText.trim() && !imageBase64) {
      setLocalFormError('请输入难题题干或上传习题截图。');
      return;
    }
    setLocalFormError('');
    await onStartAnalyzeProblem({
      subject,
      problemText: problemText.trim() || undefined,
      imageBase64: imageBase64 || undefined,
      mimeType: imageBase64 ? imageMime : undefined,
      usePastExams,
      providerChoice,
    });
  };

  // 打开随题追问 AI 助教抽屉
  const handleOpenAdvisorTutor = (params: {
    title: string;
    transcribedProblem: string;
    solutionSteps: string;
    keyTakeaways: string;
    pitfallNote: string;
  }) => {
    setTutorTitle(params.title);
    setTutorContextText(
      buildAdvisorTutorContext({
        transcribedProblem: params.transcribedProblem,
        solutionSteps: params.solutionSteps,
        keyTakeaways: params.keyTakeaways,
        pitfallNote: params.pitfallNote,
      })
    );
    setTutorOpen(true);
  };

  // 将剖析结果一键收入错题本（调用 /api/wrong-questions/manual）
  const handleSaveToWrongBook = async (params: {
    recordKey: string;
    targetSubject: Subject;
    subModule: string;
    knowledgePoint: string;
    transcribedProblem: string;
    solutionSteps: string;
    keyTakeaways: string;
    pitfallNote: string;
  }) => {
    if (savedWrongKeys[params.recordKey] || savingWrongKey === params.recordKey) return;
    setSavingWrongKey(params.recordKey);
    setSaveWrongError('');
    try {
      const mergedAnalysis = [
        params.solutionSteps || '',
        params.keyTakeaways ? `【关键结论】${params.keyTakeaways}` : '',
        params.pitfallNote ? `【避坑提醒】${params.pitfallNote}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      await apiFetch('/api/wrong-questions/manual', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: params.targetSubject || subject,
          unitTag: params.subModule || '外部难题剖析',
          knowledgePoint: params.knowledgePoint || params.subModule || '难题剖析考点',
          qType: '解答题',
          stem: (params.transcribedProblem || '').trim() || '外部难题剖析题目',
          answer: params.solutionSteps || '',
          analysis: mergedAnalysis,
          errorReason: params.pitfallNote || '难题剖析收入错题本',
        }),
      });
      setSavedWrongKeys((prev) => ({ ...prev, [params.recordKey]: true }));
      void onVerificationSuccess().catch(() => {});
    } catch (err) {
      setSaveWrongError(err instanceof Error ? err.message : '收入错题本失败，请稍后重试');
    } finally {
      setSavingWrongKey(null);
    }
  };

  // 清空本地难题剖析历史
  const handleClearAdvisorHistory = () => {
    setAdvisorHistory([]);
    setExpandedHistoryId(null);
    try {
      localStorage.removeItem(ADVISOR_HISTORY_KEY);
    } catch {
      // 忽略本地存储移除异常
    }
  };

  const currentAnalysisKey = advisorTask
    ? `${advisorTask.id || 'advisor'}_${advisorTask.completedAt || 'done'}`
    : 'current_advisor';
  const currentAnalysisSubject = advisorTask?.subject || subject;
  const isCurrentSavedWrong = Boolean(savedWrongKeys[currentAnalysisKey]);
  const isCurrentSavingWrong = savingWrongKey === currentAnalysisKey;

  const toggleWeakId = (id: string) => {
    setSelectedWeakIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  // 将薄弱点一键转为知识点记忆卡
  const handleConvertWeakToSrsCard = async (weakPointId: string) => {
    if (convertingWeakId === weakPointId) return;
    setConvertingWeakId(weakPointId);
    setLocalReviewError('');
    try {
      const res = await srsCardFromWeakPoint(token, weakPointId);
      setConvertedWeakIds((prev) => ({ ...prev, [weakPointId]: true }));
      const msg = res.existed ? '记忆卡已存在' : '已转为记忆卡';
      setWeakCardNotice(msg);
      onNotify?.('success', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '转为记忆卡失败';
      setLocalReviewError(msg);
      onNotify?.('error', msg);
    } finally {
      setConvertingWeakId(null);
    }
  };

  const toggleQuizOption = (qNum: number, idx: number) => {
    setSelectedQuizOptions((prev) => {
      if (prev[qNum] === idx) {
        const next = { ...prev };
        delete next[qNum];
        return next;
      }
      return { ...prev, [qNum]: idx };
    });
  };

  const handleGenerateTargetedReview = async () => {
    if (selectedWeakIds.length === 0) return;
    setLocalReviewError('');
    setSelectedQuizOptions({});
    setShowQuizAnswers(false);
    setSelfCheckCompleted(false);
    setVerifyFeedback(null);

    await onStartTargetedReview({
      subject,
      weakPointIds: selectedWeakIds,
      providerChoice,
    });
  };

  const filteredArchives = useMemo(() => {
    const kw = archiveKeyword.trim().toLowerCase();
    return targetedReviews.filter((item) => {
      if (archiveSubjectFilter !== '全部' && item.subject !== archiveSubjectFilter) return false;
      if (archiveStatusFilter !== 'all' && item.status !== archiveStatusFilter) return false;
      if (kw) {
        const weakText = Array.isArray(item.weak_points_snapshot_json)
          ? item.weak_points_snapshot_json
              .map((w) => `${w.knowledge_point || ''} ${w.sub_module || ''}`)
              .join(' ')
          : '';
        const quizKpText = Array.isArray(item.verification_quiz_json)
          ? item.verification_quiz_json.map((q) => q.knowledge_point || '').join(' ')
          : '';
        const searchable = [
          item.review_title,
          item.lecture_markdown,
          weakText,
          quizKpText,
        ]
          .filter(Boolean)
          .join('\n')
          .toLowerCase();
        if (!searchable.includes(kw)) return false;
      }
      return true;
    });
  }, [targetedReviews, archiveSubjectFilter, archiveStatusFilter, archiveKeyword]);

  const activeArchive =
    filteredArchives.find((a) => a.id === activeArchiveId) || filteredArchives[0] || null;

  const hasArchiveFilter =
    archiveSubjectFilter !== '全部' ||
    archiveStatusFilter !== 'all' ||
    Boolean(archiveKeyword.trim());

  const handleSelectArchive = (archive: TargetedReviewArchiveRecord) => {
    setActiveArchiveId(archive.id);
    setLocalReviewError('');
    setArchiveActionError('');
    setArchiveActionNotice('');
    setLastArchivePdf(null);
    setVerifyFeedback(null);
    setShowQuizAnswers(archive.status === 'passed');
    setSelfCheckCompleted(archive.status === 'passed');
    const restored: Record<number, number> = {};
    if (archive.quiz_answers_json && typeof archive.quiz_answers_json === 'object') {
      for (const [k, v] of Object.entries(archive.quiz_answers_json)) {
        const qNum = Number(k);
        const optIdx = Number(v);
        if (Number.isInteger(qNum) && Number.isInteger(optIdx)) {
          restored[qNum] = optIdx;
        }
      }
    }
    setSelectedQuizOptions(restored);
  };

  // 复制当前归档的讲稿与验收微测验 Markdown 到剪贴板
  const handleCopyArchiveMarkdown = async (archive: TargetedReviewArchiveRecord) => {
    setArchiveActionError('');
    setArchiveActionNotice('');
    setLastArchivePdf(null);
    try {
      const markdown = buildArchiveMarkdown(archive);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(markdown);
      } else {
        // 非 HTTPS 环境的剪贴板降级复制方案
        const textarea = document.createElement('textarea');
        textarea.value = markdown;
        textarea.style.position = 'fixed';
        textarea.style.left = '-100000px';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        textarea.remove();
        if (!ok) {
          throw new Error('浏览器未授予剪贴板写入权限。');
        }
      }

      setCopiedArchiveId(archive.id);
      setArchiveActionNotice('已复制讲稿正文与验收微测验 Markdown 到剪贴板。');
      if (copyNoticeTimerRef.current) {
        window.clearTimeout(copyNoticeTimerRef.current);
      }
      copyNoticeTimerRef.current = window.setTimeout(() => {
        setCopiedArchiveId(null);
        copyNoticeTimerRef.current = null;
      }, 2500);
    } catch (err) {
      setArchiveActionError(
        err instanceof Error ? `复制 Markdown 失败：${err.message}` : '复制 Markdown 失败，请重试。'
      );
    }
  };

  // 下载当前归档的讲稿与验收微测验为本地 .md 文件
  const handleDownloadArchiveMarkdown = (archive: TargetedReviewArchiveRecord) => {
    setArchiveActionError('');
    setArchiveActionNotice('');
    setLastArchivePdf(null);
    try {
      const markdown = buildArchiveMarkdown(archive);
      const safeTitle = (archive.review_title || '专题串讲讲义')
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim()
        .slice(0, 60);
      const archiveDate = archive.created_at ? new Date(archive.created_at) : new Date();
      const dateStr = Number.isNaN(archiveDate.getTime())
        ? formatDateYYYYMMDD()
        : formatDateYYYYMMDD(archiveDate);
      const filename = `${safeTitle}_${dateStr}.md`;
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setArchiveActionNotice(`已下载讲义文件《${filename}》。`);
    } catch (err) {
      setArchiveActionError(
        err instanceof Error ? `下载 Markdown 失败：${err.message}` : '下载 Markdown 失败，请重试。'
      );
    }
  };

  // 导出当前选中的串讲归档为 A4 讲义 PDF（动态加载 pdfExport）
  const handleExportArchivePdf = async (archive: TargetedReviewArchiveRecord) => {
    setArchiveActionError('');
    setArchiveActionNotice('');
    setExportingArchivePdf(true);
    setArchivePdfProgress('正在排版串讲讲义与公式...');
    setArchivePdfTarget(archive);

    try {
      // 等待隐藏 A4 容器完成 DOM 挂载与 KaTeX 渲染
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );

      if (!archiveExportRef.current) {
        throw new Error('讲义 PDF 导出容器未就绪，请重试。');
      }

      const { exportExamElementToPdf } = await import('../lib/pdfExport');
      const safeTitle = (archive.review_title || archive.subject || '专题串讲')
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
      const filename = `串讲_${safeTitle || archive.subject}_${formatDateYYYYMMDD()}`;

      const result = await exportExamElementToPdf(archiveExportRef.current, {
        filename,
        onProgress: (msg) => setArchivePdfProgress(msg),
      });

      if (archivePdfBlobUrlRef.current) {
        URL.revokeObjectURL(archivePdfBlobUrlRef.current);
      }
      archivePdfBlobUrlRef.current = result.blobUrl;
      setLastArchivePdf({
        filename: result.filename,
        blobUrl: result.blobUrl,
        pageCount: result.pageCount,
      });
      setArchiveActionNotice(`已导出《${result.filename}》（共 ${result.pageCount} 页）。`);
    } catch (err) {
      setArchiveActionError(
        err instanceof Error ? err.message : '导出讲义 PDF 失败，请重试。'
      );
    } finally {
      setExportingArchivePdf(false);
      setArchivePdfProgress('');
      setArchivePdfTarget(null);
    }
  };

  const handleSubmitArchiveVerification = async (archiveId: string) => {
    setPassingQuiz(true);
    setLocalReviewError('');
    setVerifyFeedback(null);
    try {
      const payloadAnswers: Record<string, number> = {};
      for (const [k, v] of Object.entries(selectedQuizOptions)) {
        payloadAnswers[String(k)] = v;
      }
      const res = await apiFetch<TargetedReviewVerifyResponse>(
        `/api/targeted-reviews/${archiveId}/verify`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            selectedAnswers: payloadAnswers,
            selfCheckCompleted,
          }),
        }
      );
      setVerifyFeedback(res);
      if (res.passed) {
        setShowQuizAnswers(true);
        setSelectedWeakIds([]);
        await Promise.all([onRefreshTargetedReviews(), onVerificationSuccess()]);
      } else {
        await onRefreshTargetedReviews();
      }
    } catch (err) {
      setLocalReviewError(err instanceof Error ? err.message : '提交验收判分失败');
    } finally {
      setPassingQuiz(false);
    }
  };

  const handleConfirmDeleteArchive = async (id: string) => {
    setDeletingArchiveId(id);
    setLocalReviewError('');
    try {
      await onDeleteTargetedReview(id);
      setConfirmDeleteArchiveId(null);
      if (activeArchiveId === id) {
        setActiveArchiveId(null);
        setVerifyFeedback(null);
      }
    } catch (err) {
      setLocalReviewError(err instanceof Error ? err.message : '删除串讲记录失败');
    } finally {
      setDeletingArchiveId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Subject Top Switcher */}
      <div className="academic-card rounded-2xl p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
          {enabledSubjectNames.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setSubject(s);
                setSelectedWeakIds([]);
                setSelectedQuizOptions({});
              }}
              className={`px-4 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                subject === s
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
          <span>
            「{subject}」已记录{' '}
            <strong className="font-mono tabular-nums text-[var(--text-primary)]">
              {subjectWeakPoints.length}
            </strong>{' '}
            个核心薄弱点
          </span>
          {config.llm.customReady && (
            <select
              value={providerChoice}
              onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
              className="px-3 py-1.5 text-xs academic-input rounded-xl"
            >
              <option value="auto">默认推理引擎</option>
              <option value="openai_compatible">{config.llm.customTextModel}</option>
              {config.llm.geminiReady && <option value="gemini">Gemini</option>}
            </select>
          )}
        </div>
      </div>

      {/* Two-column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: External Problem Dissection */}
        <section className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              01. 外部难题联合剖析（本地教辅 + 联网）
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              遇到 1000 题 / 王道习题 / 真题疑难点随时粘贴或拍照，AI 自动翻书联网讲解并记住弱点
            </p>
          </div>

          <form onSubmit={handleAnalyzeProblem} className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  难题题干 / 思路描述（支持打字、语音听写/云转写或下方裁切拍图）
                </label>
                {hasAnyDraft && (
                  <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    {draftSavedAt && <span>草稿已自动暂存</span>}
                    <button
                      type="button"
                      onClick={handleClearDraft}
                      disabled={analyzing}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 dark:hover:text-red-400 font-medium"
                    >
                      <Trash2 className="w-3 h-3" />
                      清空草稿
                    </button>
                  </div>
                )}
              </div>

              <VoiceInputControl
                token={token}
                subjectHint={subject}
                providerChoice={providerChoice}
                disabled={analyzing}
                onTranscript={handleAppendTranscript}
              />

              <textarea
                rows={4}
                value={problemText}
                onChange={(e) => setProblemText(e.target.value)}
                placeholder={`在此粘贴或口述【${subject}】外部难题题干与卡壳思路（也可直接下方拍照/上传习题截图）...`}
                className="w-full px-3.5 py-3 text-sm academic-input rounded-xl leading-[1.7]"
              />

              <label className="flex items-center justify-between gap-2.5 p-3 rounded-xl academic-subtle cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                <div className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                  <BookOpen className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                  <span>分析时按需参考「历年真题库」同类考法与命题风格</span>
                </div>
                <input
                  type="checkbox"
                  checked={usePastExams}
                  onChange={(e) => setUsePastExams(e.target.checked)}
                  className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                {compressingImage ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)]" />
                ) : (
                  <Camera className="w-4 h-4 text-[var(--accent-text)]" />
                )}
                {compressingImage ? '压缩处理中...' : '拍题并裁切'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={compressingImage || analyzing}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                <Upload className="w-4 h-4 text-[var(--accent-text)]" />
                相册选图裁切
                <input
                  type="file"
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  disabled={compressingImage || analyzing}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              选图后可交互式框选单道题干再识图（也可跳过裁切直接使用原图）；当前识图引擎：
              <span className="font-medium text-[var(--text-secondary)]">
                {providerChoice === 'gemini'
                  ? 'Gemini Vision'
                  : providerChoice === 'openai_compatible'
                  ? config.llm.customVisionModel || config.llm.customTextModel
                  : config.llm.defaultProvider === 'openai_compatible'
                  ? `${config.llm.customVisionModel || config.llm.customTextModel}（不支持视觉时自动回退 Gemini）`
                  : 'Gemini Vision'}
              </span>
            </p>

            {imagePreview && (
              <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-subtle)]">
                <img
                  src={imagePreview}
                  alt="外部难题截图"
                  className="w-full max-h-52 object-contain mx-auto"
                />
                <div className="absolute top-2 right-2 flex items-center gap-1.5">
                  {lastRawImageFile && (
                    <button
                      type="button"
                      onClick={() => setPendingCropFile(lastRawImageFile)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Crop className="w-3 h-3" />
                      重新裁切
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setImagePreview('');
                      setImageBase64('');
                      setLastRawImageFile(null);
                    }}
                    className="px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    清除截图
                  </button>
                </div>
              </div>
            )}

            {localFormError && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {localFormError}
              </div>
            )}

            {/* Step-by-Step Progress Stepper during Waiting */}
            {advisorTask && advisorTask.status === 'running' && (
              <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--accent-text)] flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    {advisorTask.stageLabel}
                  </span>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                      {advisorTask.pct}%
                    </span>
                    <button
                      type="button"
                      onClick={onCancelAnalyzeProblem}
                      className="text-red-600 dark:text-red-400 hover:underline font-medium"
                    >
                      取消剖析
                    </button>
                  </div>
                </div>

                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                    style={{ width: `${Math.max(8, advisorTask.pct)}%` }}
                  />
                </div>

                <div className="grid grid-cols-4 gap-1.5 text-[10px] text-center">
                  {[
                    '上传中',
                    advisorTask.hasImage ? '识别题干' : '解析题干',
                    '检索联网分析',
                    '写入薄弱点',
                  ].map((stepLabel, idx) => (
                    <div
                      key={stepLabel}
                      className={`py-1 px-1 rounded-md transition-colors ${
                        advisorTask.stepIndex === idx
                          ? 'bg-[var(--accent)] text-white font-semibold'
                          : advisorTask.stepIndex > idx
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      }`}
                    >
                      {idx + 1}. {stepLabel}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Cancelled or Failed Banner with Clear Cause & One-Click Retry */}
            {advisorTask && (advisorTask.status === 'error' || advisorTask.status === 'cancelled') && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span className="leading-relaxed">
                    {advisorTask.status === 'cancelled'
                      ? '已取消本次题目剖析。题目与截图已保留，可随时重试。'
                      : `分析失败：${advisorTask.error || '服务响应异常，请重试。'}`}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {advisorTask.lastPayload && (
                    <button
                      type="button"
                      onClick={onRetryAnalyzeProblem}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/30 font-medium hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="w-3 h-3" />
                      一键重试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissAdvisorTask}
                    aria-label="关闭错误提示"
                    className="p-1 hover:opacity-75"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={analyzing}
              className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
            >
              {analyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {advisorTask?.stageLabel || '正在检索讲义与联网深度剖析...'}（{advisorTask?.pct ?? 15}%）
                  </span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  联合剖析并记入薄弱点
                </>
              )}
            </button>
          </form>

          {analysisResult && (
            <div
              ref={analysisResultRef}
              className={`pt-5 border-t border-[var(--border-subtle)] space-y-4 max-w-3xl rounded-2xl transition-all duration-500 ${
                highlightResult
                  ? 'ring-2 ring-[var(--accent)] bg-[var(--accent-soft)]/30 p-4'
                  : ''
              }`}
            >
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  剖析已完成并写入「{analysisResult.analysis.sub_module}」薄弱点记忆！
                </span>
                <button
                  type="button"
                  onClick={onDismissAdvisorTask}
                  aria-label="关闭完成条"
                  className="hover:opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  {analysisResult.analysis.sub_module}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--accent-text)] font-medium">
                  考点：{analysisResult.analysis.knowledge_point}
                </span>
                <span aria-hidden="true">·</span>
                <span>匹配本地讲义 {analysisResult.localRefsCount} 段</span>
              </div>

              {/* 快捷操作栏：随题追问 AI + 一键收入错题本 */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    handleOpenAdvisorTutor({
                      title: `难题剖析 · ${
                        analysisResult.analysis.knowledge_point ||
                        analysisResult.analysis.sub_module
                      }`,
                      transcribedProblem: analysisResult.analysis.transcribed_problem,
                      solutionSteps: analysisResult.analysis.solution_steps,
                      keyTakeaways: analysisResult.analysis.key_takeaways,
                      pitfallNote: analysisResult.analysis.pitfall_note,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-medium transition-colors"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  不懂？追问 AI
                </button>

                <button
                  type="button"
                  disabled={isCurrentSavingWrong || isCurrentSavedWrong}
                  onClick={() =>
                    void handleSaveToWrongBook({
                      recordKey: currentAnalysisKey,
                      targetSubject: currentAnalysisSubject,
                      subModule: analysisResult.analysis.sub_module,
                      knowledgePoint: analysisResult.analysis.knowledge_point,
                      transcribedProblem: analysisResult.analysis.transcribed_problem,
                      solutionSteps: analysisResult.analysis.solution_steps,
                      keyTakeaways: analysisResult.analysis.key_takeaways,
                      pitfallNote: analysisResult.analysis.pitfall_note,
                    })
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors disabled:opacity-70 ${
                    isCurrentSavedWrong
                      ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                  }`}
                >
                  {isCurrentSavingWrong ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在收入错题本...
                    </>
                  ) : isCurrentSavedWrong ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      已收入错题本
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      一键收入错题本
                    </>
                  )}
                </button>
              </div>

              {saveWrongError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
                  <span>{saveWrongError}</span>
                  <button
                    type="button"
                    onClick={() => setSaveWrongError('')}
                    aria-label="关闭收入错题错误提示"
                    className="hover:opacity-75"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">题目还原</div>
                <MathText
                  content={analysisResult.analysis.transcribed_problem}
                  className="text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  分步拆解与思路切入
                </div>
                <MathText
                  content={analysisResult.analysis.solution_steps}
                  className="text-sm"
                />
              </div>

              {analysisResult.analysis.key_takeaways && (
                <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                  <div className="text-xs font-semibold text-[var(--accent-text)]">
                    关键结论与解题通法
                  </div>
                  <MathText
                    content={analysisResult.analysis.key_takeaways}
                    className="text-xs text-[var(--text-secondary)]"
                  />
                </div>
              )}

              <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-1.5">
                <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                  已记忆避坑笔记
                </div>
                <MathText
                  content={analysisResult.analysis.pitfall_note}
                  className="text-xs text-amber-900 dark:text-amber-200"
                />
              </div>

              {analysisResult.webSources.length > 0 && (
                <div className="space-y-1.5 text-xs text-[var(--text-muted)]">
                  <div className="font-semibold text-[var(--text-secondary)]">联网参考来源</div>
                  <ul className="space-y-1 text-[var(--accent-text)]">
                    {analysisResult.webSources
                      .filter((s) => /^https?:\/\//i.test(s.url || ''))
                      .map((s, idx) => (
                        <li key={idx} className="truncate">
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                          >
                            {s.title || s.url}
                          </a>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* 可折叠的最近剖析历史（本地 localStorage，最多 20 条） */}
          <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setHistoryOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)] transition-colors"
              >
                {historyOpen ? (
                  <ChevronDown className="w-4 h-4 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
                )}
                <History className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>最近剖析历史（{advisorHistory.length}）</span>
              </button>

              {advisorHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAdvisorHistory}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  清空历史
                </button>
              )}
            </div>

            {historyOpen && (
              <div className="space-y-2.5">
                {saveWrongError && !analysisResult && (
                  <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
                    <span>{saveWrongError}</span>
                    <button
                      type="button"
                      onClick={() => setSaveWrongError('')}
                      aria-label="关闭收入错题错误提示"
                      className="hover:opacity-75"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {advisorHistory.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)] py-2">
                    暂无本地剖析历史，每次难题剖析完成后会自动保存在本机（最多 20 条）。
                  </p>
                ) : (
                  advisorHistory.map((item) => {
                    const isExpanded = expandedHistoryId === item.id;
                    const isSaved = Boolean(savedWrongKeys[item.id]);
                    const isSaving = savingWrongKey === item.id;
                    const formattedDate = new Date(item.completedAt).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    const stemSummary = item.transcribedProblem.replace(/\s+/g, ' ').trim();

                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedHistoryId((prev) => (prev === item.id ? null : item.id))
                          }
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[var(--bg-hover)] transition-colors space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium shrink-0">
                                {item.subject}
                              </span>
                              <span className="font-semibold text-[var(--text-primary)] truncate">
                                {item.knowledgePoint || item.subModule || '外部难题'}
                              </span>
                            </div>
                            <span className="text-[var(--text-muted)] font-mono tabular-nums shrink-0">
                              {formattedDate}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--text-secondary)] line-clamp-1">
                            {stemSummary || '（无题干摘要）'}
                          </p>
                        </button>

                        {isExpanded && (
                          <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-3 bg-[var(--bg-canvas)]/35">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenAdvisorTutor({
                                    title: `历史剖析 · ${
                                      item.knowledgePoint || item.subModule || item.subject
                                    }`,
                                    transcribedProblem: item.transcribedProblem,
                                    solutionSteps: item.solutionSteps,
                                    keyTakeaways: item.keyTakeaways,
                                    pitfallNote: item.pitfallNote,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-[11px] font-medium transition-colors"
                              >
                                <MessageSquare className="w-3 h-3" />
                                不懂？追问 AI
                              </button>

                              <button
                                type="button"
                                disabled={isSaving || isSaved}
                                onClick={() =>
                                  void handleSaveToWrongBook({
                                    recordKey: item.id,
                                    targetSubject: item.subject,
                                    subModule: item.subModule,
                                    knowledgePoint: item.knowledgePoint,
                                    transcribedProblem: item.transcribedProblem,
                                    solutionSteps: item.solutionSteps,
                                    keyTakeaways: item.keyTakeaways,
                                    pitfallNote: item.pitfallNote,
                                  })
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors disabled:opacity-70 ${
                                  isSaved
                                    ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                                }`}
                              >
                                {isSaving ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : isSaved ? (
                                  <Check className="w-3 h-3" />
                                ) : (
                                  <BookmarkPlus className="w-3 h-3 text-[var(--accent-text)]" />
                                )}
                                {isSaving ? '收入中...' : isSaved ? '已收入错题本' : '一键收入错题本'}
                              </button>
                            </div>

                            <div className="p-3 rounded-lg academic-subtle space-y-1">
                              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                题目还原
                              </div>
                              <MathText content={item.transcribedProblem} className="text-xs" />
                            </div>

                            <div className="space-y-1">
                              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                分步拆解与解答
                              </div>
                              <MathText content={item.solutionSteps} className="text-xs" />
                            </div>

                            {item.keyTakeaways && (
                              <div className="p-3 rounded-lg academic-subtle space-y-1">
                                <div className="text-[11px] font-semibold text-[var(--accent-text)]">
                                  关键结论
                                </div>
                                <MathText
                                  content={item.keyTakeaways}
                                  className="text-xs text-[var(--text-secondary)]"
                                />
                              </div>
                            )}

                            {item.pitfallNote && (
                              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 space-y-1">
                                <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                                  避坑提醒
                                </div>
                                <MathText
                                  content={item.pitfallNote}
                                  className="text-xs text-amber-900 dark:text-amber-200"
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right: Weak Points Memory Dashboard & Targeted Verification */}
        <section className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                02. 分科薄弱点画像与验收闭环
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                按掌握度由低到高排序；勾选薄弱点一键生成“专题串讲 + 验收微测验”
              </p>
            </div>
            <button
              type="button"
              disabled={selectedWeakIds.length === 0 || reviewing}
              onClick={handleGenerateTargetedReview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0 shadow-xs"
            >
              {reviewing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  后台生成中（{targetedReviewTask?.pct ?? 12}%）...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  生成串讲 + 验收（{selectedWeakIds.length}）
                </>
              )}
            </button>
          </div>

          {targetedReviewTask && targetedReviewTask.status === 'running' && (
            <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--accent-text)] flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  {targetedReviewTask.stageLabel}
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                    {targetedReviewTask.pct}%
                  </span>
                  <button
                    type="button"
                    onClick={onCancelTargetedReview}
                    className="text-red-600 dark:text-red-400 hover:underline font-medium"
                  >
                    取消生成
                  </button>
                </div>
              </div>

              <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(8, targetedReviewTask.pct)}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-[10px] text-center">
                {['梳理薄弱点', '检索真题考点', '编排串讲与测验'].map((stepLabel, idx) => (
                  <div
                    key={stepLabel}
                    className={`py-1 px-1 rounded-md transition-colors ${
                      targetedReviewTask.stepIndex === idx
                        ? 'bg-[var(--accent)] text-white font-semibold'
                        : targetedReviewTask.stepIndex > idx
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium'
                        : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    }`}
                  >
                    {idx + 1}. {stepLabel}
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                支持后台运行：切往其他页面不会中断，完成后右下角浮窗将通知你一键跳转。
              </p>
            </div>
          )}

          {targetedReviewTask &&
            (targetedReviewTask.status === 'error' ||
              targetedReviewTask.status === 'cancelled') && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    {targetedReviewTask.status === 'cancelled'
                      ? '已取消本次串讲生成，勾选记录已保留，可随时重新生成。'
                      : reviewError}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {targetedReviewTask.lastPayload && (
                    <button
                      type="button"
                      onClick={onRetryTargetedReview}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/30 font-medium hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="w-3 h-3" />
                      一键重试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissTargetedReview}
                    aria-label="关闭串讲失败提示"
                    className="p-1 hover:opacity-75"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

          {localReviewError && targetedReviewTask?.status !== 'error' && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
              {localReviewError}
            </div>
          )}

          {weakCardNotice && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
              <span>{weakCardNotice}</span>
              <button
                type="button"
                onClick={() => setWeakCardNotice('')}
                aria-label="关闭转卡提示"
                className="hover:opacity-75"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {subjectWeakPoints.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <BrainCircuit className="w-6 h-6" />
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  「{subject}」暂无记录的薄弱点
                </p>
                <p className="text-xs text-[var(--text-muted)] leading-[1.75]">
                  在左侧粘贴或拍题剖析一道难题，或在「作答批改」归档失分题后，系统会自动汇总高频漏洞并按掌握度排序。
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
              {subjectWeakPoints.map((wp) => {
                const checked = selectedWeakIds.includes(wp.id);
                const masteryColor =
                  wp.mastery_score >= 75
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : wp.mastery_score >= 45
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-red-600 dark:text-red-400';
                const masteryBarColor =
                  wp.mastery_score >= 75
                    ? 'bg-emerald-500'
                    : wp.mastery_score >= 45
                    ? 'bg-amber-500'
                    : 'bg-red-500';
                return (
                  <label
                    key={wp.id}
                    className={`block p-4 rounded-xl border cursor-pointer transition-all ${
                      checked
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/25'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleWeakId(wp.id)}
                        className="mt-1 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {wp.knowledge_point}
                          </span>
                          <span
                            className={`text-xs font-mono tabular-nums font-semibold shrink-0 ${masteryColor}`}
                          >
                            掌握度 {wp.mastery_score}/100
                          </span>
                        </div>
                        <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${masteryBarColor}`}
                            style={{ width: `${Math.max(6, Math.min(100, wp.mastery_score))}%` }}
                          />
                        </div>
                        <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span>{wp.sub_module}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              暴露 {wp.hit_count} 次
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={convertingWeakId === wp.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleConvertWeakToSrsCard(wp.id);
                            }}
                            title="将该薄弱点转为间隔重复记忆卡"
                            className={`px-2 py-0.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50 ${
                              convertedWeakIds[wp.id]
                                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {convertingWeakId === wp.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Layers className="w-3 h-3 text-[var(--accent-text)]" />
                            )}
                            {convertedWeakIds[wp.id] ? '已转记忆卡' : '转记忆卡'}
                          </button>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line leading-[1.7]">
                          {wp.ai_summary}
                        </p>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] flex items-start gap-2 leading-relaxed">
            <Lock className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0 mt-0.5" />
            <span>
              掌握度门禁机制：生成串讲后将自动保存到下方「独立串讲与验收归档区」，只有完成验收微测验并提交通过（≥60%），关联薄弱点与错题掌握度才会解禁上调。
            </span>
          </div>
        </section>
      </div>

      {/* Dedicated Targeted Review & Verification Archive Section */}
      <section
        id="targeted-review-section"
        ref={lectureResultRef}
        className={`academic-card rounded-2xl p-6 sm:p-7 space-y-5 transition-all duration-500 ${
          highlightLecture ? 'ring-2 ring-[var(--accent)]' : ''
        }`}
      >
        <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-[var(--accent-text)]" />
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                03. 独立串讲与验收归档区（持久化留存 · 验收通过门禁）
              </h2>
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              与普通错题本彻底分离，永久保留历次 AI 串讲与微测验；切页或刷新不丢失，支持按科目筛选与单条删除
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl text-xs">
              {archiveSubjects.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setArchiveSubjectFilter(s)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-colors whitespace-nowrap ${
                    archiveSubjectFilter === s
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>

            <select
              value={archiveStatusFilter}
              onChange={(e) =>
                setArchiveStatusFilter(e.target.value as 'all' | 'pending' | 'passed')
              }
              className="px-3 py-1.5 text-xs academic-input rounded-xl"
            >
              <option value="all">全部状态</option>
              <option value="pending">待完成验收</option>
              <option value="passed">已验收通过</option>
            </select>

            {/* 串讲归档关键词搜索框 */}
            <div className="relative min-w-[200px] sm:w-60">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={archiveKeyword}
                onChange={(e) => setArchiveKeyword(e.target.value)}
                placeholder="搜索标题 / 讲稿正文 / 知识点…"
                aria-label="搜索串讲归档"
                className="w-full pl-8.5 pr-7 py-1.5 text-xs academic-input rounded-xl"
              />
              {archiveKeyword && (
                <button
                  type="button"
                  onClick={() => setArchiveKeyword('')}
                  aria-label="清空归档搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {config.targetedReviewsReady === false && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              检测到 Supabase 尚未创建「targeted_reviews」归档表。请到 Supabase SQL Editor 执行最新的{' '}
              <code className="px-1 py-0.5 rounded bg-amber-500/15 font-mono">
                supabase_schema.sql
              </code>{' '}
              以开启串讲持久化与验收门禁。
            </span>
          </div>
        )}

        {filteredArchives.length === 0 ? (
          <div className="py-10 text-center space-y-2.5">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {hasArchiveFilter && targetedReviews.length > 0
                ? '当前筛选或搜索条件下暂无匹配的串讲归档'
                : '暂无已归档的串讲与验收记录'}
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              {hasArchiveFilter && targetedReviews.length > 0
                ? '可以尝试修改搜索关键词或重置科目/状态筛选条件。'
                : '在上方 02 区勾选薄弱点点击「生成串讲 + 验收」，完成后将自动长期归档至此。'}
            </p>
            {hasArchiveFilter && targetedReviews.length > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setArchiveSubjectFilter('全部');
                    setArchiveStatusFilter('all');
                    setArchiveKeyword('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  重置归档筛选
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Archive List */}
            <div className="lg:col-span-4 space-y-2.5 max-h-[640px] overflow-y-auto pr-1">
              {filteredArchives.map((item) => {
                const isSelected = activeArchive?.id === item.id;
                const isPassed = item.status === 'passed';
                return (
                  <div
                    key={item.id}
                    className={`p-3.5 rounded-xl border transition-all space-y-2 ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/25'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleSelectArchive(item)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] font-semibold text-[var(--text-primary)]">
                            {item.subject}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-semibold ${
                              isPassed
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {isPassed ? (
                              <>
                                <Unlock className="w-3 h-3" />
                                已验收通过 ({item.pass_score}%)
                              </>
                            ) : (
                              <>
                                <Lock className="w-3 h-3" />
                                待验收解禁
                              </>
                            )}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2">
                          {item.review_title}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {new Date(item.created_at).toLocaleString()} · 涵盖{' '}
                          {item.weak_point_ids?.length || 0} 个弱点
                        </div>
                      </button>

                      {confirmDeleteArchiveId === item.id ? (
                        <div className="flex flex-col gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={deletingArchiveId === item.id}
                            onClick={() => handleConfirmDeleteArchive(item.id)}
                            className="px-2 py-1 text-[11px] font-medium rounded bg-red-600 text-white hover:bg-red-700"
                          >
                            {deletingArchiveId === item.id ? '删除中' : '确认删'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteArchiveId(null)}
                            className="px-2 py-1 text-[11px] rounded border border-[var(--border-subtle)] text-[var(--text-muted)]"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteArchiveId(item.id)}
                          title="删除此条串讲与验收记录"
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 hover:bg-red-500/10 transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Active Archive Reader & Gated Verification Quiz */}
            {activeArchive && (
              <div className="lg:col-span-8 space-y-5 border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] pt-5 lg:pt-0 lg:pl-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[var(--accent-text)]">
                        {activeArchive.subject}
                      </span>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span className="text-[var(--text-muted)]">
                        {activeArchive.used_provider}
                      </span>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span
                        className={`font-semibold ${
                          activeArchive.status === 'passed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {activeArchive.status === 'passed'
                          ? `已验收通过（${activeArchive.pass_score}%）`
                          : '待提交验收（掌握度暂锁定）'}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-[var(--text-primary)]">
                      {activeArchive.review_title}
                    </h3>
                  </div>

                  {/* 归档阅读区顶部操作按钮排：复制 Markdown + 导出讲义 PDF */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyArchiveMarkdown(activeArchive)}
                      className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                        copiedArchiveId === activeArchive.id
                          ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      }`}
                    >
                      {copiedArchiveId === activeArchive.id ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          已复制 Markdown
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                          复制 Markdown
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadArchiveMarkdown(activeArchive)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-xs font-medium transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      下载 .md
                    </button>

                    <button
                      type="button"
                      disabled={exportingArchivePdf}
                      onClick={() => void handleExportArchivePdf(activeArchive)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-55"
                    >
                      {exportingArchivePdf ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {archivePdfProgress || '导出 PDF 中...'}
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5" />
                          导出讲义 PDF
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {archiveActionNotice && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span>{archiveActionNotice}</span>
                      {lastArchivePdf && (
                        <a
                          href={lastArchivePdf.blobUrl}
                          download={lastArchivePdf.filename}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600/15 hover:bg-emerald-600/25 font-semibold underline-offset-2 hover:underline"
                        >
                          <Download className="w-3 h-3" />
                          重新下载 PDF
                        </a>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setArchiveActionNotice('');
                        setLastArchivePdf(null);
                      }}
                      aria-label="关闭归档操作提示"
                      className="hover:opacity-75 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {archiveActionError && (
                  <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
                    <span>{archiveActionError}</span>
                    <button
                      type="button"
                      onClick={() => setArchiveActionError('')}
                      aria-label="关闭归档错误提示"
                      className="hover:opacity-75 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {Array.isArray(activeArchive.weak_points_snapshot_json) &&
                  activeArchive.weak_points_snapshot_json.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {activeArchive.weak_points_snapshot_json.map((w) => (
                        <span
                          key={w.id}
                          className="text-[11px] px-2 py-0.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                        >
                          {w.knowledge_point}
                        </span>
                      ))}
                    </div>
                  )}

                {/* Lecture Content */}
                <div className="p-5 rounded-xl academic-subtle">
                  <MathText content={activeArchive.lecture_markdown} className="text-sm" />
                </div>

                {/* Verification Quiz */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                      定点验收微测验（{activeArchive.verification_quiz_json?.length || 0} 题 ·
                      达标门槛 ≥ 60%）
                    </h4>
                    <button
                      type="button"
                      onClick={() => setShowQuizAnswers((v) => !v)}
                      className="text-xs font-medium text-[var(--accent-text)] hover:underline"
                    >
                      {showQuizAnswers ? '收起答案与解析' : '核对参考答案与解析'}
                    </button>
                  </div>

                  {(activeArchive.verification_quiz_json || []).map((q) => {
                    const selectedIdx = selectedQuizOptions[q.q_num];
                    const evalItem = verifyFeedback?.questionEvaluations.find(
                      (ev) => ev.q_num === q.q_num
                    );
                    const hasObjectiveOpts = Array.isArray(q.options) && q.options.length > 0;
                    return (
                      <div
                        key={q.q_num}
                        className="p-4 sm:p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-[var(--text-muted)]">
                            验收第 {q.q_num} 题 · {q.knowledge_point}
                          </span>
                          {evalItem && evalItem.isObjective && (
                            <span
                              className={`font-semibold ${
                                evalItem.correct
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {evalItem.correct
                                ? `答对（选 ${evalItem.userSelected}）`
                                : `判错（选 ${evalItem.userSelected} · 答案 ${evalItem.expectedAnswer}）`}
                            </span>
                          )}
                        </div>
                        <MathText content={q.stem} className="text-[15px]" />
                        {hasObjectiveOpts && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                            {q.options!.map((o, idx) => {
                              const isSelected = selectedIdx === idx;
                              const letter = OPTION_LETTERS[idx] || String(idx + 1);
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => toggleQuizOption(q.q_num, idx)}
                                  aria-pressed={isSelected}
                                  className={`group text-left p-3 rounded-xl border transition-all flex items-start gap-2.5 ${
                                    isSelected
                                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30 shadow-xs'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]'
                                  }`}
                                >
                                  <span
                                    className={`w-5 h-5 rounded-md text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                                      isSelected
                                        ? 'bg-[var(--accent)] text-white'
                                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] group-hover:text-[var(--accent-text)]'
                                    }`}
                                  >
                                    {isSelected ? <Check className="w-3 h-3" /> : letter}
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <MathText content={o} className="text-xs" />
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {showQuizAnswers && (
                          <div className="mt-2 pt-3 border-t border-[var(--border-subtle)] space-y-2 text-xs">
                            <div className="space-y-1">
                              <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                                参考答案：
                              </div>
                              <MathText content={q.answer} className="block text-xs font-medium" />
                            </div>
                            <MathText
                              content={q.analysis}
                              className="text-xs text-[var(--text-secondary)]"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {(activeArchive.verification_quiz_json || []).every(
                    (q) => !Array.isArray(q.options) || q.options.length === 0
                  ) && (
                    <label className="flex items-center gap-2.5 p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs text-[var(--text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selfCheckCompleted}
                        onChange={(e) => setSelfCheckCompleted(e.target.checked)}
                        className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <span>我已完整演练上述主观验收题，并对照解析确认掌握对应薄弱点。</span>
                    </label>
                  )}

                  {verifyFeedback && (
                    <div
                      className={`p-3.5 rounded-xl border text-xs flex items-start gap-2 ${
                        verifyFeedback.passed
                          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/10 border-amber-500/25 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {verifyFeedback.passed ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span>{verifyFeedback.message}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={passingQuiz}
                    onClick={() => handleSubmitArchiveVerification(activeArchive.id)}
                    className={`w-full min-h-[44px] py-2.5 px-4 rounded-xl text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs disabled:opacity-60 ${
                      activeArchive.status === 'passed'
                        ? 'bg-slate-700 hover:bg-slate-800'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {passingQuiz ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        正在判分并校验掌握度门禁...
                      </>
                    ) : activeArchive.status === 'passed' ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        重新核对本次验收答题（已解锁掌握度）
                      </>
                    ) : (
                      <>
                        <Unlock className="w-4 h-4" />
                        提交验收判分（达标 ≥ 60% 解禁上调掌握度）
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <ImageCropperModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        outputMime="image/jpeg"
        title="裁切难题截图区域"
        subtitle="框选单道难题与选项区域再送入识图，可提高识别准确率并节省处理耗时"
        onConfirmCropped={(croppedFile) => {
          void processImageFile(croppedFile);
        }}
        onUseOriginal={(originalFile) => {
          void processImageFile(originalFile);
        }}
        onCancel={() => setPendingCropFile(null)}
      />

      <QuestionTutorDrawer
        token={token}
        open={tutorOpen}
        onClose={() => setTutorOpen(false)}
        contextType="advisor"
        contextTitle={tutorTitle}
        contextText={tutorContextText}
      />

      {/* 隐藏 A4 串讲讲义 PDF 导出容器（仅渲染当前选中的归档，浅色白底黑字） */}
      <div
        ref={archiveExportRef}
        aria-hidden="true"
        style={{
          ...ARCHIVE_PDF_LIGHT_VARS,
          position: 'fixed',
          left: '-100000px',
          top: 0,
          width: '794px',
          background: '#ffffff',
          color: '#111827',
          padding: '40px',
          zIndex: -9999,
          fontFamily:
            'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
        }}
      >
        {archivePdfTarget && (
          <div style={{ color: '#111827', background: '#ffffff' }}>
            {/* 讲义页眉 */}
            <div
              style={{
                borderBottom: '2px solid #1f2937',
                paddingBottom: '14px',
                marginBottom: '20px',
              }}
            >
              <h1
                style={{
                  fontSize: '21px',
                  fontWeight: 700,
                  margin: 0,
                  color: '#111827',
                  lineHeight: 1.4,
                }}
              >
                {archivePdfTarget.review_title}
              </h1>
              <div
                style={{
                  marginTop: '8px',
                  fontSize: '12px',
                  color: '#4b5563',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '14px',
                }}
              >
                <span>科目：{archivePdfTarget.subject}</span>
                <span>导出日期：{formatDateDisplay()}</span>
                <span>
                  验收状态：
                  {archivePdfTarget.status === 'passed'
                    ? `已通过（${archivePdfTarget.pass_score}%）`
                    : '待验收'}
                </span>
              </div>
              {Array.isArray(archivePdfTarget.weak_points_snapshot_json) &&
                archivePdfTarget.weak_points_snapshot_json.length > 0 && (
                  <div
                    style={{
                      marginTop: '8px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px',
                      fontSize: '11px',
                    }}
                  >
                    {archivePdfTarget.weak_points_snapshot_json.map((w) => (
                      <span
                        key={w.id}
                        style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: '#f3f4f6',
                          border: '1px solid #d1d5db',
                          color: '#374151',
                        }}
                      >
                        {w.knowledge_point}
                      </span>
                    ))}
                  </div>
                )}
            </div>

            {/* 串讲正文 */}
            <div
              style={{
                marginBottom: '24px',
                padding: '16px 18px',
                borderRadius: '8px',
                background: '#f8fafc',
                border: '1px solid #e5e7eb',
                whiteSpace: 'pre-wrap',
                fontSize: '13px',
                lineHeight: 1.75,
                color: '#111827',
              }}
            >
              <MathText content={archivePdfTarget.lecture_markdown} className="text-[13px]" />
            </div>

            {/* 验收微测验 */}
            {Array.isArray(archivePdfTarget.verification_quiz_json) &&
              archivePdfTarget.verification_quiz_json.length > 0 && (
                <div>
                  <h2
                    style={{
                      fontSize: '16px',
                      fontWeight: 700,
                      margin: '0 0 14px 0',
                      paddingBottom: '8px',
                      borderBottom: '1px solid #d1d5db',
                      color: '#111827',
                    }}
                  >
                    验收微测验（共 {archivePdfTarget.verification_quiz_json.length} 题）
                  </h2>

                  {archivePdfTarget.verification_quiz_json.map((q, idx) => (
                    <div
                      key={q.q_num || idx}
                      className="print-avoid-break"
                      style={{
                        pageBreakInside: 'avoid',
                        breakInside: 'avoid',
                        border: '1px solid #d1d5db',
                        borderRadius: '8px',
                        padding: '14px 16px',
                        marginBottom: '14px',
                        background: '#ffffff',
                        color: '#111827',
                      }}
                    >
                      <div
                        style={{
                          fontSize: '12px',
                          fontWeight: 600,
                          color: '#374151',
                          marginBottom: '6px',
                        }}
                      >
                        第 {q.q_num || idx + 1} 题
                        {q.knowledge_point ? ` · ${q.knowledge_point}` : ''}
                      </div>

                      {/* 题干 */}
                      <div
                        style={{
                          whiteSpace: 'pre-wrap',
                          fontSize: '13px',
                          color: '#111827',
                          marginBottom: '8px',
                        }}
                      >
                        <MathText content={q.stem} className="text-[13px]" />
                      </div>

                      {/* 选项 */}
                      {Array.isArray(q.options) && q.options.length > 0 && (
                        <div style={{ marginBottom: '10px', paddingLeft: '6px' }}>
                          {q.options.map((opt, optIdx) => (
                            <div
                              key={optIdx}
                              style={{
                                display: 'flex',
                                gap: '6px',
                                marginBottom: '4px',
                                fontSize: '12px',
                                color: '#1f2937',
                                whiteSpace: 'pre-wrap',
                              }}
                            >
                              <span style={{ fontWeight: 600 }}>
                                {OPTION_LETTERS[optIdx] || optIdx + 1}.
                              </span>
                              <div style={{ flex: 1 }}>
                                <MathText content={opt} className="text-[12px]" />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* 参考答案与解析 */}
                      {(q.answer || q.analysis) && (
                        <div
                          style={{
                            padding: '10px 12px',
                            borderRadius: '6px',
                            background: '#f8fafc',
                            border: '1px solid #e5e7eb',
                            fontSize: '12px',
                            color: '#1f2937',
                          }}
                        >
                          {q.answer && (
                            <div style={{ marginBottom: q.analysis ? '6px' : 0, whiteSpace: 'pre-wrap' }}>
                              <strong style={{ color: '#065f46' }}>参考答案：</strong>
                              <MathText content={q.answer} className="text-[12px]" />
                            </div>
                          )}
                          {q.analysis && (
                            <div style={{ whiteSpace: 'pre-wrap' }}>
                              <strong style={{ color: '#374151' }}>解析：</strong>
                              <MathText content={q.analysis} className="text-[12px]" />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}
      </div>
    </div>
  );
};
