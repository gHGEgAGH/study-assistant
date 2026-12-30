import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BrainCircuit,
  Camera,
  Download,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MasteryStatus,
  ProviderChoice,
  PublicConfig,
  ReviewScheduleRecord,
  Subject,
  SubjectConfig,
  WrongQuestionRecord,
} from '../types';
import { apiFetch } from '../lib/api';
import { fetchReviewSchedules, submitReviewAttempt } from '../lib/studyApi';
import { srsCardFromWrong } from '../lib/srsApi';
import { compressImageToBase64 } from '../lib/imageUtils';
import { extractDocumentInBrowser } from '../lib/docParser';
import { getSubjectColorStyle } from '../lib/subjects';
import { MathText } from './MathText';
import { ImageCropperModal } from './ImageCropperModal';
import { QuestionTutorDrawer } from './QuestionTutorDrawer';

interface WrongBookTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  wrongQuestions: WrongQuestionRecord[];
  runningRepractice?: boolean;
  onRefreshWrongBook: () => Promise<void>;
  onRefreshWeakPoints?: () => Promise<void>;
  onStartBackgroundRepractice: (
    wrongQuestionIds: string[],
    providerChoice: ProviderChoice
  ) => Promise<boolean>;
  onGoToGradeTab?: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  focusWrongRequest?: { wrongQuestionId: string; query?: string; seq: number } | null;
}

const STATUS_FILTERS: Array<'全部' | MasteryStatus> = ['全部', '待巩固', '已重练', '已掌握'];
const CATEGORY_FILTERS = [
  '全部',
  '概念混淆',
  '计算失误',
  '边界遗漏',
  '审题偏差',
  '步骤缺失',
  '方法低效',
  '知识盲区',
] as const;

const EDITABLE_CATEGORIES = [
  '概念混淆',
  '计算失误',
  '边界遗漏',
  '审题偏差',
  '步骤缺失',
  '方法低效',
  '知识盲区',
  '纸质作答直接标错',
  '手动录入重点复盘',
];

