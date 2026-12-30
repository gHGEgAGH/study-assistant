import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crop,
  Eye,
  FileWarning,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  Loader2,
  MessageSquare,
  RotateCcw,
  RotateCw,
  ScanLine,
  Sparkles,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  AlignedSheetItem,
  ExamRecord,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  SheetGradeBatchSummary,
  SheetGradeItemResult,
  SheetGradeJob,
  SheetParseJob,
  SheetParseMergedResult,
  UnmatchedSheetItem,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  compressImageToBase64,
  compressSheetPageToBase64,
  dataUrlToFile,
  rotateImageDataUrl,
} from '../lib/imageUtils';
import { ImageCropperModal } from './ImageCropperModal';
import { MathText } from './MathText';

interface StagedSheetPage {
  id: string;
  fileName: string;
  dataUrl: string;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  sizeKb: number;
}

export interface SheetGraderPanelProps {
  token: string;
  config: PublicConfig;
  exams: ExamRecord[];
  activeExam: ExamRecord | null;
  activeQuestions: QuestionRecord[];
  providerChoice: ProviderChoice;
  onProviderChoiceChange: (choice: ProviderChoice) => void;
  onSelectExam: (examId: string) => Promise<void>;
  onSwitchToManualMode: () => void;
  onSyncResultsToParent: (
    entriesPatch: Record<string, { selectedOptionIdx: number | null; answerText: string }>,
    resultsPatch: Record<string, SheetGradeItemResult>
  ) => void;
  onGradedSuccess: () => Promise<void>;
  onOpenTutorForResult?: (q: QuestionRecord, res: SheetGradeItemResult) => void;
}

const MAX_SHEET_PAGES = 6;
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

const REGION_LABELS: Record<string, string> = {
  top: '页首区',
  middle: '页中区',
  bottom: '页尾区',
  full: '整页',
};

