import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import {
  AlertCircle,
  BookMarked,
  BookmarkCheck,
  BrainCircuit,
  CheckCircle2,
  FileText,
  ImagePlus,
  Library,
  Loader2,
  LogOut,
  Moon,
  PenLine,
  Sun,
  X,
} from 'lucide-react';
import {
  ExamRecord,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  StudyMaterial,
  Subject,
  WeakPointRecord,
  WrongQuestionRecord,
} from './types';
import { getBrowserSupabase } from './lib/supabaseClient';
import { apiFetch } from './lib/api';
import { ingestStudyMaterial } from './lib/materialIngest';
import { applyThemeMode, getStoredTheme, ThemeMode } from './lib/theme';
import {
  applyPwaIconToDocument,
  loadCachedPwaIconState,
  PwaIconState,
  saveCachedPwaIconState,
} from './lib/pwaIconManager';
import { AuthGate } from './components/AuthGate';
import { ExamGeneratorTab } from './components/ExamGeneratorTab';
import {
  GlobalUploadState,
  MaterialsLibraryTab,
  UploadQueueItem,
} from './components/MaterialsLibraryTab';
import { VisionGraderTab } from './components/VisionGraderTab';
import { WrongBookTab } from './components/WrongBookTab';
import { ReviewAdvisorTab } from './components/ReviewAdvisorTab';
import { PWAInstallButton } from './components/PWAInstallButton';
import { CustomIconModal } from './components/CustomIconModal';
import { OfflineIndicator } from './components/OfflineIndicator';

type ActiveTab = 'exam' | 'materials' | 'grade' | 'wrong' | 'advisor';

const DEFAULT_PWA_ICON_STATE: PwaIconState = {
  hasCustomIcon: false,
  manifestUrl: '/manifest.webmanifest',
  icons: {
    icon180: '/apple-touch-icon.png',
    icon192: '/pwa-192x192.png',
    icon512: '/pwa-512x512.png',
    maskable512: '/pwa-maskable-512x512.png',
  },
};

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'exam', label: '阶段出卷', Icon: FileText },
  { id: 'materials', label: '资料库管理', Icon: Library },
  { id: 'grade', label: '作答批改', Icon: PenLine },
  { id: 'wrong', label: '错题本', Icon: BookMarked },
  { id: 'advisor', label: '查漏补缺', Icon: BrainCircuit },
];

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'light', label: '浅色', Icon: Sun },
  { id: 'sepia', label: '米黄', Icon: BookmarkCheck },
  { id: 'dark', label: '深色', Icon: Moon },
];

interface QueuedTask {
  id: string;
  file: File;
  subject: Subject;
  bookName: string;
  defaultChapter: string;
  skipOcr: boolean;
  pageRange?: string;
  providerChoice?: ProviderChoice;
}

