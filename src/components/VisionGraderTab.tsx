import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Camera,
  Check,
  CheckCircle2,
  FileText,
  FileWarning,
  Layers,
  Loader2,
  MessageSquare,
  RotateCcw,
  ScanLine,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  ExamRecord,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  SheetGradeItemResult,
  VariantScheduleSyncResult,
} from '../types';
import { apiFetch } from '../lib/api';
import { saveExamSubmission } from '../lib/studyApi';
import { mergeImagesToBase64 } from '../lib/imageUtils';
import { MathText } from './MathText';
import { QuestionTutorDrawer } from './QuestionTutorDrawer';
import { SheetGraderPanel } from './SheetGraderPanel';

interface VisionGraderTabProps {
  token: string;
  config: PublicConfig;
  exams: ExamRecord[];
  activeExam: ExamRecord | null;
  activeQuestions: QuestionRecord[];
  onSelectExam: (examId: string) => Promise<void>;
  onGoToExamTab?: () => void;
  onGradedSuccess: () => Promise<void>;
}

interface GradeResult {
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
  variantScheduleSync?: VariantScheduleSyncResult | null;
}

interface QuestionDraftEntry {
  selectedOptionIdx: number | null;
  answerText: string;
  imagePreview?: string;
  imageBase64?: string;
  imageMime?: string;
}

interface PersistedExamDraft {
  focusedQuestionId: string;
  checkedIds: string[];
  entries: Record<string, QuestionDraftEntry>;
  results: Record<string, GradeResult>;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const DRAFT_STORAGE_PREFIX = 'day_in_day_out_grading_draft_v1_';

function extractOptionLetter(opt: string, idx: number): string {
  const m = opt.trim().match(/^([A-F])[\.\s、:：)）]/i);
  return m ? m[1].toUpperCase() : OPTION_LETTERS[idx] || String(idx + 1);
}

