import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MaterialChapterDetail,
  ProviderChoice,
  PublicConfig,
  StudyMaterial,
  Subject,
  SubjectConfig,
} from '../types';
import { apiFetch } from '../lib/api';
import { getSubjectColorStyle, resolveSubjectConfig } from '../lib/subjects';
import { MathText } from './MathText';
import { SrsExtractModal } from './SrsExtractModal';

export interface UploadQueueItem {
  id: string;
  fileName: string;
  fileSize: number;
  bookLabel: string;
  subject: Subject;
  subModule?: string;
  status: 'pending' | 'parsing' | 'uploading' | 'done' | 'error';
  progress: string;
  progressPct?: number;
  error?: string;
  retryable?: boolean;
}

export interface GlobalUploadState {
  uploading: boolean;
  bookLabel: string;
  progress: string;
  notice: string;
  error: string;
  queue: UploadQueueItem[];
}

export interface StagedUploadFileInput {
  file: File;
  subject: Subject;
  bookName: string;
  defaultChapter: string;
}

interface MaterialsLibraryTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  materials: StudyMaterial[];
  uploadState: GlobalUploadState;
  onStartUpload: (params: {
    items: StagedUploadFileInput[];
    skipOcr: boolean;
    pageRange?: string;
    providerChoice?: ProviderChoice;
  }) => Promise<boolean>;
  onRetryQueueItem?: (itemId: string) => void;
  onClearUploadFeedback: () => void;
  onClearUploadQueue?: () => void;
  onMaterialsChanged: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  onGoToExamTab?: () => void;
  onOpenSettings?: () => void;
  focusMaterialRequest?: { materialId: string; chapter?: string; seq: number } | null;
}

interface StagedFileDraft {
  id: string;
  file: File;
  subject: Subject;
  subModule: string;
  bookName: string;
}

function guessModuleFromFilename(
  fileName: string,
  subjects: SubjectConfig[],
  fallbackSubject: Subject,
  fallbackChapter: string
): { subject: Subject; subModule: string } {
  const lower = fileName.toLowerCase();
  const active = subjects.filter((s) => s.enabled);
  const pool = active.length > 0 ? active : subjects;

  const findByCat = (cats: string[]): SubjectConfig | undefined =>
    pool.find((s) => cats.includes(s.category));

  // Custom major exact match or keyword match first (e.g., 机械原理 / 自控原理)
  for (const s of pool) {
    if (s.category === 'custom_major' && fileName.includes(s.name)) {
      const matchedSub = s.subModules.find(
        (sub) => sub !== '全书综合' && fileName.includes(sub.slice(0, 4))
      );
      return { subject: s.name, subModule: matchedSub || s.subModules[0] || '全书综合' };
    }
  }
  const mechSubject = pool.find((s) => /机械原理|机原/.test(s.name));
  if (mechSubject && /机械原理|机原|自由度|轮系|凸轮|四杆|飞轮|齿轮/.test(fileName)) {
    return { subject: mechSubject.name, subModule: mechSubject.subModules[0] || '全书综合' };
  }

  const cs408 = findByCat(['cs408']);
  if (cs408) {
    if (/数据结构/.test(fileName)) return { subject: cs408.name, subModule: '数据结构' };
    if (/计组|组成原理/.test(fileName)) return { subject: cs408.name, subModule: '计算机组成原理' };
    if (/操作系统/.test(fileName) || /\bos\b/.test(lower)) return { subject: cs408.name, subModule: '操作系统' };
    if (/计网|计算机网络/.test(fileName)) return { subject: cs408.name, subModule: '计算机网络' };
    if (/408|王道/.test(fileName)) return { subject: cs408.name, subModule: '全书综合' };
  }

  const mathWithProb = findByCat(['math1', 'math3']);
  const anyMath = findByCat(['math2', 'math1', 'math3']);
  if (/数学二|数二/.test(fileName)) {
    const m2 = findByCat(['math2']) || anyMath;
    if (m2) return { subject: m2.name, subModule: '全书综合' };
  }
  if (/数学三|数三/.test(fileName)) {
    const m3 = findByCat(['math3']) || anyMath;
    if (m3) return { subject: m3.name, subModule: '全书综合' };
  }
  if (anyMath) {
    if (/高数|高等数学|微积分/.test(fileName)) {
      return {
        subject: anyMath.name,
        subModule: anyMath.subModules.find((m) => /高数|微积分/.test(m)) || '高等数学',
      };
    }
    if (/线代|线性代数/.test(fileName)) {
      return { subject: anyMath.name, subModule: '线性代数' };
    }
    if (/概率|数理统计/.test(fileName) && mathWithProb) {
      return { subject: mathWithProb.name, subModule: '概率论与数理统计' };
    }
    if (/数学|数一|张宇|汤家凤|李永乐|武忠祥|1000题|880|660/.test(fileName)) {
      return { subject: anyMath.name, subModule: '全书综合' };
    }
  }

  const eng = findByCat(['english2', 'english1']);
  if (eng) {
    if (/长难句|词汇|单词|红宝书|恋练/.test(fileName)) {
      return { subject: eng.name, subModule: '考研词汇与长难句' };
    }
    if (/阅读/.test(fileName)) return { subject: eng.name, subModule: '阅读理解' };
    if (/完形|新题型|翻译/.test(fileName)) return { subject: eng.name, subModule: '完形与新题型' };
    if (/作文|写作/.test(fileName)) {
      return {
        subject: eng.name,
        subModule: eng.subModules.find((m) => /写作/.test(m)) || '考研写作',
      };
    }
    if (/英语|黄皮书|真题英语/.test(fileName)) {
      return { subject: eng.name, subModule: '全书综合' };
    }
  }

  return {
    subject: fallbackSubject,
    subModule: fallbackChapter.trim() || '全书综合',
  };
}