function getInitialActiveTab(): ActiveTab {
  try {
    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (
      urlTab === 'exam' ||
      urlTab === 'materials' ||
      urlTab === 'grade' ||
      urlTab === 'wrong' ||
      urlTab === 'advisor'
    ) {
      return urlTab;
    }
    const stored = sessionStorage.getItem('day_in_day_out_active_tab');
    if (
      stored === 'exam' ||
      stored === 'materials' ||
      stored === 'grade' ||
      stored === 'wrong' ||
      stored === 'advisor'
    ) {
      return stored;
    }
  } catch {
    // Ignore storage/URL errors
  }
  return 'exam';
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>(getInitialActiveTab);

  // Custom PWA App Icon state
  const [pwaIconState, setPwaIconState] = useState<PwaIconState>(
    () => loadCachedPwaIconState() || DEFAULT_PWA_ICON_STATE
  );
  const [showIconModal, setShowIconModal] = useState(false);

  // Cloud-synced user workspace state
  const [materials, setMaterials] = useState<StudyMaterial[]>([]);
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [activeExam, setActiveExam] = useState<ExamRecord | null>(null);
  const [activeQuestions, setActiveQuestions] = useState<QuestionRecord[]>([]);
  const [wrongQuestions, setWrongQuestions] = useState<WrongQuestionRecord[]>([]);
  const [weakPoints, setWeakPoints] = useState<WeakPointRecord[]>([]);

  // Persistent multi-file background material upload queue (survives tab switches)
  const [uploadState, setUploadState] = useState<GlobalUploadState>({
    uploading: false,
    bookLabel: '',
    progress: '',
    notice: '',
    error: '',
    queue: [],
  });
  const pendingTasksRef = useRef<QueuedTask[]>([]);
  const processingQueueRef = useRef(false);

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    applyPwaIconToDocument(pwaIconState);
  }, [pwaIconState]);

  useEffect(() => {
    try {
      sessionStorage.setItem('day_in_day_out_active_tab', activeTab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', activeTab);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore storage/history errors
    }
  }, [activeTab]);

  const loadConfig = useCallback(async () => {
    const res = await fetch('/api/public-config');
    const cfg = (await res.json()) as PublicConfig;
    setConfig(cfg);
    if (cfg.supabaseClientConfigured) {
      const client = getBrowserSupabase(cfg.supabaseUrl, cfg.supabaseAnonKey);
      setSupabase(client);
      if (client) {
        const { data } = await client.auth.getSession();
        setSession(data.session);
      }
    }
  }, []);

  useEffect(() => {
    loadConfig()
      .catch(() => {})
      .finally(() => setBooting(false));
  }, [loadConfig]);

  useEffect(() => {
    if (!supabase) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  const token = session?.access_token || '';

  const refreshMaterials = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ materials?: StudyMaterial[] }>('/api/materials', token);
    setMaterials(Array.isArray(res?.materials) ? res.materials.filter(Boolean) : []);
  }, [token]);

  const loadExamDetail = useCallback(
    async (examId: string) => {
      if (!token) return;
      const res = await apiFetch<{ exam: ExamRecord; questions: QuestionRecord[] }>(
        `/api/exams/${examId}`,
        token
      );
      setActiveExam(res.exam);
      setActiveQuestions(res.questions);
    },
    [token]
  );

  const refreshExams = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ exams: ExamRecord[] }>('/api/exams', token);
    setExams(res.exams);
    if (res.exams.length > 0) {
      const stillExists = activeExam && res.exams.some((e) => e.id === activeExam.id);
      if (!stillExists) {
        await loadExamDetail(res.exams[0].id);
      }
    } else {
      setActiveExam(null);
      setActiveQuestions([]);
    }
  }, [token, activeExam, loadExamDetail]);

  const refreshWrongBook = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ wrongQuestions: WrongQuestionRecord[] }>(
      '/api/wrong-questions',
      token
    );
    setWrongQuestions(res.wrongQuestions);
  }, [token]);

  const refreshWeakPoints = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ weakPoints: WeakPointRecord[] }>('/api/weak-points', token);
    setWeakPoints(res.weakPoints);
  }, [token]);

  const syncCustomPwaIcon = useCallback(async () => {
    if (!token) return;
    try {
      const state = await apiFetch<PwaIconState>('/api/pwa/icon', token);
      if (state && state.icons) {
        setPwaIconState(state);
        saveCachedPwaIconState(state);
        applyPwaIconToDocument(state);
      }
    } catch {
      // Ignore non-fatal icon sync errors
    }
  }, [token]);

  useEffect(() => {
    if (!token || !config?.schemaReady) return;
    Promise.all([
      refreshMaterials(),
      refreshExams(),
      refreshWrongBook(),
      refreshWeakPoints(),
      syncCustomPwaIcon(),
    ]).catch(() => {});
  }, [
    token,
    config?.schemaReady,
    refreshMaterials,
    refreshExams,
    refreshWrongBook,
    refreshWeakPoints,
    syncCustomPwaIcon,
  ]);

  const handleExamCreated = (exam: ExamRecord, questions: QuestionRecord[]) => {
    setExams((prev) => [exam, ...prev]);
    setActiveExam(exam);
    setActiveQuestions(questions);
    setActiveTab('exam');
  };

  const handleDeleteExam = async (examId: string) => {
    if (!token) return;
    await apiFetch(`/api/exams/${examId}`, token, { method: 'DELETE' });
    setExams((prev) => prev.filter((e) => e.id !== examId));
    if (activeExam?.id === examId) {
      setActiveExam(null);
      setActiveQuestions([]);
    }
    await refreshExams();
  };

  useEffect(() => {
    if (!uploadState.uploading) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [uploadState.uploading]);

  const processUploadQueue = useCallback(async (): Promise<boolean> => {
    if (processingQueueRef.current || !token) return true;
    processingQueueRef.current = true;
    let allSucceeded = true;
    let completedCount = 0;

    try {
      while (pendingTasksRef.current.length > 0) {
        const task = pendingTasksRef.current.shift()!;
        const label = task.bookName.trim() || task.file.name.replace(/\.[^.]+$/, '') || task.file.name;

        setUploadState((prev) => ({
          ...prev,
          uploading: true,
          bookLabel: label,
          progress: '正在准备本地分片解析文档...',
          queue: prev.queue.map((q) =>
            q.id === task.id ? { ...q, status: 'uploading', progress: '开始解析...' } : q
          ),
        }));

        try {
          const result = await ingestStudyMaterial({
            file: task.file,
            token,
            subject: task.subject,
            bookName: task.bookName,
            defaultChapter: task.defaultChapter,
            skipOcr: task.skipOcr,
            pageRange: task.pageRange,
            providerChoice: task.providerChoice,
            onProgress: (msg) =>
              setUploadState((prev) => ({
                ...prev,
                progress: msg,
                queue: prev.queue.map((q) => (q.id === task.id ? { ...q, progress: msg } : q)),
              })),
          });

          const title = result?.material?.book_name || result?.material?.filename || label;
          const chunkTotal = result?.material?.chunk_count ?? 0;
          completedCount += 1;
          await refreshMaterials();

          const doneSummary = `已入库《${title}》· ${result.chapterCount} 章 / ${chunkTotal} 切片${
            result.ocrPageCount > 0 ? `（含识图 ${result.ocrPageCount} 页）` : ''
          }`;

          setUploadState((prev) => ({
            ...prev,
            notice:
              completedCount > 1
                ? `队列已完成 ${completedCount} 本教辅入库，最新：${doneSummary}`
                : `${doneSummary}，原文件已本地丢弃。`,
            queue: prev.queue.map((q) =>
              q.id === task.id
                ? { ...q, status: 'done', bookLabel: title, progress: doneSummary }
                : q
            ),
          }));
        } catch (err) {
          allSucceeded = false;
          const errMsg = err instanceof Error ? err.message : '教辅解析入库失败';
          setUploadState((prev) => ({
            ...prev,
            error: `《${label}》入库失败：${errMsg}`,
            queue: prev.queue.map((q) =>
              q.id === task.id ? { ...q, status: 'error', progress: '', error: errMsg } : q
            ),
          }));
        }
      }
    } finally {
      processingQueueRef.current = false;
      setUploadState((prev) => ({
        ...prev,
        uploading: false,
        progress: '',
      }));
    }

    return allSucceeded;
  }, [token, refreshMaterials]);

  const startMaterialUpload = useCallback(
    async (params: {
      files: File[];
      subject: Subject;
      bookName: string;
      defaultChapter: string;
      skipOcr: boolean;
      pageRange?: string;
      providerChoice?: ProviderChoice;
    }): Promise<boolean> => {
      if (!token || params.files.length === 0) return false;

      const newTasks: QueuedTask[] = params.files.map((file, idx) => {
        const useCustomName = params.files.length === 1 && params.bookName.trim();
        const derivedName = file.name.replace(/\.[^.]+$/, '').trim() || file.name;
        return {
          id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
          file,
          subject: params.subject,
          bookName: useCustomName ? params.bookName.trim() : derivedName,
          defaultChapter: params.defaultChapter,
          skipOcr: params.skipOcr,
          pageRange: params.pageRange,
          providerChoice: params.providerChoice,
        };
      });

      const queueEntries: UploadQueueItem[] = newTasks.map((t) => ({
        id: t.id,
        fileName: t.file.name,
        fileSize: t.file.size,
        bookLabel: t.bookName,
        subject: t.subject,
        status: 'pending',
        progress: '排队等待本地解析...',
      }));

      pendingTasksRef.current.push(...newTasks);
      setUploadState((prev) => ({
        ...prev,
        uploading: true,
        error: '',
        queue: [...prev.queue, ...queueEntries],
      }));

      return processUploadQueue();
    },
    [token, processUploadQueue]
  );

  const clearUploadFeedback = useCallback(() => {
    setUploadState((prev) => ({
      ...prev,
      notice: '',
      error: '',
    }));
  }, []);

  const clearUploadQueue = useCallback(() => {
    setUploadState((prev) => ({
      ...prev,
      queue: prev.uploading ? prev.queue : [],
    }));
  }, []);

  const handleSignOut = async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    pendingTasksRef.current = [];
    setMaterials([]);
    setExams([]);
    setActiveExam(null);
    setActiveQuestions([]);
    setWrongQuestions([]);
    setWeakPoints([]);
    setUploadState({
      uploading: false,
      bookLabel: '',
      progress: '',
      notice: '',
      error: '',
      queue: [],
    });
  };

  if (booting || !config) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[var(--text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          正在连接云端工作台...
        </div>
      </div>
    );
  }

  if (!config.supabaseConfigured || !config.schemaReady || !session) {
    return (
      <AuthGate
        config={config}
        supabase={supabase}
        theme={theme}
        onThemeChange={setTheme}
        onRefreshConfig={loadConfig}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="bg-[var(--bg-surface)]/95 backdrop-blur-sm border-b border-[var(--border-subtle)] sticky top-0 z-30 no-print">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-3 sm:gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('exam')}
            className="inline-flex items-center gap-2 text-base sm:text-lg font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            <img
              src={pwaIconState.hasCustomIcon ? pwaIconState.icons.icon192 : '/icon.svg'}
              alt=""
              className="w-6 h-6 rounded-md object-cover border border-[var(--border-subtle)] shrink-0"
            />
            <span>day in and day out</span>
          </button>

          <nav className="hidden md:flex items-center gap-1 h-full" aria-label="主导航">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`relative h-full px-3 inline-flex items-center gap-2 text-sm transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[var(--accent-text)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                  {id === 'materials' && uploadState.uploading && (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-[var(--accent)]"
                      aria-label="后台上传中"
                    />
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-3 right-3 h-0.5 rounded-full bg-[var(--accent)]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Three-Mode Theme Switcher */}
            <div
              className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
              role="group"
              aria-label="界面主题切换"
            >
              {THEME_OPTIONS.map(({ id, label, Icon }) => {
                const active = theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTheme(id)}
                    title={`${label}模式`}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">{label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowIconModal(true)}
              title="自定义应用图标与桌面 App 设置"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
            >
              <ImagePlus className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span className="hidden lg:inline">应用图标</span>
            </button>

            <PWAInstallButton />

            <span className="hidden xl:inline text-xs text-[var(--text-muted)] max-w-[130px] truncate">
              {session.user.email}
            </span>

            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] rounded-lg hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">退出</span>
            </button>
          </div>
        </div>

        {/* Mobile Compact Tab Strip */}
        <nav
          className="md:hidden border-t border-[var(--border-subtle)] px-2 py-1.5 flex items-center justify-between gap-1 overflow-x-auto"
          aria-label="移动端主导航"
        >
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
                {id === 'materials' && uploadState.uploading && (
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Persistent Background Upload Banner (visible across all tabs so uploads never cancel silently) */}
      {(uploadState.uploading ||
        (activeTab !== 'materials' && (uploadState.notice || uploadState.error))) && (
        <div className="no-print border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            {uploadState.uploading ? (
              <div className="flex items-center gap-2.5 min-w-0 text-[var(--text-primary)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                <span className="font-semibold truncate max-w-[200px] sm:max-w-xs">
                  正在后台导入《{uploadState.bookLabel}》
                </span>
                <span className="text-[var(--text-muted)] truncate">
                  {uploadState.progress || '解析入库中...'}
                </span>
                <span className="hidden md:inline-block px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium shrink-0">
                  切换页面不会中断队列
                </span>
              </div>
            ) : uploadState.notice ? (
              <div className="flex items-center gap-2 min-w-0 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{uploadState.notice}</span>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0 text-red-600 dark:text-red-400">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{uploadState.error}</span>
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              {activeTab !== 'materials' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('materials')}
                  className="px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium hover:underline"
                >
                  查看资料库
                </button>
              )}
              {!uploadState.uploading && (
                <button
                  type="button"
                  onClick={clearUploadFeedback}
                  aria-label="关闭上传提示"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 lg:px-8 py-6 sm:py-7">
        {activeTab === 'exam' && (
          <ExamGeneratorTab
            token={token}
            config={config}
            materials={materials}
            wrongQuestions={wrongQuestions}
            exams={exams}
            activeExam={activeExam}
            activeQuestions={activeQuestions}
            onOpenMaterialsTab={() => setActiveTab('materials')}
            onSelectExam={loadExamDetail}
            onExamCreated={handleExamCreated}
            onDeleteExam={handleDeleteExam}
            onMarkedWrongQuestions={async () => {
              await Promise.all([refreshWrongBook(), refreshWeakPoints()]);
            }}
          />
        )}

        {activeTab === 'materials' && (
          <MaterialsLibraryTab
            token={token}
            config={config}
            materials={materials}
            uploadState={uploadState}
            onStartUpload={startMaterialUpload}
            onClearUploadFeedback={clearUploadFeedback}
            onClearUploadQueue={clearUploadQueue}
            onMaterialsChanged={refreshMaterials}
            onRefreshConfig={loadConfig}
            onGoToExamTab={() => setActiveTab('exam')}
          />
        )}

        {activeTab === 'grade' && (
          <VisionGraderTab
            token={token}
            config={config}
            exams={exams}
            activeExam={activeExam}
            activeQuestions={activeQuestions}
            onSelectExam={loadExamDetail}
            onGoToExamTab={() => setActiveTab('exam')}
            onGradedSuccess={async () => {
              await Promise.all([refreshWrongBook(), refreshWeakPoints()]);
            }}
          />
        )}

        {activeTab === 'wrong' && (
          <WrongBookTab
            token={token}
            config={config}
            wrongQuestions={wrongQuestions}
            onRefreshWrongBook={refreshWrongBook}
            onRefreshWeakPoints={refreshWeakPoints}
            onVariantExamGenerated={handleExamCreated}
            onGoToGradeTab={() => setActiveTab('grade')}
          />
        )}

        {activeTab === 'advisor' && (
          <ReviewAdvisorTab
            token={token}
            config={config}
            weakPoints={weakPoints}
            onRefreshWeakPoints={refreshWeakPoints}
          />
        )}
      </main>

      <CustomIconModal
        open={showIconModal}
        token={token}
        iconState={pwaIconState}
        onIconStateChange={setPwaIconState}
        onClose={() => setShowIconModal(false)}
      />

      <OfflineIndicator />
    </div>
  );
}