function getStorageKey(examId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${examId}`;
}

function readLocalDraft(examId: string): PersistedExamDraft | null {
  try {
    const raw = sessionStorage.getItem(getStorageKey(examId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedExamDraft;
    if (parsed && typeof parsed === 'object') {
      return {
        focusedQuestionId: parsed.focusedQuestionId || '',
        checkedIds: Array.isArray(parsed.checkedIds) ? parsed.checkedIds : [],
        entries: parsed.entries || {},
        results: parsed.results || {},
      };
    }
  } catch {
    // Ignore storage read issues
  }
  return null;
}

function writeLocalDraft(examId: string, draft: PersistedExamDraft): void {
  try {
    sessionStorage.setItem(getStorageKey(examId), JSON.stringify(draft));
  } catch {
    // If large base64 images exceed sessionStorage 5MB quota, strip images and persist answers + results
    try {
      const compactEntries: Record<string, QuestionDraftEntry> = {};
      for (const [qId, entry] of Object.entries(draft.entries)) {
        compactEntries[qId] = {
          selectedOptionIdx: entry.selectedOptionIdx,
          answerText: entry.answerText,
        };
      }
      sessionStorage.setItem(
        getStorageKey(examId),
        JSON.stringify({
          focusedQuestionId: draft.focusedQuestionId,
          checkedIds: draft.checkedIds,
          entries: compactEntries,
          results: draft.results,
        })
      );
    } catch {
      // Ignore unrecoverable storage quota errors
    }
  }
}

export const VisionGraderTab: React.FC<VisionGraderTabProps> = ({
  token,
  config,
  exams,
  activeExam,
  activeQuestions,
  onSelectExam,
  onGoToExamTab,
  onGradedSuccess,
}) => {
  const [focusedQuestionId, setFocusedQuestionId] = useState<string>('');
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [entriesByQ, setEntriesByQ] = useState<Record<string, QuestionDraftEntry>>({});
  const [resultsByQ, setResultsByQ] = useState<Record<string, GradeResult>>({});
  const [graderMode, setGraderMode] = useState<'sheet' | 'manual'>('sheet');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  const [compressingImage, setCompressingImage] = useState(false);
  const [grading, setGrading] = useState(false);
  const [markingWrong, setMarkingWrong] = useState(false);
  const [markFeedback, setMarkFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [batchProgress, setBatchProgress] = useState('');
  const [batchErrors, setBatchErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  // 交卷成绩单归档状态（按试卷 ID 记录已归档分数）
  const [archivingSubmission, setArchivingSubmission] = useState(false);
  const [archivedByExamId, setArchivedByExamId] = useState<
    Record<string, { totalScore: number; maxScore: number }>
  >({});
  const [archiveError, setArchiveError] = useState('');

  // 随题追问 AI 助教抽屉状态
  const [tutorOpen, setTutorOpen] = useState(false);
  const [tutorTitle, setTutorTitle] = useState('');
  const [tutorContextText, setTutorContextText] = useState('');

  const hydratedExamRef = useRef<string>('');
  const cloudSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredFromUrlRef = useRef(false);

  // Sync URL ?examId=... on first mount if user came back after reload/deep-link
  useEffect(() => {
    if (restoredFromUrlRef.current || exams.length === 0) return;
    restoredFromUrlRef.current = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const urlExamId = params.get('examId');
      if (
        urlExamId &&
        urlExamId !== activeExam?.id &&
        exams.some((ex) => ex.id === urlExamId)
      ) {
        onSelectExam(urlExamId).catch(() => {});
      }
    } catch {
      // Ignore malformed URL search params
    }
  }, [exams, activeExam?.id, onSelectExam]);

  // Hydrate persisted draft whenever activeExam changes
  useEffect(() => {
    const examId = activeExam?.id;
    if (!examId) {
      hydratedExamRef.current = '';
      setFocusedQuestionId('');
      setCheckedIds([]);
      setEntriesByQ({});
      setResultsByQ({});
      return;
    }

    if (hydratedExamRef.current === examId) return;
    hydratedExamRef.current = examId;
    setBatchErrors({});
    setError('');
    setArchiveError('');

    // Keep URL search synced silently
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('examId', examId);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore history API restrictions
    }

    const local = readLocalDraft(examId);
    if (local) {
      setEntriesByQ(local.entries || {});
      setResultsByQ(local.results || {});
      setCheckedIds(local.checkedIds || []);
      setFocusedQuestionId(local.focusedQuestionId || '');
    } else {
      setEntriesByQ({});
      setResultsByQ({});
      setCheckedIds([]);
      setFocusedQuestionId('');
      // Try cloud draft fallback
      apiFetch<{ draft?: PersistedExamDraft | null }>(
        `/api/grading-drafts?examId=${encodeURIComponent(examId)}`,
        token
      )
        .then((res) => {
          if (hydratedExamRef.current !== examId || !res?.draft) return;
          const d = res.draft;
          setEntriesByQ(d.entries || {});
          setResultsByQ(d.results || {});
          setCheckedIds(Array.isArray(d.checkedIds) ? d.checkedIds : []);
          if (d.focusedQuestionId) setFocusedQuestionId(d.focusedQuestionId);
          writeLocalDraft(examId, d);
        })
        .catch(() => {});
    }
  }, [activeExam?.id, token]);

  // Ensure focusedQuestionId points to a valid question in activeQuestions
  useEffect(() => {
    if (activeQuestions.length === 0) {
      setFocusedQuestionId('');
      return;
    }
    const exists = activeQuestions.some((q) => q.id === focusedQuestionId);
    if (!exists) {
      setFocusedQuestionId(activeQuestions[0].id);
    }
  }, [activeQuestions, focusedQuestionId]);

  // Persist changes to sessionStorage immediately & debounce sync to Supabase
  const persistDraftState = useCallback(
    (
      examId: string,
      nextFocus: string,
      nextChecked: string[],
      nextEntries: Record<string, QuestionDraftEntry>,
      nextResults: Record<string, GradeResult>
    ) => {
      const snapshot: PersistedExamDraft = {
        focusedQuestionId: nextFocus,
        checkedIds: nextChecked,
        entries: nextEntries,
        results: nextResults,
      };
      writeLocalDraft(examId, snapshot);

      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
      cloudSyncTimerRef.current = setTimeout(() => {
        const cloudSafeEntries: Record<string, QuestionDraftEntry> = {};
        for (const [qId, item] of Object.entries(nextEntries)) {
          cloudSafeEntries[qId] = {
            selectedOptionIdx: item.selectedOptionIdx,
            answerText: item.answerText,
          };
        }
        apiFetch('/api/grading-drafts', token, {
          method: 'PUT',
          body: JSON.stringify({
            examId,
            draft: {
              focusedQuestionId: nextFocus,
              checkedIds: nextChecked,
              entries: cloudSafeEntries,
              results: nextResults,
            },
          }),
        }).catch(() => {});
      }, 900);
    },
    [token]
  );

  useEffect(() => {
    if (!activeExam?.id || hydratedExamRef.current !== activeExam.id) return;
    persistDraftState(activeExam.id, focusedQuestionId, checkedIds, entriesByQ, resultsByQ);
  }, [activeExam?.id, focusedQuestionId, checkedIds, entriesByQ, resultsByQ, persistDraftState]);

  useEffect(() => {
    return () => {
      if (cloudSyncTimerRef.current) {
        clearTimeout(cloudSyncTimerRef.current);
        cloudSyncTimerRef.current = null;
      }
    };
  }, []);

  const currentQuestion = useMemo(
    () => activeQuestions.find((q) => q.id === focusedQuestionId) || null,
    [activeQuestions, focusedQuestionId]
  );

  const currentEntry: QuestionDraftEntry = currentQuestion
    ? entriesByQ[currentQuestion.id] || { selectedOptionIdx: null, answerText: '' }
    : { selectedOptionIdx: null, answerText: '' };

  const currentResult = currentQuestion ? resultsByQ[currentQuestion.id] || null : null;

  // 打开当前聚焦题的 AI 助教追问抽屉
  const openTutorForQuestionAndResult = (
    q: QuestionRecord,
    res: Pick<
      GradeResult,
      'score' | 'maxScore' | 'isFullScore' | 'errorReason' | 'recognizedWork' | 'stepFeedback' | 'pitfallNote'
    > | null
  ) => {
    setFocusedQuestionId(q.id);
    const topic = q.knowledge_point ? ` · ${q.knowledge_point}` : '';
    setTutorTitle(`第 ${q.q_num} 题${topic}`);
    if (res) {
      const extraParts = [
        `【本次批改得分】${res.score} / ${res.maxScore} 分（${
          res.isFullScore ? '满分' : `归因：${res.errorReason}`
        }）`,
        res.recognizedWork ? `【学生作答摘要】\n${res.recognizedWork}` : '',
        res.stepFeedback ? `【逐步骤批改反馈】\n${res.stepFeedback}` : '',
        res.pitfallNote ? `【避坑笔记】\n${res.pitfallNote}` : '',
      ].filter(Boolean);
      setTutorContextText(extraParts.join('\n\n'));
    } else {
      setTutorContextText('');
    }
    setTutorOpen(true);
  };

  const handleOpenQuestionTutor = () => {
    if (!currentQuestion || !focusedQuestionId) return;
    openTutorForQuestionAndResult(currentQuestion, currentResult);
  };

  const handleSyncSheetResultsToParent = useCallback(
    (
      entriesPatch: Record<string, { selectedOptionIdx: number | null; answerText: string }>,
      resultsPatch: Record<string, SheetGradeItemResult>
    ) => {
      if (Object.keys(entriesPatch).length > 0) {
        setEntriesByQ((prev) => {
          const next = { ...prev };
          for (const [qId, patch] of Object.entries(entriesPatch)) {
            next[qId] = {
              ...(prev[qId] || { selectedOptionIdx: null, answerText: '' }),
              selectedOptionIdx: patch.selectedOptionIdx,
              answerText: patch.answerText,
            };
          }
          return next;
        });
        setCheckedIds((prev) =>
          Array.from(new Set([...prev, ...Object.keys(entriesPatch)]))
        );
      }

      if (Object.keys(resultsPatch).length > 0) {
        setResultsByQ((prev) => {
          const next = { ...prev };
          for (const [qId, r] of Object.entries(resultsPatch)) {
            next[qId] = {
              score: r.score,
              maxScore: r.maxScore,
              isFullScore: r.isFullScore,
              recognizedWork: r.recognizedWork,
              stepFeedback: r.stepFeedback,
              errorReason: r.errorReason,
              knowledgePoint: r.knowledgePoint,
              pitfallNote: r.pitfallNote,
              usedProvider: r.usedProvider,
              archivedWrongQuestion: r.archivedWrongQuestion,
              variantScheduleSync: r.variantScheduleSync ?? null,
            };
          }
          return next;
        });
      }
    },
    []
  );

  const updateCurrentEntry = (updater: (prev: QuestionDraftEntry) => QuestionDraftEntry) => {
    if (!currentQuestion) return;
    const qId = currentQuestion.id;
    setEntriesByQ((prev) => {
      const existing = prev[qId] || { selectedOptionIdx: null, answerText: '' };
      return {
        ...prev,
        [qId]: updater(existing),
      };
    });
  };

  const handleOptionCardClick = (opt: string, idx: number) => {
    if (!currentQuestion) return;
    const qId = currentQuestion.id;
    updateCurrentEntry((prev) => {
      if (prev.selectedOptionIdx === idx) {
        return { ...prev, selectedOptionIdx: null, answerText: '' };
      }
      const letter = extractOptionLetter(opt, idx);
      return { ...prev, selectedOptionIdx: idx, answerText: `选择 ${letter}` };
    });
    // Auto-check question into batch selection when user answers it
    setCheckedIds((prev) => (prev.includes(qId) ? prev : [...prev, qId]));
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0 || !currentQuestion) return;

    const qId = currentQuestion.id;
    setError('');
    setCompressingImage(true);
    try {
      const merged = await mergeImagesToBase64(files);
      setEntriesByQ((prev) => {
        const existing = prev[qId] || { selectedOptionIdx: null, answerText: '' };
        return {
          ...prev,
          [qId]: {
            ...existing,
            imagePreview: merged.dataUrl,
            imageBase64: merged.base64,
            imageMime: merged.mimeType,
          },
        };
      });
      setCheckedIds((prev) => (prev.includes(qId) ? prev : [...prev, qId]));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '无法读取所选照片，若浏览器禁止了相机权限，请点击「从相册/文件选图」重试。'
      );
    } finally {
      setCompressingImage(false);
    }
  };

  const toggleCheckedQuestion = (qId: string) => {
    setCheckedIds((prev) =>
      prev.includes(qId) ? prev.filter((id) => id !== qId) : [...prev, qId]
    );
  };

  const answeredQuestionIds = useMemo(() => {
    return activeQuestions
      .filter((q) => {
        const entry = entriesByQ[q.id];
        return Boolean(entry && (entry.answerText.trim() || entry.imageBase64));
      })
      .map((q) => q.id);
  }, [activeQuestions, entriesByQ]);

  const targetBatchIds = useMemo(() => {
    const validChecked = checkedIds.filter((id) => {
      const entry = entriesByQ[id];
      return Boolean(entry && (entry.answerText.trim() || entry.imageBase64));
    });
    if (validChecked.length > 0) return validChecked;
    return answeredQuestionIds;
  }, [checkedIds, answeredQuestionIds, entriesByQ]);

  const gradeSingleQuestion = async (qId: string): Promise<boolean> => {
    const entry = entriesByQ[qId];
    if (!entry || (!entry.answerText.trim() && !entry.imageBase64)) {
      return false;
    }

    const res = await apiFetch<GradeResult>('/api/grade', token, {
      method: 'POST',
      body: JSON.stringify({
        questionId: qId,
        answerText: entry.answerText.trim() || undefined,
        imageBase64: entry.imageBase64 || undefined,
        mimeType: entry.imageBase64 ? entry.imageMime : undefined,
        providerChoice,
      }),
    });

    setResultsByQ((prev) => ({
      ...prev,
      [qId]: res,
    }));
    return true;
  };

  const handleGradeCurrent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentQuestion) {
      setError('请先选择要批改的题目。');
      return;
    }
    if (!currentEntry.answerText.trim() && !currentEntry.imageBase64) {
      setError('请输入你的作答答案或解题步骤，或附加作答照片。');
      return;
    }

    setGrading(true);
    setError('');
    setBatchProgress(`正在批改第 ${currentQuestion.q_num} 题...`);
    setBatchErrors((prev) => {
      const next = { ...prev };
      delete next[currentQuestion.id];
      return next;
    });

    try {
      await gradeSingleQuestion(currentQuestion.id);
      await onGradedSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 批改失败');
    } finally {
      setGrading(false);
      setBatchProgress('');
    }
  };

  const handleBatchGrade = async () => {
    if (targetBatchIds.length === 0) {
      setError('请先填写至少一道题目的答案或上传作答照片，再点击批量批改。');
      return;
    }

    setGrading(true);
    setError('');
    setBatchErrors({});

    const total = targetBatchIds.length;
    let cursor = 0;
    let done = 0;
    let successCount = 0;
    const errorsMap: Record<string, string> = {};
    const CONCURRENCY = Math.min(2, total);

    const worker = async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= total) break;

        const qId = targetBatchIds[idx];
        const qObj = activeQuestions.find((q) => q.id === qId);
        setBatchProgress(
          `正在批量采分批改（${Math.min(done + 1, total)} / ${total} 题${
            qObj ? ` · 第 ${qObj.q_num} 题` : ''
          }）...`
        );

        try {
          await gradeSingleQuestion(qId);
          successCount += 1;
        } catch (err) {
          errorsMap[qId] = err instanceof Error ? err.message : '批改失败';
        } finally {
          done += 1;
          setBatchProgress(`已完成 ${done} / ${total} 题批改...`);
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      setBatchErrors(errorsMap);
      if (successCount > 0) {
        await onGradedSuccess();
      }
      if (Object.keys(errorsMap).length > 0) {
        setError(`有 ${Object.keys(errorsMap).length} 道题批改遇到异常，其余题目已保存结果，可点击对应题号单独重试。`);
      }
    } finally {
      setGrading(false);
      setBatchProgress('');
    }
  };

  const handleClearExamDraft = () => {
    if (!activeExam) return;
    try {
      sessionStorage.removeItem(getStorageKey(activeExam.id));
    } catch {
      // Ignore
    }
    setEntriesByQ({});
    setResultsByQ({});
    setCheckedIds([]);
    setBatchErrors({});
    setMarkFeedback(null);
    setError('');
    setArchiveError('');
    setArchivedByExamId((prev) => {
      if (!(activeExam.id in prev)) return prev;
      const next = { ...prev };
      delete next[activeExam.id];
      return next;
    });
  };

  const handleQuickMarkWrong = async (questionIds: string[]) => {
    if (!activeExam || questionIds.length === 0) return;
    setMarkingWrong(true);
    setMarkFeedback(null);
    setError('');
    try {
      const res = await apiFetch<{ addedCount: number; skippedCount: number }>(
        '/api/wrong-questions/bulk-from-exam',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            examId: activeExam.id,
            questionIds,
            errorReason: '纸质作答直接标错',
          }),
        }
      );
      await onGradedSuccess();
      setMarkFeedback({
        type: 'ok',
        text:
          res.addedCount > 0
            ? `已将 ${res.addedCount} 道题免填答案直接加入错题本（可在错题本补充解题思路获取 AI 诊断）${
                res.skippedCount > 0 ? `，跳过 ${res.skippedCount} 道已存在错题` : ''
              }。`
            : `所选题目此前已存在于错题本中。`,
      });
    } catch (err) {
      setMarkFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '直接加入错题本失败',
      });
    } finally {
      setMarkingWrong(false);
    }
  };

  const batchSummary = useMemo(() => {
    const gradedList = activeQuestions
      .map((q) => ({ q, res: resultsByQ[q.id] }))
      .filter((item): item is { q: QuestionRecord; res: GradeResult } => Boolean(item.res));

    const earned = gradedList.reduce((s, item) => s + (item.res.score || 0), 0);
    const possible = gradedList.reduce((s, item) => s + (item.res.maxScore || 0), 0);
    const wrongCount = gradedList.filter((item) => !item.res.isFullScore).length;

    return {
      count: gradedList.length,
      earned: Math.round(earned * 10) / 10,
      possible: Math.round(possible * 10) / 10,
      wrongCount,
      items: gradedList,
    };
  }, [activeQuestions, resultsByQ]);

  const currentExamArchiveKey = activeExam?.id || '__default__';
  const currentArchivedSubmission = archivedByExamId[currentExamArchiveKey] || null;

  // 确认交卷并将本卷已批改成绩单归档到后端
  const handleArchiveSubmission = async () => {
    if (batchSummary.count === 0) return;

    const subjectName =
      activeExam?.subject?.trim() ||
      batchSummary.items[0]?.res.knowledgePoint?.trim() ||
      batchSummary.items[0]?.q.knowledge_point?.trim() ||
      '综合';
    const correctCount = batchSummary.items.filter((item) => item.res.isFullScore).length;
    const accuracyPct =
      batchSummary.possible > 0
        ? Math.round((batchSummary.earned / batchSummary.possible) * 10000) / 100
        : 0;

    setArchivingSubmission(true);
    setArchiveError('');
    try {
      const res = await saveExamSubmission(token, {
        examId: activeExam?.id,
        subject: subjectName,
        source: 'vision_grader',
        totalQuestions: batchSummary.count,
        correctCount,
        totalScore: batchSummary.earned,
        maxScore: batchSummary.possible,
        accuracyPct,
        perQuestion: batchSummary.items.map(({ q, res: gradeRes }, idx) => ({
          index: q.q_num ?? idx + 1,
          questionId: q.id,
          score: gradeRes.score,
          maxScore: gradeRes.maxScore,
          isCorrect: gradeRes.isFullScore,
          knowledgePoint: gradeRes.knowledgePoint || q.knowledge_point,
        })),
      });

      const savedScore =
        typeof res?.submission?.total_score === 'number'
          ? Math.round(res.submission.total_score * 100) / 100
          : batchSummary.earned;
      const savedMaxScore =
        typeof res?.submission?.max_score === 'number'
          ? Math.round(res.submission.max_score * 100) / 100
          : batchSummary.possible;

      setArchivedByExamId((prev) => ({
        ...prev,
        [currentExamArchiveKey]: {
          totalScore: savedScore,
          maxScore: savedMaxScore,
        },
      }));
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : '归档成绩单失败，请稍后重试');
    } finally {
      setArchivingSubmission(false);
    }
  };

  if (exams.length === 0) {
    return (
      <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5 max-w-2xl mx-auto">
        <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
          <FileText className="w-6 h-6" />
        </div>
        <div className="space-y-2">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            还没有可批改的模拟试卷
          </h2>
          <p className="text-xs text-[var(--text-secondary)] leading-[1.75] max-w-md mx-auto">
            先前往「阶段出卷」定制一份模拟卷，即可回到这里进行单题或批量连续作答批改，切换模块时作答与批改进度会自动保留。
          </p>
        </div>
        {onGoToExamTab && (
          <button
            type="button"
            onClick={onGoToExamTab}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            前往阶段出卷生成试卷
          </button>
        )}
      </div>
    );
  }

  return (
    <>
    <div className="space-y-5">
      {/* Mode Switcher: Whole-Sheet Answer Recognition vs Single/Manual Question Grading */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => setGraderMode('sheet')}
            className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
              graderMode === 'sheet'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ScanLine className="w-3.5 h-3.5 text-[var(--accent-text)]" />
            整张答题卡识别批改
          </button>
          <button
            type="button"
            onClick={() => setGraderMode('manual')}
            className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
              graderMode === 'manual'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-[var(--accent-text)]" />
            逐题手填 / 单题拍图
            {answeredQuestionIds.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[10px] font-mono">
                {answeredQuestionIds.length}
              </span>
            )}
          </button>
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">
          {graderMode === 'sheet'
            ? '纸面整卷作答后拍 1–6 张 A4 纸，先核对再一键整卷批改与错题入库'
            : '适合单题精批、在线勾选选择题或局部补拍'}
        </span>
      </div>

      {graderMode === 'sheet' ? (
        <SheetGraderPanel
          token={token}
          config={config}
          exams={exams}
          activeExam={activeExam}
          activeQuestions={activeQuestions}
          providerChoice={providerChoice}
          onProviderChoiceChange={setProviderChoice}
          onSelectExam={onSelectExam}
          onSwitchToManualMode={() => setGraderMode('manual')}
          onSyncResultsToParent={handleSyncSheetResultsToParent}
          onGradedSuccess={onGradedSuccess}
          onOpenTutorForResult={(q, res) => openTutorForQuestionAndResult(q, res)}
        />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
      {/* Left: Exam Selector + Batch Question Navigator + Answer Composer */}
      <div className="lg:col-span-6 academic-card rounded-2xl p-5 sm:p-7 space-y-5">
        <div className="border-b border-[var(--border-subtle)] pb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              做题批改（支持多题批量连续批改）
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              切换至错题本或其他页面再返回时，当前题号、作答草稿与批改结果会自动持久化保留
            </p>
          </div>
          {(answeredQuestionIds.length > 0 || batchSummary.count > 0) && (
            <button
              type="button"
              onClick={handleClearExamDraft}
              title="清空本卷本地草稿与批改记录"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              重置作答
            </button>
          )}
        </div>

        <form onSubmit={handleGradeCurrent} className="space-y-5">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">关联试卷</label>
            <select
              value={activeExam?.id || ''}
              onChange={(e) => {
                if (e.target.value) {
                  onSelectExam(e.target.value);
                }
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

          {/* Interactive Batch Question Strip */}
          {activeQuestions.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[var(--text-secondary)]">
                  试卷题号导航（已作答 {answeredQuestionIds.length}/{activeQuestions.length} · 已勾 {checkedIds.length}）
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCheckedIds(answeredQuestionIds)}
                    disabled={answeredQuestionIds.length === 0}
                    className="text-[var(--accent-text)] hover:underline font-medium disabled:opacity-40"
                  >
                    勾选已答题目
                  </button>
                  {checkedIds.length > 0 && (
                    <>
                      <button
                        type="button"
                        disabled={markingWrong}
                        onClick={() => handleQuickMarkWrong(checkedIds)}
                        className="text-amber-700 dark:text-amber-300 hover:underline font-medium disabled:opacity-50"
                      >
                        勾选免填标错本 ({checkedIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setCheckedIds([])}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        清空勾选
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto pr-0.5">
                {activeQuestions.map((q) => {
                  const isFocused = q.id === focusedQuestionId;
                  const isChecked = checkedIds.includes(q.id);
                  const entry = entriesByQ[q.id];
                  const hasInput = Boolean(entry && (entry.answerText.trim() || entry.imageBase64));
                  const graded = resultsByQ[q.id];
                  const qErr = batchErrors[q.id];

                  return (
                    <div
                      key={q.id}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-all ${
                        isFocused
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleCheckedQuestion(q.id)}
                        aria-label={`批量勾选第 ${q.q_num} 题`}
                        className="rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => setFocusedQuestionId(q.id)}
                        className="flex-1 min-w-0 text-left flex items-center justify-between gap-1"
                      >
                        <span className="text-xs font-medium text-[var(--text-primary)] truncate tabular-nums">
                          第 {q.q_num} 题
                        </span>
                        {graded ? (
                          <span
                            className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded shrink-0 ${
                              graded.isFullScore
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {graded.score}/{graded.maxScore}
                          </span>
                        ) : qErr ? (
                          <span className="text-[10px] text-red-600 dark:text-red-400 shrink-0">
                            异常
                          </span>
                        ) : hasInput ? (
                          <span className="text-[10px] text-[var(--accent-text)] font-medium shrink-0">
                            已填
                          </span>
                        ) : (
                          <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                            {q.score_points}分
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {currentQuestion && (
            <div className="p-4 sm:p-5 rounded-xl academic-subtle space-y-4">
              <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-2">
                <span>
                  第 {currentQuestion.q_num} 题 · {currentQuestion.knowledge_point}
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-mono tabular-nums">
                    满分 {currentQuestion.score_points} 分
                  </span>
                  <button
                    type="button"
                    disabled={markingWrong}
                    onClick={() => handleQuickMarkWrong([currentQuestion.id])}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 text-[11px] font-medium transition-colors"
                  >
                    {markingWrong ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <BookmarkPlus className="w-3 h-3" />
                    )}
                    免填答案加入错题本
                  </button>
                </div>
              </div>
              <MathText content={currentQuestion.stem} className="text-[15px]" />
              {Array.isArray(currentQuestion.options_json) &&
                currentQuestion.options_json.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      点击选项卡片可快速作答并自动纳入批量列表：
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {currentQuestion.options_json.map((opt, idx) => {
                        const isSelected = currentEntry.selectedOptionIdx === idx;
                        const letter = OPTION_LETTERS[idx] || String(idx + 1);
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => handleOptionCardClick(opt, idx)}
                            aria-pressed={isSelected}
                            className={`group text-left p-3 rounded-xl border transition-all flex items-start gap-2.5 min-h-[44px] ${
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
                              <MathText content={opt} className="text-xs" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              第 {currentQuestion?.q_num || '-'} 题作答答案或关键推导步骤
            </label>
            <textarea
              rows={4}
              value={currentEntry.answerText}
              onChange={(e) => {
                const val = e.target.value;
                updateCurrentEntry((prev) => ({
                  ...prev,
                  answerText: val,
                  selectedOptionIdx: null,
                }));
              }}
              placeholder="输入本题答案、推导过程、代码思路或英语段落；填好后可切换下一题继续作答，最后一键批量批改..."
              className="w-full px-3.5 py-3 text-sm academic-input rounded-xl leading-[1.7]"
            />
          </div>

          {config.llm.customReady && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                {currentEntry.imageBase64 ? '识图与批改引擎' : '批改引擎'}
              </label>
              <select
                value={providerChoice}
                onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
              >
                <option value="auto">
                  默认引擎（
                  {config.llm.defaultProvider === 'openai_compatible'
                    ? currentEntry.imageBase64
                      ? config.llm.customVisionModel || config.llm.customTextModel
                      : config.llm.customTextModel
                    : 'Gemini'}
                  ）
                </option>
                <option value="openai_compatible">
                  {currentEntry.imageBase64
                    ? config.llm.customVisionModel || config.llm.customTextModel
                    : config.llm.customTextModel}
                </option>
                {config.llm.geminiReady && <option value="gemini">Gemini</option>}
              </select>
            </div>
          )}

          {/* Accessible Mobile-Friendly Photo / File Picker */}
          <div className="border border-[var(--border-subtle)] rounded-xl p-3.5 bg-[var(--bg-subtle)] space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[var(--text-secondary)]">
                手写答题卡拍照 / 多图拼接上传（可选）
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                支持一次选最多 4 张竖向拼接
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                {compressingImage ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)]" />
                ) : (
                  <Camera className="w-4 h-4 text-[var(--accent-text)]" />
                )}
                {compressingImage ? '处理中...' : '后置相机拍照'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={compressingImage || grading}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                <Upload className="w-4 h-4 text-[var(--accent-text)]" />
                从相册/文件选图
                <input
                  type="file"
                  multiple
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  disabled={compressingImage || grading}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
            </div>

            {currentEntry.imagePreview && (
              <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-surface)]">
                <img
                  src={currentEntry.imagePreview}
                  alt="手写答卷预览"
                  className="w-full max-h-60 object-contain mx-auto"
                />
                <button
                  type="button"
                  onClick={() =>
                    updateCurrentEntry((prev) => ({
                      ...prev,
                      imagePreview: undefined,
                      imageBase64: undefined,
                      imageMime: undefined,
                    }))
                  }
                  className="absolute top-2 right-2 px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  移除图片
                </button>
              </div>
            )}
          </div>

          {markFeedback && (
            <div
              className={`p-3.5 rounded-xl border text-xs leading-relaxed ${
                markFeedback.type === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-600 dark:text-red-400'
              }`}
            >
              {markFeedback.text}
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 leading-relaxed">
              {error}
            </div>
          )}

          {batchProgress && (
            <div className="p-3 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 text-xs text-[var(--accent-text)] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>{batchProgress}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="submit"
              disabled={
                grading ||
                !currentQuestion ||
                (!currentEntry.answerText.trim() && !currentEntry.imageBase64)
              }
              className="min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--accent)] bg-[var(--bg-surface)] hover:bg-[var(--accent-soft)] disabled:opacity-50 text-[var(--accent-text)] text-xs sm:text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              {grading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              批改当前第 {currentQuestion?.q_num || '-'} 题
            </button>

            <button
              type="button"
              onClick={handleBatchGrade}
              disabled={grading || targetBatchIds.length === 0}
              className="min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
            >
              {grading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  批量采分判分中...
                </>
              ) : (
                <>
                  <Layers className="w-4 h-4" />
                  批量批改（{targetBatchIds.length} 题）
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Right: Batch Overview + Focused AI Rubric Feedback Panel */}
      <div className="lg:col-span-6 space-y-5">
        {batchSummary.count > 0 && (
          <div className="academic-card rounded-2xl p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                本卷累计批改概览（已持久化保存）
              </h3>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                  <span className="text-[var(--accent-text)] font-semibold">
                    {batchSummary.earned} / {batchSummary.possible} 分
                  </span>
                  {batchSummary.wrongCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-300">
                      · 已归档 {batchSummary.wrongCount} 道错题
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={archivingSubmission || grading}
                  onClick={() => void handleArchiveSubmission()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shadow-xs"
                >
                  {archivingSubmission ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  {archivingSubmission
                    ? '归档中...'
                    : currentArchivedSubmission
                    ? '重新归档成绩单'
                    : '确认交卷并归档成绩单'}
                </button>
              </div>
            </div>
            {currentArchivedSubmission && (
              <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="tabular-nums">
                  已归档成绩单（{currentArchivedSubmission.totalScore} 分）
                </span>
              </div>
            )}
            {archiveError && (
              <div className="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {archiveError}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {batchSummary.items.map(({ q, res }) => {
                const active = q.id === focusedQuestionId;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setFocusedQuestionId(q.id)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-mono tabular-nums transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : res.isFullScore
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    #{q.q_num}: {res.score}/{res.maxScore}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="academic-card rounded-2xl p-5 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                第 {currentQuestion?.q_num || '-'} 题 · 逐步骤采分点批改报告
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                点击左侧或上方题号徽章可随时回看任意已批改题目的纠错细节
              </p>
            </div>
            {currentResult && (
              <div className="flex items-center gap-2 shrink-0">
                {focusedQuestionId && (
                  <button
                    type="button"
                    onClick={handleOpenQuestionTutor}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-medium transition-colors"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    不懂？追问 AI
                  </button>
                )}
                <span className="text-xs text-[var(--text-muted)] px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] shrink-0">
                  {currentResult.usedProvider}
                </span>
              </div>
            )}
          </div>

          {currentResult ? (
            <div className="space-y-5 max-w-3xl">
              <div
                className={`p-4 rounded-xl border flex items-center justify-between gap-4 ${
                  currentResult.isFullScore
                    ? 'bg-emerald-500/10 border-emerald-500/25'
                    : 'bg-amber-500/10 border-amber-500/25'
                }`}
              >
                <div className="flex items-center gap-3">
                  {currentResult.isFullScore ? (
                    <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <FileWarning className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      {currentResult.isFullScore
                        ? '作答完整 · 全部采分点命中'
                        : `已自动归档错题本 · 归因：${currentResult.errorReason}`}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                      关联考点：{currentResult.knowledgePoint}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
                    {currentResult.score}{' '}
                    <span className="text-sm font-normal text-[var(--text-muted)]">
                      / {currentResult.maxScore}
                    </span>
                  </div>
                </div>
              </div>

              {currentResult.variantScheduleSync && (
                <div className="px-3.5 py-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-700 dark:text-indigo-300 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      已自动回写复习调度（
                      {currentResult.variantScheduleSync.practiceMode === 'original'
                        ? '原题客观验收'
                        : '同源变式客观验收'}
                      ）
                      {currentResult.variantScheduleSync.nextDueDate
                        ? ` · 下次复习：${currentResult.variantScheduleSync.nextDueDate}（间隔 ${currentResult.variantScheduleSync.intervalDays} 天）`
                        : ''}
                    </span>
                  </div>
                  {currentResult.variantScheduleSync.syncedToMastered && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold">
                      已达标结业 · 错题已标掌握
                    </span>
                  )}
                </div>
              )}

              {currentResult.recognizedWork && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-[var(--text-secondary)]">
                    作答内容摘要
                  </h3>
                  <div className="p-4 rounded-xl academic-subtle text-sm">
                    <MathText content={currentResult.recognizedWork} className="text-sm" />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--text-secondary)]">
                  逐步骤纠错与采分反馈
                </h3>
                <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm">
                  <MathText content={currentResult.stepFeedback} className="text-sm" />
                </div>
              </div>

              {currentResult.pitfallNote && (
                <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    已沉淀避坑笔记（同步至薄弱点记忆）
                  </div>
                  <MathText
                    content={currentResult.pitfallNote}
                    className="text-xs text-[var(--text-secondary)]"
                  />
                </div>
              )}

              {currentQuestion && (
                <details className="pt-3 border-t border-[var(--border-subtle)]">
                  <summary className="text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline select-none">
                    查看本题标准参考答案与完整解析
                  </summary>
                  <div className="mt-3 p-4 rounded-xl academic-subtle space-y-2.5 text-sm">
                    <div className="text-xs font-semibold text-[var(--accent-text)]">参考答案</div>
                    <MathText content={currentQuestion.answer} className="text-sm" />
                    <div className="text-xs font-semibold text-[var(--text-secondary)] pt-2">
                      解析
                    </div>
                    <MathText content={currentQuestion.analysis} className="text-sm" />
                  </div>
                </details>
              )}
            </div>
          ) : (
            <div className="py-14 px-4 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <Sparkles className="w-6 h-6" />
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  等待提交作答并批改
                </p>
                <p className="text-xs text-[var(--text-muted)] leading-[1.75]">
                  你可以连续填答或拍照上传多道题目，然后点击「批量批改」一次性并发判分；切去错题本复盘后再切回来，结果依然完整保留。
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
      </div>
      )}
    </div>

    <QuestionTutorDrawer
      token={token}
      open={tutorOpen}
      onClose={() => setTutorOpen(false)}
      contextType="question"
      contextId={focusedQuestionId || undefined}
      contextTitle={tutorTitle}
      contextText={tutorContextText || undefined}
    />
    </>
  );
};