const QUESTION_TYPES = [
  '综合题',
  '选择题',
  '填空题',
  '计算解答题',
  '证明题',
  '算法代码题',
  '英语阅读/写作',
];

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// 导出 PDF 隐藏容器强制浅色纸面 CSS 变量，确保深色/护眼主题下导出的文字与公式清晰可读
const PDF_LIGHT_PAPER_VARS = {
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

// 格式化本地日期为 YYYYMMDD（用于导出文件名）
function formatDateYYYYMMDD(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// 格式化本地日期为 YYYY-MM-DD（用于导出文档页眉展示）
function formatDateDisplay(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function extractInitialThoughtProcess(item: WrongQuestionRecord): string {
  if (item.thought_process && item.thought_process.trim()) {
    return item.thought_process.trim();
  }
  const match = (item.ai_feedback || '').match(
    /【我的解题思路与错误过程】\s*([\s\S]*?)(?:\n\n【AI 思路诊断与纠偏】|$)/
  );
  return match?.[1]?.trim() || '';
}

export const WrongBookTab: React.FC<WrongBookTabProps> = ({
  token,
  config,
  subjects,
  wrongQuestions,
  runningRepractice = false,
  onRefreshWrongBook,
  onRefreshWeakPoints,
  onStartBackgroundRepractice,
  onGoToGradeTab,
  onNotify,
  focusWrongRequest,
}) => {
  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  const subjectFilters = useMemo<Array<'全部' | Subject>>(() => {
    const extra = wrongQuestions
      .map((w) => w.subject)
      .filter((s) => s && !enabledSubjectNames.includes(s));
    return ['全部', ...Array.from(new Set([...enabledSubjectNames, ...extra]))];
  }, [enabledSubjectNames, wrongQuestions]);

  const [subjectFilter, setSubjectFilter] = useState<'全部' | Subject>('全部');
  const [statusFilter, setStatusFilter] = useState<'全部' | MasteryStatus>('全部');
  const [categoryFilter, setCategoryFilter] = useState<string>('全部');
  // 错题关键词搜索与知识点筛选
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [knowledgePointFilter, setKnowledgePointFilter] = useState<string>('全部');
  const [highlightedWrongId, setHighlightedWrongId] = useState<string | null>(null);
  const lastFocusWrongSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!focusWrongRequest || focusWrongRequest.seq === lastFocusWrongSeqRef.current) return;
    lastFocusWrongSeqRef.current = focusWrongRequest.seq;
    setSubjectFilter('全部');
    setStatusFilter('全部');
    setCategoryFilter('全部');
    setKnowledgePointFilter('全部');
    setSearchQuery('');
    setHighlightedWrongId(focusWrongRequest.wrongQuestionId);
    const scrollTimer = window.setTimeout(() => {
      const el = document.getElementById(`wrong-card-${focusWrongRequest.wrongQuestionId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 120);
    const clearTimer = window.setTimeout(() => {
      setHighlightedWrongId((prev) =>
        prev === focusWrongRequest.wrongQuestionId ? null : prev
      );
    }, 3600);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusWrongRequest]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [startingRepractice, setStartingRepractice] = useState(false);
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // 错题集 PDF 导出状态与隐藏 A4 容器引用
  const exportContainerRef = useRef<HTMLDivElement>(null);
  const pdfBlobUrlRef = useRef<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [pdfExportMode, setPdfExportMode] = useState<'full' | 'redo'>('full');
  const [pdfExportSnapshot, setPdfExportSnapshot] = useState<WrongQuestionRecord[] | null>(null);
  const [lastPdfExport, setLastPdfExport] = useState<{
    filename: string;
    blobUrl: string;
    pageCount: number;
  } | null>(null);

  // 从当前错题数据中提取去重后的知识点下拉选项
  const knowledgePointOptions = useMemo<string[]>(() => {
    const points = new Set<string>();
    for (const item of wrongQuestions) {
      const kp = (item.questions?.knowledge_point || '').trim();
      if (kp) points.add(kp);
    }
    return ['全部', ...Array.from(points)];
  }, [wrongQuestions]);

  // 关联的活跃复习调度映射（wrong_question_id -> ReviewScheduleRecord），用于盲测回写与卡片展示下次复习日期
  const [scheduleByWrongId, setScheduleByWrongId] = useState<
    Record<string, ReviewScheduleRecord>
  >({});
  const todayDateStr = useMemo(() => formatDateDisplay(), []);

  // 组件挂载或错题列表刷新时拉取活跃复习调度队列（静默降级，不阻塞错题本展示）
  useEffect(() => {
    let cancelled = false;
    if (!token) return;
    void fetchReviewSchedules(token, { status: 'active' })
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, ReviewScheduleRecord> = {};
        for (const sched of res.schedules || []) {
          if (sched.wrong_question_id) {
            map[sched.wrong_question_id] = sched;
          }
        }
        setScheduleByWrongId(map);
      })
      .catch(() => {
        // 学习中心未初始化或请求异常时静默忽略
      });
    return () => {
      cancelled = true;
    };
  }, [token, wrongQuestions]);

  // 组件卸载时释放已创建的 PDF Blob URL
  useEffect(() => {
    return () => {
      if (pdfBlobUrlRef.current) {
        URL.revokeObjectURL(pdfBlobUrlRef.current);
        pdfBlobUrlRef.current = null;
      }
    };
  }, []);

  // Anki-style blind active-recall mode & safe single-card deletion
  const [blindRecallMode, setBlindRecallMode] = useState(false);
  const [revealedCardIds, setRevealedCardIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // 一键转为 SRS 记忆卡状态
  const [convertingCardId, setConvertingCardId] = useState<string | null>(null);
  const [convertedCardIds, setConvertedCardIds] = useState<Record<string, boolean>>({});

  // Thought-process AI diagnosis states (per card)
  const [openThoughtIds, setOpenThoughtIds] = useState<Record<string, boolean>>({});
  const [thoughtDrafts, setThoughtDrafts] = useState<Record<string, string>>({});
  const [diagnosingId, setDiagnosingId] = useState<string | null>(null);

  // 随题追问 AI 助教抽屉状态
  const [tutorOpen, setTutorOpen] = useState(false);
  const [tutorWrongId, setTutorWrongId] = useState<string | undefined>(undefined);
  const [tutorTitle, setTutorTitle] = useState('');

  const handleOpenWrongTutor = (item: WrongQuestionRecord) => {
    setTutorWrongId(item.id);
    const topic = item.questions?.knowledge_point || item.unit_tag || '错题解析';
    setTutorTitle(`错题追问 · ${item.subject} · ${topic}`);
    setTutorOpen(true);
  };

  // Manual Wrong Entry Modal States (Zero-Answer supported + Thought Process)
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualSubject, setManualSubject] = useState<Subject>(
    () => enabledSubjectNames[0] || '数学一'
  );

  useEffect(() => {
    if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(manualSubject)) {
      setManualSubject(enabledSubjectNames[0]);
    }
  }, [enabledSubjectNames, manualSubject]);

  useEffect(() => {
    if (subjectFilter !== '全部' && !subjectFilters.includes(subjectFilter)) {
      setSubjectFilter('全部');
    }
  }, [subjectFilters, subjectFilter]);

  useEffect(() => {
    if (
      knowledgePointFilter !== '全部' &&
      !knowledgePointOptions.includes(knowledgePointFilter)
    ) {
      setKnowledgePointFilter('全部');
    }
  }, [knowledgePointOptions, knowledgePointFilter]);
  const [manualUnitTag, setManualUnitTag] = useState('');
  const [manualKnowledgePoint, setManualKnowledgePoint] = useState('');
  const [manualQType, setManualQType] = useState('综合题');
  const [manualErrorReason, setManualErrorReason] = useState('纸质作答直接标错');
  const [manualStem, setManualStem] = useState('');
  const [manualThoughtProcess, setManualThoughtProcess] = useState('');
  const [manualAnswer, setManualAnswer] = useState('');
  const [manualAnalysis, setManualAnalysis] = useState('');
  const [manualPreviewLatex, setManualPreviewLatex] = useState(false);
  const [manualImagePreview, setManualImagePreview] = useState('');
  const [manualImageBase64, setManualImageBase64] = useState('');
  const [manualImageMime, setManualImageMime] = useState('image/jpeg');
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [lastRawPhotoFile, setLastRawPhotoFile] = useState<File | null>(null);
  const [extractingPhoto, setExtractingPhoto] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualHint, setManualHint] = useState('');

  const filtered = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return wrongQuestions.filter((item) => {
      if (subjectFilter !== '全部' && item.subject !== subjectFilter) return false;
      if (statusFilter !== '全部' && item.mastery_status !== statusFilter) return false;
      if (categoryFilter !== '全部') {
        const reason = item.error_reason || '';
        if (!reason.includes(categoryFilter)) return false;
      }
      if (knowledgePointFilter !== '全部') {
        const kp = (item.questions?.knowledge_point || '').trim();
        if (kp !== knowledgePointFilter) return false;
      }
      if (query) {
        const searchable = [
          item.questions?.stem,
          item.questions?.knowledge_point,
          item.unit_tag,
          item.error_reason,
          item.thought_process,
          item.ai_feedback,
        ]
          .filter(Boolean)
          .join('\n')
          .toLowerCase();
        if (!searchable.includes(query)) return false;
      }
      return true;
    });
  }, [
    wrongQuestions,
    subjectFilter,
    statusFilter,
    categoryFilter,
    knowledgePointFilter,
    searchQuery,
  ]);

  // 计算本次导出范围：有勾选则导勾选的错题，否则导当前筛选后的错题列表
  const exportTargetItems = useMemo(() => {
    if (selectedIds.length > 0) {
      const selectedSet = new Set(selectedIds);
      return wrongQuestions.filter((item) => selectedSet.has(item.id));
    }
    return filtered;
  }, [wrongQuestions, selectedIds, filtered]);

  // 导出错题集为 A4 PDF（动态加载 pdfExport，内部触发下载并保留重新下载链接）
  const handleExportWrongBookPdf = async () => {
    setMobileMenuOpen(false);
    if (exportTargetItems.length === 0) {
      setError('当前没有可导出的错题，请先调整筛选条件或勾选需要导出的错题。');
      return;
    }

    const itemsSnapshot = [...exportTargetItems];
    setError('');
    setNotice('');
    setExportingPdf(true);
    setExportProgress('正在排版错题集与数学公式...');
    setPdfExportSnapshot(itemsSnapshot);

    try {
      // 等待隐藏 A4 容器完成 DOM 挂载与 KaTeX 公式渲染
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );

      if (!exportContainerRef.current) {
        throw new Error('PDF 导出容器未就绪，请重试。');
      }

      const { exportExamElementToPdf } = await import('../lib/pdfExport');
      const modeSuffix = pdfExportMode === 'redo' ? '纯重做版' : '含解析版';
      const filename = `错题集_${modeSuffix}_${formatDateYYYYMMDD()}`;
      const result = await exportExamElementToPdf(exportContainerRef.current, {
        filename,
        onProgress: (msg) => setExportProgress(msg),
      });

      if (pdfBlobUrlRef.current) {
        URL.revokeObjectURL(pdfBlobUrlRef.current);
      }
      pdfBlobUrlRef.current = result.blobUrl;
      setLastPdfExport({
        filename: result.filename,
        blobUrl: result.blobUrl,
        pageCount: result.pageCount,
      });
      setNotice(
        `已导出《${result.filename}》（${modeSuffix} · 共 ${itemsSnapshot.length} 题，${result.pageCount} 页）。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出错题集 PDF 失败，请重试。');
    } finally {
      setExportingPdf(false);
      setExportProgress('');
      setPdfExportSnapshot(null);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectUnmasteredVisible = () => {
    const candidates = filtered.filter((w) => w.mastery_status !== '已掌握').map((w) => w.id);
    setSelectedIds(candidates.length > 0 ? candidates : filtered.map((w) => w.id));
    setMobileMenuOpen(false);
  };

  const handleStatusChange = async (
    id: string,
    status: MasteryStatus,
    fromBlindRecall = false
  ) => {
    setUpdatingItemId(id);
    setError('');
    try {
      await apiFetch(`/api/wrong-questions/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ mastery_status: status }),
      });

      // 盲测定级成功后，尽力而为回写关联复习调度的 recall 作答记录（失败静默吞掉不影响 UI）
      const activeSched = scheduleByWrongId[id];
      if (fromBlindRecall && activeSched) {
        try {
          const attemptRes = await submitReviewAttempt(token, {
            schedule_id: activeSched.id,
            practice_mode: 'recall',
            outcome: 'completed',
            rating: status === '待巩固' ? 'again' : status === '已重练' ? 'hard' : 'good',
            is_correct: status !== '待巩固',
            objective_verified: false,
            note: `错题本盲测定级：${status}`,
            duration_seconds: 0,
          });
          if (attemptRes?.schedule) {
            setScheduleByWrongId((prev) => {
              const next = { ...prev };
              if (attemptRes.schedule.status === 'active') {
                next[id] = attemptRes.schedule;
              } else {
                delete next[id];
              }
              return next;
            });
          }
        } catch {
          // 复习记录回写失败时不阻断错题状态更新体验
        }
      }

      await onRefreshWrongBook();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setUpdatingItemId(null);
    }
  };

  const handleDeleteWrongQuestion = async (id: string) => {
    setDeletingId(id);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/wrong-questions/${id}`, token, { method: 'DELETE' });
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      setConfirmDeleteId(null);
      setNotice('已从错题本删除该错题及关联附图。');
      await onRefreshWrongBook();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除错题失败');
    } finally {
      setDeletingId(null);
    }
  };

  // 将单条错题一键转为知识点记忆卡
  const handleConvertToSrsCard = async (wrongId: string) => {
    if (convertingCardId === wrongId) return;
    setConvertingCardId(wrongId);
    setError('');
    try {
      const res = await srsCardFromWrong(token, wrongId);
      setConvertedCardIds((prev) => ({ ...prev, [wrongId]: true }));
      const msg = res.existed ? '记忆卡已存在' : '已转为记忆卡';
      setNotice(msg);
      onNotify?.('success', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '转为记忆卡失败';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setConvertingCardId(null);
    }
  };

  const handleCategoryChange = async (id: string, errorReason: string) => {
    setUpdatingItemId(id);
    setError('');
    try {
      await apiFetch(`/api/wrong-questions/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ error_reason: errorReason }),
      });
      await onRefreshWrongBook();
      setNotice(`已更新错因分类为「${errorReason}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改错因分类失败');
    } finally {
      setUpdatingItemId(null);
    }
  };

  const handleDiagnoseThought = async (item: WrongQuestionRecord) => {
    const draft = (thoughtDrafts[item.id] ?? extractInitialThoughtProcess(item)).trim();
    if (draft.length < 3) {
      setError('请至少输入几句你的解题思路、卡壳点或计算过程后再提交诊断。');
      return;
    }
    setDiagnosingId(item.id);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        diagnosis: {
          feedback: string;
          errorCategory: string;
          pitfallNote: string;
          refinedKnowledgePoint: string;
          usedProvider: string;
        };
      }>(`/api/wrong-questions/${item.id}/diagnose`, token, {
        method: 'POST',
        body: JSON.stringify({
          thoughtProcess: draft,
          providerChoice,
        }),
      });
      setOpenThoughtIds((prev) => ({ ...prev, [item.id]: true }));
      setNotice(
        `AI 思路诊断完成，已自动归类为「${res.diagnosis?.errorCategory || '重点复盘'}」并沉淀避坑记忆。`
      );
      await Promise.all([
        onRefreshWrongBook(),
        onRefreshWeakPoints ? onRefreshWeakPoints() : Promise.resolve(),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 思路诊断失败');
    } finally {
      setDiagnosingId(null);
    }
  };

  const handleStartRepracticeJob = async () => {
    if (selectedIds.length === 0) return;
    setStartingRepractice(true);
    setError('');
    setMobileMenuOpen(false);
    try {
      const ok = await onStartBackgroundRepractice(selectedIds, providerChoice);
      if (ok) {
        setSelectedIds([]);
        setNotice('同源变式重练卷已提交后台异步生成，可自由切换页面，完成后顶部会自动提醒并支持一键跳转。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动后台变式卷生成失败');
    } finally {
      setStartingRepractice(false);
    }
  };

  const openManualModal = () => {
    setManualError('');
    setManualHint('');
    if (subjectFilter !== '全部') {
      setManualSubject(subjectFilter);
    } else if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(manualSubject)) {
      setManualSubject(enabledSubjectNames[0]);
    }
    setShowManualModal(true);
  };

  const processManualPhotoFile = async (targetFile: File) => {
    setPendingCropFile(null);
    setManualError('');
    setManualHint('');
    setExtractingPhoto(true);
    try {
      const compressed = await compressImageToBase64(targetFile);
      setManualImagePreview(compressed.dataUrl);
      setManualImageBase64(compressed.base64);
      setManualImageMime(compressed.mimeType);

      const extracted = await apiFetch<{
        stem?: string;
        knowledgePoint?: string;
        answer?: string;
        analysis?: string;
        usedProvider?: string;
      }>('/api/wrong-questions/extract-image', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: manualSubject,
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
          providerChoice,
        }),
      });

      if (extracted.stem) {
        setManualStem((prev) => (prev.trim() ? `${prev}\n\n${extracted.stem}` : extracted.stem || ''));
      }
      if (extracted.knowledgePoint && !manualKnowledgePoint.trim()) {
        setManualKnowledgePoint(extracted.knowledgePoint);
      }
      if (extracted.answer && !manualAnswer.trim()) {
        setManualAnswer(extracted.answer);
      }
      if (extracted.analysis && !manualAnalysis.trim()) {
        setManualAnalysis(extracted.analysis);
      }
      setManualHint(`已完成识图提取（${extracted.usedProvider || 'Vision'}），如为纸质做题可免填答案，直接补充思路或保存即可。`);
    } catch (err) {
      setManualError(
        err instanceof Error
          ? err.message
          : '图片提取失败，已保留图片，你也可以直接手动补充题干后保存。'
      );
    } finally {
      setExtractingPhoto(false);
    }
  };

  const handleManualPhotoPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setManualError('');
    setManualHint('');
    setLastRawPhotoFile(file);
    setPendingCropFile(file);
  };

  const handleManualDocPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setManualError('');
    setManualHint('');
    setParsingFile(true);
    try {
      const parsed = await extractDocumentInBrowser(file, {
        token,
        bookName: file.name,
        defaultChapter: '手动录入',
        pageRange: '1-5',
        providerChoice,
        onProgress: (msg) => setManualHint(msg),
      });

      const mergedText = parsed.chapters.map((c) => c.text).join('\n\n').slice(0, 4500);
      if (!mergedText.trim()) {
        throw new Error('未能从该文件中提取到文本内容。');
      }
      setManualStem((prev) => (prev.trim() ? `${prev}\n\n${mergedText}` : mergedText));
      if (!manualUnitTag.trim()) {
        setManualUnitTag(file.name.replace(/\.[^.]+$/, '').slice(0, 40));
      }
      setManualHint(`已从《${file.name}》提取前 5 页文本（共 ${mergedText.length} 字），请按需删改后保存。`);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '文档提取失败');
    } finally {
      setParsingFile(false);
    }
  };

  const handleSaveManualWrong = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualStem.trim()) {
      setManualError('请填写或通过拍照/文件提取错题题干内容。');
      return;
    }

    setSavingManual(true);
    setManualError('');
    try {
      await apiFetch('/api/wrong-questions/manual', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: manualSubject,
          unitTag: manualUnitTag.trim(),
          knowledgePoint: manualKnowledgePoint.trim(),
          qType: manualQType,
          errorReason: manualErrorReason,
          stem: manualStem.trim(),
          answer: manualAnswer.trim(),
          analysis: manualAnalysis.trim(),
          thoughtProcess: manualThoughtProcess.trim() || undefined,
          providerChoice,
          imageBase64: manualImageBase64 || undefined,
          mimeType: manualImageBase64 ? manualImageMime : undefined,
        }),
      });

      const diagnosedOnSave = Boolean(manualThoughtProcess.trim());
      setShowManualModal(false);
      setManualStem('');
      setManualThoughtProcess('');
      setManualAnswer('');
      setManualAnalysis('');
      setManualKnowledgePoint('');
      setManualUnitTag('');
      setManualImagePreview('');
      setManualImageBase64('');
      setNotice(
        diagnosedOnSave
          ? '已保存错题，AI 已根据你的解题思路完成错因诊断与自动归类！'
          : '已免填答案收录错题并同步至薄弱点记忆，可随时在卡片内补充解题思路获取 AI 诊断。'
      );
      await Promise.all([
        onRefreshWrongBook(),
        onRefreshWeakPoints ? onRefreshWeakPoints() : Promise.resolve(),
      ]);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '保存手动录入错题失败');
    } finally {
      setSavingManual(false);
    }
  };

  const hasActiveFilter =
    subjectFilter !== '全部' ||
    statusFilter !== '全部' ||
    categoryFilter !== '全部' ||
    knowledgePointFilter !== '全部' ||
    Boolean(searchQuery.trim());

  // 导出容器页眉展示的科目摘要
  const exportSubjectHeading = useMemo(() => {
    if (subjectFilter !== '全部' && selectedIds.length === 0) return subjectFilter;
    const list = pdfExportSnapshot || exportTargetItems;
    const uniqueSubjects = Array.from(new Set(list.map((w) => w.subject).filter(Boolean)));
    if (uniqueSubjects.length === 1) return uniqueSubjects[0];
    if (uniqueSubjects.length > 1) return uniqueSubjects.join(' / ');
    return '全部科目';
  }, [subjectFilter, selectedIds.length, pdfExportSnapshot, exportTargetItems]);

  return (
    <div className="space-y-5 pb-20 sm:pb-4">
      {/* Toolbar (Compact & Mobile-Friendly) */}
      <div className="academic-card rounded-2xl p-4 sm:px-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-w-full">
              {subjectFilters.map((subj) => (
                <button
                  key={subj}
                  type="button"
                  onClick={() => setSubjectFilter(subj)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                    subjectFilter === subj
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {subj}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-w-full">
              {STATUS_FILTERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Primary Actions (Desktop full bar; Mobile keeps Manual Entry + compact menu) */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setBlindRecallMode((v) => !v);
                setRevealedCardIds({});
              }}
              title="开启后默认隐藏诊断、错因与答案解析，先独立重做再点击翻卡核对"
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap ${
                blindRecallMode
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {blindRecallMode ? (
                <EyeOff className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Eye className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline">{blindRecallMode ? '盲测翻卡：开' : '盲测翻卡'}</span>
              <span className="sm:hidden">{blindRecallMode ? '盲测开' : '盲测'}</span>
            </button>

            <button
              type="button"
              onClick={openManualModal}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              手动录错题
            </button>

            {/* Desktop secondary + variant trigger */}
            <div className="hidden sm:flex items-center gap-2">
              {filtered.length > 0 && (
                <button
                  type="button"
                  onClick={selectUnmasteredVisible}
                  className="min-h-[40px] px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  全选待巩固
                </button>
              )}

              <div className="inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                <button
                  type="button"
                  disabled={exportingPdf}
                  onClick={() => setPdfExportMode((m) => (m === 'full' ? 'redo' : 'full'))}
                  title="切换 PDF 导出排版：含解析版（附参考答案、解析与 AI 反馈）或纯重做版（仅留题干与空白作答区）"
                  className="min-h-[40px] px-2.5 py-2 text-[11px] font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-r border-[var(--border-subtle)] transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {pdfExportMode === 'redo' ? '纯重做版' : '含解析版'}
                </button>
                <button
                  type="button"
                  disabled={exportingPdf}
                  onClick={() => void handleExportWrongBookPdf()}
                  title={
                    selectedIds.length > 0
                      ? `导出已勾选的 ${selectedIds.length} 道错题为 A4 PDF（${pdfExportMode === 'redo' ? '纯重做版' : '含解析版'}）`
                      : `导出当前筛选结果（${filtered.length} 道错题）为 A4 PDF（${pdfExportMode === 'redo' ? '纯重做版' : '含解析版'}）`
                  }
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {exportingPdf ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                      {exportProgress || '导出 PDF 中...'}
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      导出错题集 PDF
                      {selectedIds.length > 0 ? `（已选 ${selectedIds.length}）` : ''}
                    </>
                  )}
                </button>
              </div>

              {config.llm.customReady && (
                <select
                  value={providerChoice}
                  onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                  className="min-h-[40px] px-3 py-2 text-xs academic-input rounded-xl"
                >
                  <option value="auto">默认引擎</option>
                  <option value="openai_compatible">{config.llm.customTextModel}</option>
                  {config.llm.geminiReady && <option value="gemini">Gemini</option>}
                </select>
              )}

              <button
                type="button"
                disabled={selectedIds.length === 0 || startingRepractice || runningRepractice}
                onClick={handleStartRepracticeJob}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors whitespace-nowrap shadow-xs"
              >
                {startingRepractice || runningRepractice ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    后台组卷中...
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    后台生成变式卷（{selectedIds.length} 题）
                  </>
                )}
              </button>
            </div>

            {/* Mobile compact secondary menu */}
            <div className="relative sm:hidden">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                aria-label="更多操作"
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {mobileMenuOpen && (
                <div className="absolute right-0 top-12 z-30 w-52 academic-card rounded-xl p-2 space-y-1 shadow-lg">
                  <div className="px-2 py-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                    <span>PDF 排版</span>
                    <button
                      type="button"
                      disabled={exportingPdf}
                      onClick={() => setPdfExportMode((m) => (m === 'full' ? 'redo' : 'full'))}
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                    >
                      {pdfExportMode === 'redo' ? '纯重做版' : '含解析版'}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={exportingPdf}
                    onClick={() => void handleExportWrongBookPdf()}
                    className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {exportingPdf ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                    ) : (
                      <Download className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                    )}
                    <span>
                      {exportingPdf
                        ? '导出 PDF 中...'
                        : selectedIds.length > 0
                        ? `导出 PDF（${pdfExportMode === 'redo' ? '纯重做' : '含解析'} · 已选 ${selectedIds.length}）`
                        : `导出 PDF（${pdfExportMode === 'redo' ? '纯重做' : '含解析'}）`}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={selectUnmasteredVisible}
                    className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                  >
                    全选待巩固错题
                  </button>
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds([]);
                        setMobileMenuOpen(false);
                      }}
                      className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                    >
                      清空已选（{selectedIds.length}）
                    </button>
                  )}
                  {config.llm.customReady && (
                    <div className="px-2 pt-1.5 border-t border-[var(--border-subtle)]">
                      <label className="text-[11px] text-[var(--text-muted)] block mb-1">
                        AI 引擎偏好
                      </label>
                      <select
                        value={providerChoice}
                        onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                        className="w-full px-2.5 py-1.5 text-xs academic-input rounded-lg"
                      >
                        <option value="auto">默认引擎</option>
                        <option value="openai_compatible">{config.llm.customTextModel}</option>
                        {config.llm.geminiReady && <option value="gemini">Gemini</option>}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 搜索框 + 知识点筛选栏 */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索题干 / 知识点 / 错因 / 备注…"
              aria-label="搜索错题"
              className="w-full pl-8.5 pr-8 py-2 text-xs academic-input rounded-xl"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索关键词"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="wrongbook-kp-filter"
              className="text-[11px] font-medium text-[var(--text-muted)] whitespace-nowrap"
            >
              知识点：
            </label>
            <select
              id="wrongbook-kp-filter"
              value={knowledgePointFilter}
              onChange={(e) => setKnowledgePointFilter(e.target.value)}
              className="min-h-[36px] max-w-[240px] px-3 py-1.5 text-xs academic-input rounded-xl"
            >
              {knowledgePointOptions.map((kp) => (
                <option key={kp} value={kp}>
                  {kp === '全部' ? '全部知识点' : kp}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Category Filter Strip */}
        <div className="flex items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)] overflow-x-auto pb-0.5">
          <span className="text-[11px] font-medium text-[var(--text-muted)] shrink-0 mr-1">
            错因分类：
          </span>
          {CATEGORY_FILTERS.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap ${
                categoryFilter === cat
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span>{notice}</span>
            {lastPdfExport && notice.includes(lastPdfExport.filename) && (
              <a
                href={lastPdfExport.blobUrl}
                download={lastPdfExport.filename}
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
              setNotice('');
              setLastPdfExport(null);
            }}
            aria-label="关闭提示"
            className="hover:opacity-75 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
            <BookMarked className="w-6 h-6" />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {hasActiveFilter ? '当前筛选条件下暂无错题' : '错题本暂无失分记录'}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] leading-[1.75]">
              {hasActiveFilter
                ? '你可以切换科目、状态或错因分类筛选条件，或点击「手动录错题」补充纸质教辅错题（可免填答案）。'
                : '试卷中支持免填答案一键标错，也可以手动录题并填写「解题思路与错误过程」，AI 会自动反馈纠偏并为你归类。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={openManualModal}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              手动录入错题
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSubjectFilter('全部');
                  setStatusFilter('全部');
                  setCategoryFilter('全部');
                  setKnowledgePointFilter('全部');
                  setSearchQuery('');
                }}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                重置全部筛选
              </button>
            )}
            {onGoToGradeTab && (
              <button
                type="button"
                onClick={onGoToGradeTab}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <PenLine className="w-3.5 h-3.5" />
                前往作答批改
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {filtered.map((item) => {
            const checked = selectedIds.includes(item.id);
            const q = item.questions;
            const isUpdating = updatingItemId === item.id;
            const isDiagnosing = diagnosingId === item.id;
            const initialThought = extractInitialThoughtProcess(item);
            const thoughtValue = thoughtDrafts[item.id] ?? initialThought;
            const isThoughtOpen =
              openThoughtIds[item.id] ?? Boolean(initialThought || item.error_reason === '纸质作答直接标错');
            const categoryOptions = EDITABLE_CATEGORIES.includes(item.error_reason)
              ? EDITABLE_CATEGORIES
              : [item.error_reason, ...EDITABLE_CATEGORIES];
            const activeSchedule = scheduleByWrongId[item.id];

            return (
              <div
                key={item.id}
                id={`wrong-card-${item.id}`}
                className={`academic-card rounded-2xl p-5 sm:p-6 space-y-5 transition-all ${
                  highlightedWrongId === item.id
                    ? 'ring-2 ring-[var(--accent)] border-[var(--accent)] bg-[var(--accent-soft)]/30'
                    : checked
                    ? 'ring-1 ring-[var(--accent)]/40 border-[var(--accent)]'
                    : ''
                }`}
              >
                <div className="border-b border-[var(--border-subtle)] pb-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(item.id)}
                        className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                            getSubjectColorStyle(item.subject, subjects).badge
                          }`}
                        >
                          {item.subject}
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {q?.knowledge_point || item.unit_tag}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                          {item.score}/{item.max_score} 分
                        </span>
                      </div>
                    </label>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {isUpdating && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                      )}
                      <select
                        aria-label="修改错因分类"
                        value={item.error_reason}
                        disabled={isUpdating}
                        onChange={(e) => handleCategoryChange(item.id, e.target.value)}
                        className="px-2.5 py-1.5 text-xs font-medium academic-input rounded-xl text-amber-800 dark:text-amber-300"
                      >
                        {categoryOptions.map((cat) => (
                          <option key={cat} value={cat}>
                            归因：{cat}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="更新掌握状态"
                        value={item.mastery_status}
                        disabled={isUpdating}
                        onChange={(e) =>
                          handleStatusChange(item.id, e.target.value as MasteryStatus)
                        }
                        className="px-3 py-1.5 text-xs font-medium academic-input rounded-xl"
                      >
                        <option value="待巩固">状态：待巩固</option>
                        <option value="已重练">状态：已重练</option>
                        <option value="已掌握">状态：已掌握</option>
                      </select>
                      <button
                        type="button"
                        disabled={convertingCardId === item.id}
                        onClick={() => void handleConvertToSrsCard(item.id)}
                        title="将该错题转为间隔重复记忆卡"
                        className={`min-h-[32px] px-2.5 py-1 rounded-xl border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50 ${
                          convertedCardIds[item.id]
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {convertingCardId === item.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Layers className="w-3 h-3 text-[var(--accent-text)]" />
                        )}
                        {convertedCardIds[item.id] ? '已转记忆卡' : '转记忆卡'}
                      </button>
                      {confirmDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingId === item.id}
                            onClick={() => void handleDeleteWrongQuestion(item.id)}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold whitespace-nowrap"
                          >
                            {deletingId === item.id ? '删除中...' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[32px] px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          title="删除该错题并清理关联图片"
                          aria-label="删除错题"
                          className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-xl border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-red-600 hover:border-red-500/30 hover:bg-red-500/10 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {activeSchedule && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)] pl-7">
                      <span className="font-mono tabular-nums">
                        下次复习：{activeSchedule.due_date}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {activeSchedule.due_date <= todayDateStr
                          ? '已加入今日复习'
                          : '已加入复习队列'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 space-y-4 max-w-3xl">
                    {q && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-[var(--text-secondary)]">
                          原题题干
                        </div>
                        <MathText content={q.stem} className="text-[15px]" />
                      </div>
                    )}

                    {blindRecallMode && !revealedCardIds[item.id] ? (
                      <div className="p-5 rounded-xl border border-dashed border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 text-center space-y-3">
                        <p className="text-xs text-[var(--text-secondary)]">
                          盲测模式已隐藏 AI 诊断、错因提示与参考答案，建议在草稿纸上完整推导一遍后再翻卡核对。
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedCardIds((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            揭晓诊断与参考答案
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenWrongTutor(item)}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] hover:bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            不懂？追问 AI
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {blindRecallMode && (
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px]">
                            <span className="text-[var(--text-secondary)] font-medium">
                              回忆定级：
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {(['待巩固', '已重练', '已掌握'] as MasteryStatus[]).map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => void handleStatusChange(item.id, st, true)}
                                  className={`min-h-[30px] px-2.5 py-1 rounded-lg border font-medium whitespace-nowrap transition-colors ${
                                    item.mastery_status === st
                                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  {st === '待巩固' ? '生疏（需再练）' : st === '已重练' ? '模糊（已重练）' : '秒杀（已掌握）'}
                                </button>
                              ))}
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedCardIds((prev) => ({ ...prev, [item.id]: false }))
                                }
                                className="px-2 py-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              >
                                重新遮住
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              诊断与标记记录
                            </span>
                            <div className="flex flex-wrap items-center gap-3">
                              <button
                                type="button"
                                onClick={() => handleOpenWrongTutor(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-[11px] font-medium transition-colors"
                              >
                                <MessageSquare className="w-3 h-3" />
                                不懂？追问 AI
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenThoughtIds((prev) => ({
                                    ...prev,
                                    [item.id]: !isThoughtOpen,
                                  }))
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                              >
                                <BrainCircuit className="w-3.5 h-3.5" />
                                {isThoughtOpen ? '收起思路诊断' : '填写解题思路 · AI 诊断归类'}
                              </button>
                            </div>
                          </div>
                          <MathText
                            content={item.ai_feedback}
                            className="text-xs text-[var(--text-secondary)]"
                          />
                        </div>

                        {/* Thought-Process Input + AI Diagnosis & Auto-Classification */}
                        {isThoughtOpen && (
                          <div className="p-4 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/45 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                                <BrainCircuit className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                                解题思路与错误过程（无需誊抄答案）
                              </label>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                提交后自动纠偏并提炼错因分类
                              </span>
                            </div>
                            <textarea
                              rows={3}
                              value={thoughtValue}
                              onChange={(e) =>
                                setThoughtDrafts((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                              placeholder="描述你当时是如何切入的、哪一步卡住或算错了（例如：想用洛必达但没验证 0/0 条件，或者二叉树遍历指针漏判空）..."
                              className="w-full px-3.5 py-2.5 text-xs academic-input rounded-xl leading-relaxed"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] text-[var(--text-muted)]">
                                AI 将反馈针对性思路纠正，并自动归入概念混淆 / 计算失误 / 边界遗漏等类别
                              </span>
                              <button
                                type="button"
                                disabled={isDiagnosing}
                                onClick={() => handleDiagnoseThought(item)}
                                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors"
                              >
                                {isDiagnosing ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    诊断与归类中...
                                  </>
                                ) : (
                                  <>
                                    <Sparkles className="w-3.5 h-3.5" />
                                    提交思路给 AI 诊断并归类
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}

                        {q && (
                          <details className="pt-1" open={blindRecallMode && Boolean(revealedCardIds[item.id])}>
                            <summary className="text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline select-none">
                              展开参考答案与原题解析
                            </summary>
                            <div className="mt-2.5 p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2.5 text-xs">
                              <MathText content={q.answer} className="text-xs font-medium" />
                              <MathText
                                content={q.analysis}
                                className="text-xs text-[var(--text-secondary)]"
                              />
                            </div>
                          </details>
                        )}
                      </>
                    )}
                  </div>

                  <div className="lg:col-span-5">
                    <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">
                      留档附图
                    </div>
                    {item.signed_image_url ? (
                      <a
                        href={item.signed_image_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-subtle)] hover:opacity-95 transition-opacity"
                      >
                        <img
                          src={item.signed_image_url}
                          alt="错题附图"
                          className="w-full max-h-60 object-contain mx-auto"
                        />
                      </a>
                    ) : (
                      <div className="h-36 border border-dashed border-[var(--border-strong)] rounded-xl bg-[var(--bg-subtle)] flex items-center justify-center text-xs text-[var(--text-muted)]">
                        纯文本归档（无图片附件）
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Mobile Sticky Action Bar when questions are selected (compact, <= 12% viewport height) */}
      {selectedIds.length > 0 && (
        <div className="sm:hidden fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 inset-x-3 z-30 academic-card rounded-2xl px-3.5 py-2.5 shadow-xl flex items-center justify-between gap-2.5 border border-[var(--accent)]/35">
          <div className="text-xs font-medium text-[var(--text-primary)] truncate">
            已选 <span className="font-mono font-bold">{selectedIds.length}</span> 题
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="min-h-[40px] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              清空
            </button>
            <button
              type="button"
              disabled={startingRepractice || runningRepractice}
              onClick={handleStartRepracticeJob}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white shadow-xs"
            >
              {startingRepractice || runningRepractice ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  后台组卷中
                </>
              ) : (
                <>
                  <RefreshCw className="w-3.5 h-3.5" />
                  生成变式卷
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Manual Wrong Question Entry Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.75rem+env(safe-area-inset-bottom))] overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="手动录入错题"
        >
          <div className="academic-card rounded-2xl max-w-2xl w-full p-6 space-y-5 my-auto max-h-full overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  手动录入错题（免填答案 · 支持思路 AI 诊断归类）
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  纸质作答无需誊抄答案，可直接填写题干或解题思路；提交思路后 AI 将给出纠偏建议并自动分类
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                aria-label="关闭弹窗"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Extract Channels (Photo OCR & Document File Parse) */}
            <div className="p-3.5 rounded-xl academic-subtle space-y-2.5">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                快捷采集提取（可选，提取后自动填充到下方表单供修改）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  {extractingPhoto ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                  ) : (
                    <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  )}
                  {extractingPhoto ? '识图提取中...' : '拍照识图录题'}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualPhotoPick}
                    className="sr-only"
                  />
                </label>

                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  相册选图提取
                  <input
                    type="file"
                    accept="image/*,.png,.jpg,.jpeg,.webp"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualPhotoPick}
                    className="sr-only"
                  />
                </label>

                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  {parsingFile ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  )}
                  {parsingFile ? '解析文件中...' : '上传文件提取'}
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualDocPick}
                    className="sr-only"
                  />
                </label>
              </div>
              {manualImagePreview && (
                <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-surface)]">
                  <img
                    src={manualImagePreview}
                    alt="错题识图预览"
                    className="w-full max-h-40 object-contain mx-auto"
                  />
                  <div className="absolute top-2 right-2 flex items-center gap-1.5">
                    {lastRawPhotoFile && (
                      <button
                        type="button"
                        onClick={() => setPendingCropFile(lastRawPhotoFile)}
                        className="px-2 py-1 text-[11px] rounded-lg bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                      >
                        重新裁切
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setManualImagePreview('');
                        setManualImageBase64('');
                        setLastRawPhotoFile(null);
                      }}
                      className="px-2 py-1 text-[11px] rounded-lg bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                    >
                      移除附图
                    </button>
                  </div>
                </div>
              )}
              {manualHint && (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{manualHint}</p>
              )}
            </div>

            <form onSubmit={handleSaveManualWrong} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">科目</label>
                  <select
                    value={manualSubject}
                    onChange={(e) => setManualSubject(e.target.value as Subject)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {(enabledSubjectNames.includes(manualSubject)
                      ? enabledSubjectNames
                      : [manualSubject, ...enabledSubjectNames]
                    ).map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">题型</label>
                  <select
                    value={manualQType}
                    onChange={(e) => setManualQType(e.target.value)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {QUESTION_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    初始错因分类（填思路后可自动重分类）
                  </label>
                  <select
                    value={manualErrorReason}
                    onChange={(e) => setManualErrorReason(e.target.value)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {EDITABLE_CATEGORIES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    核心考点（用于薄弱点记忆与变式出题）
                  </label>
                  <input
                    type="text"
                    value={manualKnowledgePoint}
                    onChange={(e) => setManualKnowledgePoint(e.target.value)}
                    placeholder="如：泰勒公式求极限 / 二叉树线索化"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    所属章节 / 来源标签（选填）
                  </label>
                  <input
                    type="text"
                    value={manualUnitTag}
                    onChange={(e) => setManualUnitTag(e.target.value)}
                    placeholder="如：张宇1000题 第2章 / 王道OS"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    {'错题题干（支持 Markdown 与 LaTeX 公式如 $f(x)=\\int_0^x e^{-t^2}dt$）'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualPreviewLatex((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    <Eye className="w-3 h-3" />
                    {manualPreviewLatex ? '返回编辑' : '实时公式预览'}
                  </button>
                </div>
                {manualPreviewLatex ? (
                  <div className="min-h-[110px] p-3.5 rounded-xl academic-subtle">
                    <MathText
                      content={manualStem || '（尚未输入题干内容）'}
                      className="text-sm"
                    />
                  </div>
                ) : (
                  <textarea
                    rows={4}
                    required
                    value={manualStem}
                    onChange={(e) => setManualStem(e.target.value)}
                    placeholder="输入题干文本或 $LaTeX$ 公式，也可以点击上方「拍照识图录题」或「上传文件提取」自动填入..."
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl leading-[1.7]"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                  <BrainCircuit className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  我的解题思路与错误过程（选填 · 保存时自动 AI 诊断纠偏并归类）
                </label>
                <textarea
                  rows={2}
                  value={manualThoughtProcess}
                  onChange={(e) => setManualThoughtProcess(e.target.value)}
                  placeholder="写下你做这道题时的思路、卡在哪一步或哪里算错了（不填也可直接保存）..."
                  className="w-full px-3.5 py-2 text-xs academic-input rounded-xl leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    答案（纸质做题可免填）
                  </label>
                  <textarea
                    rows={2}
                    value={manualAnswer}
                    onChange={(e) => setManualAnswer(e.target.value)}
                    placeholder="可免填：如 $e^{-1}$ 或选项 B"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    解析与复盘笔记（选填）
                  </label>
                  <textarea
                    rows={2}
                    value={manualAnalysis}
                    onChange={(e) => setManualAnalysis(e.target.value)}
                    placeholder="选填：记下易错关键步骤或补充笔记"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
              </div>

              {manualError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {manualError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingManual || !manualStem.trim()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white shadow-xs"
                >
                  {savingManual ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {manualThoughtProcess.trim() ? '保存并诊断思路中...' : '正在保存入库...'}
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      {manualThoughtProcess.trim() ? '保存并 AI 诊断归类' : '免填答案直接保存'}
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ImageCropperModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        outputMime="image/jpeg"
        title="裁切错题区域"
        subtitle="框选需要识别的单个题干区域，可旋转纠偏或跳过直接用原图"
        onConfirmCropped={(croppedFile) => {
          void processManualPhotoFile(croppedFile);
        }}
        onUseOriginal={(originalFile) => {
          void processManualPhotoFile(originalFile);
        }}
        onCancel={() => setPendingCropFile(null)}
      />

      <QuestionTutorDrawer
        token={token}
        open={tutorOpen}
        onClose={() => setTutorOpen(false)}
        contextType="wrong"
        contextId={tutorWrongId}
        contextTitle={tutorTitle}
      />

      {/* 隐藏 A4 错题集 PDF 导出容器（浅色白底黑字，避免深色主题变量影响可读性） */}
      <div
        ref={exportContainerRef}
        aria-hidden="true"
        style={{
          ...PDF_LIGHT_PAPER_VARS,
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
        {pdfExportSnapshot && pdfExportSnapshot.length > 0 && (
          <div style={{ color: '#111827', background: '#ffffff' }}>
            {/* 错题集页眉 */}
            <div
              style={{
                borderBottom: '2px solid #1f2937',
                paddingBottom: '14px',
                marginBottom: '20px',
              }}
            >
              <h1
                style={{
                  fontSize: '22px',
                  fontWeight: 700,
                  margin: 0,
                  color: '#111827',
                }}
              >
                错题集（{pdfExportMode === 'redo' ? '纯错题重做版' : '完整解析版'}） ·{' '}
                {exportSubjectHeading}
              </h1>
              <div
                style={{
                  marginTop: '8px',
                  fontSize: '12px',
                  color: '#4b5563',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '16px',
                }}
              >
                <span>导出日期：{formatDateDisplay()}</span>
                <span>共 {pdfExportSnapshot.length} 题</span>
                <span>
                  导出范围：{selectedIds.length > 0 ? '已勾选错题' : '当前筛选结果'}
                </span>
                <span>
                  排版模式：{pdfExportMode === 'redo' ? '隐藏答案与反馈（重做刷题用）' : '含参考答案、解析与 AI 反馈'}
                </span>
              </div>
            </div>

            {/* 错题逐条排版 */}
            <div>
              {pdfExportSnapshot.map((item, idx) => {
                const q = item.questions;
                const kpLabel = q?.knowledge_point || item.unit_tag || '未分类考点';
                const extraThought =
                  item.thought_process &&
                  item.thought_process.trim() &&
                  !(item.ai_feedback || '').includes(item.thought_process.trim())
                    ? item.thought_process.trim()
                    : '';

                return (
                  <div
                    key={item.id}
                    className="print-avoid-break"
                    style={{
                      pageBreakInside: 'avoid',
                      breakInside: 'avoid',
                      border: '1px solid #d1d5db',
                      borderRadius: '10px',
                      padding: '16px 18px',
                      marginBottom: '16px',
                      background: '#ffffff',
                      color: '#111827',
                    }}
                  >
                    {/* 题头：序号 + 科目 + 知识点 + 错因 + 状态 */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        paddingBottom: '10px',
                        marginBottom: '12px',
                        borderBottom: '1px solid #e5e7eb',
                        fontSize: '12px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <strong style={{ fontSize: '14px', color: '#111827' }}>
                          第 {idx + 1} 题
                        </strong>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: '4px',
                            background: '#eef2ff',
                            color: '#3730a3',
                            fontWeight: 600,
                          }}
                        >
                          {item.subject}
                        </span>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: '4px',
                            background: '#f3f4f6',
                            color: '#1f2937',
                            fontWeight: 500,
                          }}
                        >
                          知识点：{kpLabel}
                        </span>
                        {pdfExportMode === 'full' && item.error_reason && (
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: '4px',
                              background: '#fef3c7',
                              color: '#92400e',
                              fontWeight: 500,
                            }}
                          >
                            错因：{item.error_reason}
                          </span>
                        )}
                      </div>
                      <span style={{ color: '#4b5563' }}>
                        {pdfExportMode === 'redo'
                          ? `满分 ${item.max_score} 分`
                          : `${item.mastery_status} · ${item.score}/${item.max_score} 分`}
                      </span>
                    </div>

                    {/* 题干与选项 */}
                    {q?.stem && (
                      <div style={{ marginBottom: '12px' }}>
                        <div
                          style={{
                            fontSize: '12px',
                            fontWeight: 600,
                            color: '#374151',
                            marginBottom: '4px',
                          }}
                        >
                          【题干】
                        </div>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: '13px', color: '#111827' }}>
                          <MathText content={q.stem} className="text-[13px]" />
                        </div>
                        {Array.isArray(q.options_json) && q.options_json.length > 0 && (
                          <div style={{ marginTop: '8px', paddingLeft: '8px' }}>
                            {q.options_json.map((opt, optIdx) => (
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
                      </div>
                    )}

                    {/* 纯重做版留白作答区 / 含解析版答案与反馈 */}
                    {pdfExportMode === 'redo' ? (
                      <div
                        style={{
                          marginTop: '10px',
                          padding: '10px 12px',
                          borderRadius: '6px',
                          border: '1px dashed #cbd5e1',
                          background: '#fafafa',
                          minHeight:
                            Array.isArray(q?.options_json) && q.options_json.length > 0
                              ? '44px'
                              : '110px',
                          fontSize: '11px',
                          color: '#94a3b8',
                        }}
                      >
                        重做作答区：
                      </div>
                    ) : (
                      <>
                        {/* 参考答案 */}
                        {q?.answer && q.answer.trim() && (
                          <div
                            style={{
                              marginBottom: '10px',
                              padding: '10px 12px',
                              borderRadius: '6px',
                              background: '#f8fafc',
                              border: '1px solid #e5e7eb',
                            }}
                          >
                            <div
                              style={{
                                fontSize: '12px',
                                fontWeight: 600,
                                color: '#065f46',
                                marginBottom: '4px',
                              }}
                            >
                              【参考答案】
                            </div>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: '12px', color: '#111827' }}>
                              <MathText content={q.answer} className="text-[12px]" />
                            </div>
                          </div>
                        )}

                        {/* 原题解析 */}
                        {q?.analysis && q.analysis.trim() && (
                          <div style={{ marginBottom: '10px' }}>
                            <div
                              style={{
                                fontSize: '12px',
                                fontWeight: 600,
                                color: '#374151',
                                marginBottom: '4px',
                              }}
                            >
                              【解析】
                            </div>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: '12px', color: '#1f2937' }}>
                              <MathText content={q.analysis} className="text-[12px]" />
                            </div>
                          </div>
                        )}

                        {/* 个人解题思路备注 */}
                        {extraThought && (
                          <div
                            style={{
                              marginBottom: '10px',
                              padding: '10px 12px',
                              borderRadius: '6px',
                              background: '#fffbeb',
                              border: '1px solid #fde68a',
                            }}
                          >
                            <div
                              style={{
                                fontSize: '12px',
                                fontWeight: 600,
                                color: '#92400e',
                                marginBottom: '4px',
                              }}
                            >
                              【我的解题思路 / 备注】
                            </div>
                            <div
                              style={{
                                whiteSpace: 'pre-wrap',
                                fontSize: '12px',
                                lineHeight: 1.65,
                                color: '#1f2937',
                              }}
                            >
                              {extraThought}
                            </div>
                          </div>
                        )}

                        {/* AI 反馈与诊断备注 */}
                        {item.ai_feedback && item.ai_feedback.trim() && (
                          <div
                            style={{
                              padding: '10px 12px',
                              borderRadius: '6px',
                              background: '#f8fafc',
                              border: '1px solid #e5e7eb',
                            }}
                          >
                            <div
                              style={{
                                fontSize: '12px',
                                fontWeight: 600,
                                color: '#1e40af',
                                marginBottom: '4px',
                              }}
                            >
                              【AI 反馈与备注】
                            </div>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: '12px', color: '#1f2937' }}>
                              <MathText content={item.ai_feedback} className="text-[12px]" />
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
