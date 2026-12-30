import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileDown,
  Flame,
  FolderTree,
  Layers,
  Loader2,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  KnowledgeCard,
  KnowledgeCardStatus,
  KnowledgeCardType,
  SrsChapterTreeNode,
  SrsPrefs,
  SrsState,
  StudyMaterial,
  SubjectConfig,
} from '../types';
import {
  batchCreateSrsCardsChunked,
  createSrsCard,
  deleteSrsCard,
  exportSrsCards,
  fetchSrsCards,
  fetchSrsPrefs,
  fetchSrsStats,
  importSrsCardsJsonChunked,
  isSrsSchemaMissingError,
  parseBatchCardsText,
  parseTagsString,
  saveSrsPrefs,
  updateSrsCard,
  type SrsStatsResponse,
} from '../lib/srsApi';
import {
  formatSrsCardsAsAnkiTsv,
  formatSrsCardsAsCsv,
  formatSrsCardsAsJson,
  parseSrsJsonImportText,
  triggerTextFileDownload,
} from '../lib/srsExport';
import { SrsExtractModal } from './SrsExtractModal';
import {
  getChaptersForSubModule,
  getSubjectSubModules,
  getSyllabusChapters,
} from '../lib/knowledgeSyllabus';
import { getSubjectColorStyle } from '../lib/subjects';
import { MathText } from './MathText';

export interface KnowledgeDeckTabProps {
  token: string;
  subjects: SubjectConfig[];
  materials?: StudyMaterial[];
  srsReady: boolean;
  initialOnlyLeech?: boolean;
  leechJumpSeq?: number;
  searchJumpRequest?: { query: string; subject?: string; seq: number } | null;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onSchemaMissing?: () => void;
  onGoReview?: () => void;
  onRecheckSrsReady?: () => Promise<void>;
}

type DeckStatusFilter = 'all' | 'new' | 'learning' | 'review' | 'suspended' | 'archived';

interface TreeChapterItem {
  chapter: string;
  total: number;
  due: number;
  newCount: number;
  leechCount: number;
}

interface TreeSubModuleItem {
  subModule: string;
  total: number;
  due: number;
  chapters: TreeChapterItem[];
}

interface TreeSubjectItem {
  subject: string;
  total: number;
  due: number;
  subModules: TreeSubModuleItem[];
}

interface CardFormState {
  subject: string;
  subModule: string;
  customSubModule: string;
  useCustomSubModule: boolean;
  chapter: string;
  cardType: KnowledgeCardType;
  front: string;
  back: string;
  hint: string;
  tagsText: string;
}

const PAGE_SIZE = 20;

const CARD_TYPE_OPTIONS: Array<{ value: KnowledgeCardType; label: string }> = [
  { value: 'qa', label: '问答' },
  { value: 'cloze', label: '填空' },
  { value: 'contrast', label: '对比' },
  { value: 'formula', label: '公式' },
];

const CARD_TYPE_LABELS: Record<KnowledgeCardType, string> = {
  qa: '问答',
  cloze: '填空',
  contrast: '对比',
  formula: '公式',
};

const SRS_STATE_LABELS: Record<SrsState, string> = {
  new: '新卡',
  learning: '学习中',
  review: '复习中',
  relearning: '重学中',
};

const CARD_STATUS_LABELS: Record<KnowledgeCardStatus, string> = {
  draft: '草稿',
  active: '启用',
  suspended: '已暂停',
  archived: '已归档',
};

const STATUS_FILTER_OPTIONS: Array<{ value: DeckStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'new', label: '新卡' },
  { value: 'learning', label: '学习中' },
  { value: 'review', label: '复习中' },
  { value: 'suspended', label: '已暂停' },
  { value: 'archived', label: '已归档' },
];

const DEFAULT_PREFS: SrsPrefs = {
  daily_new_limit: 20,
  daily_review_limit: 200,
  leech_threshold: 6,
  mix_mode: 'interleaved',
};

/** 合并服务端实际章节树与静态大纲，确保零卡时也能浏览大纲并直接建卡 */
function buildMergedSyllabusTree(
  enabledSubjects: string[],
  serverTree: SrsChapterTreeNode[]
): TreeSubjectItem[] {
  const subjectNames = Array.from(
    new Set([
      ...enabledSubjects,
      ...serverTree.map((n) => n.subject).filter(Boolean),
    ])
  );

  // 建立服务端统计索引：subject -> sub_module -> chapter -> node
  const nodeMap = new Map<string, SrsChapterTreeNode>();
  const extraSubModulesBySubj = new Map<string, Set<string>>();
  const extraChaptersBySubjMod = new Map<string, Set<string>>();

  for (const node of serverTree) {
    const key = `${node.subject}\u0000${node.sub_module}\u0000${node.chapter}`;
    nodeMap.set(key, node);

    let subSet = extraSubModulesBySubj.get(node.subject);
    if (!subSet) {
      subSet = new Set<string>();
      extraSubModulesBySubj.set(node.subject, subSet);
    }
    subSet.add(node.sub_module);

    const modKey = `${node.subject}\u0000${node.sub_module}`;
    let chSet = extraChaptersBySubjMod.get(modKey);
    if (!chSet) {
      chSet = new Set<string>();
      extraChaptersBySubjMod.set(modKey, chSet);
    }
    chSet.add(node.chapter);
  }

  return subjectNames.map((subject) => {
    const syllabusGroups = getSyllabusChapters(subject);
    const syllabusModOrder = syllabusGroups.map((g) => g.subModule);
    const syllabusChapByMod = new Map<string, string[]>(
      syllabusGroups.map((g) => [g.subModule, g.chapters])
    );

    const extraMods = Array.from(extraSubModulesBySubj.get(subject) ?? []);
    const allSubModuleNames = Array.from(new Set([...syllabusModOrder, ...extraMods]));

    let subjectTotal = 0;
    let subjectDue = 0;

    const subModules: TreeSubModuleItem[] = allSubModuleNames.map((subModule) => {
      const syllabusChaps = syllabusChapByMod.get(subModule) ?? [];
      const extraChaps = Array.from(
        extraChaptersBySubjMod.get(`${subject}\u0000${subModule}`) ?? []
      );
      const allChapterNames = Array.from(new Set([...syllabusChaps, ...extraChaps]));

      let modTotal = 0;
      let modDue = 0;

      const chapters: TreeChapterItem[] = allChapterNames.map((chapter) => {
        const hit = nodeMap.get(`${subject}\u0000${subModule}\u0000${chapter}`);
        const total = hit?.total ?? 0;
        const due = hit?.due ?? 0;
        modTotal += total;
        modDue += due;
        return {
          chapter,
          total,
          due,
          newCount: hit?.new_count ?? 0,
          leechCount: hit?.leech_count ?? 0,
        };
      });

      subjectTotal += modTotal;
      subjectDue += modDue;

      return {
        subModule,
        total: modTotal,
        due: modDue,
        chapters,
      };
    });

    return {
      subject,
      total: subjectTotal,
      due: subjectDue,
      subModules,
    };
  });
}

function getCombinedSubModulesForSubject(subjectName: string, subjects: SubjectConfig[]): string[] {
  const fromSyllabus = getSubjectSubModules(subjectName);
  const cfg = subjects.find((s) => s.name === subjectName);
  const fromConfig = (cfg?.subModules ?? []).filter((m) => m && m !== '全书综合');
  const merged = Array.from(new Set([...fromSyllabus, ...fromConfig]));
  return merged.length > 0 ? merged : ['全书综合'];
}

