import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  BrainCircuit,
  Calendar,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  FileStack,
  FileText,
  FileUp,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  ScrollText,
  Search,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  PastExamPaperRecord,
  PastExamPracticeLog,
  ProviderChoice,
  PublicConfig,
  Subject,
  SubjectConfig,
} from '../types';
import { apiFetch } from '../lib/api';
import { addPastExamPracticeLog, deletePastExamPracticeLog } from '../lib/studyApi';
import type { useStudySession } from '../hooks/useStudySession';
import { extractDocumentInBrowser } from '../lib/docParser';
import { compressImageToBase64 } from '../lib/imageUtils';
import {
  CompendiumImportMode,
  splitCompendiumTextsByYear,
  SplitPastExamDraft,
} from '../lib/pastExamSplitter';
import { ImageCropperModal } from './ImageCropperModal';
import { MathText } from './MathText';

interface PastExamsTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  studySession?: ReturnType<typeof useStudySession>;
  onGoToExamTab?: () => void;
  onSendToAdvisor?: (payload: { subject: Subject; problemText: string }) => void;
  onWrongQuestionAdded?: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  focusPaperRequest?: { paperId: string; subject: Subject; seq: number } | null;
}

const RECENT_YEARS = Array.from({ length: 22 }, (_, idx) => 2026 - idx);

const ROUND_LABELS: Record<1 | 2 | 3, string> = {
  1: '一刷',
  2: '二刷',
  3: '三刷',
};

function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultMaxScoreForSubject(subj: string): number {
  if (/英语|政治/.test(subj)) return 100;
  return 150;
}

function formatTimerClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getPaperPracticeLogs(paper: PastExamPaperRecord | null): PastExamPracticeLog[] {
  if (!paper || !Array.isArray(paper.practice_logs_json)) return [];
  return paper.practice_logs_json;
}

