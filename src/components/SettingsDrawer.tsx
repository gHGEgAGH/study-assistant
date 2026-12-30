import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  LogOut,
  Moon,
  Pencil,
  Plus,
  RotateCcw,
  Server,
  Share,
  Sliders,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { isCapacitorNativeWebView } from '../lib/pdfExport';
import {
  applyPwaIconToDocument,
  GeneratedIconBundle,
  generateIconBundleFromFile,
  PwaIconState,
  saveCachedPwaIconState,
} from '../lib/pwaIconManager';
import {
  resolveAvatarUrl,
  resolveDisplayName,
  type UserProfile,
} from '../lib/userProfile';
import { ThemeMode } from '../lib/theme';
import {
  getUploadPreferences,
  saveUploadPreferences,
  UploadPreferences,
} from '../lib/materialIngest';
import {
  compressWallpaperImage,
  DEFAULT_WALLPAPER_CONFIG,
  WALLPAPER_PRESETS,
  WallpaperConfig,
} from '../lib/wallpaper';
import {
  addPoliticsSubject,
  CATEGORY_LABELS,
  clonePresetSubjects,
  inferDefaultSubModules,
  normalizeSubjectName,
  SUBJECT_COLOR_THEMES,
  SUBJECT_PRESETS,
} from '../lib/subjects';
import type { SubjectCategory, SubjectColorTheme, SubjectConfig } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { UserAvatar } from './UserAvatar';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  token: string;
  userId?: string;
  userEmail?: string;
  userProfile?: UserProfile | null;
  onOpenProfileEdit?: () => void;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  wallpaper: WallpaperConfig;
  onWallpaperChange: (next: WallpaperConfig) => void;
  iconState: PwaIconState;
  onIconStateChange: (next: PwaIconState) => void;
  subjects: SubjectConfig[];
  presetId: string;
  subjectTableMissing: boolean;
  onSaveSubjects: (
    presetId: string,
    nextSubjects: SubjectConfig[]
  ) => Promise<{ tableMissing?: boolean }>;
  onSignOut: () => Promise<void>;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'light', label: '浅色学术', Icon: Sun },
  { id: 'sepia', label: '护眼米黄', Icon: BookmarkCheck },
  { id: 'dark', label: '深空夜间', Icon: Moon },
];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  onClose,
  token,
  userId,
  userEmail,
  userProfile,
  onOpenProfileEdit,
  theme,
  onThemeChange,
  wallpaper,
  onWallpaperChange,
  iconState,
  onIconStateChange,
  subjects,
  presetId,
  subjectTableMissing,
  onSaveSubjects,
  onSignOut,
}) => {
  const isNativeWebView = useMemo(() => isCapacitorNativeWebView(), []);
  const displayName = useMemo(
    () => resolveDisplayName(userProfile, userEmail),
    [userProfile, userEmail]
  );
  const avatarUrl = useMemo(
    () => resolveAvatarUrl(userId, userProfile),
    [userId, userProfile]
  );
  const [uploadPrefs, setUploadPrefs] = useState<UploadPreferences>(() => getUploadPreferences());
  const [wallpaperError, setWallpaperError] = useState('');
  const [processingWallpaper, setProcessingWallpaper] = useState(false);

  // Subject & Major Configuration state
  const [savingSubjects, setSavingSubjects] = useState(false);
  const [subjectNotice, setSubjectNotice] = useState('');
  const [subjectError, setSubjectError] = useState('');
  const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null);
  const [editSubModulesText, setEditSubModulesText] = useState('');
  const [editSyllabusNotes, setEditSyllabusNotes] = useState('');
  const [showAddSubjectForm, setShowAddSubjectForm] = useState(false);
  const [newSubjName, setNewSubjName] = useState('');
  const [newSubjCategory, setNewSubjCategory] = useState<SubjectCategory>('custom_major');
  const [newSubjColor, setNewSubjColor] = useState<SubjectColorTheme>('sky');
  const [newSubjModules, setNewSubjModules] = useState('全书综合, 核心概念与原理, 计算与综合应用');
  const [newSubjNotes, setNewSubjNotes] = useState('');
  const [copiedSchemaSql, setCopiedSchemaSql] = useState(false);

  // Embedded Custom PWA Icon Manager states
  const [bundle, setBundle] = useState<GeneratedIconBundle | null>(null);
  const [processingIcon, setProcessingIcon] = useState(false);
  const [savingIcon, setSavingIcon] = useState(false);
  const [resettingIcon, setResettingIcon] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [iconError, setIconError] = useState('');
  const [iconNotice, setIconNotice] = useState('');

  // Supabase 500MB storage audit & cleanup
  const [storageStats, setStorageStats] = useState<{
    freeQuotaMb: number;
    estimatedUsedMb: number;
    usagePercent: number;
    breakdown: Array<{
      key: string;
      label: string;
      count: number;
      subLabel: string;
      estimatedKb: number;
    }>;
    cleanable: {
      finishedJobCount: number;
      draftCount: number;
    };
  } | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [cleaningScope, setCleaningScope] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState('');

  const loadStorageStats = useCallback(async () => {
    if (!token || !open) return;
    setLoadingStorage(true);
    try {
      const res = await apiFetch<{
        freeQuotaMb: number;
        estimatedUsedMb: number;
        usagePercent: number;
        breakdown: Array<{
          key: string;
          label: string;
          count: number;
          subLabel: string;
          estimatedKb: number;
        }>;
        cleanable: {
          finishedJobCount: number;
          draftCount: number;
        };
      }>('/api/storage/stats', token);
      setStorageStats(res);
    } catch {
      // Non-fatal
    } finally {
      setLoadingStorage(false);
    }
  }, [token, open]);

  useEffect(() => {
    if (open) {
      void loadStorageStats();
    }
  }, [open, loadStorageStats]);

  const handleCleanup = async (scope: 'jobs_and_drafts') => {
    setCleaningScope(scope);
    setStorageNotice('');
    try {
      const res = await apiFetch<{ message: string }>('/api/storage/cleanup', token, {
        method: 'POST',
        body: JSON.stringify({ scope }),
      });
      setStorageNotice(res.message || '清理完成');
      await loadStorageStats();
    } catch (err) {
      setStorageNotice(err instanceof Error ? err.message : '清理失败');
    } finally {
      setCleaningScope(null);
    }
  };

  const commitSubjects = async (
    nextPresetId: string,
    nextSubjects: SubjectConfig[],
    successMsg: string
  ) => {
    setSavingSubjects(true);
    setSubjectError('');
    setSubjectNotice('');
    try {
      const res = await onSaveSubjects(nextPresetId, nextSubjects);
      setSubjectNotice(
        res.tableMissing
          ? `${successMsg}（已暂存本地；如需跨设备同步，请复制下方 SQL 至 Supabase 执行迁移）`
          : successMsg
      );
    } catch (err) {
      setSubjectError(err instanceof Error ? err.message : '保存科目配置失败');
    } finally {
      setSavingSubjects(false);
    }
  };

  const handleApplyPreset = async (targetPresetId: string) => {
    const presetMeta = SUBJECT_PRESETS.find((p) => p.id === targetPresetId);
    const cloned = clonePresetSubjects(targetPresetId);
    setExpandedSubjectId(null);
    await commitSubjects(
      targetPresetId,
      cloned,
      `已切换至「${presetMeta?.label || targetPresetId}」科目体系，各模块已同步更新`
    );
  };

  const handleToggleSubjectEnabled = async (subjId: string) => {
    const enabledCount = subjects.filter((s) => s.enabled).length;
    const target = subjects.find((s) => s.id === subjId);
    if (!target) return;
    if (target.enabled && enabledCount <= 1) {
      setSubjectError('至少需保留 1 个启用科目，避免工作台无科目可用。');
      return;
    }
    const next = subjects.map((s) => (s.id === subjId ? { ...s, enabled: !s.enabled } : s));
    await commitSubjects('custom', next, target.enabled ? `已隐藏「${target.name}」` : `已启用「${target.name}」`);
  };

  const handleOpenEditSubject = (subj: SubjectConfig) => {
    if (expandedSubjectId === subj.id) {
      setExpandedSubjectId(null);
      return;
    }
    setExpandedSubjectId(subj.id);
    setEditSubModulesText(subj.subModules.join(', '));
    setEditSyllabusNotes(subj.syllabusNotes || '');
  };

  const handleSaveSubjectDetail = async (subjId: string) => {
    const parsedModules = Array.from(
      new Set(
        editSubModulesText
          .split(/[,，、;；\n]+/)
          .map((m) => normalizeSubjectName(m))
          .filter(Boolean)
      )
    );
    const next = subjects.map((s) =>
      s.id === subjId
        ? {
            ...s,
            subModules: parsedModules.length > 0 ? parsedModules : ['全书综合'],
            syllabusNotes: editSyllabusNotes.trim() || undefined,
          }
        : s
    );
    setExpandedSubjectId(null);
    await commitSubjects('custom', next, '已更新科目子模块与考纲范围说明');
  };

  const handleRemoveSubject = async (subjId: string) => {
    if (subjects.length <= 1) {
      setSubjectError('至少保留 1 个科目。');
      return;
    }
    const target = subjects.find((s) => s.id === subjId);
    const next = subjects.filter((s) => s.id !== subjId);
    if (!next.some((s) => s.enabled)) {
      next[0] = { ...next[0], enabled: true };
    }
    setExpandedSubjectId(null);
    await commitSubjects('custom', next, `已移除科目「${target?.name || subjId}」`);
  };

  const handleAddCustomSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = normalizeSubjectName(newSubjName);
    if (!cleanName) {
      setSubjectError('请输入科目名称（如：机械原理、材料力学、政治）。');
      return;
    }
    if (subjects.some((s) => s.name === cleanName)) {
      setSubjectError(`科目「${cleanName}」已存在，请直接编辑或启用。`);
      return;
    }
    const parsedModules = Array.from(
      new Set(
        newSubjModules
          .split(/[,，、;；\n]+/)
          .map((m) => normalizeSubjectName(m))
          .filter(Boolean)
      )
    );
    const newItem: SubjectConfig = {
      id: cleanName,
      name: cleanName,
      category: newSubjCategory,
      enabled: true,
      subModules:
        parsedModules.length > 0 ? parsedModules : inferDefaultSubModules(cleanName, newSubjCategory),
      colorTheme: newSubjColor,
      syllabusNotes: newSubjNotes.trim() || undefined,
    };
    const next = [...subjects, newItem];
    setNewSubjName('');
    setNewSubjNotes('');
    setShowAddSubjectForm(false);
    await commitSubjects('custom', next, `已新增并启用「${cleanName}」`);
  };

  const politicsSubject = useMemo(
    () => subjects.find((s) => s.name.includes('政治') || s.id === '政治') || null,
    [subjects]
  );

  const handleQuickAddPolitics = async () => {
    const { subjects: next, status } = addPoliticsSubject(subjects);
    if (status === 'already_enabled') {
      setSubjectNotice('「政治」已在当前启用科目列表中。');
      return;
    }
    await commitSubjects(
      'custom',
      next,
      status === 'reactivated'
        ? '已重新启用「政治」科目（含马原/毛中特与新思想/史纲/思修法基/时政子模块）'
        : '已一键添加并启用「政治」科目（含马原/毛中特与新思想/史纲/思修法基/时政子模块）'
    );
  };

  const handleCopySchemaSql = async () => {
    try {
      const res = await fetch('/api/schema-sql', {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const sql = await res.text();
      await navigator.clipboard.writeText(sql);
      setCopiedSchemaSql(true);
      setTimeout(() => setCopiedSchemaSql(false), 2500);
    } catch {
      setSubjectError('读取 supabase_schema.sql 失败');
    }
  };

  if (!open) return null;

  const fullManifestUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${iconState.manifestUrl}`
      : iconState.manifestUrl;

  const updateUploadPrefs = (patch: Partial<UploadPreferences>) => {
    const next: UploadPreferences = { ...uploadPrefs, ...patch };
    setUploadPrefs(next);
    saveUploadPreferences(next);
  };

  const handleWallpaperUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setWallpaperError('');
    setProcessingWallpaper(true);
    try {
      const dataUrl = await compressWallpaperImage(file);
      onWallpaperChange({
        ...wallpaper,
        mode: 'custom',
        customDataUrl: dataUrl,
      });
    } catch (err) {
      setWallpaperError(err instanceof Error ? err.message : '壁纸处理失败');
    } finally {
      setProcessingWallpaper(false);
    }
  };

  const handleIconPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProcessingIcon(true);
    setIconError('');
    setIconNotice('');
    try {
      const generated = await generateIconBundleFromFile(file);
      setBundle(generated);
      setIconNotice('已裁切生成 180 / 192 / 512 与自适应安全区图标，点击「保存并应用」同步至云端。');
    } catch (err) {
      setIconError(err instanceof Error ? err.message : '图标裁切失败');
    } finally {
      setProcessingIcon(false);
    }
  };

  const handleSaveIcon = async () => {
    if (!bundle) return;
    setSavingIcon(true);
    setIconError('');
    setIconNotice('');
    try {
      const next = await apiFetch<PwaIconState>('/api/pwa/icon', token, {
        method: 'POST',
        body: JSON.stringify({
          icon180Base64: bundle.icon180Base64,
          icon192Base64: bundle.icon192Base64,
          icon512Base64: bundle.icon512Base64,
          maskable512Base64: bundle.maskable512Base64,
        }),
      });
      applyPwaIconToDocument(next);
      saveCachedPwaIconState(next);
      onIconStateChange(next);
      setBundle(null);
      setIconNotice('自定义应用图标已同步云端！删除桌面旧快捷方式后重新“添加到主屏幕 / 安装应用”即可显示新图标。');
    } catch (err) {
      setIconError(err instanceof Error ? err.message : '保存自定义图标失败');
    } finally {
      setSavingIcon(false);
    }
  };

  const handleResetIcon = async () => {
    setResettingIcon(true);
    setIconError('');
    setIconNotice('');
    try {
      const next = await apiFetch<PwaIconState>('/api/pwa/icon', token, {
        method: 'DELETE',
      });
      applyPwaIconToDocument(next);
      saveCachedPwaIconState(next);
      onIconStateChange(next);
      setBundle(null);
      setIconNotice('已恢复 Stepwise 默认图标。');
    } catch (err) {
      setIconError(err instanceof Error ? err.message : '恢复默认图标失败');
    } finally {
      setResettingIcon(false);
    }
  };

  const handleDownloadPack = () => {
    const targets: Array<{ name: string; href: string }> = bundle
      ? [
          { name: 'apple-touch-icon-180.png', href: `data:image/png;base64,${bundle.icon180Base64}` },
          { name: 'pwa-192x192.png', href: `data:image/png;base64,${bundle.icon192Base64}` },
          { name: 'pwa-512x512.png', href: `data:image/png;base64,${bundle.icon512Base64}` },
          { name: 'pwa-maskable-512x512.png', href: `data:image/png;base64,${bundle.maskable512Base64}` },
        ]
      : [
          { name: 'apple-touch-icon-180.png', href: iconState.icons.icon180 },
          { name: 'pwa-192x192.png', href: iconState.icons.icon192 },
          { name: 'pwa-512x512.png', href: iconState.icons.icon512 },
          { name: 'pwa-maskable-512x512.png', href: iconState.icons.maskable512 },
        ];

    targets.forEach((item, idx) => {
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = item.href;
        a.download = item.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, idx * 140);
    });
  };

  const handleCopyManifest = async () => {
    await navigator.clipboard.writeText(fullManifestUrl);
    setCopiedManifest(true);
    setTimeout(() => setCopiedManifest(false), 2000);
  };

  const previewUrl = bundle?.previewDataUrl || iconState.icons.icon192;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end no-print"
      role="dialog"
      aria-modal="true"
      aria-label="个性化与工作台设置"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="w-full max-w-md h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden">
        {/* Drawer Header */}
        <div className="px-5 pt-[calc(1rem+env(safe-area-inset-top))] pb-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--accent-text)]" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              工作台与独立 App 设置
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置抽屉"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Section 0: Extensible Multi-Subject & Major Presets */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                备考科目与专业课配置（多账号独立）
              </h3>
              <button
                type="button"
                onClick={() => setShowAddSubjectForm((v) => !v)}
                className="text-[11px] font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                {showAddSubjectForm ? '收起新增' : '新增科目'}
              </button>
            </div>

            {/* 1-Click Track Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-[var(--text-muted)]">快捷专业组合预设（点击一键切换）：</div>
              <div className="grid grid-cols-1 gap-1.5">
                {SUBJECT_PRESETS.map((preset) => {
                  const isActivePreset = presetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={savingSubjects}
                      onClick={() => void handleApplyPreset(preset.id)}
                      className={`text-left px-3 py-2 rounded-xl border transition-all disabled:opacity-60 ${
                        isActivePreset
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-xs font-semibold ${
                            isActivePreset ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {preset.label}
                        </span>
                        {isActivePreset && (
                          <span className="text-[10px] font-medium text-[var(--accent-text)]">
                            当前方案
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                        {preset.description}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* GAP-11（D1 收敛项）：一键添加考研政治科目入口 */}
              <div className="pt-1 flex items-center justify-between gap-2 rounded-xl border border-dashed border-rose-500/35 bg-rose-500/6 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    考研思想政治理论
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    预置马原 / 毛中特与新思想 / 史纲 / 思修法基 / 时政子模块
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingSubjects || Boolean(politicsSubject?.enabled)}
                  onClick={() => void handleQuickAddPolitics()}
                  className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                    politicsSubject?.enabled
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 cursor-default'
                      : 'bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60'
                  }`}
                >
                  {politicsSubject?.enabled ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>已添加政治</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-3 h-3" />
                      <span>{politicsSubject ? '一键启用政治' : '一键添加政治'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Active Subjects List */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-[var(--text-muted)]">
                当前科目列表（隐藏后将从出卷/资料库/错题筛选器中屏蔽，历史数据仍保留）：
              </div>
              <div className="space-y-1.5">
                {subjects.map((subj) => {
                  const themeStyle =
                    SUBJECT_COLOR_THEMES[subj.colorTheme] || SUBJECT_COLOR_THEMES.sky;
                  const isExpanded = expandedSubjectId === subj.id;
                  return (
                    <div
                      key={subj.id}
                      className={`rounded-xl border transition-colors ${
                        subj.enabled
                          ? 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] opacity-60'
                      }`}
                    >
                      <div className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${themeStyle.badge}`}
                            >
                              {subj.name}
                            </span>
                            <span className="text-[10px] text-[var(--text-muted)] truncate">
                              {subj.category === 'math2'
                                ? '数二大纲（禁概率/级数/曲面积分）'
                                : subj.category === 'english2'
                                ? '英二（15分图表+15分段译）'
                                : subj.category === 'custom_major'
                                ? '专业课（动态配比）'
                                : CATEGORY_LABELS[subj.category]?.split('（')[0]}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={savingSubjects}
                            onClick={() => void handleToggleSubjectEnabled(subj.id)}
                            title={subj.enabled ? '隐藏该科目' : '启用该科目'}
                            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            {subj.enabled ? (
                              <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEditSubject(subj)}
                            title="编辑章节子模块与考纲约束"
                            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-3 pb-3 pt-1 border-t border-[var(--border-subtle)] space-y-2.5 text-xs">
                          <div className="space-y-1">
                            <label className="text-[10px] font-medium text-[var(--text-muted)]">
                              章节 / 子模块标签（逗号分隔）
                            </label>
                            <textarea
                              rows={2}
                              value={editSubModulesText}
                              onChange={(e) => setEditSubModulesText(e.target.value)}
                              className="w-full px-2.5 py-1.5 rounded-lg academic-input text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-medium text-[var(--text-muted)]">
                              考纲重点与命题禁忌提示（供 AI 出题与查漏遵循）
                            </label>
                            <textarea
                              rows={2}
                              value={editSyllabusNotes}
                              onChange={(e) => setEditSyllabusNotes(e.target.value)}
                              placeholder="例如：侧重计算题步骤分，考查机构自由度与复合轮系..."
                              className="w-full px-2.5 py-1.5 rounded-lg academic-input text-xs"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            {subjects.length > 1 ? (
                              <button
                                type="button"
                                disabled={savingSubjects}
                                onClick={() => void handleRemoveSubject(subj.id)}
                                className="text-[11px] text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" />
                                移除该科目
                              </button>
                            ) : (
                              <span />
                            )}
                            <button
                              type="button"
                              disabled={savingSubjects}
                              onClick={() => void handleSaveSubjectDetail(subj.id)}
                              className="px-3 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-medium"
                            >
                              保存调整
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Inline Custom Subject Creator */}
            {showAddSubjectForm && (
              <form
                onSubmit={handleAddCustomSubject}
                className="p-3.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/35 space-y-2.5 text-xs"
              >
                <div className="font-semibold text-[var(--text-primary)]">
                  新增自定义考研科目 / 专业课
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-[var(--text-muted)]">科目名称</label>
                  <input
                    type="text"
                    value={newSubjName}
                    onChange={(e) => setNewSubjName(e.target.value)}
                    placeholder="如：机械原理、自动控制原理、英语二、政治"
                    className="w-full px-2.5 py-1.5 rounded-lg academic-input text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] text-[var(--text-muted)]">命题与考纲引擎</label>
                    <select
                      value={newSubjCategory}
                      onChange={(e) => {
                        const cat = e.target.value as SubjectCategory;
                        setNewSubjCategory(cat);
                        const defaults = inferDefaultSubModules(newSubjName || '', cat);
                        setNewSubjModules(defaults.join(', '));
                      }}
                      className="w-full px-2 py-1.5 rounded-lg academic-input text-[11px]"
                    >
                      {(Object.keys(CATEGORY_LABELS) as SubjectCategory[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {CATEGORY_LABELS[cat].split('（')[0]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-[var(--text-muted)]">主题色标</label>
                    <div className="flex items-center gap-1.5 pt-1">
                      {(['indigo', 'emerald', 'amber', 'sky', 'rose', 'violet'] as SubjectColorTheme[]).map(
                        (c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setNewSubjColor(c)}
                            aria-label={`选择颜色 ${c}`}
                            className={`w-5 h-5 rounded-full ${SUBJECT_COLOR_THEMES[c].bar} ${
                              newSubjColor === c ? 'ring-2 ring-offset-2 ring-[var(--accent)]' : 'opacity-65'
                            }`}
                          />
                        )
                      )}
                    </div>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-[var(--text-muted)]">
                    章节 / 子模块（逗号分隔）
                  </label>
                  <input
                    type="text"
                    value={newSubjModules}
                    onChange={(e) => setNewSubjModules(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg academic-input text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-[var(--text-muted)]">
                    考纲补充提示（选填）
                  </label>
                  <input
                    type="text"
                    value={newSubjNotes}
                    onChange={(e) => setNewSubjNotes(e.target.value)}
                    placeholder="如：侧重计算推导、机构简图分析等"
                    className="w-full px-2.5 py-1.5 rounded-lg academic-input text-xs"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAddSubjectForm(false)}
                    className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-secondary)]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={savingSubjects}
                    className="px-3 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-medium inline-flex items-center gap-1"
                  >
                    {savingSubjects && <Loader2 className="w-3 h-3 animate-spin" />}
                    确认添加
                  </button>
                </div>
              </form>
            )}

            {subjectError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-[11px] text-red-600 dark:text-red-400">
                {subjectError}
              </div>
            )}

            {subjectNotice && (
              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300">
                {subjectNotice}
              </div>
            )}

            {subjectTableMissing && (
              <div className="p-3 rounded-xl border border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200 space-y-2">
                <div className="flex items-start gap-1.5 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <span>
                    检测到 Supabase 尚未运行多科目增量迁移（旧版数据库仅允许数一/英一/408）。请复制最新建表脚本并在 Supabase SQL Editor 执行一次，即可持久化多专业与自定义科目。
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopySchemaSql()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-amber-500/30 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedSchemaSql ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copiedSchemaSql ? '已复制最新 supabase_schema.sql' : '复制最新建表/迁移 SQL'}
                </button>
              </div>
            )}
          </section>

          {/* Section 1: Theme */}
          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">
              阅读配色主题
            </h3>
            <div className="grid grid-cols-3 gap-2">
              {THEME_OPTIONS.map(({ id, label, Icon }) => {
                const active = theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onThemeChange(id)}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 2: Custom Wallpaper & Contrast Protection */}
          <section className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                自定义页面背景壁纸（自动护眼对比度保护）
              </h3>
              {wallpaper.mode !== 'none' && (
                <button
                  type="button"
                  onClick={() => onWallpaperChange(DEFAULT_WALLPAPER_CONFIG)}
                  className="text-[11px] text-[var(--accent-text)] hover:underline font-medium"
                >
                  恢复纯色底
                </button>
              )}
            </div>

            <div className="grid grid-cols-5 gap-2">
              <button
                type="button"
                onClick={() => onWallpaperChange({ ...wallpaper, mode: 'none' })}
                className={`h-14 rounded-xl border text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-all ${
                  wallpaper.mode === 'none'
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25 text-[var(--accent-text)] bg-[var(--bg-subtle)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span>纯净</span>
              </button>

              {WALLPAPER_PRESETS.map((preset) => {
                const active = wallpaper.mode === 'preset' && wallpaper.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={`${preset.label} · ${preset.description}`}
                    onClick={() =>
                      onWallpaperChange({
                        ...wallpaper,
                        mode: 'preset',
                        presetId: preset.id,
                      })
                    }
                    style={{ background: preset.previewCss }}
                    className={`relative h-14 rounded-xl border overflow-hidden transition-all flex items-end p-1 ${
                      active
                        ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/35'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="w-full text-[10px] font-medium text-center rounded px-0.5 py-0.5 bg-slate-900/55 text-white truncate">
                      {preset.label.slice(0, 3)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                {processingWallpaper ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                    正在压缩壁纸...
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                    上传本地壁纸图片
                  </>
                )}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                  onChange={handleWallpaperUpload}
                  disabled={processingWallpaper}
                  className="sr-only"
                />
              </label>

              {wallpaper.customDataUrl && wallpaper.mode !== 'custom' && (
                <button
                  type="button"
                  onClick={() => onWallpaperChange({ ...wallpaper, mode: 'custom' })}
                  className="min-h-[40px] px-3 py-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium"
                >
                  启用已传壁纸
                </button>
              )}
            </div>

            {wallpaper.mode !== 'none' && (
              <div className="p-3.5 rounded-xl academic-subtle space-y-3.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>壁纸透明度</span>
                    <span className="font-mono tabular-nums">
                      {Math.round(wallpaper.wallpaperOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.02}
                    value={wallpaper.wallpaperOpacity}
                    onChange={(e) =>
                      onWallpaperChange({
                        ...wallpaper,
                        wallpaperOpacity: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[var(--accent)]"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>内容卡片遮罩不透明度（护眼磨砂浓度）</span>
                    <span className="font-mono tabular-nums">
                      {Math.round(wallpaper.cardOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.45}
                    max={0.98}
                    step={0.02}
                    value={wallpaper.cardOpacity}
                    onChange={(e) =>
                      onWallpaperChange({
                        ...wallpaper,
                        cardOpacity: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[var(--accent)]"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>整页底色压暗/压亮遮罩</span>
                    <span className="font-mono tabular-nums">
                      {Math.round(wallpaper.overlayOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={wallpaper.overlayOpacity}
                    onChange={(e) =>
                      onWallpaperChange({
                        ...wallpaper,
                        overlayOpacity: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[var(--accent)]"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                    <span>背景模糊度（可选）</span>
                    <span className="font-mono tabular-nums">{wallpaper.blurPx} px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={16}
                    step={1}
                    value={wallpaper.blurPx}
                    onChange={(e) =>
                      onWallpaperChange({
                        ...wallpaper,
                        blurPx: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[var(--accent)]"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-[var(--text-secondary)]">壁纸适配模式</span>
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={() => onWallpaperChange({ ...wallpaper, fitMode: 'cover' })}
                      className={`px-2.5 py-1 text-[11px] rounded-md transition-colors ${
                        wallpaper.fitMode === 'cover'
                          ? 'bg-[var(--accent)] text-white font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      铺满全屏
                    </button>
                    <button
                      type="button"
                      onClick={() => onWallpaperChange({ ...wallpaper, fitMode: 'contain' })}
                      className={`px-2.5 py-1 text-[11px] rounded-md transition-colors ${
                        wallpaper.fitMode === 'contain'
                          ? 'bg-[var(--accent)] text-white font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      居中完整
                    </button>
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[var(--text-primary)]">
                      文字与数学公式高对比度护眼保护
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      强化卡片边界阴影与 KaTeX 公式边缘清晰度
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={wallpaper.highContrastCards}
                    onChange={(e) =>
                      onWallpaperChange({
                        ...wallpaper,
                        highContrastCards: e.target.checked,
                      })
                    }
                    className="rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
                  />
                </label>
              </div>
            )}

            {wallpaperError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {wallpaperError}
              </div>
            )}
          </section>

          {/* Section 3: Concurrent Upload & Gzip Speed Preferences */}
          <section className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">
              资料导入并发与加速偏好
            </h3>
            <div className="p-3.5 rounded-xl academic-subtle space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--text-primary)] font-medium">
                  多文件同时解析并发数
                </span>
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  {([1, 2, 3] as const).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => updateUploadPrefs({ fileConcurrency: n })}
                      className={`px-2.5 py-1 text-xs rounded-md font-mono transition-colors ${
                        uploadPrefs.fileConcurrency === n
                          ? 'bg-[var(--accent)] text-white font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {n}路
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    Gzip 压缩切片传输
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    上传前在浏览器本地压缩纯文本载荷（通常减少 70%+ 流量并加速入库）
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={uploadPrefs.enableCompression}
                  onChange={(e) => updateUploadPrefs({ enableCompression: e.target.checked })}
                  className="rounded border-[var(--border-strong)] accent-[var(--accent)] shrink-0"
                />
              </label>
            </div>
          </section>

          {/* Section 4: Standalone PWA App Entry & Custom App Icon (Hidden inside Capacitor APK) */}
          {!isNativeWebView && (
          <section className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                桌面独立窗口（PWA）与应用图标
              </h3>
              <PWAInstallButton />
            </div>

            <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-2 text-xs text-[var(--text-secondary)] leading-[1.7]">
              <p className="font-semibold text-[var(--text-primary)]">
                浏览器一键添加到桌面 · 独立全屏窗口运行：
              </p>
              <p>
                · <strong>Android / 电脑 Chrome / Edge</strong>：点击地址栏右侧「安装应用」或浏览器菜单「将此站点作为应用安装」，即可在桌面生成独立图标并以无地址栏窗口打开。
              </p>
              <p>
                · <strong>iPhone / iPad Safari</strong>：点击底部{' '}
                <span className="inline-flex items-center gap-0.5 font-medium text-[var(--text-primary)]">
                  <Share className="w-3 h-3" /> 分享 → 添加到主屏幕
                </span>
                ，独立卡片窗口打开且不占用 Safari 标签页。
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                若当前通过 Android 原生客户端打开，界面更新会自动随云端生效，无需重复安装。
              </p>
            </div>

            {/* Custom App Icon Cropper */}
            <div className="p-3.5 rounded-xl academic-subtle space-y-3">
              <div className="flex items-center gap-3.5">
                <div className="w-14 h-14 rounded-2xl overflow-hidden border border-[var(--border-strong)] bg-[var(--bg-surface)] shrink-0">
                  <img
                    src={previewUrl}
                    alt="应用图标预览"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    自定义桌面图标（自动裁切全尺寸）
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white cursor-pointer">
                      {processingIcon ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ImagePlus className="w-3.5 h-3.5" />
                      )}
                      {processingIcon ? '裁切中...' : '上传图标'}
                      <input
                        type="file"
                        accept="image/png,image/svg+xml,image/jpeg,image/webp,.png,.svg,.jpg,.jpeg"
                        onChange={handleIconPick}
                        disabled={processingIcon || savingIcon}
                        className="sr-only"
                      />
                    </label>

                    {iconState.hasCustomIcon && (
                      <button
                        type="button"
                        onClick={handleResetIcon}
                        disabled={resettingIcon || savingIcon}
                        className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        <RotateCcw className="w-3 h-3" />
                        恢复默认
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleDownloadPack}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                    >
                      <Download className="w-3 h-3" />
                      导出 PNG
                    </button>
                  </div>
                </div>
              </div>

              {bundle && (
                <button
                  type="button"
                  onClick={handleSaveIcon}
                  disabled={savingIcon}
                  className="w-full min-h-[38px] py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  {savingIcon ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在保存图标至云端...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      保存并应用新图标
                    </>
                  )}
                </button>
              )}

              {iconError && (
                <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/25 text-[11px] text-red-600 dark:text-red-400">
                  {iconError}
                </div>
              )}

              {iconNotice && (
                <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
                  {iconNotice}
                </div>
              )}

              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  readOnly
                  value={fullManifestUrl}
                  aria-label="应用 Manifest 清单链接"
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-[11px] font-mono academic-input rounded-lg"
                />
                <button
                  type="button"
                  onClick={handleCopyManifest}
                  className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 text-[11px] font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shrink-0"
                >
                  {copiedManifest ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copiedManifest ? '已复制' : '复制清单'}
                </button>
              </div>
            </div>
          </section>
          )}

          {/* Section 5: Supabase 500MB Storage Audit & Safe Cleanup */}
          <section className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                数据库容量守护（Supabase 500MB 免费上限）
              </h3>
              <button
                type="button"
                disabled={loadingStorage}
                onClick={() => void loadStorageStats()}
                className="text-[11px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
              >
                {loadingStorage && <Loader2 className="w-3 h-3 animate-spin" />}
                刷新体检
              </button>
            </div>

            {storageStats ? (
              <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-3 text-xs">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">
                      当前估算占用：<strong className="text-[var(--text-primary)]">{storageStats.estimatedUsedMb} MB</strong> / {storageStats.freeQuotaMb} MB
                    </span>
                    <span className="font-mono font-semibold text-[var(--accent-text)]">
                      {storageStats.usagePercent}%
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        storageStats.usagePercent > 80 ? 'bg-amber-500' : 'bg-[var(--accent)]'
                      }`}
                      style={{ width: `${Math.max(2, storageStats.usagePercent)}%` }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  {storageStats.breakdown.map((item) => (
                    <div
                      key={item.key}
                      className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-0.5"
                    >
                      <div className="font-medium text-[var(--text-primary)] truncate">
                        {item.label}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] truncate">
                        {item.subLabel} · ~{item.estimatedKb} KB
                      </div>
                    </div>
                  ))}
                </div>

                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    临时缓存清理（试卷与错题均完全保留，由您自行决定删留）：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={Boolean(cleaningScope)}
                      onClick={() => void handleCleanup('jobs_and_drafts')}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-primary)] inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                    >
                      {cleaningScope === 'jobs_and_drafts' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Trash2 className="w-3 h-3 text-[var(--text-muted)]" />
                      )}
                      清理旧任务/草稿 ({storageStats.cleanable.finishedJobCount + storageStats.cleanable.draftCount})
                    </button>
                  </div>
                  {storageNotice && (
                    <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300">
                      {storageNotice}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                正在读取各表容量分布...
              </div>
            )}
          </section>

          {/* Section 6: Render Free-Tier Cold Start & External Keep-Alive Guidance */}
          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              服务端冷启动与保活说明（Render 免费版）
            </h3>
            <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-1.5 text-[11px] text-[var(--text-secondary)] leading-[1.7]">
              <p>
                · <strong>冷启动机制</strong>：Render 免费实例在连续约 15 分钟无外部请求后会自动休眠；下次重新打开时通常需要 30–50 秒唤醒服务，属于平台正常行为。
              </p>
              <p>
                · <strong>推荐保活方案</strong>：为避免前端高频轮询耗电或触发限流，如需常驻在线，建议使用外部免费监控服务（如 UptimeRobot）每 10–14 分钟定时访问一次{' '}
                <span className="font-mono text-[var(--text-primary)]">/api/public-config</span>
                ，或直接升级 Render 付费 Starter 实例以彻底免除休眠。
              </p>
            </div>
          </section>
        </div>

        {/* Footer: Account & Sign Out */}
        <div className="px-5 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <UserAvatar
              userId={userId || ''}
              displayName={displayName}
              avatarUrl={avatarUrl}
              size={32}
            />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                {displayName}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">
                {userEmail || '已登录用户'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenProfileEdit && (
              <button
                type="button"
                onClick={() => onOpenProfileEdit()}
                className="inline-flex items-center gap-1 min-h-[38px] px-3 py-2 text-xs font-medium text-[var(--text-primary)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] rounded-xl hover:bg-[var(--bg-hover)] transition-colors shrink-0"
              >
                <Pencil className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                编辑
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                onClose();
                await onSignOut();
              }}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 border border-red-500/30 bg-[var(--bg-surface)] rounded-xl hover:bg-red-500/10 transition-colors shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              退出登录
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