const INCREMENTAL_SQL = `ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS book_name TEXT NOT NULL DEFAULT '';
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS char_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.material_chunks ADD COLUMN IF NOT EXISTS chapter TEXT NOT NULL DEFAULT '未分章节';
UPDATE public.materials SET book_name = filename WHERE book_name = '';
UPDATE public.material_chunks SET chapter = unit_tag WHERE chapter = '未分章节' AND unit_tag <> '';`;

type DeleteConfirmState =
  | { kind: 'book'; material: StudyMaterial }
  | { kind: 'chapters'; material: StudyMaterial; chapters: string[] }
  | null;

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function estimateTextStorage(charCount: number, chunkCount: number): string {
  const effectiveChars = charCount > 0 ? charCount : chunkCount * 1350;
  const approxBytes = effectiveChars * 2.2;
  if (approxBytes < 1024) return `${Math.round(approxBytes)} B`;
  if (approxBytes < 1024 * 1024) return `${(approxBytes / 1024).toFixed(1)} KB`;
  return `${(approxBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const MaterialsLibraryTab: React.FC<MaterialsLibraryTabProps> = ({
  token,
  config,
  subjects,
  materials,
  uploadState,
  onStartUpload,
  onRetryQueueItem,
  onClearUploadFeedback,
  onClearUploadQueue,
  onMaterialsChanged,
  onRefreshConfig,
  onGoToExamTab,
  onOpenSettings,
  focusMaterialRequest,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const enabledSubjects = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return active.length > 0 ? active : subjects;
  }, [subjects]);

  const enabledSubjectNames = useMemo(
    () => enabledSubjects.map((s) => s.name),
    [enabledSubjects]
  );

  // Upload form state (upload execution & progress live in App.tsx so tab switches never cancel)
  const [uploadSubject, setUploadSubject] = useState<Subject>(
    () => enabledSubjectNames[0] || '数学一'
  );
  const [bookName, setBookName] = useState('');
  const [defaultChapter, setDefaultChapter] = useState('全书综合');
  const [pageRange, setPageRange] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [skipOcr, setSkipOcr] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<StagedFileDraft[]>([]);

  useEffect(() => {
    if (enabledSubjectNames.length > 0 && !enabledSubjectNames.includes(uploadSubject)) {
      setUploadSubject(enabledSubjectNames[0]);
    }
  }, [enabledSubjectNames, uploadSubject]);

  const uploading = uploadState.uploading;
  const uploadProgress = uploadState.progress;
  const uploadNotice = uploadState.notice;
  const uploadError = uploadState.error;
  const uploadQueue = uploadState.queue || [];

  // Migration SQL copy state
  const [copiedSql, setCopiedSql] = useState(false);
  const [checkingConfig, setCheckingConfig] = useState(false);

  // Expanded book & chapters state
  const [expandedMaterialIds, setExpandedMaterialIds] = useState<Record<string, boolean>>({});
  const [loadingChapters, setLoadingChapters] = useState<Record<string, boolean>>({});
  const [chaptersByMaterial, setChaptersByMaterial] = useState<
    Record<string, MaterialChapterDetail[]>
  >({});
  const [selectedChaptersByMaterial, setSelectedChaptersByMaterial] = useState<
    Record<string, string[]>
  >({});
  const [previewChapterKey, setPreviewChapterKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Delete confirmation modal
  const [confirmState, setConfirmState] = useState<DeleteConfirmState>(null);
  const [deleting, setDeleting] = useState(false);

  // Phase 2A：按章一键提炼知识点记忆卡弹窗
  const [extractTarget, setExtractTarget] = useState<{
    materialId: string;
    chapters: string[];
  } | null>(null);

  const groupedMaterials = useMemo(() => {
    const map: Record<string, StudyMaterial[]> = {};
    for (const s of enabledSubjectNames) {
      map[s] = [];
    }
    for (const mat of materials) {
      if (!mat || !mat.subject) continue;
      if (!map[mat.subject]) map[mat.subject] = [];
      map[mat.subject].push(mat);
    }
    return map;
  }, [materials, enabledSubjectNames]);

  const displaySubjectGroups = useMemo(() => {
    const extra = materials
      .map((m) => m.subject)
      .filter((s) => s && !enabledSubjectNames.includes(s));
    return Array.from(new Set([...enabledSubjectNames, ...extra]));
  }, [enabledSubjectNames, materials]);

  const totals = useMemo(() => {
    let chunks = 0;
    let chars = 0;
    let maxBookChars = 150000;
    for (const m of materials) {
      const charCnt = m.char_count ?? 0;
      const effectiveChars = charCnt > 0 ? charCnt : (m.chunk_count || 0) * 1350;
      chunks += m.chunk_count || 0;
      chars += charCnt;
      if (effectiveChars > maxBookChars) maxBookChars = effectiveChars;
    }
    return {
      books: materials.length,
      chunks,
      chars,
      maxBookChars,
    };
  }, [materials]);

  const handleCopySql = async () => {
    await navigator.clipboard.writeText(INCREMENTAL_SQL);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
  };

  const handleRefreshSchema = async () => {
    setCheckingConfig(true);
    try {
      await onRefreshConfig();
    } finally {
      setCheckingConfig(false);
    }
  };

  const triggerFilePickerForSubject = (subj?: Subject) => {
    if (subj) setUploadSubject(subj);
    fileInputRef.current?.click();
  };

  const enqueueFiles = (fileList: FileList | File[] | null) => {
    const rawFiles = fileList ? Array.from(fileList) : [];
    if (rawFiles.length === 0) return;

    const supported = rawFiles.filter(
      (f) =>
        /\.(pdf|docx|txt|md)$/i.test(f.name) ||
        f.type === 'application/pdf' ||
        f.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
        f.type.startsWith('text/')
    );

    if (supported.length === 0) {
      setActionError('未检测到支持的文档格式，请拖拽或选择 PDF、Word (.docx)、Markdown (.md) 或 TXT 文件。');
      return;
    }

    const oversized = supported.find((f) => f.size > 500 * 1024 * 1024);
    if (oversized) {
      setActionError(`文件《${oversized.name}》超过 500MB 浏览器分片解析上限，请拆分后再导入。`);
      return;
    }

    setActionError('');
    onClearUploadFeedback();

    const drafts: StagedFileDraft[] = supported.map((file, idx) => {
      const guessed = guessModuleFromFilename(file.name, subjects, uploadSubject, defaultChapter);
      const baseBookName =
        supported.length === 1 && stagedFiles.length === 0 && bookName.trim()
          ? bookName.trim()
          : file.name.replace(/\.[^.]+$/, '').trim() || file.name;
      return {
        id: `stage_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        file,
        subject: guessed.subject,
        subModule: guessed.subModule,
        bookName: baseBookName,
      };
    });

    setStagedFiles((prev) => [...prev, ...drafts]);
  };

  const handleStartStagedUpload = async () => {
    if (stagedFiles.length === 0) return;
    const batchToStart = stagedFiles.map((draft) => ({
      file: draft.file,
      subject: draft.subject,
      bookName: draft.bookName.trim() || draft.file.name.replace(/\.[^.]+$/, '').trim(),
      defaultChapter: draft.subModule.trim() || '全书综合',
    }));

    setStagedFiles([]);
    const ok = await onStartUpload({
      items: batchToStart,
      skipOcr,
      pageRange: batchToStart.length === 1 ? pageRange.trim() || undefined : undefined,
      providerChoice,
    });
    if (ok) {
      setBookName('');
      setPageRange('');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    await enqueueFiles(files);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    await enqueueFiles(e.dataTransfer.files);
  };

  const loadMaterialChapters = async (materialId: string) => {
    setLoadingChapters((prev) => ({ ...prev, [materialId]: true }));
    setActionError('');
    try {
      const res = await apiFetch<{
        material: StudyMaterial;
        chapters: MaterialChapterDetail[];
      }>(`/api/materials/${materialId}/chapters`, token);

      setChaptersByMaterial((prev) => ({
        ...prev,
        [materialId]: res.chapters,
      }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '读取章节明细失败');
    } finally {
      setLoadingChapters((prev) => ({ ...prev, [materialId]: false }));
    }
  };

  const toggleExpandMaterial = async (materialId: string) => {
    const nextOpen = !expandedMaterialIds[materialId];
    setExpandedMaterialIds((prev) => ({ ...prev, [materialId]: nextOpen }));
    if (nextOpen && !chaptersByMaterial[materialId]) {
      await loadMaterialChapters(materialId);
    }
  };

  // GAP-12：从全局检索跳入指定教辅并自动展开对应章节预览
  const lastFocusMaterialSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!focusMaterialRequest || focusMaterialRequest.seq === lastFocusMaterialSeqRef.current) {
      return;
    }
    lastFocusMaterialSeqRef.current = focusMaterialRequest.seq;
    const { materialId, chapter } = focusMaterialRequest;
    if (!materialId) return;
    setExpandedMaterialIds((prev) => ({ ...prev, [materialId]: true }));
    if (chapter) {
      setPreviewChapterKey(`${materialId}::${chapter}`);
    }
    if (!chaptersByMaterial[materialId]) {
      void loadMaterialChapters(materialId);
    }
  }, [focusMaterialRequest]);

  const toggleChapterCheckbox = (materialId: string, chapter: string) => {
    setSelectedChaptersByMaterial((prev) => {
      const current = prev[materialId] || [];
      const next = current.includes(chapter)
        ? current.filter((c) => c !== chapter)
        : [...current, chapter];
      return { ...prev, [materialId]: next };
    });
  };

  const toggleSelectAllChapters = (materialId: string) => {
    const allChapters = (chaptersByMaterial[materialId] || []).map((c) => c.chapter);
    const current = selectedChaptersByMaterial[materialId] || [];
    const allSelected = allChapters.length > 0 && current.length === allChapters.length;
    setSelectedChaptersByMaterial((prev) => ({
      ...prev,
      [materialId]: allSelected ? [] : allChapters,
    }));
  };

  const executeConfirmedDelete = async () => {
    if (!confirmState) return;
    setDeleting(true);
    setActionError('');
    setActionNotice('');

    try {
      if (confirmState.kind === 'book') {
        const id = confirmState.material.id;
        await apiFetch(`/api/materials/${id}`, token, { method: 'DELETE' });
        setExpandedMaterialIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setChaptersByMaterial((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setSelectedChaptersByMaterial((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setActionNotice(
          `已彻底删除《${confirmState.material?.book_name || confirmState.material?.filename || '教辅'}》及其全部切片索引，云端存储空间已释放。`
        );
        await onMaterialsChanged();
      } else {
        const { material, chapters } = confirmState;
        const res = await apiFetch<{
          deletedBook: boolean;
          chunkCount: number;
          charCount: number;
        }>(`/api/materials/${material.id}/chapters`, token, {
          method: 'DELETE',
          body: JSON.stringify({ chapters }),
        });

        setSelectedChaptersByMaterial((prev) => ({ ...prev, [material.id]: [] }));
        if (res.deletedBook) {
          setExpandedMaterialIds((prev) => {
            const next = { ...prev };
            delete next[material.id];
            return next;
          });
          setChaptersByMaterial((prev) => {
            const next = { ...prev };
            delete next[material.id];
            return next;
          });
          setActionNotice(
            `已删除《${material?.book_name || material?.filename || '教辅'}》全部剩余章节，整本记录已自动清理。`
          );
        } else {
          await loadMaterialChapters(material.id);
          setActionNotice(
            `已从《${material?.book_name || material?.filename || '教辅'}》中删除 ${chapters.length} 个章节，剩余 ${res.chunkCount} 个切片。`
          );
        }
        await onMaterialsChanged();
      }
      setConfirmState(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '删除操作失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Incremental Schema Banner when upgrading from older DB */}
      {!config.materialColsReady && (
        <div className="bg-amber-500/10 border border-amber-500/25 rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                检测到 Supabase 教辅表缺少书名与章节字段（book_name / char_count / chapter）
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-200/90 leading-relaxed">
                请在 Supabase SQL Editor 中运行以下 5 行增量升级 SQL，完成后点击「重新检测」即可启用按书名与章节大块入库及单章清理。
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopySql}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-[var(--bg-surface)] border border-amber-500/30 text-amber-800 dark:text-amber-200 hover:bg-[var(--bg-hover)] transition-colors"
              >
                {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSql ? '已复制 SQL' : '复制升级 SQL'}
              </button>
              <button
                type="button"
                onClick={handleRefreshSchema}
                disabled={checkingConfig}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-amber-700 hover:bg-amber-800 text-white disabled:opacity-60 transition-colors"
              >
                {checkingConfig ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                重新检测
              </button>
            </div>
          </div>
          <pre className="text-xs font-mono bg-[var(--code-bg)] text-[var(--code-text)] rounded-xl p-3.5 overflow-x-auto">
            {INCREMENTAL_SQL}
          </pre>
        </div>
      )}

      {/* Top Storage Overview Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="academic-card rounded-2xl p-5">
          <div className="text-xs text-[var(--text-muted)]">已入库教辅书目</div>
          <div className="text-2xl font-bold text-[var(--text-primary)] font-mono tabular-nums mt-1.5">
            {totals.books} 本
          </div>
          <div className="text-xs text-[var(--text-muted)] mt-1">
            按科目分组 · 仅存纯文本知识库
          </div>
        </div>
        <div className="academic-card rounded-2xl p-5">
          <div className="text-xs text-[var(--text-muted)]">大块文本切片总数</div>
          <div className="text-2xl font-bold text-[var(--text-primary)] font-mono tabular-nums mt-1.5">
            {totals.chunks} 块
          </div>
          <div className="text-xs text-[var(--text-muted)] mt-1">
            每块 1200–1500 字符 · 降低索引开销
          </div>
        </div>
        <div className="academic-card rounded-2xl p-5">
          <div className="text-xs text-[var(--text-muted)]">文本估算占用（0 原文件上传）</div>
          <div className="text-2xl font-bold text-[var(--text-primary)] font-mono tabular-nums mt-1.5">
            {estimateTextStorage(totals.chars, totals.chunks)}
          </div>
          <div className="text-xs text-[var(--text-muted)] mt-1">
            Supabase Storage 占用 0 B（本地直读即弃）
          </div>
        </div>
      </div>

      {/* Main 12-Col Layout: Left Importer (4 cols) + Right Grouped Library (8 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: Local Browser Parser & Importer */}
        <section className="lg:col-span-4 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                导入教辅资料（纯文本入库）
              </h2>
              {onGoToExamTab && (
                <button
                  type="button"
                  onClick={onGoToExamTab}
                  className="text-xs font-medium text-[var(--accent-text)] hover:underline whitespace-nowrap shrink-0"
                >
                  去阶段出卷
                </button>
              )}
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-[1.7]">
              使用浏览器本地 <span className="font-mono">pdf.js</span> 逐页提取；遇到扫描页或纯公式图像页自动渲染调用 Gemini 转为含 LaTeX 公式的 Markdown。原 PDF 绝不上传云端。
            </p>
          </div>

          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                所属科目 (subject)
              </label>
              <select
                value={uploadSubject}
                onChange={(e) => setUploadSubject(e.target.value as Subject)}
                disabled={uploading}
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
              >
                {enabledSubjectNames.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                书名 (book_name，留空自动取文件名)
              </label>
              <input
                type="text"
                value={bookName}
                onChange={(e) => setBookName(e.target.value)}
                disabled={uploading}
                placeholder="例如：张宇考研数学1000题 / 王道数据结构"
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  默认章节名 (无目录书签时兜底)
                </label>
                <input
                  type="text"
                  value={defaultChapter}
                  onChange={(e) => setDefaultChapter(e.target.value)}
                  disabled={uploading}
                  placeholder="如：第2章 / 全书综合"
                  className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  页码范围（选填，按章分批更快）
                </label>
                <input
                  type="text"
                  value={pageRange}
                  onChange={(e) => setPageRange(e.target.value)}
                  disabled={uploading}
                  placeholder="留空全本，如 1-80 或 12-45"
                  className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                />
              </div>
            </div>

            {config.llm.customReady && !skipOcr && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  扫描页 AI 识图节点
                </label>
                <select
                  value={providerChoice}
                  onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                  disabled={uploading}
                  className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                >
                  <option value="auto">
                    默认节点（
                    {config.llm.defaultProvider === 'openai_compatible'
                      ? config.llm.customVisionModel || config.llm.customTextModel
                      : 'Gemini Vision'}
                    ）
                  </option>
                  <option value="openai_compatible">
                    {config.llm.customVisionModel || config.llm.customTextModel}
                  </option>
                  {config.llm.geminiReady && <option value="gemini">Gemini Vision</option>}
                </select>
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-xl academic-subtle cursor-pointer hover:border-[var(--border-strong)] transition-colors">
              <input
                type="checkbox"
                checked={skipOcr}
                onChange={(e) => setSkipOcr(e.target.checked)}
                disabled={uploading}
                className="mt-0.5 rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
              />
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  极速纯文本模式（跳过图片页 AI 识图）
                </div>
                <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  电子文字版 PDF 勾选后极速入库；已开启 Gzip 压缩 + 6 路并发写入 + 多文件并发队列。
                  {onOpenSettings && (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="ml-1.5 text-[var(--accent-text)] hover:underline font-medium"
                    >
                      调整并发与压缩设置
                    </button>
                  )}
                </div>
              </div>
            </label>
          </div>

          <label
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative flex flex-col items-center justify-center gap-2.5 px-4 py-7 rounded-2xl border-2 border-dashed text-center cursor-pointer transition-all min-h-[140px] ${
              isDragging
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]/25 scale-[1.01]'
                : 'border-[var(--border-strong)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] hover:border-[var(--accent)]/60'
            }`}
          >
            {isDragging ? (
              <>
                <div className="w-11 h-11 rounded-xl bg-[var(--accent)] text-white flex items-center justify-center shadow-xs">
                  <Upload className="w-5 h-5" />
                </div>
                <span className="text-sm font-semibold text-[var(--accent-text)]">
                  松开鼠标即可加入并发导入队列
                </span>
                <span className="text-xs text-[var(--text-secondary)]">
                  支持一次拖入多本教辅（单个上限 500MB）
                </span>
              </>
            ) : uploading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
                <span className="text-xs font-medium text-[var(--text-primary)] leading-relaxed">
                  {uploadProgress || '正在多文件并发解析并压缩入库...'}
                </span>
                <span className="text-[11px] text-[var(--accent-text)]">
                  点击或拖拽新文件可立即追加到并发导入队列
                </span>
              </>
            ) : (
              <>
                <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
                  <Upload className="w-5 h-5" />
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">
                  拖拽多个文件到此，或点击多选教辅
                </span>
                <span className="text-xs text-[var(--text-muted)]">
                  支持 PDF / Word(.docx) / Markdown / TXT · 单文件最高 500MB
                </span>
              </>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
              onChange={handleFileUpload}
              className="sr-only"
            />
          </label>

          {/* Per-File Mixed-Module Staging List */}
          {stagedFiles.length > 0 && (
            <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--text-primary)]">
                  待上传文件 · 逐文件指定模块（{stagedFiles.length} 个）
                </span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setStagedFiles((prev) =>
                        prev.map((item) => ({
                          ...item,
                          subject: uploadSubject,
                          subModule: defaultChapter.trim() || '全书综合',
                        }))
                      )
                    }
                    className="text-[11px] text-[var(--accent-text)] hover:underline font-medium"
                  >
                    统一套用上方默认科目
                  </button>
                  <button
                    type="button"
                    onClick={() => setStagedFiles([])}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
                {stagedFiles.map((draft) => {
                  const subOptions = resolveSubjectConfig(draft.subject, subjects).subModules;
                  const isCustomSub = !subOptions.includes(draft.subModule);
                  const selectableSubjects = enabledSubjectNames.includes(draft.subject)
                    ? enabledSubjectNames
                    : [draft.subject, ...enabledSubjectNames];
                  return (
                    <div
                      key={draft.id}
                      className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-2.5 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={draft.bookName}
                          onChange={(e) =>
                            setStagedFiles((prev) =>
                              prev.map((it) =>
                                it.id === draft.id ? { ...it, bookName: e.target.value } : it
                              )
                            )
                          }
                          aria-label="书名"
                          className="flex-1 min-w-0 px-2.5 py-1 text-xs font-medium academic-input rounded-lg"
                        />
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                          {(draft.file.size / (1024 * 1024)).toFixed(1)} MB
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setStagedFiles((prev) => prev.filter((it) => it.id !== draft.id))
                          }
                          aria-label="移除文件"
                          className="p-1 text-[var(--text-muted)] hover:text-red-500"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={draft.subject}
                          onChange={(e) => {
                            const nextSubj = e.target.value as Subject;
                            const nextSubs = resolveSubjectConfig(nextSubj, subjects).subModules;
                            setStagedFiles((prev) =>
                              prev.map((it) =>
                                it.id === draft.id
                                  ? {
                                      ...it,
                                      subject: nextSubj,
                                      subModule: nextSubs[0] || '全书综合',
                                    }
                                  : it
                              )
                            );
                          }}
                          className="px-2.5 py-1.5 text-xs academic-input rounded-lg"
                        >
                          {selectableSubjects.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>

                        <select
                          value={isCustomSub ? '__custom__' : draft.subModule}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__custom__') return;
                            setStagedFiles((prev) =>
                              prev.map((it) =>
                                it.id === draft.id ? { ...it, subModule: val } : it
                              )
                            );
                          }}
                          className="px-2.5 py-1.5 text-xs academic-input rounded-lg"
                        >
                          {subOptions.map((sub) => (
                            <option key={sub} value={sub}>
                              {sub}
                            </option>
                          ))}
                          {isCustomSub && <option value="__custom__">{draft.subModule}</option>}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleStartStagedUpload}
                className="w-full min-h-[42px] py-2 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
              >
                <Upload className="w-3.5 h-3.5" />
                {uploading
                  ? `追加到并发队列（${stagedFiles.length} 个）`
                  : `开始按模块并发导入（${stagedFiles.length} 个）`}
              </button>
            </div>
          )}

          {uploadQueue.length > 0 && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  并发导入队列（{uploadQueue.filter((q) => q.status === 'done').length} / {uploadQueue.length} 完成）
                </span>
                {!uploading && onClearUploadQueue && (
                  <button
                    type="button"
                    onClick={onClearUploadQueue}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline"
                  >
                    清空记录
                  </button>
                )}
              </div>
              <div className="space-y-2 max-h-52 overflow-y-auto pr-0.5">
                {uploadQueue.map((item) => {
                  const pct =
                    item.status === 'done'
                      ? 100
                      : item.status === 'error'
                      ? 100
                      : typeof item.progressPct === 'number'
                      ? item.progressPct
                      : item.status === 'uploading'
                      ? 70
                      : item.status === 'parsing'
                      ? 25
                      : 0;

                  return (
                    <div
                      key={item.id}
                      className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--text-primary)] truncate">
                          {item.bookLabel}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {item.status === 'error' && item.retryable && onRetryQueueItem && (
                            <button
                              type="button"
                              onClick={() => onRetryQueueItem(item.id)}
                              className="text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                            >
                              断点重试
                            </button>
                          )}
                          <span
                            className={`text-[11px] font-medium ${
                              item.status === 'done'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : item.status === 'error'
                                ? 'text-red-600 dark:text-red-400'
                                : item.status === 'uploading'
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : item.status === 'parsing'
                                ? 'text-[var(--accent-text)]'
                                : 'text-[var(--text-muted)]'
                            }`}
                          >
                            {item.status === 'done'
                              ? '已完成'
                              : item.status === 'error'
                              ? '失败'
                              : item.status === 'uploading'
                              ? '上传中'
                              : item.status === 'parsing'
                              ? '解析中'
                              : '等待中'}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] flex items-center justify-between gap-2">
                        <span className="truncate">
                          {item.subject}
                          {item.subModule ? ` · ${item.subModule}` : ''}
                          {' · '}
                          {item.error || item.progress || '排队等待解析'}
                        </span>
                        <span className="font-mono tabular-nums shrink-0">
                          {(item.fileSize / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      </div>
                      {(item.status === 'parsing' || item.status === 'uploading' || item.status === 'done') && (
                        <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              item.status === 'done'
                                ? 'bg-emerald-500'
                                : item.status === 'uploading'
                                ? 'bg-indigo-500'
                                : 'bg-[var(--accent)]'
                            }`}
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {uploading && (
            <div className="text-xs text-[var(--accent-text)] bg-[var(--accent-soft)] border border-[var(--accent)]/25 rounded-xl p-3 leading-relaxed">
              上传队列已在后台并发运行：可随时切换至「出卷练测」「错题本」等页面，完成后顶部会自动通知。
            </div>
          )}

          {uploadNotice && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-3.5 leading-relaxed flex items-start justify-between gap-2">
              <span>{uploadNotice}</span>
              <button
                type="button"
                onClick={onClearUploadFeedback}
                className="shrink-0 hover:opacity-75"
                aria-label="关闭提示"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {uploadError && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl p-3.5 leading-relaxed flex items-start justify-between gap-2">
              <span>{uploadError}</span>
              <button
                type="button"
                onClick={onClearUploadFeedback}
                className="shrink-0 hover:opacity-75"
                aria-label="关闭错误"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </section>

        {/* Right: Grouped Library List + Book Info Cards + Chapter Inspector */}
        <section className="lg:col-span-8 space-y-5">
          {actionNotice && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
              <span>{actionNotice}</span>
              <button
                type="button"
                onClick={() => setActionNotice('')}
                className="hover:opacity-75"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionError && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError('')}
                className="hover:opacity-75"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {materials.length === 0 ? (
            <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <Database className="w-6 h-6" />
              </div>
              <div className="space-y-2 max-w-md mx-auto">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  教辅纯文本知识库尚无资料
                </h3>
                <p className="text-xs text-[var(--text-secondary)] leading-[1.75]">
                  在左侧导入你的各科电子教辅后，文档会在浏览器本地完成解析并按章节切分入库，供阶段出卷与查漏补缺按考纲精准检索。
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => triggerFilePickerForSubject()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在解析入库...
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      选择教辅文件立即导入
                    </>
                  )}
                </button>
                {onGoToExamTab && (
                  <button
                    type="button"
                    onClick={onGoToExamTab}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    直接去阶段出卷
                  </button>
                )}
              </div>
            </div>
          ) : (
            displaySubjectGroups.map((subj) => {
              const list = groupedMaterials[subj] || [];
              const subjChars = list.reduce((s, m) => s + (m.char_count || 0), 0);
              const subjChunks = list.reduce((s, m) => s + (m.chunk_count || 0), 0);
              const style = getSubjectColorStyle(subj, subjects);

              return (
                <div
                  key={subj}
                  className="academic-card rounded-2xl overflow-hidden"
                >
                  <div className="px-5 py-3.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <BookOpen className={`w-4 h-4 ${style.iconText}`} />
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{subj}</h3>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${style.badge}`}
                      >
                        {list.length} 本
                      </span>
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-mono tabular-nums flex items-center gap-2">
                      <span>{subjChunks} 切片</span>
                      <span aria-hidden="true">·</span>
                      <span>约 {estimateTextStorage(subjChars, subjChunks)}</span>
                    </div>
                  </div>

                  {list.length === 0 ? (
                    <div className="p-6 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-[var(--text-muted)]">
                        「{subj}」暂未导入参考教辅，点击右侧按钮可直接按该科目导入。
                      </p>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => triggerFilePickerForSubject(subj)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        导入{subj}资料
                      </button>
                    </div>
                  ) : (
                    <div className="p-4 sm:p-5 grid grid-cols-1 xl:grid-cols-2 gap-4">
                      {list.map((mat) => {
                        const isExpanded = Boolean(expandedMaterialIds[mat.id]);
                        const isLoading = Boolean(loadingChapters[mat.id]);
                        const chapters = chaptersByMaterial[mat.id] || [];
                        const selectedChapters = selectedChaptersByMaterial[mat.id] || [];
                        const displayTitle = mat?.book_name || mat?.filename || '未命名资料';
                        const charCount = mat.char_count || 0;
                        const effectiveChars =
                          charCount > 0 ? charCount : mat.chunk_count * 1350;
                        const progressPct = Math.min(
                          100,
                          Math.max(8, Math.round((effectiveChars / totals.maxBookChars) * 100))
                        );

                        return (
                          <div
                            key={mat.id}
                            className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-3.5 transition-all hover:border-[var(--border-strong)] ${
                              isExpanded ? 'xl:col-span-2' : ''
                            }`}
                          >
                            {/* Card Header: Badge + Title + Actions */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 ${style.badge}`}
                                  >
                                    {mat.subject}
                                  </span>
                                  <span className="text-[11px] text-[var(--text-muted)]">
                                    {formatDateTime(mat.created_at)}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => toggleExpandMaterial(mat.id)}
                                  className="inline-flex items-center gap-1.5 text-left text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)] transition-colors min-w-0 max-w-full"
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                                  ) : (
                                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                                  )}
                                  <span className="truncate">{displayTitle}</span>
                                </button>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => toggleExpandMaterial(mat.id)}
                                  title={isExpanded ? '收起章节' : '查看章节'}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">
                                    {isExpanded ? '收起' : '章节'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmState({ kind: 'book', material: mat })}
                                  title="彻底删除整本书"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-transparent text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/10 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">删除</span>
                                </button>
                              </div>
                            </div>

                            {/* Character Count Progress Bar */}
                            <div className="space-y-1.5 pt-0.5">
                              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                                <span>
                                  {mat.chunk_count} 个切片 · 约 {estimateTextStorage(charCount, mat.chunk_count)}
                                </span>
                                <span>
                                  {charCount > 0
                                    ? `${charCount.toLocaleString()} 字`
                                    : `约 ${(mat.chunk_count * 1350).toLocaleString()} 字`}
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${style.bar}`}
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                            </div>

                            {/* Expanded Chapters & Content Inspector */}
                            {isExpanded && (
                              <div className="border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-subtle)] p-4 space-y-3">
                                {isLoading ? (
                                  <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-4 justify-center">
                                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                                    正在从 Supabase 加载章节索引与切片内容...
                                  </div>
                                ) : chapters.length === 0 ? (
                                  <p className="text-xs text-[var(--text-muted)] py-2">
                                    未读取到章节切片记录。
                                  </p>
                                ) : (
                                  <>
                                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
                                      <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={
                                            chapters.length > 0 &&
                                            selectedChapters.length === chapters.length
                                          }
                                          onChange={() => toggleSelectAllChapters(mat.id)}
                                          className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                                        />
                                        <span>
                                          全选章节（共{' '}
                                          <span className="font-mono tabular-nums">
                                            {chapters.length}
                                          </span>{' '}
                                          章）
                                        </span>
                                      </label>

                                      <button
                                        type="button"
                                        disabled={selectedChapters.length === 0}
                                        onClick={() =>
                                          setConfirmState({
                                            kind: 'chapters',
                                            material: mat,
                                            chapters: selectedChapters,
                                          })
                                        }
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        删除选中章节（{selectedChapters.length}）
                                      </button>
                                    </div>

                                    <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                                      {chapters.map((ch) => {
                                        const chChecked = selectedChapters.includes(ch.chapter);
                                        const chKey = `${mat.id}::${ch.chapter}`;
                                        const previewOpen = previewChapterKey === chKey;

                                        return (
                                          <div
                                            key={ch.chapter}
                                            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-3.5 space-y-2.5"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <label className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
                                                <input
                                                  type="checkbox"
                                                  checked={chChecked}
                                                  onChange={() =>
                                                    toggleChapterCheckbox(mat.id, ch.chapter)
                                                  }
                                                  className="rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
                                                />
                                                <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                                  {ch.chapter}
                                                </span>
                                              </label>

                                              <div className="flex items-center gap-3 shrink-0">
                                                <span className="text-xs text-[var(--text-muted)] font-mono tabular-nums">
                                                  {ch.chunkCount} 块 · {ch.charCount.toLocaleString()} 字
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setExtractTarget({
                                                      materialId: mat.id,
                                                      chapters: [ch.chapter],
                                                    })
                                                  }
                                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white text-[11px] font-medium transition-colors"
                                                >
                                                  <Sparkles className="w-3 h-3" />
                                                  提炼记忆卡
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setPreviewChapterKey(previewOpen ? null : chKey)
                                                  }
                                                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
                                                >
                                                  <FileText className="w-3 h-3" />
                                                  {previewOpen ? '收起文本' : '预览内容'}
                                                </button>
                                              </div>
                                            </div>

                                            {previewOpen && (
                                              <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5 max-h-64 overflow-y-auto">
                                                {ch.chunks.map((chunk) => (
                                                  <div
                                                    key={chunk.id}
                                                    className="academic-subtle rounded-lg p-3 text-xs space-y-1.5"
                                                  >
                                                    <div className="text-[11px] font-mono text-[var(--text-muted)]">
                                                      切片 #{chunk.chunk_index + 1} · {chunk.content.length} 字符
                                                    </div>
                                                    <MathText
                                                      content={chunk.content}
                                                      className="text-xs"
                                                    />
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      </div>

      {/* Secondary Confirmation Modal (Permanent Delete) */}
      {confirmState && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="academic-card rounded-2xl max-w-md w-full p-6 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="p-2.5 rounded-xl bg-red-500/12 text-red-600 dark:text-red-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  {confirmState.kind === 'book' ? '确认彻底删除该教辅？' : '确认删除选中章节？'}
                </h3>
                {confirmState.kind === 'book' ? (
                  <p className="text-xs text-[var(--text-secondary)] leading-[1.7]">
                    即将从 Supabase 数据库彻底删除《
                    <span className="font-semibold text-[var(--text-primary)]">
                      {confirmState.material?.book_name || confirmState.material?.filename || '教辅'}
                    </span>
                    》及其全部{' '}
                    <span className="font-mono tabular-nums font-semibold">
                      {confirmState.material?.chunk_count ?? 0}
                    </span>{' '}
                    个文本切片与检索索引（级联删除 <span className="font-mono">ON DELETE CASCADE</span>），删除后不可恢复并立即释放存储空间。
                  </p>
                ) : (
                  <div className="text-xs text-[var(--text-secondary)] leading-[1.7] space-y-2">
                    <p>
                      即将从《
                      <span className="font-semibold text-[var(--text-primary)]">
                        {confirmState.material?.book_name || confirmState.material?.filename || '教辅'}
                      </span>
                      》中永久移除以下{' '}
                      <span className="font-mono font-semibold">
                        {confirmState.chapters.length}
                      </span>{' '}
                      个章节的文本切片并同步更新统计：
                    </p>
                    <ul className="max-h-28 overflow-y-auto academic-subtle rounded-xl p-2.5 space-y-1 text-[var(--text-primary)]">
                      {confirmState.chapters.map((c) => (
                        <li key={c} className="truncate">
                          · {c}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmState(null)}
                className="px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={executeConfirmedDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-60 transition-colors"
              >
                {deleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在清理...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    确认彻底删除
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      <SrsExtractModal
        open={Boolean(extractTarget)}
        onClose={() => setExtractTarget(null)}
        token={token}
        materials={materials}
        initialMaterialId={extractTarget?.materialId}
        initialChapters={extractTarget?.chapters}
        onPublished={(count) => {
          setActionNotice(`已从教辅章节提炼并激活 ${count} 张知识点记忆卡，可前往「学习中心 → 知识点翻卡」复习。`);
        }}
      />
    </div>
  );
};