export const PastExamsTab: React.FC<PastExamsTabProps> = ({
  token,
  config,
  subjects,
  studySession,
  onGoToExamTab,
  onSendToAdvisor,
  onWrongQuestionAdded,
  onNotify,
  focusPaperRequest,
}) => {
  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  const [subject, setSubject] = useState<Subject>(() => enabledSubjectNames[0] || '数学一');
  const [filterYear, setFilterYear] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [papers, setPapers] = useState<PastExamPaperRecord[]>([]);

  useEffect(() => {
    if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(subject)) {
      setSubject(enabledSubjectNames[0]);
      setConfirmDeleteId(null);
    }
  }, [enabledSubjectNames, subject]);
  const [loading, setLoading] = useState(false);
  const [tableMissing, setTableMissing] = useState(false);
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [readerTab, setReaderTab] = useState<'both' | 'paper' | 'answer'>('both');
  const pendingFocusPaperIdRef = useRef<string | null>(null);
  const lastFocusPaperSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!focusPaperRequest || focusPaperRequest.seq === lastFocusPaperSeqRef.current) return;
    lastFocusPaperSeqRef.current = focusPaperRequest.seq;
    pendingFocusPaperIdRef.current = focusPaperRequest.paperId;
    if (focusPaperRequest.subject) {
      setSubject(focusPaperRequest.subject);
    }
    setFilterYear('');
    setSearchQuery('');
    setActivePaperId(focusPaperRequest.paperId);
  }, [focusPaperRequest]);

  // Import panel states
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importModeTab, setImportModeTab] = useState<'compendium' | 'single'>('compendium');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  // Compendium batch splitter states
  const [compendiumRole, setCompendiumRole] = useState<CompendiumImportMode>('auto');
  const [skipOcr, setSkipOcr] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [splittingFiles, setSplittingFiles] = useState(false);
  const [splitProgress, setSplitProgress] = useState('');
  const [splitDrafts, setSplitDrafts] = useState<SplitPastExamDraft[]>([]);
  const [expandedDraftId, setExpandedDraftId] = useState<string | null>(null);
  const [conflictStrategy, setConflictStrategy] = useState<'overwrite' | 'skip' | 'insert'>(
    'overwrite'
  );
  const [bulkSaving, setBulkSaving] = useState(false);

  // Single-paper manual/OCR form states
  const [examYear, setExamYear] = useState<number>(2025);
  const [title, setTitle] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [paperContent, setPaperContent] = useState('');
  const [answerContent, setAnswerContent] = useState('');
  const [sourceType, setSourceType] = useState<'manual' | 'file' | 'ocr'>('manual');
  const [fileParsingTarget, setFileParsingTarget] = useState<'paper' | 'answer' | null>(null);
  const [fileProgress, setFileProgress] = useState('');
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [ocrTarget, setOcrTarget] = useState<'paper' | 'answer'>('paper');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // GAP-06：刷题打卡弹窗状态
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [logRound, setLogRound] = useState<1 | 2 | 3>(1);
  const [logDate, setLogDate] = useState<string>(() => getTodayIsoLocal());
  const [logScore, setLogScore] = useState<string>('');
  const [logMaxScore, setLogMaxScore] = useState<string>('150');
  const [logDuration, setLogDuration] = useState<string>('180');
  const [logNote, setLogNote] = useState<string>('');
  const [logSyncSubmission, setLogSyncSubmission] = useState<boolean>(true);
  const [savingLog, setSavingLog] = useState<boolean>(false);
  const [deletingLogId, setDeletingLogId] = useState<string | null>(null);

  // GAP-06：阅读区划选文字浮动工具栏与收入错题本弹窗状态
  const readerAreaRef = useRef<HTMLDivElement>(null);
  const [selectionPopup, setSelectionPopup] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const [wrongModalOpen, setWrongModalOpen] = useState(false);
  const [wrongStemDraft, setWrongStemDraft] = useState('');
  const [wrongKnowledgePoint, setWrongKnowledgePoint] = useState('');
  const [wrongErrorReason, setWrongErrorReason] = useState('概念理解偏差');
  const [wrongThoughtDraft, setWrongThoughtDraft] = useState('');
  const [savingWrong, setSavingWrong] = useState(false);

  const fetchPapers = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('subject', subject);
      if (filterYear) params.set('year', filterYear);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await apiFetch<{
        papers?: PastExamPaperRecord[];
        tableMissing?: boolean;
      }>(`/api/past-exams?${params.toString()}`, token);

      setTableMissing(Boolean(res?.tableMissing));
      const list = Array.isArray(res?.papers) ? res.papers : [];
      setPapers(list);
      setActivePaperId((prev) => {
        const pendingId = pendingFocusPaperIdRef.current;
        if (pendingId && list.some((p) => p.id === pendingId)) {
          pendingFocusPaperIdRef.current = null;
          return pendingId;
        }
        if (prev && list.some((p) => p.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取历年真题库失败');
    } finally {
      setLoading(false);
    }
  }, [token, subject, filterYear, searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPapers();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchPapers]);

  const activePaper = useMemo(
    () => papers.find((p) => p.id === activePaperId) || papers[0] || null,
    [papers, activePaperId]
  );

  const activePaperLogs = useMemo(() => getPaperPracticeLogs(activePaper), [activePaper]);

  useEffect(() => {
    setSelectionPopup(null);
  }, [activePaper?.id, readerTab]);

  // GAP-06：监听阅读区划选文字并定位浮动操作条
  const handleReaderSelection = useCallback(() => {
    const container = readerAreaRef.current;
    if (!container || typeof window === 'undefined') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopup(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 4) {
      setSelectionPopup(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) {
      setSelectionPopup(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopup(null);
      return;
    }
    const clampedLeft = Math.min(
      window.innerWidth - 130,
      Math.max(130, rect.left + rect.width / 2)
    );
    const preferredTop = rect.top > 72 ? rect.top - 48 : rect.bottom + 10;
    setSelectionPopup({
      text: text.slice(0, 4000),
      top: Math.max(12, Math.min(window.innerHeight - 60, preferredTop)),
      left: clampedLeft,
    });
  }, []);

  const openPracticeLogModal = useCallback(
    (prefillDurationMin?: number) => {
      if (!activePaper) return;
      const existingLogs = getPaperPracticeLogs(activePaper);
      const maxRound = existingLogs.reduce((m, l) => Math.max(m, l.round), 0);
      const nextRound: 1 | 2 | 3 = maxRound >= 3 ? 3 : maxRound === 2 ? 3 : maxRound === 1 ? 2 : 1;
      const activeMockMin =
        studySession?.session?.activity_type === 'mock_exam' && studySession.elapsedSeconds > 0
          ? Math.max(1, Math.round(studySession.elapsedSeconds / 60))
          : undefined;
      setLogRound(nextRound);
      setLogDate(getTodayIsoLocal());
      setLogScore('');
      setLogMaxScore(String(getDefaultMaxScoreForSubject(activePaper.subject)));
      setLogDuration(String(prefillDurationMin ?? activeMockMin ?? 180));
      setLogNote('');
      setLogSyncSubmission(true);
      setLogModalOpen(true);
    },
    [activePaper, studySession]
  );

  const handleStart180MockExam = async () => {
    if (!activePaper) return;
    if (!studySession) {
      setErrorMsg('当前未启用学习中心计时服务，请先检查学习中心数据表状态。');
      return;
    }
    if (studySession.session) {
      onNotify?.(
        'error',
        `当前已有进行中的计时任务（${studySession.session.subject}），请先暂停或完成后再开启真题模考。`
      );
      return;
    }
    studySession.updateTimerPrefs({
      mode: 'countdown',
      countdownMinutes: 180,
      countdownSeconds: 0,
    });
    const res = await studySession.startSession({
      subject: activePaper.subject,
      activity_type: 'mock_exam',
      title: `${activePaper.exam_year}年${activePaper.subject}真题模考`,
    });
    if (res.ok) {
      const msg = `已启动「${activePaper.exam_year}年${activePaper.subject}」180 分钟全真模考倒计时！`;
      setNoticeMsg(msg);
      onNotify?.('success', msg);
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const handleFinishMockAndRecord = async () => {
    if (!studySession?.session) return;
    const elapsedMin = Math.max(1, Math.round(studySession.elapsedSeconds / 60));
    const res = await studySession.completeSession({
      focus_score: 4,
      note: activePaper
        ? `${activePaper.exam_year}年${activePaper.subject}真题模考完成`
        : '历年真题模考完成',
    });
    if (res.ok) {
      onNotify?.('success', `本次真题模考已计入今日学习时长（${elapsedMin} 分钟），请录入本轮成绩`);
      openPracticeLogModal(elapsedMin);
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const handleSubmitPracticeLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePaper) return;
    const scoreNum = Number(logScore);
    const maxScoreNum = Number(logMaxScore);
    const durationNum = Math.round(Number(logDuration));
    if (!Number.isFinite(maxScoreNum) || maxScoreNum <= 0 || maxScoreNum > 500) {
      setErrorMsg('请输入有效的满分分值（1~500）。');
      return;
    }
    if (!Number.isFinite(scoreNum) || scoreNum < 0 || scoreNum > maxScoreNum) {
      setErrorMsg(`请输入有效的本轮得分（0~${maxScoreNum}）。`);
      return;
    }
    if (!Number.isFinite(durationNum) || durationNum < 0 || durationNum > 600) {
      setErrorMsg('请输入有效的做题用时（0~600 分钟）。');
      return;
    }

    setSavingLog(true);
    setErrorMsg('');
    try {
      const res = await addPastExamPracticeLog(token, activePaper.id, {
        round: logRound,
        date: logDate || getTodayIsoLocal(),
        score: scoreNum,
        max_score: maxScoreNum,
        duration_minutes: durationNum,
        note: logNote.trim(),
        syncToSubmission: logSyncSubmission,
      });
      setPapers((prev) =>
        prev.map((p) =>
          p.id === activePaper.id
            ? { ...p, ...(res.paper || {}), practice_logs_json: res.practiceLogs }
            : p
        )
      );
      setLogModalOpen(false);
      const msg = `已记录「${activePaper.exam_year}年 ${ROUND_LABELS[logRound]} ${res.log.score}/${res.log.max_score} 分」${
        res.submissionSynced ? '并同步至分科成绩曲线' : ''
      }`;
      setNoticeMsg(msg);
      onNotify?.('success', msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存刷题打卡失败');
    } finally {
      setSavingLog(false);
    }
  };

  const handleDeletePracticeLog = async (paperId: string, logId: string) => {
    setDeletingLogId(logId);
    setErrorMsg('');
    try {
      const res = await deletePastExamPracticeLog(token, paperId, logId);
      setPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? { ...p, ...(res.paper || {}), practice_logs_json: res.practiceLogs }
            : p
        )
      );
      onNotify?.('success', '已删除该条刷题打卡记录');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除刷题打卡失败');
    } finally {
      setDeletingLogId(null);
    }
  };

  const handleSendSelectionToAdvisor = (text: string) => {
    if (!activePaper || !text.trim()) return;
    setSelectionPopup(null);
    window.getSelection()?.removeAllRanges();
    const prefixed = `【来源：${activePaper.exam_year}年${activePaper.subject}真题】\n${text.trim()}`;
    onSendToAdvisor?.({ subject: activePaper.subject, problemText: prefixed });
  };

  const openWrongBookModalWithText = (text: string) => {
    setSelectionPopup(null);
    window.getSelection()?.removeAllRanges();
    setWrongStemDraft(text.trim());
    setWrongKnowledgePoint('');
    setWrongErrorReason('概念理解偏差');
    setWrongThoughtDraft('');
    setWrongModalOpen(true);
  };

  const handleSaveManualWrongFromPastExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePaper) return;
    const stem = wrongStemDraft.trim();
    if (stem.length < 4) {
      setErrorMsg('请输入或划选至少 4 个字符的真题题干内容。');
      return;
    }
    setSavingWrong(true);
    setErrorMsg('');
    try {
      await apiFetch('/api/wrong-questions/manual', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: activePaper.subject,
          unitTag: `${activePaper.exam_year}年真题`,
          knowledgePoint: wrongKnowledgePoint.trim() || `${activePaper.exam_year}年真题精选`,
          qType: '真题摘录',
          stem,
          errorReason: wrongErrorReason.trim() || '真题错题',
          thoughtProcess: wrongThoughtDraft.trim(),
          providerChoice,
        }),
      });
      setWrongModalOpen(false);
      await onWrongQuestionAdded?.();
      const msg = `已将「${activePaper.exam_year}年${activePaper.subject}真题」片段收入错题本并加入复习调度！`;
      setNoticeMsg(msg);
      onNotify?.('success', msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '收入错题本失败');
    } finally {
      setSavingWrong(false);
    }
  };

  const activeMockSessionForThisPaper = useMemo(() => {
    if (!studySession?.session || !activePaper) return false;
    return studySession.session.activity_type === 'mock_exam';
  }, [studySession?.session, activePaper]);

  // Compendium multi-file parse & auto-split
  const handleCompendiumFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) =>
      /\.(pdf|docx|txt|md)$/i.test(f.name)
    );
    if (files.length === 0) {
      setErrorMsg('请选择或拖拽 .pdf、.docx、.txt 或 .md 格式的历年真题合集文件。');
      return;
    }

    setSplittingFiles(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const extractedDocs: Array<{ fileName: string; text: string }> = [];

      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setSplitProgress(`正在解析第 ${i + 1}/${files.length} 份：《${f.name}》...`);
        const parsed = await extractDocumentInBrowser(f, {
          token,
          bookName: f.name,
          defaultChapter: '历年真题合集',
          skipOcr,
          providerChoice,
          onProgress: (msg) =>
            setSplitProgress(`第 ${i + 1}/${files.length} 份《${f.name}》：${msg}`),
        });
        const combined = parsed.chapters.map((c) => c.text).join('\n\n').trim();
        if (combined.length > 0) {
          extractedDocs.push({ fileName: f.name, text: combined });
        }
      }

      if (extractedDocs.length === 0) {
        throw new Error('所选文件中未提取到有效文本内容（如为纯扫描图片版 PDF，请取消勾选“跳过图片扫描页 OCR”后重试）。');
      }

      setSplitProgress('正在按年份识别试卷边界并配对答案解析...');
      const drafts = splitCompendiumTextsByYear({
        documents: extractedDocs,
        subject,
        importMode: compendiumRole,
      });

      if (drafts.length === 0) {
        throw new Error(
          '未能自动识别出清晰的年份标题（如“2024年考研真题”）。可在上方切换上传模式，或使用“单年份录入”模式导入。'
        );
      }

      // Merge into existing drafts if user uploads paper file first then answer file in preview
      setSplitDrafts((prev) => {
        if (prev.length === 0) return drafts;
        const map = new Map<number, SplitPastExamDraft>();
        for (const item of prev) {
          map.set(item.examYear, { ...item });
        }
        for (const nextItem of drafts) {
          const existing = map.get(nextItem.examYear);
          if (!existing) {
            map.set(nextItem.examYear, nextItem);
          } else {
            const mergedPaper = [existing.paperContent, nextItem.paperContent]
              .filter(Boolean)
              .join('\n\n')
              .trim();
            const mergedAnswer = [existing.answerContent, nextItem.answerContent]
              .filter(Boolean)
              .join('\n\n')
              .trim();
            map.set(nextItem.examYear, {
              ...existing,
              paperContent: mergedPaper,
              answerContent: mergedAnswer,
              selected: true,
              sourceFiles: Array.from(
                new Set([...existing.sourceFiles, ...nextItem.sourceFiles])
              ),
            });
          }
        }
        return Array.from(map.values()).sort((a, b) => b.examYear - a.examYear);
      });

      setNoticeMsg(
        `已自动拆分识别出 ${drafts.length} 个年份（${drafts[drafts.length - 1].examYear}–${drafts[0].examYear}），请核对下方列表后点击「确认批量入库」。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '合集拆卷解析失败');
    } finally {
      setSplittingFiles(false);
      setSplitProgress('');
    }
  };

  const selectedDrafts = useMemo(
    () => splitDrafts.filter((d) => d.selected),
    [splitDrafts]
  );

  const handleBulkImportSubmit = async () => {
    if (selectedDrafts.length === 0) {
      setErrorMsg('请至少勾选 1 个年份的拆卷记录后再批量入库。');
      return;
    }

    setBulkSaving(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const res = await apiFetch<{
        insertedCount: number;
        updatedCount: number;
        skippedYears: number[];
        errors: Array<{ examYear: number; message: string }>;
      }>('/api/past-exams/bulk', token, {
        method: 'POST',
        body: JSON.stringify({
          subject,
          conflictStrategy,
          items: selectedDrafts.map((d) => ({
            examYear: d.examYear,
            title: d.title.trim() || `${d.examYear}年考研${subject}真题`,
            paperContent: d.paperContent,
            answerContent: d.answerContent,
            tags: d.tags,
            sourceType: 'file',
          })),
        }),
      });

      await fetchPapers();

      const parts: string[] = [];
      if (res.insertedCount > 0) parts.push(`新增 ${res.insertedCount} 年`);
      if (res.updatedCount > 0) parts.push(`覆盖/合并 ${res.updatedCount} 年`);
      if (res.skippedYears?.length > 0) parts.push(`跳过已存在 ${res.skippedYears.length} 年`);

      if (res.errors && res.errors.length > 0) {
        const previewErr = res.errors
          .slice(0, 3)
          .map((e) => `${e.examYear}年(${e.message})`)
          .join('；');
        setErrorMsg(`部分年份未入库：${previewErr}`);
      }

      if (parts.length > 0) {
        setNoticeMsg(`批量入库完成：${parts.join('，')}！`);
        if (!res.errors || res.errors.length === 0) {
          setSplitDrafts([]);
          setShowImportPanel(false);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '批量导入历年真题失败');
    } finally {
      setBulkSaving(false);
    }
  };

  const handleDocumentImport = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'paper' | 'answer'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFileParsingTarget(target);
    setFileProgress(`正在解析《${file.name}》...`);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const parsed = await extractDocumentInBrowser(file, {
        token,
        bookName: file.name,
        defaultChapter: target === 'answer' ? '参考答案与解析' : '真题试卷',
        providerChoice,
        onProgress: (msg) => setFileProgress(msg),
      });
      const combined = parsed.chapters.map((c) => c.text).join('\n\n').trim();
      if (!combined) {
        throw new Error('文档中未能提取到有效文本内容。');
      }

      if (target === 'paper') {
        setPaperContent((prev) => (prev.trim() ? `${prev.trim()}\n\n${combined}` : combined));
        if (!title.trim()) {
          const yearMatch = file.name.match(/(199\d|20[0-3]\d)/);
          if (yearMatch) {
            setExamYear(Number(yearMatch[1]));
          }
          setTitle(file.name.replace(/\.[^/.]+$/, '').slice(0, 120));
        }
      } else {
        setAnswerContent((prev) => (prev.trim() ? `${prev.trim()}\n\n${combined}` : combined));
      }
      setSourceType('file');
      setNoticeMsg(
        `已从《${file.name}》提取 ${combined.length.toLocaleString()} 字到${
          target === 'answer' ? '「参考答案与解析」' : '「真题原卷正文」'
        }。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入真题文件失败');
    } finally {
      setFileParsingTarget(null);
      setFileProgress('');
    }
  };

  const handleImagePick = (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'paper' | 'answer'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    setOcrTarget(target);
    setPendingCropFile(file);
  };

  const handleImageOcr = async (fileToProcess: File) => {
    setPendingCropFile(null);
    setOcrLoading(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const compressed = await compressImageToBase64(fileToProcess);
      const res = await apiFetch<{ text: string; usedProvider: string }>(
        '/api/past-exams/ocr-image',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            subject,
            imageBase64: compressed.dataUrl,
            mimeType: compressed.mimeType,
            targetPart: ocrTarget,
            providerChoice,
          }),
        }
      );

      const extracted = (res.text || '').trim();
      if (!extracted) {
        throw new Error('图片中未识别出有效真题文字，请调整裁切区域后重试。');
      }

      if (ocrTarget === 'paper') {
        setPaperContent((prev) => (prev.trim() ? `${prev.trim()}\n\n${extracted}` : extracted));
      } else {
        setAnswerContent((prev) => (prev.trim() ? `${prev.trim()}\n\n${extracted}` : extracted));
      }
      setSourceType('ocr');
      setNoticeMsg(
        `已完成真题${ocrTarget === 'answer' ? '答案解析' : '原卷'}识图（${res.usedProvider}）。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '真题图片识别失败');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleSavePaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (paperContent.trim().length < 15) {
      setErrorMsg('请先填写、导入或拍照识别至少 15 个字符的真题卷正文。');
      return;
    }

    setSaving(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await apiFetch<{ paper: PastExamPaperRecord }>('/api/past-exams', token, {
        method: 'POST',
        body: JSON.stringify({
          subject,
          examYear,
          title: title.trim() || `${examYear}年考研${subject}真题`,
          paperContent: paperContent.trim(),
          answerContent: answerContent.trim(),
          tags: tagsInput,
          sourceType,
        }),
      });

      if (res.paper) {
        setPapers((prev) =>
          [res.paper, ...prev].sort((a, b) => b.exam_year - a.exam_year)
        );
        setActivePaperId(res.paper.id);
        setTitle('');
        setTagsInput('');
        setPaperContent('');
        setAnswerContent('');
        setSourceType('manual');
        setShowImportPanel(false);
        setNoticeMsg(`已成功归档「${res.paper.title}」至独立历年真题库！`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存历年真题失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePaper = async (paperId: string) => {
    setDeletingId(paperId);
    setErrorMsg('');
    try {
      await apiFetch(`/api/past-exams/${paperId}`, token, { method: 'DELETE' });
      setPapers((prev) => {
        const next = prev.filter((p) => p.id !== paperId);
        if (activePaperId === paperId) {
          setActivePaperId(next[0]?.id ?? null);
        }
        return next;
      });
      setConfirmDeleteId(null);
      setNoticeMsg('已从历年真题库删除该套试卷。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除真题记录失败');
    } finally {
      setDeletingId(null);
    }
  };

  const showSchemaAlert = config.pastExamsReady === false || tableMissing;

  return (
    <div className="space-y-5">
      {/* Header & Subject Isolation Explanation */}
      <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ScrollText className="w-5 h-5 text-[var(--accent-text)] shrink-0" />
              <h2 className="text-lg font-semibold text-[var(--text-primary)] tracking-tight">
                近二十年历年真题库（独立隔离板块）
              </h2>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              支持把「近 20 年真题合集 PDF/Word/TXT」一次拖入，自动按年份拆卷并配对参考答案批量入库；与普通教辅切片严格分表，出卷时可按需勾选参考。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onGoToExamTab && (
              <button
                type="button"
                onClick={onGoToExamTab}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                去参考真题出卷
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setImportModeTab('compendium');
                setShowImportPanel((v) => (v && importModeTab === 'compendium' ? false : true));
              }}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Layers className="w-4 h-4" />
              合集按年拆卷批量导入
            </button>
            <button
              type="button"
              onClick={() => {
                setImportModeTab('single');
                setShowImportPanel((v) => (v && importModeTab === 'single' ? false : true));
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              单年录入 / 拍照
            </button>
          </div>
        </div>

        {showSchemaAlert && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              当前 Supabase 尚未初始化 <code className="font-mono">past_exam_papers</code> 数据表。请在 Supabase SQL Editor 执行最新 <code className="font-mono">supabase_schema.sql</code> 后即可永久存储近二十年真题卷。
            </span>
          </div>
        )}

        {/* Subject Tabs + Year Filter + Keyword Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
            {enabledSubjectNames.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => {
                  setSubject(subj);
                  setConfirmDeleteId(null);
                }}
                className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all ${
                  subject === subj
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 flex-1 sm:flex-initial justify-end">
            <div className="relative min-w-[140px]">
              <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={filterYear}
                onChange={(e) => setFilterYear(e.target.value)}
                aria-label="按真题年份筛选"
                className="w-full min-h-[40px] pl-8 pr-3 py-1.5 text-xs academic-input rounded-xl"
              >
                <option value="">近二十年全部年份</option>
                {RECENT_YEARS.map((y) => (
                  <option key={y} value={String(y)}>
                    {y} 年真题
                  </option>
                ))}
              </select>
            </div>

            <div className="relative flex-1 sm:w-56 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="检索题干、知识点或标签..."
                className="w-full min-h-[40px] pl-8 pr-3 py-1.5 text-xs academic-input rounded-xl"
              />
            </div>
          </div>
        </div>

        {(errorMsg || noticeMsg) && (
          <div className="space-y-2">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            {noticeMsg && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{noticeMsg}</span>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Expandable Import Panel: Compendium Splitter OR Single Paper */}
      {showImportPanel && (
        <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
          {/* Sub-mode switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setImportModeTab('compendium')}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                  importModeTab === 'compendium'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FileStack className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                合集按年份自动拆卷（一次导入近 20 年）
              </button>
              <button
                type="button"
                onClick={() => setImportModeTab('single')}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                  importModeTab === 'single'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                单年份录入 / 拍照识图
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowImportPanel(false)}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] px-2 py-1"
            >
              收起面板
            </button>
          </div>

          {importModeTab === 'compendium' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    当前导入归属科目
                  </label>
                  <div className="min-h-[40px] px-3.5 py-2 rounded-xl academic-subtle text-xs font-semibold text-[var(--accent-text)] flex items-center">
                    {subject}（可在上方切换科目）
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    合集结构识别方式
                  </label>
                  <select
                    value={compendiumRole}
                    onChange={(e) => setCompendiumRole(e.target.value as CompendiumImportMode)}
                    className="w-full min-h-[40px] px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    <option value="auto">自动识别原卷与答案配对（推荐）</option>
                    <option value="papers_only">整份文档均为真题原卷合集</option>
                    <option value="answers_only">整份文档均为答案解析合集（追加配对）</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    同年份冲突处理
                  </label>
                  <select
                    value={conflictStrategy}
                    onChange={(e) =>
                      setConflictStrategy(e.target.value as 'overwrite' | 'skip' | 'insert')
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    <option value="overwrite">覆盖/合并补全已有同年份记录（推荐）</option>
                    <option value="skip">跳过库中已存在的年份</option>
                    <option value="insert">保留旧卷并额外新增一条</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipOcr}
                    onChange={(e) => setSkipOcr(e.target.checked)}
                    className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                  />
                  <span>纯文字版 PDF 跳过图片页 OCR（解析速度极快；扫描版请勿勾选）</span>
                </label>

                {config.llm.customReady && (
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-muted)]">扫描页 OCR 引擎：</span>
                    <select
                      value={providerChoice}
                      onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                      className="px-2.5 py-1 academic-input rounded-lg text-xs"
                    >
                      <option value="auto">自动优选</option>
                      <option value="openai_compatible">
                        第三方（{config.llm.customVisionModel}）
                      </option>
                      {config.llm.geminiReady && <option value="gemini">Gemini</option>}
                    </select>
                  </div>
                )}
              </div>

              {/* Multi-file Drag & Drop Zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  if (!splittingFiles && e.dataTransfer.files?.length) {
                    void handleCompendiumFiles(e.dataTransfer.files);
                  }
                }}
                className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center transition-all ${
                  dragActive
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border-strong)] bg-[var(--bg-subtle)]/60 hover:border-[var(--accent)]/60'
                }`}
              >
                {splittingFiles ? (
                  <div className="space-y-2 py-2">
                    <Loader2 className="w-7 h-7 animate-spin text-[var(--accent)] mx-auto" />
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {splitProgress || '正在解析合集并按年份拆卷...'}
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      解析在本地浏览器与受保护通道内分片进行，请勿关闭当前标签页
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <FileStack className="w-8 h-8 text-[var(--accent-text)] mx-auto" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">
                        拖拽「近 20 年真题合集」或「真题 + 解析双文件」到这里
                      </p>
                      <p className="text-xs text-[var(--text-muted)] max-w-xl mx-auto">
                        支持 PDF / Word(.docx) / TXT / Markdown；可一次多选（例如同时传入《真题合集.pdf》与《答案解析合集.pdf》，或 20 份按年命名的单卷），系统会自动过滤目录页并按年份配对合并。
                      </p>
                    </div>
                    <div className="pt-1">
                      <label className="min-h-[42px] px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap transition-colors">
                        <FileUp className="w-4 h-4" />
                        选择合集文件（支持多选）
                        <input
                          type="file"
                          multiple
                          accept=".pdf,.docx,.txt,.md,application/pdf,text/plain"
                          className="sr-only"
                          onChange={(e) => {
                            if (e.target.files?.length) {
                              void handleCompendiumFiles(e.target.files);
                            }
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Split Draft Preview & Batch Confirm */}
              {splitDrafts.length > 0 && (
                <div className="space-y-3 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      拆卷预览清单：共识别 {splitDrafts.length} 个年份（已勾选 {selectedDrafts.length} 个）
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setSplitDrafts((prev) =>
                            prev.map((d) => ({ ...d, selected: true }))
                          )
                        }
                        className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSplitDrafts((prev) =>
                            prev.map((d) => ({ ...d, selected: false }))
                          )
                        }
                        className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                      >
                        全不选
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitDrafts([])}
                        className="px-2.5 py-1 rounded-lg border border-red-500/25 text-[11px] text-red-600 dark:text-red-400 hover:bg-red-500/10 whitespace-nowrap"
                      >
                        清空列表
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {splitDrafts.map((draft) => {
                      const isExpanded = expandedDraftId === draft.id;
                      return (
                        <div
                          key={draft.id}
                          className={`rounded-xl border p-3.5 transition-colors space-y-2.5 ${
                            draft.selected
                              ? 'border-[var(--accent)]/50 bg-[var(--bg-surface)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] opacity-75'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
                              <input
                                type="checkbox"
                                checked={draft.selected}
                                onChange={(e) =>
                                  setSplitDrafts((prev) =>
                                    prev.map((item) =>
                                      item.id === draft.id
                                        ? { ...item, selected: e.target.checked }
                                        : item
                                    )
                                  )
                                }
                                className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                              />
                              <input
                                type="number"
                                min={1995}
                                max={2035}
                                value={draft.examYear}
                                onChange={(e) => {
                                  const nextYear = Number(e.target.value);
                                  setSplitDrafts((prev) =>
                                    prev.map((item) =>
                                      item.id === draft.id
                                        ? { ...item, examYear: nextYear }
                                        : item
                                    )
                                  );
                                }}
                                aria-label="调整年份"
                                className="w-20 px-2 py-1 text-xs font-mono font-semibold academic-input rounded-lg"
                              />
                              <input
                                type="text"
                                value={draft.title}
                                onChange={(e) =>
                                  setSplitDrafts((prev) =>
                                    prev.map((item) =>
                                      item.id === draft.id
                                        ? { ...item, title: e.target.value }
                                        : item
                                    )
                                  )
                                }
                                className="flex-1 min-w-[180px] px-2.5 py-1 text-xs academic-input rounded-lg"
                              />
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-[11px] shrink-0">
                              <span
                                className={`px-2 py-0.5 rounded-md font-mono ${
                                  draft.paperContent.length >= 15
                                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                原卷 {draft.paperContent.length.toLocaleString()} 字
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-md font-mono ${
                                  draft.answerContent.length > 0
                                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                                }`}
                              >
                                {draft.answerContent.length > 0
                                  ? `解析 ${draft.answerContent.length.toLocaleString()} 字`
                                  : '无解析'}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedDraftId(isExpanded ? null : draft.id)
                                }
                                className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                {isExpanded ? (
                                  <>
                                    收起预览 <ChevronUp className="w-3 h-3" />
                                  </>
                                ) : (
                                  <>
                                    核对片段 <ChevronDown className="w-3 h-3" />
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSplitDrafts((prev) =>
                                    prev.filter((item) => item.id !== draft.id)
                                  )
                                }
                                aria-label="移除该年份"
                                className="p-1 text-[var(--text-muted)] hover:text-red-500"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
                              <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] space-y-1">
                                <div className="font-semibold text-[var(--accent-text)]">
                                  原卷摘要（来源：{draft.sourceFiles.join(', ')}）
                                </div>
                                <pre className="whitespace-pre-wrap font-mono text-[11px] text-[var(--text-secondary)] max-h-40 overflow-y-auto">
                                  {draft.paperContent.slice(0, 600) || '（暂无原卷正文）'}
                                  {draft.paperContent.length > 600 ? '\n...' : ''}
                                </pre>
                              </div>
                              <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] space-y-1">
                                <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                                  解析摘要
                                </div>
                                <pre className="whitespace-pre-wrap font-mono text-[11px] text-[var(--text-secondary)] max-h-40 overflow-y-auto">
                                  {draft.answerContent.slice(0, 600) || '（暂无解析内容）'}
                                  {draft.answerContent.length > 600 ? '\n...' : ''}
                                </pre>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      disabled={bulkSaving || selectedDrafts.length === 0}
                      onClick={() => void handleBulkImportSubmit()}
                      className="min-h-[42px] px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
                    >
                      {bulkSaving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      确认批量入库（{selectedDrafts.length} 年份）
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleSavePaper} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  单年份录入 / 导入【{subject}】历年真题卷
                </h3>
                {(fileParsingTarget || ocrLoading) && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-[var(--accent-text)] font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {ocrLoading ? '正在识图转录真题...' : fileProgress || '解析文件中...'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">真题年份</label>
                  <select
                    value={examYear}
                    onChange={(e) => setExamYear(Number(e.target.value))}
                    className="w-full min-h-[42px] px-3 py-2 text-sm academic-input rounded-xl"
                  >
                    {RECENT_YEARS.map((y) => (
                      <option key={y} value={y}>
                        {y} 年
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    试卷标题（选填，留空自动按年份命名）
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={`例如：${examYear}年全国硕士研究生招生考试${subject}真题`}
                    className="w-full min-h-[42px] px-3 py-2 text-sm academic-input rounded-xl"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    题型/考点标签
                  </label>
                  <input
                    type="text"
                    value={tagsInput}
                    onChange={(e) => setTagsInput(e.target.value)}
                    placeholder="逗号分隔，如：中值定理, 线代大题"
                    className="w-full min-h-[42px] px-3 py-2 text-sm academic-input rounded-xl"
                  />
                </div>
              </div>

              {config.llm.customReady && (
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-[var(--text-secondary)] font-medium">识图 / PDF OCR 引擎：</span>
                  <select
                    value={providerChoice}
                    onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                    className="px-3 py-1.5 academic-input rounded-lg text-xs"
                  >
                    <option value="auto">自动优选</option>
                    <option value="openai_compatible">第三方接口（{config.llm.customVisionModel}）</option>
                    {config.llm.geminiReady && <option value="gemini">Gemini 引擎</option>}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Paper Content Column */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[var(--text-primary)]">
                      1. 真题原卷正文（必填）
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <label className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <FileUp className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        导入 PDF/Word/TXT
                        <input
                          type="file"
                          accept=".pdf,.docx,.txt,.md,application/pdf,text/plain"
                          className="sr-only"
                          disabled={Boolean(fileParsingTarget) || ocrLoading}
                          onChange={(e) => handleDocumentImport(e, 'paper')}
                        />
                      </label>
                      <label className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        拍照识图
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="sr-only"
                          disabled={Boolean(fileParsingTarget) || ocrLoading}
                          onChange={(e) => handleImagePick(e, 'paper')}
                        />
                      </label>
                      <label className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        相册传图
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          disabled={Boolean(fileParsingTarget) || ocrLoading}
                          onChange={(e) => handleImagePick(e, 'paper')}
                        />
                      </label>
                    </div>
                  </div>
                  <textarea
                    rows={9}
                    value={paperContent}
                    onChange={(e) => setPaperContent(e.target.value)}
                    placeholder="粘贴或导入历年真题题干文本（支持 Markdown 与 LaTeX 公式 $...$）..."
                    className="w-full p-3.5 text-xs sm:text-sm academic-input rounded-xl font-mono leading-relaxed"
                  />
                </div>

                {/* Answer & Analysis Column */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[var(--text-primary)]">
                      2. 参考答案与真题解析（选填）
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <label className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <FileUp className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        导入解析文档
                        <input
                          type="file"
                          accept=".pdf,.docx,.txt,.md,application/pdf,text/plain"
                          className="sr-only"
                          disabled={Boolean(fileParsingTarget) || ocrLoading}
                          onChange={(e) => handleDocumentImport(e, 'answer')}
                        />
                      </label>
                      <label className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        拍解析
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="sr-only"
                          disabled={Boolean(fileParsingTarget) || ocrLoading}
                          onChange={(e) => handleImagePick(e, 'answer')}
                        />
                      </label>
                    </div>
                  </div>
                  <textarea
                    rows={9}
                    value={answerContent}
                    onChange={(e) => setAnswerContent(e.target.value)}
                    placeholder="粘贴或导入标准答案、评分细则与历年真题逐题详解..."
                    className="w-full p-3.5 text-xs sm:text-sm academic-input rounded-xl font-mono leading-relaxed"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowImportPanel(false)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving || Boolean(fileParsingTarget) || ocrLoading}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  保存到历年真题库
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Archive Split View: List + Full Reader */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Year Archive List */}
        <aside className="lg:col-span-4 academic-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {subject} 真题归档（{papers.length} 份）
            </span>
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />}
          </div>

          {papers.length === 0 ? (
            <div className="py-10 px-3 text-center space-y-2.5">
              <BookOpen className="w-8 h-8 text-[var(--text-muted)] mx-auto opacity-60" />
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                当前筛选条件下暂无「{subject}」真题记录。点击上方「合集按年拆卷批量导入」，丢入一份真题合集即可一次生成近二十年归档。
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[640px] overflow-y-auto pr-1">
              {papers.map((paper) => {
                const isSelected = activePaper?.id === paper.id;
                const logs = getPaperPracticeLogs(paper);
                const latestLog = logs.length > 0 ? logs[logs.length - 1] : null;
                return (
                  <div
                    key={paper.id}
                    onClick={() => {
                      setActivePaperId(paper.id);
                      setConfirmDeleteId(null);
                    }}
                    className={`p-3.5 rounded-xl border cursor-pointer transition-all space-y-2 ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-md bg-[var(--accent)] text-white font-mono text-[11px] font-semibold">
                              {paper.exam_year}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)] font-mono">
                              {paper.char_count.toLocaleString()} 字
                            </span>
                          </div>
                          {latestLog ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold tabular-nums whitespace-nowrap">
                              {ROUND_LABELS[latestLog.round]} {latestLog.score} 分
                              {logs.length > 1 ? ` · 共${logs.length}刷` : ''}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)] whitespace-nowrap">
                              未刷
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2">
                          {paper.title}
                        </div>
                      </div>
                    </div>

                    {Array.isArray(paper.tags) && paper.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {paper.tags.slice(0, 4).map((t, i) => (
                          <span
                            key={`${t}-${i}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)]"
                          >
                            <Tag className="w-2.5 h-2.5" />
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right: Paper & Answer Reader */}
        <section className="lg:col-span-8 academic-card rounded-2xl p-5 sm:p-6">
          {!activePaper ? (
            <div className="py-16 text-center space-y-2">
              <FileText className="w-10 h-10 text-[var(--text-muted)] mx-auto opacity-50" />
              <div className="text-sm font-medium text-[var(--text-primary)]">
                请选择左侧年份真题，或使用「合集按年拆卷批量导入」
              </div>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
                真题库与普通教辅切片严格物理分表，出卷时勾选「参考历年真题库」才会按需调取历年命题尺度。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-md bg-[var(--accent)] text-white text-xs font-mono font-semibold">
                      {activePaper.exam_year} 年
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                      {activePaper.subject}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      来源：
                      {activePaper.source_type === 'file'
                        ? '文档解析'
                        : activePaper.source_type === 'ocr'
                        ? '拍照 OCR'
                        : '手动录入'}
                    </span>
                  </div>
                  <h3 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                    {activePaper.title}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    {[
                      { id: 'both', label: '对照阅读' },
                      { id: 'paper', label: '仅看原卷' },
                      { id: 'answer', label: '仅看解析' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setReaderTab(opt.id as 'both' | 'paper' | 'answer')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                          readerTab === opt.id
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {confirmDeleteId === activePaper.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deletingId === activePaper.id}
                        onClick={() => void handleDeletePaper(activePaper.id)}
                        className="min-h-[36px] px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap"
                      >
                        {deletingId === activePaper.id ? '删除中...' : '确认删除'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] whitespace-nowrap"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(activePaper.id)}
                      className="min-h-[36px] px-3 py-1 rounded-lg border border-red-500/25 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      删除
                    </button>
                  )}
                </div>
              </div>

              {/* GAP-06：真题模考计时 + 记录本轮成绩 + 划选转错题提示条 */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center gap-2">
                  {activeMockSessionForThisPaper && studySession?.session ? (
                    <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs">
                      <Clock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                      <span className="font-mono font-semibold tabular-nums text-emerald-800 dark:text-emerald-200">
                        {studySession.remainingSeconds !== null
                          ? `剩 ${formatTimerClock(studySession.remainingSeconds)}`
                          : `已用 ${formatTimerClock(studySession.elapsedSeconds)}`}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(studySession.actionBusy)}
                        onClick={() =>
                          void (studySession.session?.status === 'running'
                            ? studySession.pauseSession()
                            : studySession.resumeSession())
                        }
                        className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1"
                      >
                        {studySession.session.status === 'running' ? (
                          <>
                            <Pause className="w-3 h-3" /> 暂停
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" /> 继续
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(studySession.actionBusy)}
                        onClick={() => void handleFinishMockAndRecord()}
                        className="px-2.5 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Square className="w-2.5 h-2.5" /> 交卷记分
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(studySession?.actionBusy)}
                      onClick={() => void handleStart180MockExam()}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-60"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      开始 180 分钟真题模考
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => openPracticeLogModal()}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                    记录本轮成绩
                  </button>

                  <button
                    type="button"
                    onClick={() => openWrongBookModalWithText('')}
                    className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <BookMarked className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    摘录入错题
                  </button>
                </div>

                <span className="text-[11px] text-[var(--text-muted)]">
                  提示：在下方正文划选任意题目段落，即可弹出「送剖析 / 收入错题本」
                </span>
              </div>

              {/* 历史刷题打卡记录条 */}
              {activePaperLogs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    本套真题刷题打卡记录（共 {activePaperLogs.length} 次）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activePaperLogs.map((log) => (
                      <div
                        key={log.id}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 text-xs tabular-nums"
                      >
                        <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold">
                          {ROUND_LABELS[log.round]}
                        </span>
                        <span className="font-semibold text-[var(--text-primary)]">
                          {log.score}/{log.max_score} 分
                        </span>
                        <span className="text-[var(--text-muted)] text-[11px]">
                          {log.duration_minutes}m · {log.date}
                        </span>
                        {log.note && (
                          <span
                            className="text-[11px] text-[var(--text-secondary)] max-w-[160px] truncate"
                            title={log.note}
                          >
                            · {log.note}
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={deletingLogId === log.id}
                          onClick={() => void handleDeletePracticeLog(activePaper.id, log.id)}
                          aria-label="删除此轮打卡记录"
                          className="p-0.5 text-[var(--text-muted)] hover:text-rose-500"
                        >
                          {deletingLogId === log.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <X className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div
                ref={readerAreaRef}
                onMouseUp={handleReaderSelection}
                onTouchEnd={handleReaderSelection}
                className={`grid gap-4 ${
                  readerTab === 'both' && activePaper.answer_content
                    ? 'grid-cols-1 xl:grid-cols-2'
                    : 'grid-cols-1'
                }`}
              >
                {(readerTab === 'both' || readerTab === 'paper') && (
                  <div className="p-4 rounded-xl academic-subtle space-y-2 max-h-[620px] overflow-y-auto">
                    <div className="text-xs font-semibold text-[var(--accent-text)] uppercase tracking-wider">
                      真题原卷正文
                    </div>
                    <div className="text-sm text-[var(--text-primary)] leading-relaxed">
                      <MathText content={activePaper.paper_content} />
                    </div>
                  </div>
                )}

                {(readerTab === 'both' || readerTab === 'answer') && (
                  <div className="p-4 rounded-xl academic-subtle space-y-2 max-h-[620px] overflow-y-auto">
                    <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider">
                      参考答案与真题解析
                    </div>
                    {activePaper.answer_content ? (
                      <div className="text-sm text-[var(--text-primary)] leading-relaxed">
                        <MathText content={activePaper.answer_content} />
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-muted)] py-6 text-center">
                        该套真题暂未录入参考答案与解析。
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      <ImageCropperModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        title={`裁切真题${ocrTarget === 'answer' ? '答案解析' : '原卷'}图片`}
        subtitle="框选需要识别的题目或解析区域，减少冗余干扰以提升公式与英语文本识别准确率。"
        onConfirmCropped={handleImageOcr}
        onUseOriginal={handleImageOcr}
        onCancel={() => setPendingCropFile(null)}
      />

      {/* GAP-06：阅读区划选文字浮动操作条 */}
      {selectionPopup && activePaper && (
        <div
          style={{
            top: `${selectionPopup.top}px`,
            left: `${selectionPopup.left}px`,
            transform: 'translateX(-50%)',
          }}
          className="fixed z-50 flex items-center gap-1.5 p-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--accent)]/50 shadow-xl"
        >
          {onSendToAdvisor && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleSendSelectionToAdvisor(selectionPopup.text)}
              className="px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <BrainCircuit className="w-3.5 h-3.5" />
              送剖析
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openWrongBookModalWithText(selectionPopup.text)}
            className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <BookMarked className="w-3.5 h-3.5" />
            收入错题本
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSelectionPopup(null)}
            aria-label="关闭划选操作条"
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* GAP-06：记录本轮真题刷题成绩弹窗 */}
      {logModalOpen && activePaper && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
          onClick={() => setLogModalOpen(false)}
        >
          <form
            onSubmit={(e) => void handleSubmitPracticeLog(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md academic-card rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  记录本轮真题刷题成绩
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  {activePaper.exam_year} 年 · {activePaper.subject}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLogModalOpen(false)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">刷题轮次</label>
                <div className="grid grid-cols-3 gap-1">
                  {([1, 2, 3] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setLogRound(r)}
                      className={`py-2 rounded-lg text-xs font-semibold border transition-colors ${
                        logRound === r
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {ROUND_LABELS[r]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">刷题日期</label>
                <input
                  type="date"
                  value={logDate}
                  onChange={(e) => setLogDate(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">本轮得分 *</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={500}
                  required
                  value={logScore}
                  onChange={(e) => setLogScore(e.target.value)}
                  placeholder="如 108"
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">试卷满分</label>
                <input
                  type="number"
                  step="1"
                  min={1}
                  max={500}
                  required
                  value={logMaxScore}
                  onChange={(e) => setLogMaxScore(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">用时(分)</label>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={logDuration}
                  onChange={(e) => setLogDuration(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                本轮复盘备注（选填）
              </label>
              <textarea
                rows={2}
                maxLength={300}
                value={logNote}
                onChange={(e) => setLogNote(e.target.value)}
                placeholder="例如：线代大题计算失误扣 6 分，中值定理构造辅函数卡壳..."
                className="w-full p-2.5 text-xs academic-input rounded-xl"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={logSyncSubmission}
                onChange={(e) => setLogSyncSubmission(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              <span>同步写入成绩单（自动呈现在「学习分析 → 模考成绩曲线」）</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setLogModalOpen(false)}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingLog}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {savingLog && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                保存打卡记录
              </button>
            </div>
          </form>
        </div>
      )}

      {/* GAP-06：真题片段收入错题本弹窗 */}
      {wrongModalOpen && activePaper && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
          onClick={() => setWrongModalOpen(false)}
        >
          <form
            onSubmit={(e) => void handleSaveManualWrongFromPastExam(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg academic-card rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  真题摘录收入错题本
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  来源：{activePaper.exam_year} 年 · {activePaper.subject}（自动归档并加入复习调度）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWrongModalOpen(false)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                真题题干内容 *
              </label>
              <textarea
                rows={5}
                required
                value={wrongStemDraft}
                onChange={(e) => setWrongStemDraft(e.target.value)}
                placeholder="已自动填入划选段落，可补充或微调题干..."
                className="w-full p-3 text-xs academic-input rounded-xl font-mono leading-relaxed"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  考点 / 知识点（选填）
                </label>
                <input
                  type="text"
                  value={wrongKnowledgePoint}
                  onChange={(e) => setWrongKnowledgePoint(e.target.value)}
                  placeholder="如：拉格朗日中值定理 / 页表转换"
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  主要错因
                </label>
                <input
                  type="text"
                  value={wrongErrorReason}
                  onChange={(e) => setWrongErrorReason(e.target.value)}
                  placeholder="如：思路卡壳 / 计算失误"
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs academic-input rounded-xl"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                我的解题思路 / 卡壳点（选填，填写后 AI 将辅助诊断）
              </label>
              <textarea
                rows={2}
                value={wrongThoughtDraft}
                onChange={(e) => setWrongThoughtDraft(e.target.value)}
                placeholder="记录当时怎么想的、在哪一步卡住..."
                className="w-full p-2.5 text-xs academic-input rounded-xl"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              {onSendToAdvisor && wrongStemDraft.trim().length >= 4 ? (
                <button
                  type="button"
                  onClick={() => {
                    setWrongModalOpen(false);
                    handleSendSelectionToAdvisor(wrongStemDraft);
                  }}
                  className="text-xs text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                >
                  <BrainCircuit className="w-3.5 h-3.5" />
                  改送外部难题剖析
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWrongModalOpen(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingWrong}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {savingWrong && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  确认收入错题本
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