function makePageId(): string {
  return `sp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getOptionLetterIndex(letter: string, options: string[] | null): number | null {
  if (!letter || !Array.isArray(options) || options.length === 0) return null;
  const first = letter.trim().toUpperCase().slice(0, 1);
  const idx = OPTION_LETTERS.indexOf(first);
  return idx >= 0 && idx < options.length ? idx : null;
}

export const SheetGraderPanel: React.FC<SheetGraderPanelProps> = ({
  token,
  config,
  exams,
  activeExam,
  activeQuestions,
  providerChoice,
  onProviderChoiceChange,
  onSelectExam,
  onSwitchToManualMode,
  onSyncResultsToParent,
  onGradedSuccess,
  onOpenTutorForResult,
}) => {
  // 1. Upload & page management state
  const [pages, setPages] = useState<StagedSheetPage[]>([]);
  const [compressingPages, setCompressingPages] = useState(false);
  const [rotatingPageId, setRotatingPageId] = useState<string | null>(null);
  const [showGuideTips, setShowGuideTips] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // 2. Parse job state (Stage 1)
  const [parseJob, setParseJob] = useState<SheetParseJob | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');

  // 3. Human-in-the-loop staging review state
  const [mergedMeta, setMergedMeta] = useState<SheetParseMergedResult | null>(null);
  const [alignedItems, setAlignedItems] = useState<AlignedSheetItem[]>([]);
  const [unmatchedItems, setUnmatchedItems] = useState<UnmatchedSheetItem[]>([]);
  const [onlyNeedReview, setOnlyNeedReview] = useState(false);
  const [activePreviewPageIdx, setActivePreviewPageIdx] = useState(0);
  const [zoomedPageIdx, setZoomedPageIdx] = useState<number | null>(null);
  const [previewLatexByQ, setPreviewLatexByQ] = useState<Record<string, boolean>>({});
  const [assignTargetByUnmatched, setAssignTargetByUnmatched] = useState<Record<string, string>>({});

  // Single-item cropped reparse state
  const [cropTargetItem, setCropTargetItem] = useState<{
    questionId: string;
    qNum: number;
    file: File;
  } | null>(null);
  const [reparsingQId, setReparsingQId] = useState<string | null>(null);

  // 4. Grading job state (Stage 2) — D3: default vision+text, optional text-only switch
  const [textOnlyMode, setTextOnlyMode] = useState(false);
  const [autoArchiveSubmission, setAutoArchiveSubmission] = useState(true);
  const [gradeJob, setGradeJob] = useState<SheetGradeJob | null>(null);
  const [grading, setGrading] = useState(false);
  const [gradeSummary, setGradeSummary] = useState<SheetGradeBatchSummary | null>(null);
  const [gradeError, setGradeError] = useState('');
  const [focusedResultQId, setFocusedResultQId] = useState<string>('');
  const [retryingQId, setRetryingQId] = useState<string | null>(null);

  const parsePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const gradePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const examIdRef = useRef<string>(activeExam?.id || '');

  const stopParsePolling = useCallback(() => {
    if (parsePollRef.current) {
      clearInterval(parsePollRef.current);
      parsePollRef.current = null;
    }
  }, []);

  const stopGradePolling = useCallback(() => {
    if (gradePollRef.current) {
      clearInterval(gradePollRef.current);
      gradePollRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopParsePolling();
      stopGradePolling();
    };
  }, [stopParsePolling, stopGradePolling]);

  // Reset staging when switching activeExam
  useEffect(() => {
    const nextId = activeExam?.id || '';
    if (examIdRef.current !== nextId) {
      examIdRef.current = nextId;
      stopParsePolling();
      stopGradePolling();
      setParseJob(null);
      setParsing(false);
      setParseError('');
      setMergedMeta(null);
      setAlignedItems([]);
      setUnmatchedItems([]);
      setGradeJob(null);
      setGrading(false);
      setGradeSummary(null);
      setGradeError('');
      setFocusedResultQId('');
    }
  }, [activeExam?.id, stopParsePolling, stopGradePolling]);

  const totalSizeKb = useMemo(
    () => pages.reduce((sum, p) => sum + p.sizeKb, 0),
    [pages]
  );

  // Add photos (independent 1800px high-res compression per page; NEVER stitch)
  const handleAddFiles = async (rawFiles: FileList | File[]) => {
    const fileArr = Array.from(rawFiles).filter((f) => f.type.startsWith('image/'));
    if (fileArr.length === 0) {
      setParseError('请选择图片格式的答题纸照片（JPG / PNG / WebP）。');
      return;
    }
    const remaining = MAX_SHEET_PAGES - pages.length;
    if (remaining <= 0) {
      setParseError(`单次最多上传 ${MAX_SHEET_PAGES} 张答题纸照片，请先移除不需要的页面。`);
      return;
    }
    const batch = fileArr.slice(0, remaining);
    setParseError('');
    setCompressingPages(true);
    try {
      const compressedList: StagedSheetPage[] = [];
      for (const f of batch) {
        const res = await compressSheetPageToBase64(f, 1800, 0.82);
        compressedList.push({
          id: makePageId(),
          fileName: f.name || '答题纸照片.jpg',
          ...res,
        });
      }
      setPages((prev) => [...prev, ...compressedList]);
      if (fileArr.length > remaining) {
        setParseError(`已自动取前 ${remaining} 张（单次上限 ${MAX_SHEET_PAGES} 张）。`);
      }
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : '读取答题纸照片失败，请更换清晰照片重试。'
      );
    } finally {
      setCompressingPages(false);
    }
  };

  const handleRotatePage = async (pageId: string) => {
    const target = pages.find((p) => p.id === pageId);
    if (!target || rotatingPageId) return;
    setRotatingPageId(pageId);
    try {
      const rotated = await rotateImageDataUrl(target.dataUrl);
      setPages((prev) =>
        prev.map((p) => (p.id === pageId ? { ...p, ...rotated } : p))
      );
    } catch (err) {
      setParseError(err instanceof Error ? err.message : '旋转图片失败');
    } finally {
      setRotatingPageId(null);
    }
  };

  const handleMovePage = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= pages.length) return;
    setPages((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const handleRemovePage = (pageId: string) => {
    setPages((prev) => prev.filter((p) => p.id !== pageId));
  };

  // Stage 1: Start async multi-page VLM parse job
  const handleStartParse = async () => {
    if (!activeExam) {
      setParseError('请先选择关联试卷。');
      return;
    }
    if (pages.length === 0) {
      setParseError('请先拍照或上传至少 1 张手写答题纸照片。');
      return;
    }

    stopParsePolling();
    setParsing(true);
    setParseError('');
    setGradeSummary(null);
    setGradeError('');

    try {
      const res = await apiFetch<{ job: SheetParseJob }>('/api/sheet-grader/parse-jobs', token, {
        method: 'POST',
        body: JSON.stringify({
          examId: activeExam.id,
          providerChoice,
          pages: pages.map((p, idx) => ({
            pageIndex: idx,
            base64: p.base64,
            mimeType: p.mimeType,
          })),
        }),
      });

      const createdJob = res.job;
      setParseJob(createdJob);

      const pollOnce = async () => {
        try {
          const pollRes = await apiFetch<{ job: SheetParseJob }>(
            `/api/sheet-grader/parse-jobs/${encodeURIComponent(createdJob.id)}`,
            token
          );
          const cur = pollRes.job;
          setParseJob(cur);

          if (cur.status === 'done' && cur.merged) {
            stopParsePolling();
            setParsing(false);
            setMergedMeta(cur.merged);
            setAlignedItems(cur.merged.alignedItems);
            setUnmatchedItems(cur.merged.unmatchedItems);
            setActivePreviewPageIdx(0);
            setOnlyNeedReview(false);
          } else if (cur.status === 'error' || cur.status === 'cancelled') {
            stopParsePolling();
            setParsing(false);
            if (cur.error) setParseError(cur.error);
          }
        } catch (err) {
          stopParsePolling();
          setParsing(false);
          setParseError(err instanceof Error ? err.message : '轮询识别进度失败');
        }
      };

      parsePollRef.current = setInterval(() => {
        void pollOnce();
      }, 1500);
    } catch (err) {
      setParsing(false);
      setParseError(err instanceof Error ? err.message : '启动整张答题卡识别失败');
    }
  };

  const handleCancelParse = async () => {
    if (!parseJob) return;
    stopParsePolling();
    setParsing(false);
    try {
      await apiFetch(`/api/sheet-grader/parse-jobs/${encodeURIComponent(parseJob.id)}`, token, {
        method: 'DELETE',
      });
    } catch {
      // Ignore cancel cleanup errors
    }
  };

  // Staging item editing helpers
  const updateAlignedItem = (
    questionId: string,
    updater: (prev: AlignedSheetItem) => AlignedSheetItem
  ) => {
    setAlignedItems((prev) =>
      prev.map((item) => (item.questionId === questionId ? updater(item) : item))
    );
  };

  const handleObjectiveLetterPick = (item: AlignedSheetItem, letter: string) => {
    updateAlignedItem(item.questionId, (prev) => {
      const nextAns = prev.recognizedAnswer.trim().toUpperCase() === letter ? '' : letter;
      return {
        ...prev,
        recognizedAnswer: nextAns,
        normalizedObjective: nextAns,
        alignmentStatus: nextAns ? 'ok' : 'missing',
        selected: Boolean(nextAns),
        warnings: nextAns ? [] : prev.warnings,
      };
    });
  };

  const handleAssignUnmatchedToQuestion = (unmatched: UnmatchedSheetItem) => {
    const targetQId = assignTargetByUnmatched[unmatched.id];
    if (!targetQId) return;
    updateAlignedItem(targetQId, (prev) => {
      const combined = prev.recognizedAnswer.trim()
        ? `${prev.recognizedAnswer.trim()}\n\n${unmatched.recognizedAnswer}`
        : unmatched.recognizedAnswer;
      const nextPages = prev.pageIndices.includes(unmatched.pageIndex)
        ? prev.pageIndices
        : [...prev.pageIndices, unmatched.pageIndex];
      return {
        ...prev,
        recognizedAnswer: combined,
        alignmentStatus: 'ok',
        pageIndices: nextPages,
        selected: true,
        warnings: [],
      };
    });
    setUnmatchedItems((prev) => prev.filter((u) => u.id !== unmatched.id));
  };

  const handleOpenCropReparse = (item: AlignedSheetItem) => {
    const targetPageIdx =
      item.pageIndices.length > 0
        ? item.pageIndices[0]
        : Math.min(activePreviewPageIdx, Math.max(0, pages.length - 1));
    const targetPage = pages[targetPageIdx];
    if (!targetPage) return;
    const file = dataUrlToFile(targetPage.dataUrl, `page_${targetPageIdx + 1}_q${item.qNum}.jpg`);
    setCropTargetItem({ questionId: item.questionId, qNum: item.qNum, file });
  };

  const handleConfirmCroppedReparse = async (croppedFile: File) => {
    const target = cropTargetItem;
    setCropTargetItem(null);
    if (!target || !activeExam) return;

    setReparsingQId(target.questionId);
    setParseError('');
    try {
      const compressed = await compressImageToBase64(croppedFile, 1600, 0.85);
      const res = await apiFetch<{
        qNum: number;
        recognizedAnswer: string;
        normalizedObjective: string;
        confidence: number;
        hasStrikethrough: boolean;
        uncertainNote: string;
        usedProvider: string;
      }>('/api/sheet-grader/reparse-item', token, {
        method: 'POST',
        body: JSON.stringify({
          examId: activeExam.id,
          qNum: target.qNum,
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
          providerChoice,
        }),
      });

      updateAlignedItem(target.questionId, (prev) => ({
        ...prev,
        recognizedAnswer: res.recognizedAnswer,
        normalizedObjective: res.normalizedObjective || prev.normalizedObjective,
        confidence: res.confidence,
        hasStrikethrough: res.hasStrikethrough,
        alignmentStatus: res.recognizedAnswer
          ? res.confidence >= 0.78 && !res.hasStrikethrough
            ? 'ok'
            : 'low_confidence'
          : 'missing',
        selected: Boolean(res.recognizedAnswer),
        warnings: res.uncertainNote ? [res.uncertainNote] : [],
      }));
    } catch (err) {
      setParseError(err instanceof Error ? err.message : `第 ${target.qNum} 题局部重识失败`);
    } finally {
      setReparsingQId(null);
    }
  };

  // Staging live counters
  const stagingStats = useMemo(() => {
    let alignedCount = 0;
    let needReviewCount = 0;
    let missingCount = 0;
    let selectedCount = 0;
    let selectedObjCount = 0;
    let selectedSubjCount = 0;

    for (const item of alignedItems) {
      if (item.alignmentStatus === 'missing') {
        missingCount += 1;
      } else {
        alignedCount += 1;
        if (item.alignmentStatus !== 'ok') needReviewCount += 1;
      }
      if (item.selected && (item.recognizedAnswer.trim() || item.pageIndices.length > 0)) {
        selectedCount += 1;
        if (item.isObjective) selectedObjCount += 1;
        else selectedSubjCount += 1;
      }
    }
    return {
      total: alignedItems.length,
      alignedCount,
      needReviewCount,
      missingCount,
      selectedCount,
      selectedObjCount,
      selectedSubjCount,
    };
  }, [alignedItems]);

  const visibleAlignedItems = useMemo(() => {
    if (!onlyNeedReview) return alignedItems;
    return alignedItems.filter((item) => item.alignmentStatus !== 'ok');
  }, [alignedItems, onlyNeedReview]);

  // Stage 2: Submit confirmed staging items for batch grading
  const handleStartBatchGrade = async () => {
    if (!activeExam) return;
    const toGrade = alignedItems.filter(
      (item) => item.selected && (item.recognizedAnswer.trim() || item.pageIndices.length > 0)
    );
    if (toGrade.length === 0) {
      setGradeError('请至少勾选 1 道有作答内容的题目后再开始整卷批改。');
      return;
    }

    stopGradePolling();
    setGrading(true);
    setGradeError('');
    setGradeSummary(null);

    try {
      // Only send pages actually referenced by selected items (unless textOnlyMode is enabled)
      const neededPageIndices = new Set<number>();
      if (!textOnlyMode) {
        for (const item of toGrade) {
          if (item.pageIndices.length > 0) neededPageIndices.add(item.pageIndices[0]);
        }
      }
      const payloadPages = textOnlyMode
        ? []
        : pages
            .map((p, idx) => ({ pageIndex: idx, base64: p.base64, mimeType: p.mimeType }))
            .filter((p) => neededPageIndices.has(p.pageIndex));

      const res = await apiFetch<{ job: SheetGradeJob }>('/api/sheet-grader/grade-jobs', token, {
        method: 'POST',
        body: JSON.stringify({
          examId: activeExam.id,
          textOnlyMode,
          autoArchiveSubmission,
          providerChoice,
          pages: payloadPages,
          items: toGrade.map((item) => ({
            questionId: item.questionId,
            recognizedAnswer: item.recognizedAnswer.trim(),
            pageIndex: item.pageIndices.length > 0 ? item.pageIndices[0] : null,
          })),
        }),
      });

      const createdJob = res.job;
      setGradeJob(createdJob);

      const pollOnce = async () => {
        try {
          const pollRes = await apiFetch<{ job: SheetGradeJob }>(
            `/api/sheet-grader/grade-jobs/${encodeURIComponent(createdJob.id)}`,
            token
          );
          const cur = pollRes.job;
          setGradeJob(cur);

          if (cur.status === 'done' && cur.summary) {
            stopGradePolling();
            setGrading(false);
            setGradeSummary(cur.summary);

            // Pick first wrong question (or first graded question) to focus in report
            const gradedList = Object.values(cur.summary.results).sort((a, b) => a.qNum - b.qNum);
            const firstWrong = gradedList.find((r) => !r.isFullScore) || gradedList[0];
            if (firstWrong) setFocusedResultQId(firstWrong.questionId);

            // Sync entries & results back to VisionGraderTab draft state
            const entriesPatch: Record<
              string,
              { selectedOptionIdx: number | null; answerText: string }
            > = {};
            for (const item of toGrade) {
              entriesPatch[item.questionId] = {
                selectedOptionIdx: item.isObjective
                  ? getOptionLetterIndex(item.recognizedAnswer, item.options)
                  : null,
                answerText: item.isObjective && item.recognizedAnswer
                  ? `选择 ${item.recognizedAnswer}`
                  : item.recognizedAnswer,
              };
            }
            onSyncResultsToParent(entriesPatch, cur.summary.results);
            await onGradedSuccess();
          } else if (cur.status === 'error' || cur.status === 'cancelled') {
            stopGradePolling();
            setGrading(false);
            if (cur.error) setGradeError(cur.error);
          }
        } catch (err) {
          stopGradePolling();
          setGrading(false);
          setGradeError(err instanceof Error ? err.message : '轮询批改进度失败');
        }
      };

      gradePollRef.current = setInterval(() => {
        void pollOnce();
      }, 1500);
    } catch (err) {
      setGrading(false);
      setGradeError(err instanceof Error ? err.message : '启动整卷批改失败');
    }
  };

  // Single failed question retry after batch grading
  const handleRetryFailedItem = async (questionId: string) => {
    const item = alignedItems.find((i) => i.questionId === questionId);
    if (!item || !activeExam || retryingQId) return;
    setRetryingQId(questionId);
    setGradeError('');
    try {
      const pageIdx = item.pageIndices.length > 0 ? item.pageIndices[0] : null;
      const pageImg = !textOnlyMode && pageIdx !== null ? pages[pageIdx] : undefined;
      const res = await apiFetch<{
        score: number;
        maxScore: number;
        isFullScore: boolean;
        recognizedWork: string;
        stepFeedback: string;
        errorReason: string;
        knowledgePoint: string;
        pitfallNote: string;
        usedProvider: string;
        archivedWrongQuestion: unknown;
        variantScheduleSync?: SheetGradeItemResult['variantScheduleSync'];
      }>('/api/grade', token, {
        method: 'POST',
        body: JSON.stringify({
          questionId: item.questionId,
          answerText: item.recognizedAnswer.trim() || undefined,
          imageBase64: pageImg?.base64,
          mimeType: pageImg?.mimeType,
          providerChoice,
        }),
      });

      const nextRes: SheetGradeItemResult = {
        questionId: item.questionId,
        qNum: item.qNum,
        score: res.score,
        maxScore: res.maxScore,
        isFullScore: res.isFullScore,
        gradingMode: pageImg ? 'subjective_vision' : 'subjective_text',
        recognizedWork: res.recognizedWork,
        stepFeedback: res.stepFeedback,
        errorReason: res.errorReason,
        knowledgePoint: res.knowledgePoint,
        pitfallNote: res.pitfallNote,
        usedProvider: res.usedProvider,
        archivedWrongQuestion: res.archivedWrongQuestion,
        variantScheduleSync: res.variantScheduleSync ?? null,
      };

      setGradeSummary((prev) => {
        if (!prev) return prev;
        const nextResults = { ...prev.results, [questionId]: nextRes };
        const nextErrors = { ...prev.errors };
        delete nextErrors[questionId];
        const vals = Object.values(nextResults);
        return {
          ...prev,
          gradedCount: vals.length,
          failedCount: Object.keys(nextErrors).length,
          earnedScore: Math.round(vals.reduce((s, r) => s + r.score, 0) * 100) / 100,
          maxScore: Math.round(vals.reduce((s, r) => s + r.maxScore, 0) * 100) / 100,
          correctCount: vals.filter((r) => r.isFullScore).length,
          wrongCount: vals.filter((r) => !r.isFullScore).length,
          variantSyncedCount: vals.filter((r) => Boolean(r.variantScheduleSync)).length,
          results: nextResults,
          errors: nextErrors,
        };
      });
      setFocusedResultQId(questionId);
      onSyncResultsToParent({}, { [questionId]: nextRes });
      await onGradedSuccess();
    } catch (err) {
      setGradeError(err instanceof Error ? err.message : `第 ${item.qNum} 题重试失败`);
    } finally {
      setRetryingQId(null);
    }
  };

  const handleResetAll = () => {
    stopParsePolling();
    stopGradePolling();
    setPages([]);
    setParseJob(null);
    setParsing(false);
    setParseError('');
    setMergedMeta(null);
    setAlignedItems([]);
    setUnmatchedItems([]);
    setGradeJob(null);
    setGrading(false);
    setGradeSummary(null);
    setGradeError('');
    setFocusedResultQId('');
  };

  const focusedResult = gradeSummary && focusedResultQId
    ? gradeSummary.results[focusedResultQId] || null
    : null;
  const focusedQuestion = activeQuestions.find((q) => q.id === focusedResultQId) || null;

  return (
    <div className="space-y-6">
      {/* Step 1: Exam selector + Multi-page A4 photo uploader */}
      <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-[var(--accent-text)]" />
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                整张答题卡拍照识别批改
              </h2>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)]">
                两段式 · 先核对再落库
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              在 A4 纸手写作答后拍照上传（支持 1–6 页），自动按题号对齐并进入可核对中转台；客观题 0 LLM 秒判，主观题默认结合核对文本与对应页原图精批，错题自动入库。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowGuideTips((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              <HelpCircle className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              书写规范
              {showGuideTips ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            {(pages.length > 0 || alignedItems.length > 0 || gradeSummary) && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                清空重拍
              </button>
            )}
          </div>
        </div>

        {/* Soft writing guidelines (optional, plain A4 paper works directly) */}
        {showGuideTips && (
          <div className="p-3.5 rounded-xl bg-[var(--accent-soft)]/50 border border-[var(--accent)]/20 text-xs text-[var(--text-secondary)] space-y-1.5">
            <div className="font-semibold text-[var(--text-primary)]">
              普通 A4 白纸即可识别（遵循以下 3 点可将题号对齐率提升至 98%+）：
            </div>
            <ul className="list-disc pl-4 space-y-1 leading-relaxed">
              <li>
                <strong>大题号顶格醒目写</strong>（如 <code className="font-mono">1.</code>、<code className="font-mono">15.</code>），大题内部小问缩进写 <code className="font-mono">(1)(2)</code>，避免被误认为新题号。
              </li>
              <li>
                <strong>选择题集中写在纸顶部</strong>（如 <code className="font-mono">1.B 2.D 3.A</code> 或每行 5 题），大题之间空两行；跨页续写可在下一页顶部标注 <code className="font-mono">续第15题</code>。
              </li>
              <li>
                <strong>写错直接画一条横线划掉</strong>（不要涂成黑团）；也可在「阶段出卷」页一键下载本卷专属 A4 空白答题卡 PDF 打印作答。
              </li>
            </ul>
          </div>
        )}

        {/* Exam selector + engine selector */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
          <div className="md:col-span-8 space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              关联试卷（共 {activeQuestions.length} 题）
            </label>
            <select
              value={activeExam?.id || ''}
              onChange={(e) => {
                if (e.target.value) void onSelectExam(e.target.value);
              }}
              className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
            >
              <option value="" disabled>
                请选择试卷
              </option>
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  [{ex.subject}] {ex.title}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-4 space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              多模态视觉引擎
            </label>
            <select
              value={providerChoice}
              onChange={(e) => onProviderChoiceChange(e.target.value as ProviderChoice)}
              className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
            >
              <option value="auto">
                自动（默认 {config.llm.defaultProvider === 'openai_compatible' ? config.llm.customVisionModel || config.llm.customTextModel : 'Gemini'}）
              </option>
              {config.llm.customReady && (
                <option value="openai_compatible">
                  自定义视觉（{config.llm.customVisionModel || config.llm.customTextModel}）
                </option>
              )}
              {config.llm.geminiReady && <option value="gemini">Gemini Vision</option>}
            </select>
          </div>
        </div>

        {/* Multi-page photo dropzone & controls */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) {
              void handleAddFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-2xl border-2 border-dashed p-5 transition-colors ${
            dragOver
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50'
          }`}
        >
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-center sm:text-left">
              <div className="w-11 h-11 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                <ImageIcon className="w-5 h-5" />
              </div>
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-[var(--text-primary)]">
                  上传整张 A4 答题纸照片（每页独立 1800px 高清保留，最多 {MAX_SHEET_PAGES} 页）
                </div>
                <div className="text-xs text-[var(--text-muted)]">
                  支持拖拽或相册多选，支持单页旋转与调整页序；已选 {pages.length}/{MAX_SHEET_PAGES} 页
                  {totalSizeKb > 0 ? `（约 ${(totalSizeKb / 1024).toFixed(2)} MB）` : ''}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="cursor-pointer inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] transition-colors">
                <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>拍照添加</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={compressingPages || pages.length >= MAX_SHEET_PAGES}
                  onChange={(e) => {
                    if (e.target.files?.length) void handleAddFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              <label className="cursor-pointer inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium transition-colors shadow-xs">
                {compressingPages ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{compressingPages ? '压缩处理中...' : '相册/文件多选'}</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={compressingPages || pages.length >= MAX_SHEET_PAGES}
                  onChange={(e) => {
                    if (e.target.files?.length) void handleAddFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {/* Staged page thumbnails */}
          {pages.length > 0 && (
            <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
              {pages.map((p, idx) => {
                const pStatus = parseJob?.pageStatuses?.[idx];
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden flex flex-col"
                  >
                    <div className="relative aspect-[3/4] bg-slate-900/5 overflow-hidden group">
                      <img
                        src={p.dataUrl}
                        alt={`第 ${idx + 1} 页答题纸`}
                        onClick={() => setZoomedPageIdx(idx)}
                        className="w-full h-full object-cover cursor-zoom-in"
                      />
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/70 text-white text-[10px] font-mono">
                        P{idx + 1}
                      </span>
                      <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/65 text-white text-[10px] font-mono">
                        {p.sizeKb}KB
                      </span>
                      {pStatus && (
                        <span
                          className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium ${
                            pStatus === 'done'
                              ? 'bg-emerald-600 text-white'
                              : pStatus === 'running'
                              ? 'bg-indigo-600 text-white'
                              : pStatus === 'error'
                              ? 'bg-rose-600 text-white'
                              : 'bg-slate-600 text-white'
                          }`}
                        >
                          {pStatus === 'done'
                            ? '已识别'
                            : pStatus === 'running'
                            ? '识别中'
                            : pStatus === 'error'
                            ? '失败'
                            : '排队'}
                        </span>
                      )}
                    </div>
                    <div className="p-1.5 flex items-center justify-between gap-1 bg-[var(--bg-subtle)]/70">
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0 || parsing}
                          onClick={() => handleMovePage(idx, -1)}
                          title="前移一页"
                          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 text-[var(--text-secondary)]"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === pages.length - 1 || parsing}
                          onClick={() => handleMovePage(idx, 1)}
                          title="后移一页"
                          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 text-[var(--text-secondary)]"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={rotatingPageId === p.id || parsing}
                          onClick={() => void handleRotatePage(p.id)}
                          title="顺时针旋转 90°"
                          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 text-[var(--text-secondary)]"
                        >
                          {rotatingPageId === p.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RotateCw className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={parsing}
                          onClick={() => handleRemovePage(p.id)}
                          title="删除此页"
                          className="p-1 rounded hover:bg-red-500/15 text-red-500 disabled:opacity-40"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Parse error & progress */}
        {parseError && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
            <span>{parseError}</span>
            <button
              type="button"
              onClick={onSwitchToManualMode}
              className="underline font-medium hover:opacity-80"
            >
              降级回逐题手填模式 →
            </button>
          </div>
        )}

        {parsing && parseJob && (
          <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--accent-text)] font-medium">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                {parseJob.stageLabel}
              </span>
              <button
                type="button"
                onClick={() => void handleCancelParse()}
                className="px-2.5 py-1 rounded-lg border border-[var(--accent)]/30 hover:bg-[var(--bg-surface)] text-[11px]"
              >
                取消识别
              </button>
            </div>
            <div className="h-1.5 rounded-full bg-[var(--bg-surface)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-300"
                style={{
                  width: `${Math.max(
                    12,
                    Math.round((parseJob.completedPages / Math.max(1, parseJob.totalPages)) * 100)
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[var(--text-muted)]">
            识别后不会直接写入错题本，而是先进入下方「核对修正中转台」供你快速确认
          </span>
          <button
            type="button"
            disabled={parsing || compressingPages || pages.length === 0 || !activeExam}
            onClick={() => void handleStartParse()}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xs transition-colors"
          >
            {parsing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                分页视觉解析中...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                {alignedItems.length > 0 ? '重新识别全部页面' : `开始整卷识别（${pages.length} 页）`}
              </>
            )}
          </button>
        </div>
      </section>

      {/* Step 2: Human-in-the-loop Staging Review Workbench */}
      {alignedItems.length > 0 && (
        <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
          {/* Staging summary & controls */}
          <div className="border-b border-[var(--border-subtle)] pb-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  识别结果核对中转台（确认后才批改与入错题本）
                </h3>
                <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-medium">
                    已对齐 {stagingStats.alignedCount}/{stagingStats.total} 题
                  </span>
                  {stagingStats.needReviewCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                      需重点核对 {stagingStats.needReviewCount} 题
                    </span>
                  )}
                  {stagingStats.missingCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                      未识别/未作答 {stagingStats.missingCount} 题
                    </span>
                  )}
                  {mergedMeta?.summary.failedPageCount ? (
                    <span className="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-700 dark:text-rose-300 font-medium">
                      {mergedMeta.summary.failedPageCount} 页识别失败
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOnlyNeedReview((v) => !v)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors ${
                    onlyNeedReview
                      ? 'border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {onlyNeedReview ? '显示全部题号' : `仅看需核对/漏识 (${stagingStats.needReviewCount + stagingStats.missingCount})`}
                </button>
              </div>
            </div>

            {/* Failed page warnings if any */}
            {mergedMeta?.pageSummaries.some((p) => !p.ok) && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-300 space-y-1">
                {mergedMeta.pageSummaries
                  .filter((p) => !p.ok)
                  .map((p) => (
                    <div key={p.pageIndex}>
                      第 {p.pageIndex + 1} 页识别异常：{p.error || '请检查清晰度后重新识别'}
                    </div>
                  ))}
              </div>
            )}
          </div>

          {/* Split pane: Left original page preview / Right editable question alignment list */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Sticky original sheet viewer */}
            {pages.length > 0 && (
              <div className="lg:col-span-5 lg:sticky lg:top-20 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pages.map((p, idx) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setActivePreviewPageIdx(idx)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                          activePreviewPageIdx === idx
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        第 {idx + 1} 页
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setZoomedPageIdx(activePreviewPageIdx)}
                    className="inline-flex items-center gap-1 text-xs text-[var(--accent-text)] hover:underline"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                    放大查看
                  </button>
                </div>

                {pages[activePreviewPageIdx] && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 overflow-hidden">
                    <img
                      src={pages[activePreviewPageIdx].dataUrl}
                      alt={`第 ${activePreviewPageIdx + 1} 页原图对照`}
                      onClick={() => setZoomedPageIdx(activePreviewPageIdx)}
                      className="w-full max-h-[540px] object-contain cursor-zoom-in bg-white"
                    />
                  </div>
                )}

                {mergedMeta?.pageSummaries[activePreviewPageIdx]?.pageWarning && (
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{mergedMeta.pageSummaries[activePreviewPageIdx].pageWarning}</span>
                  </div>
                )}
              </div>
            )}

            {/* Right: Aligned question cards */}
            <div className={pages.length > 0 ? 'lg:col-span-7 space-y-3' : 'lg:col-span-12 space-y-3'}>
              {visibleAlignedItems.map((item) => {
                const isReparsing = reparsingQId === item.questionId;
                const showPreview = Boolean(previewLatexByQ[item.questionId]);
                const statusBadge =
                  item.alignmentStatus === 'ok'
                    ? {
                        label: `已对齐 ${Math.round(item.confidence * 100)}%`,
                        cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
                      }
                    : item.alignmentStatus === 'duplicate'
                    ? {
                        label: '同题号冲突',
                        cls: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
                      }
                    : item.alignmentStatus === 'low_confidence'
                    ? {
                        label: `需核对 ${Math.round(item.confidence * 100)}%`,
                        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
                      }
                    : {
                        label: '未识别/未作答',
                        cls: 'bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-subtle)]',
                      };

                return (
                  <div
                    key={item.questionId}
                    onClick={() => {
                      if (item.pageIndices.length > 0) {
                        setActivePreviewPageIdx(item.pageIndices[0]);
                      }
                    }}
                    className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                      item.alignmentStatus === 'duplicate'
                        ? 'border-rose-500/40 bg-rose-500/5'
                        : item.alignmentStatus === 'low_confidence'
                        ? 'border-amber-500/40 bg-amber-500/5'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                    }`}
                  >
                    {/* Card header */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={(e) =>
                            updateAlignedItem(item.questionId, (prev) => ({
                              ...prev,
                              selected: e.target.checked,
                            }))
                          }
                          aria-label={`勾选第 ${item.qNum} 题参与批改`}
                          className="w-4 h-4 rounded accent-[var(--accent)]"
                        />
                        <span className="text-xs font-bold text-[var(--text-primary)] font-mono">
                          第 {item.qNum} 题
                        </span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          {item.qType} · {item.scorePoints}分
                        </span>
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded-md border ${statusBadge.cls}`}
                        >
                          {statusBadge.label}
                        </span>
                        {item.isObjective && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-medium">
                            0 LLM 秒判
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 text-[11px]">
                        {item.pageIndices.length > 0 && (
                          <span className="text-[var(--text-muted)]">
                            P{item.pageIndices.map((p) => p + 1).join('+')}
                            {REGION_LABELS[item.regionHint] ? `·${REGION_LABELS[item.regionHint]}` : ''}
                          </span>
                        )}
                        {pages.length > 0 && (
                          <button
                            type="button"
                            disabled={isReparsing}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenCropReparse(item);
                            }}
                            title="在原页图上框选该题局部区域重新高精度识别"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                          >
                            {isReparsing ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Crop className="w-3 h-3" />
                            )}
                            框选重识
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Warnings */}
                    {item.warnings.length > 0 && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                        {item.warnings.map((w, i) => (
                          <span key={i} className="inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {w}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Duplicate alternatives quick switcher */}
                    {item.alternatives.length > 0 && (
                      <div className="p-2.5 rounded-lg bg-rose-500/8 border border-rose-500/20 space-y-1.5 text-[11px]">
                        <div className="font-medium text-rose-700 dark:text-rose-300">
                          检测到其他位置的候选作答（点击可采用）：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {item.alternatives.map((alt, altIdx) => (
                            <button
                              key={altIdx}
                              type="button"
                              onClick={() =>
                                updateAlignedItem(item.questionId, (prev) => ({
                                  ...prev,
                                  recognizedAnswer: alt.recognizedAnswer,
                                  alignmentStatus: 'ok',
                                  alternatives: [],
                                  warnings: [],
                                  selected: true,
                                }))
                              }
                              className="px-2 py-1 rounded-md border border-rose-500/30 bg-[var(--bg-surface)] hover:bg-rose-500/10 text-[var(--text-primary)] max-w-full truncate"
                            >
                              采用 P{alt.pageIndex + 1}：{alt.recognizedAnswer.slice(0, 40)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Answer editor: 1-tap option buttons for objective OR editable textarea + LaTeX preview for subjective */}
                    {item.isObjective && Array.isArray(item.options) && item.options.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1.5">
                          {item.options.map((_opt, oIdx) => {
                            const letter = OPTION_LETTERS[oIdx] || String(oIdx + 1);
                            const active =
                              item.recognizedAnswer.trim().toUpperCase() === letter;
                            return (
                              <button
                                key={letter}
                                type="button"
                                onClick={() => handleObjectiveLetterPick(item, letter)}
                                className={`min-w-[36px] min-h-[34px] px-2.5 rounded-lg border text-xs font-mono font-semibold transition-colors ${
                                  active
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-xs'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--accent)]/50'
                                }`}
                              >
                                {letter}
                              </button>
                            );
                          })}
                        </div>
                        <input
                          type="text"
                          value={item.recognizedAnswer}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            updateAlignedItem(item.questionId, (prev) => ({
                              ...prev,
                              recognizedAnswer: val,
                              normalizedObjective: val.replace(/[^A-F]/g, ''),
                              alignmentStatus: val.trim() ? 'ok' : 'missing',
                              selected: Boolean(val.trim()),
                            }));
                          }}
                          placeholder="多选可直接输入如 AC"
                          className="w-36 px-2.5 py-1.5 text-xs font-mono academic-input rounded-lg"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                          <span>手写识别文本（可直接微调，支持 LaTeX 公式）</span>
                          {item.recognizedAnswer.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewLatexByQ((prev) => ({
                                  ...prev,
                                  [item.questionId]: !prev[item.questionId],
                                }))
                              }
                              className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
                            >
                              <Eye className="w-3 h-3" />
                              {showPreview ? '收起公式预览' : '预览公式渲染'}
                            </button>
                          )}
                        </div>
                        <textarea
                          rows={item.recognizedAnswer.length > 140 ? 4 : 2}
                          value={item.recognizedAnswer}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateAlignedItem(item.questionId, (prev) => ({
                              ...prev,
                              recognizedAnswer: val,
                              alignmentStatus: val.trim() ? 'ok' : 'missing',
                              selected: Boolean(val.trim()),
                            }));
                          }}
                          placeholder="未识别到此题作答，可手动补充或取消勾选跳过..."
                          className="w-full px-3 py-2 text-xs academic-input rounded-xl font-mono leading-relaxed"
                        />
                        {showPreview && item.recognizedAnswer.trim() && (
                          <div className="p-3 rounded-xl academic-subtle text-xs">
                            <MathText content={item.recognizedAnswer} className="text-xs" />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Unmatched items reassignment box */}
              {unmatchedItems.length > 0 && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/8 p-4 space-y-3">
                  <div className="text-xs font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    未匹配到试卷题号的识别片段（{unmatchedItems.length} 处 · 可手动归属到指定题号或忽略）
                  </div>
                  <div className="space-y-2">
                    {unmatchedItems.map((u) => (
                      <div
                        key={u.id}
                        className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-[var(--text-primary)]">
                            P{u.pageIndex + 1} · {u.rawLabel}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <select
                              value={assignTargetByUnmatched[u.id] || ''}
                              onChange={(e) =>
                                setAssignTargetByUnmatched((prev) => ({
                                  ...prev,
                                  [u.id]: e.target.value,
                                }))
                              }
                              className="px-2 py-1 text-xs academic-input rounded-lg"
                            >
                              <option value="">归属到第几题...</option>
                              {alignedItems.map((a) => (
                                <option key={a.questionId} value={a.questionId}>
                                  第 {a.qNum} 题（{a.qType}）
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!assignTargetByUnmatched[u.id]}
                              onClick={() => handleAssignUnmatchedToQuestion(u)}
                              className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white text-[11px] font-medium disabled:opacity-40"
                            >
                              归并
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setUnmatchedItems((prev) => prev.filter((x) => x.id !== u.id))
                              }
                              title="忽略此片段"
                              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap line-clamp-3">
                          {u.recognizedAnswer}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Stage 2 grading options (D3: default vision+text + text-only saver toggle) & submit CTA */}
          <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={textOnlyMode}
                    onChange={(e) => setTextOnlyMode(e.target.checked)}
                    className="w-4 h-4 rounded accent-[var(--accent)]"
                  />
                  <span className="text-[var(--text-primary)] font-medium">
                    省流纯文本批改
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {textOnlyMode
                      ? '（已开启：主观题仅发核对后文本，省视觉 Token）'
                      : '（默认关闭：主观题同时发核对文本 + 对应页原图，判公式/图示更准）'}
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoArchiveSubmission}
                    onChange={(e) => setAutoArchiveSubmission(e.target.checked)}
                    className="w-4 h-4 rounded accent-[var(--accent)]"
                  />
                  <span className="text-[var(--text-secondary)]">批改完自动归档成绩单</span>
                </label>
              </div>

              <button
                type="button"
                disabled={grading || stagingStats.selectedCount === 0}
                onClick={() => void handleStartBatchGrade()}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xs transition-colors"
              >
                {grading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    整卷批改中...
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4" />
                    确认核对无误，开始整卷批改（{stagingStats.selectedCount} 题：
                    {stagingStats.selectedObjCount} 客 + {stagingStats.selectedSubjCount} 主）
                  </>
                )}
              </button>
            </div>

            {gradeError && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {gradeError}
              </div>
            )}

            {grading && gradeJob && (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2">
                <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    {gradeJob.stageLabel}
                  </span>
                  <span className="font-mono tabular-nums">
                    {gradeJob.gradedCount} / {gradeJob.totalCount}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-300"
                    style={{
                      width: `${Math.max(
                        10,
                        Math.round((gradeJob.gradedCount / Math.max(1, gradeJob.totalCount)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Step 3: Batch Grading Summary & Per-Question Inspection */}
      {gradeSummary && (
        <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                整卷批改报告
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)] tabular-nums">
                <span>
                  客观题秒判 <strong>{gradeSummary.objectiveCount}</strong> 题 · 主观题精批{' '}
                  <strong>{gradeSummary.subjectiveCount}</strong> 题
                </span>
                {gradeSummary.wrongCount > 0 && (
                  <span className="text-amber-700 dark:text-amber-300 font-medium">
                    · 已自动加入错题本 {gradeSummary.wrongCount} 道
                  </span>
                )}
                {gradeSummary.variantSyncedCount > 0 && (
                  <span className="text-indigo-700 dark:text-indigo-300 font-medium">
                    · 已回写变式复习调度 {gradeSummary.variantSyncedCount} 项
                  </span>
                )}
              </div>
            </div>

            <div className="text-right">
              <div className="text-2xl font-bold font-mono tabular-nums text-[var(--accent-text)]">
                {gradeSummary.earnedScore}{' '}
                <span className="text-sm font-normal text-[var(--text-muted)]">
                  / {gradeSummary.maxScore} 分
                </span>
              </div>
              {gradeSummary.archivedSubmission && (
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  已归档成绩单（学习分析曲线已更新）
                </div>
              )}
              {gradeSummary.archiveError && (
                <div className="text-[11px] text-amber-600 dark:text-amber-400">
                  成绩单自动归档提示：{gradeSummary.archiveError}
                </div>
              )}
            </div>
          </div>

          {/* Per-question score chips */}
          <div className="flex flex-wrap gap-2">
            {Object.values(gradeSummary.results)
              .sort((a, b) => a.qNum - b.qNum)
              .map((r) => {
                const active = r.questionId === focusedResultQId;
                return (
                  <button
                    key={r.questionId}
                    type="button"
                    onClick={() => setFocusedResultQId(r.questionId)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-mono tabular-nums transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : r.isFullScore
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    #{r.qNum}: {r.score}/{r.maxScore}
                  </button>
                );
              })}

            {Object.entries(gradeSummary.errors).map(([qId, errMsg]) => {
              const qObj = activeQuestions.find((q) => q.id === qId);
              return (
                <button
                  key={qId}
                  type="button"
                  disabled={retryingQId === qId}
                  onClick={() => void handleRetryFailedItem(qId)}
                  title={errMsg}
                  className="px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs inline-flex items-center gap-1.5"
                >
                  {retryingQId === qId ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3 h-3" />
                  )}
                  #{qObj?.q_num || '?'} 批改失败 · 点此重试
                </button>
              );
            })}
          </div>

          {/* Focused question detail */}
          {focusedResult && (
            <div className="p-4 sm:p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {focusedResult.isFullScore ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <FileWarning className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      第 {focusedResult.qNum} 题 ·{' '}
                      {focusedResult.isFullScore
                        ? '满分通过'
                        : `已归档错题本（${focusedResult.errorReason}）`}
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      考点：{focusedResult.knowledgePoint} · 判卷方式：{focusedResult.usedProvider}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {onOpenTutorForResult && focusedQuestion && (
                    <button
                      type="button"
                      onClick={() => onOpenTutorForResult(focusedQuestion, focusedResult)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-medium transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      不懂？追问 AI
                    </button>
                  )}
                  <span className="text-lg font-bold font-mono tabular-nums text-[var(--text-primary)]">
                    {focusedResult.score}/{focusedResult.maxScore}
                  </span>
                </div>
              </div>

              {focusedResult.variantScheduleSync && (
                <div className="px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-700 dark:text-indigo-300">
                  已自动回写复习调度 · 下次复习：{focusedResult.variantScheduleSync.nextDueDate}
                  （间隔 {focusedResult.variantScheduleSync.intervalDays} 天）
                  {focusedResult.variantScheduleSync.syncedToMastered ? ' · 已结业标掌握' : ''}
                </div>
              )}

              <div className="p-3.5 rounded-xl academic-subtle text-xs sm:text-sm">
                <MathText content={focusedResult.stepFeedback} className="text-xs sm:text-sm" />
              </div>

              {focusedResult.pitfallNote && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200">
                  <strong>避坑笔记：</strong>
                  {focusedResult.pitfallNote}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Fullscreen zoom lightbox for checking original handwriting */}
      {zoomedPageIdx !== null && pages[zoomedPageIdx] && (
        <div
          onClick={() => setZoomedPageIdx(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex flex-col items-center justify-center p-4"
        >
          <div className="w-full max-w-4xl flex items-center justify-between text-white text-xs mb-2">
            <span>
              第 {zoomedPageIdx + 1} 页 / 共 {pages.length} 页（{pages[zoomedPageIdx].width}×
              {pages[zoomedPageIdx].height}）
            </span>
            <button
              type="button"
              onClick={() => setZoomedPageIdx(null)}
              className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 inline-flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              关闭预览
            </button>
          </div>
          <img
            src={pages[zoomedPageIdx].dataUrl}
            alt={`第 ${zoomedPageIdx + 1} 页高清预览`}
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[85vh] object-contain rounded-xl bg-white shadow-2xl"
          />
        </div>
      )}

      {/* Single-item cropper modal for high-precision reparse */}
      <ImageCropperModal
        open={Boolean(cropTargetItem)}
        file={cropTargetItem?.file ?? null}
        title={cropTargetItem ? `框选第 ${cropTargetItem.qNum} 题局部重识` : '局部重识'}
        subtitle="精准框出该题手写作答区域，后台将进行单题高清重新识别"
        onConfirmCropped={(f) => void handleConfirmCroppedReparse(f)}
        onUseOriginal={(f) => void handleConfirmCroppedReparse(f)}
        onCancel={() => setCropTargetItem(null)}
      />
    </div>
  );
};