export const KnowledgeDeckTab: React.FC<KnowledgeDeckTabProps> = ({
  token,
  subjects,
  materials = [],
  srsReady,
  initialOnlyLeech = false,
  leechJumpSeq = 0,
  searchJumpRequest,
  onNotify,
  onSchemaMissing,
  onGoReview,
  onRecheckSrsReady,
}) => {
  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  // 左侧大纲/章节树选中状态
  const [selectedSubject, setSelectedSubject] = useState<string>('');
  const [selectedSubModule, setSelectedSubModule] = useState<string>('');
  const [selectedChapter, setSelectedChapter] = useState<string>('');
  const [expandedSubjects, setExpandedSubjects] = useState<Record<string, boolean>>({});
  const [expandedSubModules, setExpandedSubModules] = useState<Record<string, boolean>>({});
  const [showMobileTree, setShowMobileTree] = useState<boolean>(false);

  // 搜索与筛选状态
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<DeckStatusFilter>('all');
  const [onlyLeech, setOnlyLeech] = useState<boolean>(initialOnlyLeech);
  const [page, setPage] = useState<number>(1);

  // 从学习分析「顽固卡 Top 5」跳入时，自动激活顽固卡筛选并重置其他限制条件
  useEffect(() => {
    if (leechJumpSeq > 0 && initialOnlyLeech) {
      setOnlyLeech(true);
      setSelectedSubject('');
      setSelectedSubModule('');
      setSelectedChapter('');
      setStatusFilter('all');
      setSearchInput('');
      setDebouncedQuery('');
      setPage(1);
    }
  }, [leechJumpSeq, initialOnlyLeech]);

  // GAP-12：从全局检索跳入卡库时自动填入检索词
  const lastSearchJumpSeqRef = React.useRef<number>(0);
  useEffect(() => {
    if (!searchJumpRequest || searchJumpRequest.seq === lastSearchJumpSeqRef.current) return;
    lastSearchJumpSeqRef.current = searchJumpRequest.seq;
    setOnlyLeech(false);
    setSelectedSubject(searchJumpRequest.subject || '');
    setSelectedSubModule('');
    setSelectedChapter('');
    setStatusFilter('all');
    setSearchInput(searchJumpRequest.query || '');
    setDebouncedQuery(searchJumpRequest.query || '');
    setPage(1);
  }, [searchJumpRequest]);

  // 数据状态
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [listError, setListError] = useState<string>('');
  const [cards, setCards] = useState<KnowledgeCard[]>([]);
  const [totalCardsCount, setTotalCardsCount] = useState<number>(0);
  const [serverTree, setServerTree] = useState<SrsChapterTreeNode[]>([]);
  const [stats, setStats] = useState<SrsStatsResponse | null>(null);
  const [expandedCardIds, setExpandedCardIds] = useState<Record<string, boolean>>({});
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [recheckingSchema, setRecheckingSchema] = useState<boolean>(false);

  // 复习设置面板
  const [prefsOpen, setPrefsOpen] = useState<boolean>(false);
  const [prefsLoading, setPrefsLoading] = useState<boolean>(false);
  const [prefsSaving, setPrefsSaving] = useState<boolean>(false);
  const [prefsForm, setPrefsForm] = useState<SrsPrefs>(DEFAULT_PREFS);

  // 新建/编辑卡片弹窗
  const [cardModalOpen, setCardModalOpen] = useState<boolean>(false);
  const [editingCard, setEditingCard] = useState<KnowledgeCard | null>(null);
  const [cardForm, setCardForm] = useState<CardFormState>(() => ({
    subject: enabledSubjectNames[0] || '408',
    subModule: getCombinedSubModulesForSubject(enabledSubjectNames[0] || '408', subjects)[0] || '全书综合',
    customSubModule: '',
    useCustomSubModule: false,
    chapter: '',
    cardType: 'qa',
    front: '',
    back: '',
    hint: '',
    tagsText: '',
  }));
  const [previewCardLatex, setPreviewCardLatex] = useState<boolean>(false);
  const [savingCard, setSavingCard] = useState<boolean>(false);
  const [cardFormError, setCardFormError] = useState<string>('');

  // 批量导入弹窗（支持 CSV / TSV / Anki .txt / Stepwise JSON 文件拖拽与分片提交）
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [importSubject, setImportSubject] = useState<string>(enabledSubjectNames[0] || '408');
  const [importSubModule, setImportSubModule] = useState<string>('');
  const [importChapter, setImportChapter] = useState<string>('');
  const [importCardType, setImportCardType] = useState<KnowledgeCardType>('qa');
  const [importRawText, setImportRawText] = useState<string>('');
  const [importFormatHint, setImportFormatHint] = useState<'auto' | 'json' | 'delimited'>('auto');
  const [importFileName, setImportFileName] = useState<string>('');
  const [importPreserveProgress, setImportPreserveProgress] = useState<boolean>(true);
  const [importProgressText, setImportProgressText] = useState<string>('');
  const [importDragActive, setImportDragActive] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [importError, setImportError] = useState<string>('');

  // Phase 2A：AI 从教辅章节提炼弹窗
  const [extractModalOpen, setExtractModalOpen] = useState<boolean>(false);

  // Phase 2B：4 种格式导出菜单与 PDF 隐藏容器
  const [exportMenuOpen, setExportMenuOpen] = useState<boolean>(false);
  const [exportAnkiConvertLatex, setExportAnkiConvertLatex] = useState<boolean>(true);
  const [exportIncludeArchived, setExportIncludeArchived] = useState<boolean>(false);
  const [exportingFormat, setExportingFormat] = useState<string>('');
  const [pdfFlashcardsSnapshot, setPdfFlashcardsSnapshot] = useState<KnowledgeCard[] | null>(null);
  const pdfFlashcardsRef = React.useRef<HTMLDivElement>(null);

  // 搜索框防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 默认展开第一个启用科目，方便零卡时立刻看到静态大纲
  useEffect(() => {
    if (enabledSubjectNames.length > 0 && Object.keys(expandedSubjects).length === 0) {
      setExpandedSubjects({ [enabledSubjectNames[0]]: true });
    }
  }, [enabledSubjectNames, expandedSubjects]);

  const loadStats = useCallback(async () => {
    if (!token || !srsReady) return;
    try {
      const res = await fetchSrsStats(token, {
        subject: selectedSubject || undefined,
      });
      setStats(res);
    } catch (err) {
      if (isSrsSchemaMissingError(err)) {
        onSchemaMissing?.();
      }
    }
  }, [token, srsReady, selectedSubject, onSchemaMissing]);

  const loadCards = useCallback(async () => {
    if (!token || !srsReady) {
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setListError('');
    try {
      const isStateFilter =
        statusFilter === 'new' || statusFilter === 'learning' || statusFilter === 'review';

      const serverStatus: KnowledgeCardStatus | 'all' | undefined =
        statusFilter === 'suspended'
          ? 'suspended'
          : statusFilter === 'archived'
          ? 'archived'
          : isStateFilter
          ? 'active'
          : undefined;

      const res = await fetchSrsCards(token, {
        subject: selectedSubject || undefined,
        sub_module: selectedSubModule || undefined,
        chapter: selectedChapter || undefined,
        status: serverStatus,
        isLeech: onlyLeech ? true : undefined,
        q: debouncedQuery || undefined,
        page: isStateFilter ? 1 : page,
        pageSize: isStateFilter ? 100 : PAGE_SIZE,
      });

      setServerTree(res.tree || []);

      if (isStateFilter) {
        const matched = (res.cards || []).filter((c) => {
          if (statusFilter === 'new') return c.srs_state === 'new';
          if (statusFilter === 'learning') {
            return c.srs_state === 'learning' || c.srs_state === 'relearning';
          }
          return c.srs_state === 'review';
        });
        const start = (page - 1) * PAGE_SIZE;
        setCards(matched.slice(start, start + PAGE_SIZE));
        setTotalCardsCount(matched.length);
      } else {
        setCards(res.cards || []);
        setTotalCardsCount(res.total ?? (res.cards || []).length);
      }
    } catch (err) {
      if (isSrsSchemaMissingError(err)) {
        onSchemaMissing?.();
        return;
      }
      setListError(err instanceof Error ? err.message : '加载记忆卡列表失败');
    } finally {
      setLoadingList(false);
    }
  }, [
    token,
    srsReady,
    selectedSubject,
    selectedSubModule,
    selectedChapter,
    statusFilter,
    onlyLeech,
    debouncedQuery,
    page,
    onSchemaMissing,
  ]);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const loadPrefs = useCallback(async () => {
    if (!token || !srsReady) return;
    setPrefsLoading(true);
    try {
      const res = await fetchSrsPrefs(token);
      if (res.prefs) {
        setPrefsForm({
          daily_new_limit: res.prefs.daily_new_limit,
          daily_review_limit: res.prefs.daily_review_limit,
          leech_threshold: res.prefs.leech_threshold,
          mix_mode: res.prefs.mix_mode ?? 'interleaved',
        });
      }
    } catch (err) {
      if (isSrsSchemaMissingError(err)) {
        onSchemaMissing?.();
      } else {
        onNotify?.('error', err instanceof Error ? err.message : '读取复习设置失败');
      }
    } finally {
      setPrefsLoading(false);
    }
  }, [token, srsReady, onNotify, onSchemaMissing]);

  const handleTogglePrefs = () => {
    const nextOpen = !prefsOpen;
    setPrefsOpen(nextOpen);
    if (nextOpen) {
      void loadPrefs();
    }
  };

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrefsSaving(true);
    try {
      const res = await saveSrsPrefs(token, {
        daily_new_limit: Math.max(0, Math.min(200, Math.round(prefsForm.daily_new_limit))),
        daily_review_limit: Math.max(1, Math.min(1000, Math.round(prefsForm.daily_review_limit))),
        leech_threshold: Math.max(2, Math.min(20, Math.round(prefsForm.leech_threshold))),
        mix_mode: prefsForm.mix_mode === 'sequential' ? 'sequential' : 'interleaved',
      });
      if (res.prefs) {
        setPrefsForm(res.prefs);
      }
      onNotify?.('success', '已保存 SRS 复习设置');
      setPrefsOpen(false);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '保存复习设置失败');
    } finally {
      setPrefsSaving(false);
    }
  };

  const mergedTree = useMemo(
    () => buildMergedSyllabusTree(enabledSubjectNames, serverTree),
    [enabledSubjectNames, serverTree]
  );

  // 可选科目列表（包含启用科目 + 静态大纲中的常见科目如「政治」）
  const modalSubjectOptions = useMemo(() => {
    const base = [...enabledSubjectNames];
    if (!base.includes('政治')) base.push('政治');
    if (editingCard?.subject && !base.includes(editingCard.subject)) {
      base.unshift(editingCard.subject);
    }
    return Array.from(new Set(base));
  }, [enabledSubjectNames, editingCard?.subject]);

  const modalSubModuleOptions = useMemo(
    () => getCombinedSubModulesForSubject(cardForm.subject, subjects),
    [cardForm.subject, subjects]
  );

  const modalChapterSuggestions = useMemo(() => {
    const activeMod = cardForm.useCustomSubModule
      ? cardForm.customSubModule.trim()
      : cardForm.subModule;
    return getChaptersForSubModule(cardForm.subject, activeMod);
  }, [cardForm.subject, cardForm.subModule, cardForm.customSubModule, cardForm.useCustomSubModule]);

  const openCreateModal = () => {
    const defaultSubj = selectedSubject || enabledSubjectNames[0] || '408';
    const mods = getCombinedSubModulesForSubject(defaultSubj, subjects);
    const defaultMod = selectedSubModule || mods[0] || '全书综合';
    const isInMods = mods.includes(defaultMod);
    const defaultChaps = getChaptersForSubModule(defaultSubj, defaultMod);

    setEditingCard(null);
    setCardFormError('');
    setPreviewCardLatex(false);
    setCardForm({
      subject: defaultSubj,
      subModule: isInMods ? defaultMod : mods[0] || '全书综合',
      customSubModule: isInMods ? '' : defaultMod,
      useCustomSubModule: !isInMods && Boolean(defaultMod),
      chapter: selectedChapter || defaultChaps[0] || '',
      cardType: 'qa',
      front: '',
      back: '',
      hint: '',
      tagsText: '',
    });
    setCardModalOpen(true);
  };

  const openEditModal = (card: KnowledgeCard) => {
    const mods = getCombinedSubModulesForSubject(card.subject, subjects);
    const isInMods = mods.includes(card.sub_module);

    setEditingCard(card);
    setCardFormError('');
    setPreviewCardLatex(false);
    setCardForm({
      subject: card.subject,
      subModule: isInMods ? card.sub_module : mods[0] || '全书综合',
      customSubModule: isInMods ? '' : card.sub_module,
      useCustomSubModule: !isInMods,
      chapter: card.chapter === '未分章节' ? '' : card.chapter,
      cardType: card.card_type,
      front: card.front,
      back: card.back,
      hint: card.hint || '',
      tagsText: card.tags.join(', '),
    });
    setCardModalOpen(true);
  };

  const handleCardFormSubjectChange = (nextSubj: string) => {
    const mods = getCombinedSubModulesForSubject(nextSubj, subjects);
    const firstMod = mods[0] || '全书综合';
    const firstChaps = getChaptersForSubModule(nextSubj, firstMod);
    setCardForm((prev) => ({
      ...prev,
      subject: nextSubj,
      subModule: firstMod,
      customSubModule: '',
      useCustomSubModule: false,
      chapter: firstChaps[0] || '',
    }));
  };

  const handleSubmitCardForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const front = cardForm.front.trim();
    const back = cardForm.back.trim();
    if (!front || !back) {
      setCardFormError('正面题干和背面答案均为必填项。');
      return;
    }

    const resolvedSubModule = cardForm.useCustomSubModule
      ? cardForm.customSubModule.trim() || '全书综合'
      : cardForm.subModule.trim() || '全书综合';
    const resolvedChapter = cardForm.chapter.trim() || '未分章节';
    const tags = parseTagsString(cardForm.tagsText);

    setSavingCard(true);
    setCardFormError('');
    try {
      if (editingCard) {
        await updateSrsCard(token, editingCard.id, {
          sub_module: resolvedSubModule,
          chapter: resolvedChapter,
          card_type: cardForm.cardType,
          front,
          back,
          hint: cardForm.hint.trim(),
          tags,
        });
        onNotify?.('success', '已保存卡片修改');
      } else {
        const res = await createSrsCard(token, {
          subject: cardForm.subject,
          sub_module: resolvedSubModule,
          chapter: resolvedChapter,
          card_type: cardForm.cardType,
          front,
          back,
          hint: cardForm.hint.trim(),
          tags,
          source_type: 'manual',
        });
        if (res.created > 0) {
          onNotify?.('success', '已创建记忆卡');
        } else {
          onNotify?.('success', '相同内容的记忆卡已存在（已跳过）');
        }
      }
      setCardModalOpen(false);
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      setCardFormError(err instanceof Error ? err.message : '保存记忆卡失败');
    } finally {
      setSavingCard(false);
    }
  };

  // 批量导入实时预览解析（自动识别 JSON / CSV / TSV / Anki .txt 并统计冲突/异常行）
  const isJsonImportMode = useMemo(() => {
    if (importFormatHint === 'json') return true;
    if (importFormatHint === 'delimited') return false;
    const trimmed = importRawText.trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
  }, [importFormatHint, importRawText]);

  const parsedJsonPreview = useMemo(() => {
    if (!isJsonImportMode) return null;
    return parseSrsJsonImportText(importRawText, {
      subject: importSubject,
      sub_module: importSubModule.trim() || undefined,
      chapter: importChapter.trim() || undefined,
      card_type: importCardType,
    });
  }, [
    isJsonImportMode,
    importRawText,
    importSubject,
    importSubModule,
    importChapter,
    importCardType,
  ]);

  const parsedBatchPreview = useMemo(() => {
    if (isJsonImportMode) {
      return { cards: [], skippedRows: 0, warnings: [] };
    }
    return parseBatchCardsText(importRawText, {
      subject: importSubject,
      sub_module: importSubModule.trim() || undefined,
      chapter: importChapter.trim() || undefined,
      card_type: importCardType,
    });
  }, [
    isJsonImportMode,
    importRawText,
    importSubject,
    importSubModule,
    importChapter,
    importCardType,
  ]);

  const effectiveImportCount = isJsonImportMode
    ? parsedJsonPreview?.cards.length ?? 0
    : parsedBatchPreview.cards.length;

  const openImportModal = () => {
    const defaultSubj = selectedSubject || enabledSubjectNames[0] || '408';
    const mods = getCombinedSubModulesForSubject(defaultSubj, subjects);
    setImportSubject(defaultSubj);
    setImportSubModule(selectedSubModule || mods[0] || '');
    setImportChapter(selectedChapter || '');
    setImportCardType('qa');
    setImportFormatHint('auto');
    setImportFileName('');
    setImportProgressText('');
    setImportError('');
    setImportModalOpen(true);
  };

  const handleImportFileRead = async (file: File) => {
    setImportError('');
    if (!/\.(csv|tsv|txt|json)$/i.test(file.name)) {
      setImportError('仅支持 .csv、.tsv、.txt（Anki 制表符）或 .json（Stepwise 备份）文件。');
      return;
    }
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportRawText(text);
      if (/\.json$/i.test(file.name)) {
        setImportFormatHint('json');
      } else {
        setImportFormatHint('delimited');
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '读取导入文件失败');
    }
  };

  const handleSubmitBatchImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (effectiveImportCount === 0) {
      setImportError('未解析到有效的卡片数据，请检查文件内容或至少包含正面与背面两列。');
      return;
    }

    setImporting(true);
    setImportError('');
    setImportProgressText(
      effectiveImportCount > 200 ? `准备分片导入（共 ${effectiveImportCount} 张）...` : ''
    );
    try {
      if (isJsonImportMode && parsedJsonPreview) {
        const res = await importSrsCardsJsonChunked(
          token,
          parsedJsonPreview.cards as unknown as Array<Record<string, unknown>>,
          importPreserveProgress,
          (done, total) => setImportProgressText(`正在分片导入 ${done}/${total} 张...`)
        );
        onNotify?.(
          'success',
          `JSON 导入完成：新建 ${res.created} 张，跳过重复 ${res.skipped} 张${
            res.errorCount > 0 ? `，校验失败 ${res.errorCount} 张` : ''
          }`
        );
      } else {
        const res = await batchCreateSrsCardsChunked(
          token,
          parsedBatchPreview.cards,
          (done, total) => setImportProgressText(`正在分片导入 ${done}/${total} 张...`)
        );
        onNotify?.('success', `新建 ${res.created} 张，跳过重复 ${res.skipped} 张`);
      }
      setImportRawText('');
      setImportFileName('');
      setImportProgressText('');
      setImportModalOpen(false);
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setImporting(false);
      setImportProgressText('');
    }
  };

  const handleExportCards = async (format: 'json' | 'csv' | 'anki' | 'pdf') => {
    setExportingFormat(format);
    try {
      const res = await exportSrsCards(token, {
        subject: selectedSubject || undefined,
        sub_module: selectedSubModule || undefined,
        chapter: selectedChapter || undefined,
        includeArchived: exportIncludeArchived,
      });
      const list = res.cards || [];
      if (list.length === 0) {
        onNotify?.('error', '当前筛选条件下没有可导出的记忆卡。');
        return;
      }

      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const scopeTag = [selectedSubject, selectedSubModule].filter(Boolean).join('_') || '全库';

      if (format === 'json') {
        triggerTextFileDownload(
          formatSrsCardsAsJson(list),
          `Stepwise_记忆卡备份_${scopeTag}_${dateStr}.json`,
          'application/json;charset=utf-8'
        );
        onNotify?.('success', `已导出 ${list.length} 张记忆卡 JSON 完整备份（含 SRS 进度）`);
      } else if (format === 'csv') {
        triggerTextFileDownload(
          formatSrsCardsAsCsv(list),
          `Stepwise_记忆卡_${scopeTag}_${dateStr}.csv`,
          'text/csv;charset=utf-8'
        );
        onNotify?.('success', `已导出 ${list.length} 张记忆卡 CSV（Excel UTF-8 BOM）`);
      } else if (format === 'anki') {
        triggerTextFileDownload(
          formatSrsCardsAsAnkiTsv(list, { convertLatex: exportAnkiConvertLatex }),
          `Stepwise_Anki导入_${scopeTag}_${dateStr}.txt`,
          'text/plain;charset=utf-8'
        );
        onNotify?.('success', `已导出 ${list.length} 张 Anki 制表符文件（Front/Back/Tags）`);
      } else {
        setPdfFlashcardsSnapshot(list.slice(0, 300));
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
        if (!pdfFlashcardsRef.current) {
          throw new Error('速记卡 PDF 容器未就绪，请重试。');
        }
        const { exportExamElementToPdf } = await import('../lib/pdfExport');
        const pdfRes = await exportExamElementToPdf(pdfFlashcardsRef.current, {
          filename: `Stepwise_A4速记卡_${scopeTag}_${dateStr}`,
          headerText: `Stepwise 知识点速记卡 · ${scopeTag}`,
        });
        onNotify?.(
          'success',
          `已导出 A4 速记卡 PDF（共 ${Math.min(list.length, 300)} 张，${pdfRes.pageCount} 页）`
        );
        setPdfFlashcardsSnapshot(null);
      }
      setExportMenuOpen(false);
    } catch (err) {
      setPdfFlashcardsSnapshot(null);
      onNotify?.('error', err instanceof Error ? err.message : '导出记忆卡失败');
    } finally {
      setExportingFormat('');
    }
  };

  // 单卡操作：暂停/恢复、归档/恢复、重置进度、删除
  const handleToggleSuspend = async (card: KnowledgeCard) => {
    const nextStatus = card.card_status === 'suspended' ? 'active' : 'suspended';
    setBusyCardId(card.id);
    try {
      await updateSrsCard(token, card.id, { card_status: nextStatus });
      onNotify?.('success', nextStatus === 'suspended' ? '已暂停该记忆卡' : '已恢复该记忆卡');
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '更新卡片状态失败');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleToggleArchive = async (card: KnowledgeCard) => {
    const nextStatus = card.card_status === 'archived' ? 'active' : 'archived';
    setBusyCardId(card.id);
    try {
      await updateSrsCard(token, card.id, { card_status: nextStatus });
      onNotify?.('success', nextStatus === 'archived' ? '已归档该记忆卡' : '已从归档恢复');
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '归档操作失败');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleResetProgress = async (card: KnowledgeCard) => {
    if (!window.confirm('确定要重置该卡片的学习进度吗？间隔、熟练度与遗忘次数将恢复为新卡初始状态。')) {
      return;
    }
    setBusyCardId(card.id);
    try {
      await updateSrsCard(token, card.id, { resetProgress: true });
      onNotify?.('success', '已重置该记忆卡的学习进度');
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '重置进度失败');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleDeleteCard = async (card: KnowledgeCard) => {
    if (!window.confirm('确定要永久删除该记忆卡及其复习历史记录吗？此操作不可撤销。')) {
      return;
    }
    setBusyCardId(card.id);
    try {
      await deleteSrsCard(token, card.id);
      onNotify?.('success', '已删除该记忆卡');
      await Promise.all([loadCards(), loadStats()]);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '删除记忆卡失败');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleRecheck = async () => {
    setRecheckingSchema(true);
    try {
      if (onRecheckSrsReady) {
        await onRecheckSrsReady();
      } else {
        const res = await fetch('/api/public-config?fresh=1', {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (res.ok) {
          const data = (await res.json()) as { srsReady?: boolean };
          if (data.srsReady) {
            onNotify?.('success', 'SRS 数据表已就绪，请刷新页面进入卡库。');
          } else {
            onNotify?.('error', 'SRS 数据表仍未就绪，请检查迁移脚本。');
          }
        }
      }
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '重新检测 SRS 状态失败');
    } finally {
      setRecheckingSchema(false);
    }
  };

  if (!srsReady) {
    return (
      <section className="academic-card rounded-2xl p-6 space-y-4 max-w-2xl mx-auto">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              SRS 数据表未就绪
            </h2>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              知识点记忆卡库需要初始化对应表结构，请前往 Supabase Dashboard → SQL Editor 执行迁移{' '}
              <code className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] font-mono text-[11px]">
                20261225_srs_phase1.sql
              </code>{' '}
              后，点击下方按钮重新检测。
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={recheckingSchema}
            onClick={() => void handleRecheck()}
            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
          >
            {recheckingSchema ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            重新检测
          </button>
        </div>
      </section>
    );
  }

  const totalPages = Math.max(1, Math.ceil(totalCardsCount / PAGE_SIZE));
  const retention7dText =
    stats?.retention7d !== null && stats?.retention7d !== undefined
      ? `${Math.round(stats.retention7d * 100)}%`
      : '暂无样本';

  return (
    <div className="space-y-5">
      {/* 顶部统计小卡 */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="academic-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">总记忆卡</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
            {stats?.totalCards ?? 0}
          </div>
        </div>
        <div className="academic-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">成熟卡（≥21天）</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {stats?.matureCards ?? 0}
          </div>
        </div>
        <div className="academic-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">顽固卡（Leech）</div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {stats?.leechCards ?? 0}
          </div>
        </div>
        <div className="academic-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">今日到期</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {stats?.dueToday ?? 0}
          </div>
        </div>
        <div className="col-span-2 sm:col-span-1 academic-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">7 天保持率</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[var(--accent-text)]">
            {retention7dText}
          </div>
        </div>
      </section>

      {/* 顶部操作条 + 可折叠复习设置面板 */}
      <section className="academic-card rounded-2xl p-4 sm:px-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openCreateModal}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              新建卡片
            </button>
            <button
              type="button"
              onClick={() => setExtractModalOpen(true)}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              从教辅 AI 提炼
            </button>
            <button
              type="button"
              onClick={openImportModal}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              批量导入
            </button>
            <div className="relative">
              <button
                type="button"
                disabled={Boolean(exportingFormat)}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {exportingFormat ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                )}
                {exportingFormat ? '导出中...' : '导出卡库'}
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
              </button>
              {exportMenuOpen && (
                <div className="absolute left-0 top-11 z-30 w-64 academic-card rounded-xl p-2.5 space-y-1.5 shadow-lg">
                  <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    导出范围：{selectedSubject || '全部科目'}
                    {selectedSubModule ? ` / ${selectedSubModule}` : ''}
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportCards('json')}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] flex items-center justify-between gap-2"
                  >
                    <span>Stepwise JSON 备份</span>
                    <span className="text-[10px] text-[var(--text-muted)]">含 SRS 进度</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportCards('csv')}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] flex items-center justify-between gap-2"
                  >
                    <span>标准 CSV 表格</span>
                    <span className="text-[10px] text-[var(--text-muted)]">Excel 兼容</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportCards('anki')}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] flex items-center justify-between gap-2"
                  >
                    <span>Anki 制表符 .txt</span>
                    <span className="text-[10px] text-[var(--text-muted)]">Front/Back/Tags</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportCards('pdf')}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] flex items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <FileDown className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      A4 速记卡 PDF
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">双列打印</span>
                  </button>
                  <div className="pt-1.5 border-t border-[var(--border-subtle)] px-2 space-y-1.5 text-[11px] text-[var(--text-secondary)]">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportAnkiConvertLatex}
                        onChange={(e) => setExportAnkiConvertLatex(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      <span>Anki 转换 $...$ 为 MathJax</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportIncludeArchived}
                        onChange={(e) => setExportIncludeArchived(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      <span>包含已归档卡片</span>
                    </label>
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleTogglePrefs}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                prefsOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              复习设置
            </button>
            <button
              type="button"
              onClick={() => setShowMobileTree((v) => !v)}
              className="lg:hidden min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5"
            >
              <FolderTree className="w-3.5 h-3.5" />
              {showMobileTree ? '收起大纲树' : '章节大纲树'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {onGoReview && (
              <button
                type="button"
                onClick={onGoReview}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Layers className="w-3.5 h-3.5" />
                去翻卡复习
              </button>
            )}
          </div>
        </div>

        {/* 复习设置小面板 */}
        {prefsOpen && (
          <form
            onSubmit={handleSavePrefs}
            className="pt-3.5 border-t border-[var(--border-subtle)] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                SRS 每日限额与调度偏好
              </span>
              {prefsLoading && (
                <span className="text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  读取中...
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                  每日新卡上限（0~200）
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={prefsForm.daily_new_limit}
                  onChange={(e) =>
                    setPrefsForm((prev) => ({
                      ...prev,
                      daily_new_limit: Number(e.target.value) || 0,
                    }))
                  }
                  className="w-full px-3 py-1.5 text-xs academic-input rounded-xl font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                  每日复习上限（1~1000）
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={prefsForm.daily_review_limit}
                  onChange={(e) =>
                    setPrefsForm((prev) => ({
                      ...prev,
                      daily_review_limit: Number(e.target.value) || 1,
                    }))
                  }
                  className="w-full px-3 py-1.5 text-xs academic-input rounded-xl font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                  顽固卡遗忘阈值（2~20）
                </label>
                <input
                  type="number"
                  min={2}
                  max={20}
                  value={prefsForm.leech_threshold}
                  onChange={(e) =>
                    setPrefsForm((prev) => ({
                      ...prev,
                      leech_threshold: Number(e.target.value) || 6,
                    }))
                  }
                  className="w-full px-3 py-1.5 text-xs academic-input rounded-xl font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                  新旧卡混排方式
                </label>
                <select
                  value={prefsForm.mix_mode ?? 'interleaved'}
                  onChange={(e) =>
                    setPrefsForm((prev) => ({
                      ...prev,
                      mix_mode: e.target.value as 'interleaved' | 'sequential',
                    }))
                  }
                  className="w-full px-3 py-1.5 text-xs academic-input rounded-xl"
                >
                  <option value="interleaved">智能穿插（推荐）</option>
                  <option value="sequential">先复习卡、后新卡</option>
                </select>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPrefsOpen(false)}
                className="px-3 py-1.5 text-xs rounded-xl border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                收起
              </button>
              <button
                type="submit"
                disabled={prefsSaving}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {prefsSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                保存设置
              </button>
            </div>
          </form>
        )}
      </section>

      {/* 主体两栏：左章节大纲树 + 右卡库检索列表 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* 左侧：科目 -> 子模块 -> 章节树 */}
        <aside
          className={`lg:col-span-4 xl:col-span-3 academic-card rounded-2xl p-4 space-y-3 ${
            showMobileTree ? 'block' : 'hidden lg:block'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
            <div className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              科目与章节大纲
            </div>
            {(selectedSubject || selectedSubModule || selectedChapter) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedSubject('');
                  setSelectedSubModule('');
                  setSelectedChapter('');
                  setPage(1);
                }}
                className="text-[11px] text-[var(--accent-text)] hover:underline"
              >
                查看全部
              </button>
            )}
          </div>

          <div className="space-y-1.5 max-h-[620px] overflow-y-auto pr-1">
            <button
              type="button"
              onClick={() => {
                setSelectedSubject('');
                setSelectedSubModule('');
                setSelectedChapter('');
                setPage(1);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs transition-colors ${
                !selectedSubject
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>全部科目</span>
              <span className="font-mono tabular-nums text-[11px]">
                {serverTree.reduce((sum, n) => sum + n.total, 0)}
              </span>
            </button>

            {mergedTree.map((subjItem) => {
              const isSubjExpanded = Boolean(expandedSubjects[subjItem.subject]);
              const isSubjSelected =
                selectedSubject === subjItem.subject && !selectedSubModule && !selectedChapter;

              return (
                <div key={subjItem.subject} className="space-y-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedSubjects((prev) => ({
                          ...prev,
                          [subjItem.subject]: !prev[subjItem.subject],
                        }))
                      }
                      aria-label={`展开或折叠${subjItem.subject}`}
                      className="p-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] shrink-0"
                    >
                      {isSubjExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSubject(subjItem.subject);
                        setSelectedSubModule('');
                        setSelectedChapter('');
                        setExpandedSubjects((prev) => ({ ...prev, [subjItem.subject]: true }));
                        setPage(1);
                      }}
                      className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl text-xs transition-colors ${
                        isSubjSelected
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)] font-medium'
                      }`}
                    >
                      <span className="truncate">{subjItem.subject}</span>
                      <span className="flex items-center gap-1 shrink-0 font-mono tabular-nums text-[11px]">
                        {subjItem.due > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                            {subjItem.due}
                          </span>
                        )}
                        <span className="text-[var(--text-muted)]">{subjItem.total}</span>
                      </span>
                    </button>
                  </div>

                  {isSubjExpanded && (
                    <div className="pl-5 space-y-1">
                      {subjItem.subModules.map((modItem) => {
                        const modKey = `${subjItem.subject}::${modItem.subModule}`;
                        const isModExpanded = Boolean(expandedSubModules[modKey]);
                        const isModSelected =
                          selectedSubject === subjItem.subject &&
                          selectedSubModule === modItem.subModule &&
                          !selectedChapter;

                        return (
                          <div key={modKey} className="space-y-0.5">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSubModules((prev) => ({
                                    ...prev,
                                    [modKey]: !prev[modKey],
                                  }))
                                }
                                aria-label={`展开或折叠${modItem.subModule}`}
                                className="p-0.5 rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] shrink-0"
                              >
                                {isModExpanded ? (
                                  <ChevronDown className="w-3 h-3" />
                                ) : (
                                  <ChevronRight className="w-3 h-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedSubject(subjItem.subject);
                                  setSelectedSubModule(modItem.subModule);
                                  setSelectedChapter('');
                                  setExpandedSubModules((prev) => ({ ...prev, [modKey]: true }));
                                  setPage(1);
                                }}
                                className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] transition-colors ${
                                  isModSelected
                                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                <span className="truncate">{modItem.subModule}</span>
                                <span className="font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                                  {modItem.total}
                                </span>
                              </button>
                            </div>

                            {isModExpanded && (
                              <div className="pl-5 space-y-0.5">
                                {modItem.chapters.map((chItem) => {
                                  const isChapSelected =
                                    selectedSubject === subjItem.subject &&
                                    selectedSubModule === modItem.subModule &&
                                    selectedChapter === chItem.chapter;
                                  return (
                                    <button
                                      key={chItem.chapter}
                                      type="button"
                                      onClick={() => {
                                        setSelectedSubject(subjItem.subject);
                                        setSelectedSubModule(modItem.subModule);
                                        setSelectedChapter(chItem.chapter);
                                        setPage(1);
                                      }}
                                      className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] transition-colors ${
                                        isChapSelected
                                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                      }`}
                                    >
                                      <span className="truncate">{chItem.chapter}</span>
                                      <span className="font-mono tabular-nums shrink-0">
                                        {chItem.total}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* 右侧：搜索筛选 + 卡片列表 + 分页 */}
        <section className="lg:col-span-8 xl:col-span-9 space-y-4">
          {/* 搜索与状态筛选栏 */}
          <div className="academic-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="搜索卡片正面、背面或标签…"
                  aria-label="搜索记忆卡"
                  className="w-full pl-8.5 pr-8 py-2 text-xs academic-input rounded-xl"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    aria-label="清空搜索"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setOnlyLeech((v) => !v);
                  setPage(1);
                }}
                className={`min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                  onlyLeech
                    ? 'border-rose-500/45 bg-rose-500/12 text-rose-700 dark:text-rose-300 font-semibold'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                只看顽固卡
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                {STATUS_FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setStatusFilter(opt.value);
                      setPage(1);
                    }}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-lg transition-all whitespace-nowrap ${
                      statusFilter === opt.value
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {(selectedSubject || selectedSubModule || selectedChapter) && (
                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                  <span>当前筛选：</span>
                  <span className="font-medium text-[var(--text-primary)]">
                    {[selectedSubject, selectedSubModule, selectedChapter]
                      .filter(Boolean)
                      .join(' / ')}
                  </span>
                </div>
              )}
            </div>
          </div>

          {listError && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
              {listError}
            </div>
          )}

          {/* 卡片列表主体 */}
          {loadingList ? (
            <div className="academic-card rounded-2xl p-10 flex items-center justify-center gap-2.5 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>正在加载记忆卡列表...</span>
            </div>
          ) : cards.length === 0 ? (
            <div className="academic-card rounded-2xl p-10 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <Layers className="w-6 h-6" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  当前条件下暂无记忆卡
                </h3>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  无需上传资料即可直接新建知识点卡片、粘贴 CSV/TSV 批量导入，也可以在错题本或查漏补缺中一键转卡。
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建第一张卡片
                </button>
                <button
                  type="button"
                  onClick={openImportModal}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  批量导入
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {cards.map((card) => {
                const isExpanded = Boolean(expandedCardIds[card.id]);
                const isBusy = busyCardId === card.id;
                const frontPreview =
                  card.front.length > 160 && !isExpanded
                    ? `${card.front.slice(0, 160)}…`
                    : card.front;

                return (
                  <article
                    key={card.id}
                    className="academic-card rounded-2xl p-4 sm:p-5 space-y-3 transition-all"
                  >
                    {/* 顶部元信息与操作按钮 */}
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className={`font-medium px-2 py-0.5 rounded-md border ${
                            getSubjectColorStyle(card.subject, subjects).badge
                          }`}
                        >
                          {card.subject}
                        </span>
                        <span className="text-[var(--text-secondary)] inline-flex items-center gap-1">
                          <BookOpen className="w-3 h-3 text-[var(--text-muted)]" />
                          {card.sub_module}
                          {card.chapter ? ` · ${card.chapter}` : ''}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          {CARD_TYPE_LABELS[card.card_type] || '问答'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded font-medium ${
                            card.srs_state === 'new'
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                              : card.srs_state === 'review'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {SRS_STATE_LABELS[card.srs_state]}
                        </span>
                        {card.card_status !== 'active' && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-500/15 text-[var(--text-muted)] font-medium">
                            {CARD_STATUS_LABELS[card.card_status]}
                          </span>
                        )}
                        {card.is_leech && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 font-semibold">
                            <Flame className="w-3 h-3" />
                            顽固卡
                          </span>
                        )}
                      </div>

                      {/* 行内操作按钮 */}
                      <div className="flex flex-wrap items-center gap-1 shrink-0">
                        {isBusy && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] mr-1" />
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCardIds((prev) => ({
                              ...prev,
                              [card.id]: !prev[card.id],
                            }))
                          }
                          title={isExpanded ? '收起背面答案' : '展开查看背面答案'}
                          className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                        >
                          <Eye className="w-3 h-3" />
                          {isExpanded ? '收起' : '答案'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditModal(card)}
                          title="编辑卡片"
                          className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Edit3 className="w-3 h-3" />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || card.card_status === 'archived'}
                          onClick={() => void handleToggleSuspend(card)}
                          title={card.card_status === 'suspended' ? '恢复卡片' : '暂停卡片'}
                          className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          {card.card_status === 'suspended' ? (
                            <>
                              <PlayCircle className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                              恢复
                            </>
                          ) : (
                            <>
                              <PauseCircle className="w-3 h-3" />
                              暂停
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleArchive(card)}
                          title={card.card_status === 'archived' ? '取消归档' : '归档卡片'}
                          className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Archive className="w-3 h-3" />
                          {card.card_status === 'archived' ? '解档' : '归档'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleResetProgress(card)}
                          title="重置学习进度"
                          className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-amber-700 dark:hover:text-amber-300 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          重置
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteCard(card)}
                          title="删除卡片"
                          aria-label="删除卡片"
                          className="p-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-red-600 hover:border-red-500/35 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 正面摘要 */}
                    <div className="text-sm text-[var(--text-primary)]">
                      <MathText content={frontPreview} className="text-sm" />
                    </div>

                    {/* 展开的背面答案 */}
                    {isExpanded && (
                      <div className="p-3.5 rounded-xl academic-subtle space-y-2">
                        <div className="text-[11px] font-semibold text-[var(--accent-text)]">
                          背面答案
                        </div>
                        <MathText content={card.back} className="text-xs sm:text-sm" />
                        {card.hint && (
                          <div className="text-[11px] text-[var(--text-muted)] pt-1.5 border-t border-[var(--border-subtle)]">
                            提示：{card.hint}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 底部调度参数与标签 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                      <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                        <span>间隔 {card.interval_days} 天</span>
                        <span>到期 {card.due_date}</span>
                        <span>Ease {card.ease_factor.toFixed(2)}</span>
                        <span>遗忘 {card.lapses} 次</span>
                      </div>
                      {card.tags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <Tag className="w-3 h-3" />
                          {card.tags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}

              {/* 分页栏 */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-[var(--text-secondary)]">
                <span className="tabular-nums">
                  共 <strong className="text-[var(--text-primary)]">{totalCardsCount}</strong> 张 · 第{' '}
                  <strong className="text-[var(--text-primary)]">{page}</strong> / {totalPages} 页
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1 || loadingList}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="min-h-[34px] px-3 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages || loadingList}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="min-h-[34px] px-3 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    下一页
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 新建 / 编辑卡片弹窗 */}
      {cardModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center px-4 py-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={editingCard ? '编辑记忆卡' : '新建记忆卡'}
        >
          <div className="academic-card rounded-2xl max-w-2xl w-full p-5 sm:p-6 space-y-4 my-auto max-h-full overflow-y-auto">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {editingCard ? '编辑知识点记忆卡' : '新建知识点记忆卡'}
              </h3>
              <button
                type="button"
                onClick={() => setCardModalOpen(false)}
                aria-label="关闭弹窗"
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitCardForm} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">科目</label>
                  <select
                    value={cardForm.subject}
                    disabled={Boolean(editingCard)}
                    onChange={(e) => handleCardFormSubjectChange(e.target.value)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl disabled:opacity-60"
                  >
                    {modalSubjectOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    所属模块（sub_module）
                  </label>
                  {cardForm.useCustomSubModule ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={cardForm.customSubModule}
                        onChange={(e) =>
                          setCardForm((prev) => ({ ...prev, customSubModule: e.target.value }))
                        }
                        placeholder="输入自定义模块名"
                        className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setCardForm((prev) => ({
                            ...prev,
                            useCustomSubModule: false,
                            customSubModule: '',
                          }))
                        }
                        className="px-2 py-2 text-[11px] rounded-xl border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
                      >
                        选大纲
                      </button>
                    </div>
                  ) : (
                    <select
                      value={cardForm.subModule}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setCardForm((prev) => ({
                            ...prev,
                            useCustomSubModule: true,
                            customSubModule: '',
                          }));
                        } else {
                          const nextMod = e.target.value;
                          const chaps = getChaptersForSubModule(cardForm.subject, nextMod);
                          setCardForm((prev) => ({
                            ...prev,
                            subModule: nextMod,
                            chapter: chaps[0] || prev.chapter,
                          }));
                        }
                      }}
                      className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                    >
                      {modalSubModuleOptions.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      <option value="__custom__">+ 手动填写其他模块…</option>
                    </select>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">卡片类型</label>
                  <select
                    value={cardForm.cardType}
                    onChange={(e) =>
                      setCardForm((prev) => ({
                        ...prev,
                        cardType: e.target.value as KnowledgeCardType,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {CARD_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  所属章节（可直接手填或点选下方大纲章节）
                </label>
                <input
                  type="text"
                  value={cardForm.chapter}
                  onChange={(e) => setCardForm((prev) => ({ ...prev, chapter: e.target.value }))}
                  placeholder="例如：树与二叉树 / 一元函数微分学"
                  className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                />
                {modalChapterSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {modalChapterSuggestions.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setCardForm((prev) => ({ ...prev, chapter: ch }))}
                        className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors ${
                          cardForm.chapter === ch
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    正面题干（支持 LaTeX 公式与 Markdown 代码块）
                  </label>
                  <button
                    type="button"
                    onClick={() => setPreviewCardLatex((v) => !v)}
                    className="text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    {previewCardLatex ? '关闭预览' : '预览公式渲染'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  required
                  value={cardForm.front}
                  onChange={(e) => setCardForm((prev) => ({ ...prev, front: e.target.value }))}
                  placeholder="例如：写出 KMP 算法中 next 数组的定义，并说明其时间复杂度为何为 $O(m+n)$？"
                  className="w-full px-3.5 py-2.5 text-xs academic-input rounded-xl leading-relaxed"
                />
                {previewCardLatex && cardForm.front.trim() && (
                  <div className="p-3 rounded-xl academic-subtle">
                    <MathText content={cardForm.front} className="text-xs" />
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  背面答案与解析要点
                </label>
                <textarea
                  rows={4}
                  required
                  value={cardForm.back}
                  onChange={(e) => setCardForm((prev) => ({ ...prev, back: e.target.value }))}
                  placeholder="填写精炼结论、推导步骤、边界条件或记忆口诀…"
                  className="w-full px-3.5 py-2.5 text-xs academic-input rounded-xl leading-relaxed"
                />
                {previewCardLatex && cardForm.back.trim() && (
                  <div className="p-3 rounded-xl academic-subtle">
                    <MathText content={cardForm.back} className="text-xs" />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    记忆提示（可选）
                  </label>
                  <input
                    type="text"
                    value={cardForm.hint}
                    onChange={(e) => setCardForm((prev) => ({ ...prev, hint: e.target.value }))}
                    placeholder="翻面前可点击查看的一句话提示"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    标签（逗号分隔，可选）
                  </label>
                  <input
                    type="text"
                    value={cardForm.tagsText}
                    onChange={(e) => setCardForm((prev) => ({ ...prev, tagsText: e.target.value }))}
                    placeholder="如：高频考点, 易混概念, 真题"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
              </div>

              {cardFormError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {cardFormError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setCardModalOpen(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingCard}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {savingCard ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  {editingCard ? '保存修改' : '创建卡片'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 批量导入弹窗（支持文件拖拽/选择 .csv/.tsv/.txt/.json + 粘贴 + 超 200 自动分片） */}
      {importModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center px-4 py-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="批量导入记忆卡"
        >
          <div className="academic-card rounded-2xl max-w-2xl w-full p-5 sm:p-6 space-y-4 my-auto max-h-full overflow-y-auto">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  批量导入记忆卡（CSV / TSV / Anki .txt / Stepwise JSON）
                </h3>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  支持拖拽上传文件或直接粘贴文本；超过 200 张自动分片串行提交，同内容自动去重
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                aria-label="关闭导入弹窗"
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitBatchImport} className="space-y-4">
              {/* File dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setImportDragActive(true);
                }}
                onDragLeave={() => setImportDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setImportDragActive(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleImportFileRead(f);
                }}
                className={`rounded-xl border-2 border-dashed p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
                  importDragActive
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50'
                }`}
              >
                <div className="text-[var(--text-secondary)]">
                  {importFileName ? (
                    <span>
                      已载入文件：<strong className="text-[var(--text-primary)]">{importFileName}</strong>
                    </span>
                  ) : (
                    <span>拖拽 .csv / .tsv / .txt / .json 文件到此处，或点击右侧选择文件</span>
                  )}
                </div>
                <label className="cursor-pointer px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  选择本地文件
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt,.json,text/csv,text/plain,application/json"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleImportFileRead(f);
                    }}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    默认科目
                  </label>
                  <select
                    value={importSubject}
                    onChange={(e) => {
                      const next = e.target.value;
                      setImportSubject(next);
                      const mods = getCombinedSubModulesForSubject(next, subjects);
                      setImportSubModule(mods[0] || '');
                    }}
                    className="w-full px-3 py-1.5 text-xs academic-input rounded-xl"
                  >
                    {modalSubjectOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    默认模块
                  </label>
                  <input
                    type="text"
                    value={importSubModule}
                    onChange={(e) => setImportSubModule(e.target.value)}
                    placeholder="缺省为全书综合"
                    className="w-full px-3 py-1.5 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    默认章节
                  </label>
                  <input
                    type="text"
                    value={importChapter}
                    onChange={(e) => setImportChapter(e.target.value)}
                    placeholder="缺省为未分章节"
                    className="w-full px-3 py-1.5 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    默认题型
                  </label>
                  <select
                    value={importCardType}
                    onChange={(e) => setImportCardType(e.target.value as KnowledgeCardType)}
                    className="w-full px-3 py-1.5 text-xs academic-input rounded-xl"
                  >
                    {CARD_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {isJsonImportMode && (
                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] p-2.5 rounded-xl bg-[var(--accent-soft)]/50 border border-[var(--accent)]/20 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importPreserveProgress}
                    onChange={(e) => setImportPreserveProgress(e.target.checked)}
                    className="rounded accent-[var(--accent)]"
                  />
                  <span>
                    保留 JSON 中的 SRS 复习进度（间隔、熟练度、下次到期日）
                    {!parsedJsonPreview?.hasProgressFields ? '（当前文件未检测到进度字段，将按新卡入库）' : ''}
                  </span>
                </label>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  粘贴 CSV / TSV / Anki / JSON 内容（超 200 张自动分片串行提交）
                </label>
                <textarea
                  rows={7}
                  value={importRawText}
                  onChange={(e) => {
                    setImportRawText(e.target.value);
                    setImportFormatHint('auto');
                  }}
                  placeholder={`front,back,chapter,sub_module,card_type,hint,tags\n"进程与线程的核心区别？","进程是资源分配的基本单位，线程是调度的基本单位。",进程与线程管理,操作系统,contrast,从资源与调度两个维度,"高频|OS"`}
                  className="w-full px-3.5 py-2.5 text-xs font-mono academic-input rounded-xl leading-relaxed"
                />
              </div>

              {importRawText.trim() && (
                <div className="p-3 rounded-xl academic-subtle text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--text-primary)] font-medium">
                      解析预览（{isJsonImportMode ? 'JSON 模式' : 'CSV/TSV 模式'}）：共{' '}
                      <strong className="font-mono text-[var(--accent-text)]">
                        {effectiveImportCount}
                      </strong>{' '}
                      张有效卡片
                      {isJsonImportMode && parsedJsonPreview
                        ? `${parsedJsonPreview.duplicateRows > 0 ? ` · 文件内重复跳过 ${parsedJsonPreview.duplicateRows} 张` : ''}${
                            parsedJsonPreview.skippedRows > 0 ? ` · 异常跳过 ${parsedJsonPreview.skippedRows} 行` : ''
                          }`
                        : parsedBatchPreview.skippedRows > 0
                        ? `（跳过 ${parsedBatchPreview.skippedRows} 行不完整数据）`
                        : ''}
                    </span>
                    {effectiveImportCount > 200 && (
                      <span className="text-[var(--accent-text)] font-medium">
                        将分 {Math.ceil(effectiveImportCount / 200)} 批自动串行导入
                      </span>
                    )}
                  </div>
                  {(isJsonImportMode
                    ? parsedJsonPreview?.warnings || []
                    : parsedBatchPreview.warnings
                  )
                    .slice(0, 4)
                    .map((w, idx) => (
                      <div key={idx} className="text-[11px] text-amber-700 dark:text-amber-300">
                        {w}
                      </div>
                    ))}
                </div>
              )}

              {importProgressText && (
                <div className="p-2.5 rounded-xl bg-[var(--accent-soft)] text-xs text-[var(--accent-text)] flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{importProgressText}</span>
                </div>
              )}

              {importError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {importError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={importing || effectiveImportCount === 0}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  开始导入（{effectiveImportCount} 张）
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Phase 2A：AI 教辅提炼弹窗 + 草稿审阅发布 */}
      <SrsExtractModal
        open={extractModalOpen}
        onClose={() => setExtractModalOpen(false)}
        token={token}
        materials={materials}
        onPublished={() => {
          void Promise.all([loadCards(), loadStats()]);
        }}
        onNotify={onNotify}
      />

      {/* Phase 2B：隐藏 A4 双列速记卡 PDF 导出容器 */}
      {pdfFlashcardsSnapshot && pdfFlashcardsSnapshot.length > 0 && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-100000px',
            top: 0,
            width: '794px',
            background: '#ffffff',
            color: '#111827',
            padding: '32px',
            zIndex: -9999,
            fontFamily:
              'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
          }}
        >
          <div ref={pdfFlashcardsRef} style={{ background: '#ffffff', color: '#111827' }}>
            <div
              className="print-avoid-break"
              style={{
                borderBottom: '2px solid #111827',
                paddingBottom: '10px',
                marginBottom: '16px',
              }}
            >
              <div style={{ fontSize: '18px', fontWeight: 700 }}>
                Stepwise 知识点速记卡 · {selectedSubject || '全部科目'}
              </div>
              <div style={{ fontSize: '11.5px', color: '#4b5563', marginTop: '4px' }}>
                共 {pdfFlashcardsSnapshot.length} 张 · 导出日期 {new Date().toISOString().slice(0, 10)}
              </div>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '12px',
              }}
            >
              {pdfFlashcardsSnapshot.map((card, idx) => (
                <div
                  key={card.id}
                  className="print-avoid-break"
                  style={{
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    background: '#ffffff',
                    pageBreakInside: 'avoid',
                    breakInside: 'avoid',
                  }}
                >
                  <div
                    style={{
                      fontSize: '10.5px',
                      color: '#64748b',
                      marginBottom: '6px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '6px',
                    }}
                  >
                    <span>
                      #{idx + 1} · {card.subject} · {card.sub_module}
                    </span>
                    <span>{CARD_TYPE_LABELS[card.card_type] || '问答'}</span>
                  </div>
                  <div
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: '#111827',
                      marginBottom: '6px',
                      paddingBottom: '6px',
                      borderBottom: '1px dashed #e2e8f0',
                    }}
                  >
                    <MathText content={card.front} className="text-[12px]" />
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#334155' }}>
                    <MathText content={card.back} className="text-[11.5px]" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
