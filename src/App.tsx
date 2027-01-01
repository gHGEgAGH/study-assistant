import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import {
  AlertCircle,
  BarChart3,
  BookMarked,
  BookOpenCheck,
  BrainCircuit,
  CalendarCheck2,
  CheckCircle2,
  Clock3,
  Compass,
  FileText,
  Layers,
  LayoutDashboard,
  Library,
  Loader2,
  PenLine,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Sliders,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import {
  AdvisorAnalyzePayload,
  BackgroundJobRecord,
  ExamGenPayload,
  ExamGoalConfig,
  ExamRecord,
  GlobalAdvisorTask,
  GlobalExamGenTask,
  GlobalPdfExportTask,
  GlobalTargetedReviewTask,
  ProblemAnalysisResult,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  StudyMaterial,
  Subject,
  SubjectConfig,
  TargetedReviewArchiveRecord,
  TargetedReviewPayload,
  TargetedReviewResult,
  WeakPointRecord,
  WrongQuestionRecord,
} from './types';
import { getBrowserSupabase } from './lib/supabaseClient';
import { apiFetch } from './lib/api';
import {
  clonePresetSubjects,
  DEFAULT_PRESET_ID,
  getDefaultSubjectConfigs,
  resolveSubjectConfig,
  sanitizeSubjectConfigs,
  SUBJECT_PRESETS,
} from './lib/subjects';
import type { UploadResumeCheckpoint } from './lib/materialIngest';
import { applyThemeMode, getStoredTheme, ThemeMode } from './lib/theme';
import {
  applyPwaIconToDocument,
  loadCachedPwaIconState,
  PwaIconState,
  saveCachedPwaIconState,
} from './lib/pwaIconManager';
import {
  applyWallpaperStateToDocument,
  getStoredWallpaper,
  getWallpaperPendingSync,
  normalizeWallpaperConfig,
  resolveWallpaperBackground,
  saveWallpaperConfig,
  setWallpaperPendingSync,
  WallpaperConfig,
} from './lib/wallpaper';
import {
  areWallpaperConfigsEqual,
  decideWallpaperRecoveryAction,
  decideWallpaperRetry,
  getWallpaperUploadDebounceMs,
  needsWallpaperImageUpload,
  mergeSyncedWallpaperConfig,
  reconcileCloudWallpaper,
  transitionWallpaperSyncStatus,
  type WallpaperSyncStatus,
} from './lib/wallpaperSync';
import { AuthGate } from './components/AuthGate';
import type {
  GlobalUploadState,
  StagedUploadFileInput,
  UploadQueueItem,
} from './components/MaterialsLibraryTab';
import { PWAInstallButton } from './components/PWAInstallButton';
import { UserMenu } from './components/UserMenu';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GlobalAsyncToast, StudyToastMessage } from './components/GlobalAsyncToast';
import {
  GlobalSearchModal,
  type GlobalSearchResultItem,
} from './components/GlobalSearchModal';
import {
  clearCachedUserProfile,
  loadCachedUserProfile,
  saveCachedUserProfile,
  type UserProfile,
} from './lib/userProfile';
import { useStudySession } from './hooks/useStudySession';
import { fetchStudyGoalConfig, fetchStudyStatus, saveStudyGoalConfig } from './lib/studyApi';
import {
  EXAM_COUNTDOWN_CHANGE_EVENT,
  getCountdownExamYear,
  setCountdownExamYear,
} from './lib/examCountdown';
import {
  clearOfflineAuthHint,
  loadOfflineAuthHint,
  loadOfflinePublicConfig,
  saveOfflineAuthHint,
  saveOfflinePublicConfig,
} from './lib/srsOfflineStore';

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  chunkKey: string
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      try {
        sessionStorage.removeItem(`stepwise_chunk_retry_${chunkKey}`);
      } catch {
        // ignore storage errors
      }
      return mod;
    } catch (firstErr) {
      // Retry once after a brief pause (handles transient Vite dep re-optimization / network blips)
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        return await factory();
      } catch {
        const storageKey = `stepwise_chunk_retry_${chunkKey}`;
        let alreadyReloaded = false;
        try {
          alreadyReloaded = sessionStorage.getItem(storageKey) === '1';
          if (!alreadyReloaded) {
            sessionStorage.setItem(storageKey, '1');
          }
        } catch {
          alreadyReloaded = true;
        }
        if (!alreadyReloaded && typeof window !== 'undefined') {
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
        throw firstErr;
      }
    }
  });
}

const ExamGeneratorTab = lazyWithRetry(
  () => import('./components/ExamGeneratorTab').then((m) => ({ default: m.ExamGeneratorTab })),
  'ExamGeneratorTab'
);
const MaterialsLibraryTab = lazyWithRetry(
  () => import('./components/MaterialsLibraryTab').then((m) => ({ default: m.MaterialsLibraryTab })),
  'MaterialsLibraryTab'
);
const VisionGraderTab = lazyWithRetry(
  () => import('./components/VisionGraderTab').then((m) => ({ default: m.VisionGraderTab })),
  'VisionGraderTab'
);
const EssayGraderTab = lazyWithRetry(
  () => import('./components/EssayGraderTab').then((m) => ({ default: m.EssayGraderTab })),
  'EssayGraderTab'
);
const PastExamsTab = lazyWithRetry(
  () => import('./components/PastExamsTab').then((m) => ({ default: m.PastExamsTab })),
  'PastExamsTab'
);
const WrongBookTab = lazyWithRetry(
  () => import('./components/WrongBookTab').then((m) => ({ default: m.WrongBookTab })),
  'WrongBookTab'
);
const ReviewAdvisorTab = lazyWithRetry(
  () => import('./components/ReviewAdvisorTab').then((m) => ({ default: m.ReviewAdvisorTab })),
  'ReviewAdvisorTab'
);
const SettingsDrawer = lazyWithRetry(
  () => import('./components/SettingsDrawer').then((m) => ({ default: m.SettingsDrawer })),
  'SettingsDrawer'
);
const StudyDashboardTab = lazyWithRetry(
  () => import('./components/StudyDashboardTab').then((m) => ({ default: m.StudyDashboardTab })),
  'StudyDashboardTab'
);
const DailyReviewTab = lazyWithRetry(
  () => import('./components/DailyReviewTab').then((m) => ({ default: m.DailyReviewTab })),
  'DailyReviewTab'
);
const ReviewQueueTab = lazyWithRetry(
  () => import('./components/ReviewQueueTab').then((m) => ({ default: m.ReviewQueueTab })),
  'ReviewQueueTab'
);
const StudyAnalyticsTab = lazyWithRetry(
  () => import('./components/StudyAnalyticsTab').then((m) => ({ default: m.StudyAnalyticsTab })),
  'StudyAnalyticsTab'
);
const KnowledgeReviewSession = lazyWithRetry(
  () =>
    import('./components/KnowledgeReviewSession').then((m) => ({
      default: m.KnowledgeReviewSession,
    })),
  'KnowledgeReviewSession'
);
const KnowledgeDeckTab = lazyWithRetry(
  () => import('./components/KnowledgeDeckTab').then((m) => ({ default: m.KnowledgeDeckTab })),
  'KnowledgeDeckTab'
);
const StudyGoalConfigPanel = lazyWithRetry(
  () => import('./components/StudyGoalConfigPanel').then((m) => ({ default: m.StudyGoalConfigPanel })),
  'StudyGoalConfigPanel'
);

declare global {
  interface Window {
    __stepwiseOnBack?: () => boolean;
  }
}

function TabLoadingFallback() {
  return (
    <div className="academic-card rounded-2xl p-10 flex items-center justify-center gap-2.5 text-xs text-[var(--text-muted)]">
      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
      <span>正在加载工作区模块...</span>
    </div>
  );
}

type ActiveTab = 'exam' | 'wrong' | 'materials' | 'past_exams' | 'advisor' | 'study';
type PrimaryWorkspace = 'study' | 'exam' | 'wrong_group' | 'library_group';
type ExamSubView = 'preview' | 'grade' | 'essay';
type StudySubView = 'dashboard' | 'daily_review' | 'today_review' | 'knowledge' | 'analytics';

const VARIANT_JOBS_STORAGE_KEY = 'day_in_day_out_variant_jobs_v1';
const TARGETED_REVIEW_STORAGE_KEY = 'day_in_day_out_targeted_review_v1';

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

const PRIMARY_WORKSPACES: Array<{
  id: PrimaryWorkspace;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'study', label: '学习中心', Icon: Compass },
  { id: 'exam', label: '出卷练测', Icon: FileText },
  { id: 'wrong_group', label: '错题补漏', Icon: BookMarked },
  { id: 'library_group', label: '知识资料', Icon: Library },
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
  checkpoint?: UploadResumeCheckpoint;
}

function getInitialNavState(): { tab: ActiveTab; view: ExamSubView; studyView: StudySubView } {
  const parseStudyView = (val: string | null): StudySubView =>
    val === 'daily_review' ||
    val === 'today_review' ||
    val === 'knowledge' ||
    val === 'analytics'
      ? val
      : 'dashboard';

  try {
    const params = new URLSearchParams(window.location.search);
    const urlTab = params.get('tab');
    const urlView = params.get('view');
    const urlSub = params.get('sub');

    if (urlTab === 'grade') {
      return { tab: 'exam', view: 'grade', studyView: 'dashboard' };
    }
    if (urlTab === 'essay') {
      return { tab: 'exam', view: 'essay', studyView: 'dashboard' };
    }
    if (
      urlTab === 'exam' ||
      urlTab === 'wrong' ||
      urlTab === 'materials' ||
      urlTab === 'past_exams' ||
      urlTab === 'advisor' ||
      urlTab === 'study'
    ) {
      return {
        tab: urlTab,
        view: urlView === 'grade' ? 'grade' : urlView === 'essay' ? 'essay' : 'preview',
        studyView: parseStudyView(urlSub),
      };
    }

    const storedTab = sessionStorage.getItem('day_in_day_out_active_tab');
    const storedView = sessionStorage.getItem('day_in_day_out_exam_view');
    const storedStudyView = sessionStorage.getItem('day_in_day_out_study_view');
    if (storedTab === 'grade') {
      return { tab: 'exam', view: 'grade', studyView: 'dashboard' };
    }
    if (storedTab === 'essay') {
      return { tab: 'exam', view: 'essay', studyView: 'dashboard' };
    }
    if (
      storedTab === 'exam' ||
      storedTab === 'wrong' ||
      storedTab === 'materials' ||
      storedTab === 'past_exams' ||
      storedTab === 'advisor' ||
      storedTab === 'study'
    ) {
      return {
        tab: storedTab,
        view: storedView === 'grade' ? 'grade' : storedView === 'essay' ? 'essay' : 'preview',
        studyView: parseStudyView(storedStudyView),
      };
    }
  } catch {
    // Ignore storage/URL errors
  }
  // 首次访问无路由参数时默认进入学习中心督学站
  return { tab: 'study', view: 'preview', studyView: 'dashboard' };
}

function readStoredJobs(): BackgroundJobRecord[] {
  try {
    const raw = sessionStorage.getItem(VARIANT_JOBS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStoredJobs(jobs: BackgroundJobRecord[]): void {
  try {
    sessionStorage.setItem(VARIANT_JOBS_STORAGE_KEY, JSON.stringify(jobs.slice(0, 12)));
  } catch {
    // Ignore storage quota errors
  }
}

function readStoredTargetedReviewTask(): GlobalTargetedReviewTask | null {
  try {
    const raw = sessionStorage.getItem(TARGETED_REVIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GlobalTargetedReviewTask;
    if (parsed && parsed.status === 'done' && parsed.result) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredTargetedReviewTask(task: GlobalTargetedReviewTask | null): void {
  try {
    if (task && task.status === 'done' && task.result) {
      sessionStorage.setItem(TARGETED_REVIEW_STORAGE_KEY, JSON.stringify(task));
    } else if (!task || task.status === 'cancelled') {
      sessionStorage.removeItem(TARGETED_REVIEW_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const initialNav = useMemo(getInitialNavState, []);
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());
  const [wallpaper, setWallpaper] = useState<WallpaperConfig>(() => getStoredWallpaper());
  const wallpaperRef = useRef<WallpaperConfig>(wallpaper);
  wallpaperRef.current = wallpaper;
  const [wallpaperSyncStatus, setWallpaperSyncStatus] = useState<WallpaperSyncStatus>('local_only');
  const wallpaperSyncStatusRef = useRef<WallpaperSyncStatus>('local_only');
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [offlineFallbackUser, setOfflineFallbackUser] = useState<{
    id: string;
    email: string;
  } | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialNav.tab);
  const [lastWrongTab, setLastWrongTab] = useState<'wrong' | 'advisor'>(() =>
    initialNav.tab === 'advisor' ? 'advisor' : 'wrong'
  );
  const [lastLibraryTab, setLastLibraryTab] = useState<'materials' | 'past_exams'>(() =>
    initialNav.tab === 'past_exams' ? 'past_exams' : 'materials'
  );
  const [examView, setExamView] = useState<ExamSubView>(initialNav.view);
  const [studyView, setStudyView] = useState<StudySubView>(initialNav.studyView);
  const [knowledgeSubTab, setKnowledgeSubTab] = useState<'review' | 'deck'>('review');
  const [knowledgeDeckOnlyLeech, setKnowledgeDeckOnlyLeech] = useState<boolean>(false);
  const [knowledgeDeckLeechSeq, setKnowledgeDeckLeechSeq] = useState<number>(0);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [focusWrongRequest, setFocusWrongRequest] = useState<{
    wrongQuestionId: string;
    query?: string;
    seq: number;
  } | null>(null);
  const [focusPaperRequest, setFocusPaperRequest] = useState<{
    paperId: string;
    subject: Subject;
    seq: number;
  } | null>(null);
  const [knowledgeSearchJumpRequest, setKnowledgeSearchJumpRequest] = useState<{
    query: string;
    subject?: string;
    seq: number;
  } | null>(null);
  const [focusWeakPointRequest, setFocusWeakPointRequest] = useState<{
    weakPointId: string;
    subject: Subject;
    seq: number;
  } | null>(null);
  const [focusArchiveRequest, setFocusArchiveRequest] = useState<{
    archiveId: string;
    subject?: Subject;
    seq: number;
  } | null>(null);
  const [focusMaterialRequest, setFocusMaterialRequest] = useState<{
    materialId: string;
    chapter?: string;
    seq: number;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileTableMissing, setProfileTableMissing] = useState(false);
  const [profileEditOpen, setProfileEditOpen] = useState(false);
  const [studyToast, setStudyToast] = useState<StudyToastMessage | null>(null);
  const studyToastTimerRef = useRef<number | null>(null);
  const [checkingStudySchema, setCheckingStudySchema] = useState(false);
  const [studyGoalOpen, setStudyGoalOpen] = useState(false);
  const [studyGoalVersion, setStudyGoalVersion] = useState(0);
  const [examPrefillRequest, setExamPrefillRequest] = useState<{
    subject: Subject;
    units: string;
    mode: '单元测验';
    seq: number;
  } | null>(null);
  const [advisorPrefillRequest, setAdvisorPrefillRequest] = useState<{
    subject: Subject;
    problemText: string;
    seq: number;
  } | null>(null);
  const [studyGoalConfig, setStudyGoalConfig] = useState<ExamGoalConfig>(() => ({
    exam_year: new Date().getFullYear(),
    target_school: '',
    target_major: '',
    target_score: null,
    estimated_retest_line: null,
    subject_target_scores: {},
    weekly_target_minutes: 1800,
    daily_target_minutes: 240,
    subject_notes: '',
    updated_at: '',
  }));

  // 考研倒计时（localStorage）对应的届别：与「考研目标」的 exam_year 双向同步
  const [countdownExamYear, setCountdownExamYearState] = useState<number | null>(() =>
    getCountdownExamYear()
  );
  const lastSyncedExamYearRef = useRef<number | null>(countdownExamYear);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromCountdown = () => setCountdownExamYearState(getCountdownExamYear());
    window.addEventListener(EXAM_COUNTDOWN_CHANGE_EVENT, syncFromCountdown);
    window.addEventListener('storage', syncFromCountdown);
    return () => {
      window.removeEventListener(EXAM_COUNTDOWN_CHANGE_EVENT, syncFromCountdown);
      window.removeEventListener('storage', syncFromCountdown);
    };
  }, []);

  // Custom PWA App Icon state
  const [pwaIconState, setPwaIconState] = useState<PwaIconState>(
    () => loadCachedPwaIconState() || DEFAULT_PWA_ICON_STATE
  );

  // Cloud-synced user workspace state
  const [subjects, setSubjects] = useState<SubjectConfig[]>(() => getDefaultSubjectConfigs());
  const [subjectPresetId, setSubjectPresetId] = useState<string>(DEFAULT_PRESET_ID);
  const [subjectTableMissing, setSubjectTableMissing] = useState(false);
  const [showOnboardingBanner, setShowOnboardingBanner] = useState(false);
  const [materials, setMaterials] = useState<StudyMaterial[]>([]);
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [activeExam, setActiveExam] = useState<ExamRecord | null>(null);
  const activeExamIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeExamIdRef.current = activeExam?.id ?? null;
  }, [activeExam]);
  const [activeQuestions, setActiveQuestions] = useState<QuestionRecord[]>([]);
  const [wrongQuestions, setWrongQuestions] = useState<WrongQuestionRecord[]>([]);
  const [weakPoints, setWeakPoints] = useState<WeakPointRecord[]>([]);
  const [targetedReviews, setTargetedReviews] = useState<TargetedReviewArchiveRecord[]>([]);

  // Persistent multi-file concurrent background upload queue
  const [uploadState, setUploadState] = useState<GlobalUploadState>({
    uploading: false,
    bookLabel: '',
    progress: '',
    notice: '',
    error: '',
    queue: [],
  });
  const pendingTasksRef = useRef<QueuedTask[]>([]);
  const taskMapRef = useRef<Map<string, QueuedTask>>(new Map());
  const processingQueueRef = useRef(false);

  // Global persistent background variant exam generation jobs
  const [variantJobs, setVariantJobs] = useState<BackgroundJobRecord[]>(() => readStoredJobs());
  const [dismissedJobIds, setDismissedJobIds] = useState<string[]>([]);

  // Global persistent exam generation, PDF export, and advisor analysis states
  const [examGenTask, setExamGenTask] = useState<GlobalExamGenTask | null>(null);
  const examGenAbortRef = useRef<AbortController | null>(null);
  const examGenTimersRef = useRef<number[]>([]);
  const examGenTaskIdRef = useRef<string>('');
  const examGenServerJobIdRef = useRef<string | null>(null);

  const [pdfExportTask, setPdfExportTask] = useState<GlobalPdfExportTask | null>(null);
  const pdfBlobUrlRef = useRef<string | null>(null);

  const [advisorTask, setAdvisorTask] = useState<GlobalAdvisorTask | null>(null);
  const advisorAbortRef = useRef<AbortController | null>(null);
  const advisorTimersRef = useRef<number[]>([]);
  const advisorTaskIdRef = useRef<string>('');

  const [targetedReviewTask, setTargetedReviewTask] = useState<GlobalTargetedReviewTask | null>(
    () => readStoredTargetedReviewTask()
  );
  const targetedReviewAbortRef = useRef<AbortController | null>(null);
  const targetedReviewTaskIdRef = useRef<string>('');
  const targetedReviewServerJobIdRef = useRef<string | null>(null);
  const [reviewLectureJumpSeq, setReviewLectureJumpSeq] = useState(0);

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    applyWallpaperStateToDocument(wallpaper);
  }, [wallpaper]);

  // 视口方向变化（旋转/窗口拉伸跨横竖）时重选对应方向的壁纸版本
  const [, setWallpaperOrientationTick] = useState(0);
  useEffect(() => {
    let lastLandscape = window.innerWidth >= window.innerHeight;
    const onResize = () => {
      const landscape = window.innerWidth >= window.innerHeight;
      if (landscape !== lastLandscape) {
        lastLandscape = landscape;
        setWallpaperOrientationTick((t) => t + 1);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const wallpaperTokenRef = useRef('');
  const wallpaperDebounceTimerRef = useRef<number | null>(null);
  const wallpaperRetryTimerRef = useRef<number | null>(null);
  const wallpaperInFlightRef = useRef(false);
  const wallpaperPullInFlightRef = useRef(false);
  const wallpaperQueuedRef = useRef(false);
  const wallpaperPendingSyncRef = useRef<boolean>(getWallpaperPendingSync());
  const wallpaperLoadedCloudRef = useRef(false);
  const wallpaperSyncEpochRef = useRef(0);

  const clearWallpaperTimers = useCallback(() => {
    if (wallpaperDebounceTimerRef.current !== null) {
      window.clearTimeout(wallpaperDebounceTimerRef.current);
      wallpaperDebounceTimerRef.current = null;
    }
    if (wallpaperRetryTimerRef.current !== null) {
      window.clearTimeout(wallpaperRetryTimerRef.current);
      wallpaperRetryTimerRef.current = null;
    }
  }, []);

  const updateWallpaperSyncStatus = useCallback((next: WallpaperSyncStatus) => {
    wallpaperSyncStatusRef.current = next;
    setWallpaperSyncStatus(next);
  }, []);

  const updateWallpaperPendingFlag = useCallback((pending: boolean) => {
    wallpaperPendingSyncRef.current = pending;
    setWallpaperPendingSync(pending);
  }, []);

  // 执行壁纸 PUT 上传：成功后回写服务端资产 URL，失败自动按 2s/5s 重试 2 次，保留本地壁纸不丢
  const uploadWallpaperNow = useCallback(
    async (attempt = 1) => {
      const tk = wallpaperTokenRef.current;
      if (!tk) {
        clearWallpaperTimers();
        wallpaperInFlightRef.current = false;
        wallpaperQueuedRef.current = false;
        updateWallpaperSyncStatus('local_only');
        return;
      }

      if (wallpaperInFlightRef.current) {
        wallpaperQueuedRef.current = true;
        return;
      }

      clearWallpaperTimers();
      wallpaperInFlightRef.current = true;
      wallpaperQueuedRef.current = false;

      const epoch = wallpaperSyncEpochRef.current;
      const sentConfig = wallpaperRef.current;
      updateWallpaperSyncStatus(
        transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
          type: 'SYNC_START',
          authenticated: true,
        })
      );

      try {
        const res = await apiFetch<{ config?: Partial<WallpaperConfig> | null }>(
          '/api/profile/wallpaper',
          tk,
          {
            method: 'PUT',
            body: JSON.stringify({ config: sentConfig }),
          }
        );

        if (epoch !== wallpaperSyncEpochRef.current || !wallpaperTokenRef.current) {
          wallpaperInFlightRef.current = false;
          if (!wallpaperTokenRef.current) updateWallpaperSyncStatus('local_only');
          return;
        }

        // 将服务端返回的资产 URL 写回 React state 和 localStorage，后续滑块调整不再重传 data: 图片
        const merged = mergeSyncedWallpaperConfig(
          wallpaperRef.current,
          sentConfig,
          res?.config
        );
        if (merged.configChanged) {
          wallpaperRef.current = merged.config;
          setWallpaper(merged.config);
          try {
            saveWallpaperConfig(merged.config);
          } catch {
            /* 本地存储超额时保持内存态并继续使用云端资产 URL */
          }
          applyWallpaperStateToDocument(merged.config);
        }

        wallpaperLoadedCloudRef.current = true;
        wallpaperInFlightRef.current = false;

        if (wallpaperQueuedRef.current || merged.hasRemainingLocalChanges) {
          wallpaperQueuedRef.current = false;
          updateWallpaperPendingFlag(true);
          const delayMs = getWallpaperUploadDebounceMs(sentConfig, merged.config);
          if (delayMs === 0) {
            void uploadWallpaperNow(1);
          } else {
            wallpaperDebounceTimerRef.current = window.setTimeout(() => {
              wallpaperDebounceTimerRef.current = null;
              void uploadWallpaperNow(1);
            }, delayMs);
          }
          return;
        }

        updateWallpaperPendingFlag(false);
        updateWallpaperSyncStatus(
          transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
            type: 'SYNC_SUCCESS',
          })
        );
      } catch {
        if (epoch !== wallpaperSyncEpochRef.current || !wallpaperTokenRef.current) {
          wallpaperInFlightRef.current = false;
          if (!wallpaperTokenRef.current) updateWallpaperSyncStatus('local_only');
          return;
        }

        wallpaperInFlightRef.current = false;
        updateWallpaperPendingFlag(true);

        const retryDecision = decideWallpaperRetry(attempt);
        updateWallpaperSyncStatus(
          transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
            type: 'SYNC_ATTEMPT_FAILED',
            authenticated: true,
            failedAttempts: attempt,
          })
        );

        if (retryDecision.shouldRetry && retryDecision.delayMs !== null) {
          wallpaperRetryTimerRef.current = window.setTimeout(() => {
            wallpaperRetryTimerRef.current = null;
            void uploadWallpaperNow(retryDecision.nextAttempt);
          }, retryDecision.delayMs);
        }
      }
    },
    [clearWallpaperTimers, updateWallpaperPendingFlag, updateWallpaperSyncStatus]
  );

  // 调度壁纸云端同步：图片/模式/预设变化立即上传，滑块参数微调 800ms 防抖
  const scheduleWallpaperUpload = useCallback(
    (next: WallpaperConfig, prev: WallpaperConfig | null, immediate = false) => {
      const tk = wallpaperTokenRef.current;
      updateWallpaperPendingFlag(true);

      if (!tk) {
        clearWallpaperTimers();
        updateWallpaperSyncStatus(
          transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
            type: 'LOCAL_CHANGE',
            authenticated: false,
          })
        );
        return;
      }

      updateWallpaperSyncStatus(
        transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
          type: 'LOCAL_CHANGE',
          authenticated: true,
        })
      );
      clearWallpaperTimers();

      if (wallpaperInFlightRef.current) {
        wallpaperQueuedRef.current = true;
        return;
      }

      const delayMs = getWallpaperUploadDebounceMs(prev, next, immediate);
      if (delayMs === 0) {
        void uploadWallpaperNow(1);
      } else {
        wallpaperDebounceTimerRef.current = window.setTimeout(() => {
          wallpaperDebounceTimerRef.current = null;
          void uploadWallpaperNow(1);
        }, delayMs);
      }
    },
    [clearWallpaperTimers, updateWallpaperPendingFlag, updateWallpaperSyncStatus, uploadWallpaperNow]
  );

  // 拉取云端壁纸并与本地对账：GET 失败或云端为空绝不覆盖本地，必要时自动补传
  const pullAndReconcileWallpaper = useCallback(
    async (tk: string) => {
      if (!tk) {
        clearWallpaperTimers();
        wallpaperLoadedCloudRef.current = false;
        updateWallpaperSyncStatus('local_only');
        return;
      }
      if (wallpaperPullInFlightRef.current) return;

      const epoch = wallpaperSyncEpochRef.current;
      wallpaperPullInFlightRef.current = true;
      updateWallpaperSyncStatus(
        transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
          type: 'AUTH_CHANGED',
          authenticated: true,
        })
      );

      try {
        const res = await apiFetch<{ config?: Partial<WallpaperConfig> | null }>(
          '/api/profile/wallpaper',
          tk
        );
        if (epoch !== wallpaperSyncEpochRef.current || wallpaperTokenRef.current !== tk) {
          return;
        }

        wallpaperLoadedCloudRef.current = true;
        const localConfig = wallpaperRef.current;
        const localPending = wallpaperPendingSyncRef.current || getWallpaperPendingSync();
        const decision = reconcileCloudWallpaper({
          localConfig,
          cloudConfig: res?.config ?? null,
          localPendingSync: localPending,
        });

        if (decision.action === 'apply_cloud') {
          if (!areWallpaperConfigsEqual(localConfig, decision.config)) {
            wallpaperRef.current = decision.config;
            setWallpaper(decision.config);
            try {
              saveWallpaperConfig(decision.config);
            } catch {
              /* 忽略本地配额错误 */
            }
            applyWallpaperStateToDocument(decision.config);
          }
          updateWallpaperPendingFlag(false);
          updateWallpaperSyncStatus('synced');
        } else if (decision.action === 'upload_local') {
          updateWallpaperPendingFlag(true);
          void uploadWallpaperNow(1);
        } else {
          updateWallpaperPendingFlag(false);
          updateWallpaperSyncStatus('synced');
        }
      } catch {
        if (epoch !== wallpaperSyncEpochRef.current || wallpaperTokenRef.current !== tk) {
          return;
        }
        // GET 失败时保持本地壁纸不动，仅把状态置为失败以便重试或联网后恢复
        updateWallpaperSyncStatus(
          transitionWallpaperSyncStatus(wallpaperSyncStatusRef.current, {
            type: 'PULL_FAILED',
            authenticated: true,
          })
        );
      } finally {
        wallpaperPullInFlightRef.current = false;
      }
    },
    [clearWallpaperTimers, updateWallpaperPendingFlag, updateWallpaperSyncStatus, uploadWallpaperNow]
  );

  const handleWallpaperChange = useCallback(
    (rawNext: WallpaperConfig) => {
      const prev = wallpaperRef.current;
      const next = normalizeWallpaperConfig(rawNext);
      wallpaperRef.current = next;
      setWallpaper(next);
      try {
        saveWallpaperConfig(next);
      } catch {
        /* 云端为准，本地超额忽略 */
      }
      applyWallpaperStateToDocument(next);

      if (
        areWallpaperConfigsEqual(prev, next) &&
        wallpaperSyncStatusRef.current === 'synced' &&
        !wallpaperPendingSyncRef.current
      ) {
        return;
      }
      scheduleWallpaperUpload(next, prev);
    },
    [scheduleWallpaperUpload]
  );

  // 点击设置抽屉中的“同步失败，点击重试”时立即补传或重新拉取
  const handleRetryWallpaperSync = useCallback(() => {
    const tk = wallpaperTokenRef.current;
    const action = decideWallpaperRecoveryAction({
      authenticated: Boolean(tk),
      status: wallpaperSyncStatusRef.current,
      hasPendingSync: wallpaperPendingSyncRef.current,
      hasLoadedCloud: wallpaperLoadedCloudRef.current,
      hasUnsyncedDataUrl: needsWallpaperImageUpload(wallpaperRef.current),
      manualTrigger: true,
    });
    if (action === 'none') {
      if (!tk) updateWallpaperSyncStatus('local_only');
      return;
    }
    clearWallpaperTimers();
    if (action === 'reconcile') {
      void pullAndReconcileWallpaper(tk);
    } else {
      void uploadWallpaperNow(1);
    }
  }, [clearWallpaperTimers, pullAndReconcileWallpaper, updateWallpaperSyncStatus, uploadWallpaperNow]);

  useEffect(() => {
    applyPwaIconToDocument(pwaIconState);
  }, [pwaIconState]);

  useEffect(() => {
    try {
      sessionStorage.setItem('day_in_day_out_active_tab', activeTab);
      sessionStorage.setItem('day_in_day_out_exam_view', examView);
      sessionStorage.setItem('day_in_day_out_study_view', studyView);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', activeTab);
      if (activeTab === 'exam') {
        url.searchParams.set('view', examView);
        url.searchParams.delete('sub');
      } else if (activeTab === 'study') {
        url.searchParams.delete('view');
        url.searchParams.set('sub', studyView);
      } else {
        url.searchParams.delete('view');
        url.searchParams.delete('sub');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore storage/history errors
    }
    if (activeTab === 'wrong' || activeTab === 'advisor') {
      setLastWrongTab(activeTab);
    } else if (activeTab === 'materials' || activeTab === 'past_exams') {
      setLastLibraryTab(activeTab);
    }
  }, [activeTab, examView, studyView]);

  useEffect(() => {
    writeStoredJobs(variantJobs);
  }, [variantJobs]);

  useEffect(() => {
    writeStoredTargetedReviewTask(targetedReviewTask);
  }, [targetedReviewTask]);

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/public-config');
      const cfg = (await res.json()) as PublicConfig;
      setConfig(cfg);
      saveOfflinePublicConfig(cfg);
      setOfflineFallbackUser(null);
      if (cfg.supabaseClientConfigured) {
        const client = getBrowserSupabase(cfg.supabaseUrl, cfg.supabaseAnonKey);
        setSupabase(client);
        if (client) {
          const { data } = await client.auth.getSession();
          setSession(data.session);
          if (data.session?.user?.id) {
            saveOfflineAuthHint(data.session.user.id, data.session.user.email || '');
          }
        }
      }
    } catch {
      // Phase 2C：离线启动兜底 —— 断网且本机存在已登录会话缓存时，不阻断进入离线翻卡模式
      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      const cachedCfg = loadOfflinePublicConfig();
      const authHint = loadOfflineAuthHint();
      if (isOfflineNow && authHint) {
        setConfig(
          cachedCfg || {
            supabaseConfigured: true,
            supabaseClientConfigured: true,
            supabaseUrl: '',
            supabaseAnonKey: '',
            schemaReady: true,
            materialColsReady: true,
            studyCenterReady: true,
            srsReady: true,
            schemaCheckError: '',
            llm: {
              geminiReady: false,
              customReady: false,
              customTextModel: '',
              defaultProvider: 'openai_compatible',
            },
          }
        );
        setOfflineFallbackUser({ id: authHint.userId, email: authHint.email });
        setActiveTab('study');
        setStudyView('knowledge');
        setKnowledgeSubTab('review');
      }
    }
  }, []);

  useEffect(() => {
    loadConfig()
      .catch(() => {})
      .finally(() => setBooting(false));
  }, [loadConfig]);

  // 离线启动后恢复联网时自动重载配置与会话，并触发离线翻卡记录补传
  useEffect(() => {
    const onOnline = () => {
      if (offlineFallbackUser || !config) {
        void loadConfig();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [offlineFallbackUser, config, loadConfig]);

  useEffect(() => {
    if (!supabase) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession?.user?.id) {
        saveOfflineAuthHint(nextSession.user.id, nextSession.user.email || '');
        setOfflineFallbackUser(null);
      }
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  const token = session?.access_token || '';
  wallpaperTokenRef.current = token;

  // 登录后拉取云端壁纸并对账；登出时切回“仅保存在本机（未登录）”并清理定时器
  useEffect(() => {
    wallpaperSyncEpochRef.current += 1;
    clearWallpaperTimers();
    wallpaperInFlightRef.current = false;
    wallpaperPullInFlightRef.current = false;
    wallpaperQueuedRef.current = false;
    wallpaperLoadedCloudRef.current = false;

    if (!token) {
      updateWallpaperSyncStatus('local_only');
      return;
    }

    void pullAndReconcileWallpaper(token);
    return () => {
      wallpaperSyncEpochRef.current += 1;
      clearWallpaperTimers();
    };
  }, [token, clearWallpaperTimers, pullAndReconcileWallpaper, updateWallpaperSyncStatus]);

  // 监听网络恢复（online 事件），若存在未同步/失败的壁纸则自动补传或重新拉取对账
  useEffect(() => {
    const onWallpaperOnline = () => {
      const tk = wallpaperTokenRef.current;
      const action = decideWallpaperRecoveryAction({
        authenticated: Boolean(tk),
        status: wallpaperSyncStatusRef.current,
        hasPendingSync: wallpaperPendingSyncRef.current,
        hasLoadedCloud: wallpaperLoadedCloudRef.current,
        hasUnsyncedDataUrl: needsWallpaperImageUpload(wallpaperRef.current),
        manualTrigger: false,
      });
      if (action === 'none') return;
      if (wallpaperInFlightRef.current || wallpaperPullInFlightRef.current) return;
      clearWallpaperTimers();
      if (action === 'reconcile') {
        void pullAndReconcileWallpaper(tk);
      } else {
        void uploadWallpaperNow(1);
      }
    };
    window.addEventListener('online', onWallpaperOnline);
    return () => window.removeEventListener('online', onWallpaperOnline);
  }, [clearWallpaperTimers, pullAndReconcileWallpaper, uploadWallpaperNow]);

  // 登录后携带鉴权 token 刷新一次配置，获取已脱敏保护的完整模型显示名称
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch('/api/public-config', {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: PublicConfig | null) => {
        if (!cancelled && cfg) setConfig(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  // 倒计时届别变化时，把 exam_year 同步回云端考研目标配置（目标面板里保存过的值不再重复写）
  useEffect(() => {
    if (countdownExamYear == null || !token) return;
    if (lastSyncedExamYearRef.current === countdownExamYear) return;
    lastSyncedExamYearRef.current = countdownExamYear;
    saveStudyGoalConfig(token, { exam_year: countdownExamYear })
      .then((res) => {
        if (res?.goal) setStudyGoalConfig(res.goal);
      })
      .catch(() => {});
  }, [countdownExamYear, token]);

  const pushStudyToast = useCallback((type: 'success' | 'error', message: string) => {
    if (studyToastTimerRef.current) {
      window.clearTimeout(studyToastTimerRef.current);
    }
    setStudyToast({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type,
      message,
    });
    studyToastTimerRef.current = window.setTimeout(() => {
      setStudyToast(null);
      studyToastTimerRef.current = null;
    }, 4500);
  }, []);

  // GAP-12：全局 Ctrl/Cmd + K 快捷键呼出跨模块知识检索弹窗
  useEffect(() => {
    if (!token) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [token]);

  // GAP-12：全局搜索命中项直达对应工作区与子视图
  const handleGlobalSearchNavigate = useCallback(
    (item: GlobalSearchResultItem, query: string) => {
      const seq = Date.now();
      switch (item.type) {
        case 'wrong_question':
          setActiveTab('wrong');
          setFocusWrongRequest({ wrongQuestionId: item.id, query, seq });
          break;
        case 'past_exam':
          setActiveTab('past_exams');
          setFocusPaperRequest({
            paperId: String(item.meta?.paperId || item.id),
            subject: item.subject || subjects[0]?.name || '数学一',
            seq,
          });
          break;
        case 'knowledge_card':
          setActiveTab('study');
          setStudyView('knowledge');
          setKnowledgeSubTab('deck');
          setKnowledgeDeckOnlyLeech(false);
          setKnowledgeSearchJumpRequest({
            query,
            subject: item.subject || undefined,
            seq,
          });
          break;
        case 'weak_point':
          setActiveTab('advisor');
          setFocusWeakPointRequest({
            weakPointId: String(item.meta?.weakPointId || item.id),
            subject: item.subject || subjects[0]?.name || '数学一',
            seq,
          });
          break;
        case 'targeted_review':
          setActiveTab('advisor');
          setFocusArchiveRequest({
            archiveId: String(item.meta?.archiveId || item.id),
            subject: item.subject || undefined,
            seq,
          });
          break;
        case 'material_chunk':
          setActiveTab('materials');
          setFocusMaterialRequest({
            materialId: String(item.meta?.materialId || ''),
            chapter: item.meta?.chapter ? String(item.meta.chapter) : undefined,
            seq,
          });
          break;
        default:
          break;
      }
    },
    [subjects]
  );

  const studySession = useStudySession(
    token,
    Boolean(token && config?.schemaReady && config?.studyCenterReady !== false),
    pushStudyToast
  );

  const handleRecheckStudySchema = useCallback(async () => {
    if (!token) return;
    setCheckingStudySchema(true);
    try {
      const status = await fetchStudyStatus(token);
      setConfig((prev) => (prev ? { ...prev, studyCenterReady: status.ready } : prev));
      if (status.ready) {
        pushStudyToast('success', '学习中心数据表已就绪！');
      } else {
        pushStudyToast(
          'error',
          `尚缺少数据表：${status.missingTables.join('、')}，请在 Supabase SQL Editor 执行第 13 节增量 SQL。`
        );
      }
    } catch (err) {
      pushStudyToast(
        'error',
        err instanceof Error ? err.message : '检查学习中心数据表状态失败'
      );
    } finally {
      setCheckingStudySchema(false);
    }
  }, [token, pushStudyToast]);

  const handleRecheckSrsSchema = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch('/api/public-config?fresh=1', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const cfg = (await res.json()) as PublicConfig;
        setConfig(cfg);
        if (cfg.srsReady) {
          pushStudyToast('success', '知识点记忆卡（SRS）数据表已就绪！');
        } else {
          pushStudyToast(
            'error',
            'SRS 数据表仍未就绪，请在 Supabase SQL Editor 执行 20261225_srs_phase1.sql。'
          );
        }
      }
    } catch (err) {
      pushStudyToast('error', err instanceof Error ? err.message : '重新检测 SRS 数据表失败');
    }
  }, [token, pushStudyToast]);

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
      const currentActiveId = activeExamIdRef.current;
      const stillExists = Boolean(
        currentActiveId && res.exams.some((e) => e.id === currentActiveId)
      );
      if (!stillExists) {
        await loadExamDetail(res.exams[0].id);
      }
    } else {
      setActiveExam(null);
      setActiveQuestions([]);
    }
  }, [token, loadExamDetail]);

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

  const refreshTargetedReviews = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiFetch<{ reviews?: TargetedReviewArchiveRecord[] }>(
        '/api/targeted-reviews',
        token
      );
      setTargetedReviews(Array.isArray(res?.reviews) ? res.reviews : []);
    } catch {
      // Non-fatal if targeted_reviews table not initialized yet
    }
  }, [token]);

  const handleDeleteTargetedReview = useCallback(
    async (reviewId: string) => {
      if (!token) return;
      await apiFetch(`/api/targeted-reviews/${reviewId}`, token, { method: 'DELETE' });
      setTargetedReviews((prev) => prev.filter((r) => r.id !== reviewId));
    },
    [token]
  );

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

  const syncBackgroundJobs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiFetch<{ jobs?: BackgroundJobRecord[] }>('/api/jobs', token);
      if (Array.isArray(res?.jobs) && res.jobs.length > 0) {
        setVariantJobs((prev) => {
          const map = new Map<string, BackgroundJobRecord>();
          for (const j of prev) map.set(j.id, j);
          for (const j of res.jobs!) map.set(j.id, j);
          return Array.from(map.values())
            .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
            .slice(0, 12);
        });
      }
    } catch {
      // Non-fatal if background jobs endpoint temporarily empty
    }
  }, [token]);

  const userId = session?.user?.id || offlineFallbackUser?.id || '';

  // Hydrate cached user profile by userId for instant display across reloads
  useEffect(() => {
    if (!userId) {
      setUserProfile(null);
      return;
    }
    const cached = loadCachedUserProfile(userId);
    setUserProfile(cached);
  }, [userId]);

  const refreshUserProfile = useCallback(async () => {
    if (!token || !userId) return;
    try {
      const res = await apiFetch<{
        profile: UserProfile | null;
        tableMissing?: boolean;
      }>('/api/profile', token);
      setProfileTableMissing(Boolean(res?.tableMissing));
      if (res?.profile) {
        setUserProfile(res.profile);
        saveCachedUserProfile(userId, res.profile);
      } else if (!res?.tableMissing) {
        const emptyProfile: UserProfile = {
          display_name: '',
          avatar_path: null,
          avatar_version: 0,
        };
        setUserProfile(emptyProfile);
        saveCachedUserProfile(userId, emptyProfile);
      }
    } catch {
      // 静默降级：/api/profile 404 或异常时使用默认首字头像 + 邮箱前缀，不报错
    }
  }, [token, userId]);

  const handleUserProfileChange = useCallback(
    (next: UserProfile) => {
      setUserProfile(next);
      setProfileTableMissing(false);
      if (userId) {
        saveCachedUserProfile(userId, next);
      }
    },
    [userId]
  );

  const refreshSubjectsProfile = useCallback(async () => {
    if (!token || !userId) return;
    const localKey = `stepwise_subjects_${userId}`;
    const dismissKey = `stepwise_onboarding_dismissed_${userId}`;
    let localDraft: { presetId?: string; subjects?: SubjectConfig[] } | null = null;
    try {
      const raw = localStorage.getItem(localKey);
      if (raw) localDraft = JSON.parse(raw);
    } catch {
      // Ignore storage errors
    }

    try {
      const res = await apiFetch<{
        presetId: string;
        subjects: SubjectConfig[];
        tableMissing?: boolean;
        hasCustomProfile?: boolean;
      }>('/api/subjects', token);

      setSubjectTableMissing(Boolean(res.tableMissing));

      if (res.hasCustomProfile) {
        const cleaned = sanitizeSubjectConfigs(res.subjects);
        setSubjects(cleaned);
        setSubjectPresetId(res.presetId || DEFAULT_PRESET_ID);
        setShowOnboardingBanner(false);
        try {
          localStorage.setItem(
            localKey,
            JSON.stringify({ presetId: res.presetId, subjects: cleaned })
          );
        } catch {
          // Ignore quota errors
        }
      } else if (localDraft?.subjects?.length) {
        const cleaned = sanitizeSubjectConfigs(localDraft.subjects);
        setSubjects(cleaned);
        setSubjectPresetId(localDraft.presetId || DEFAULT_PRESET_ID);
        setShowOnboardingBanner(false);
      } else {
        setSubjects(getDefaultSubjectConfigs());
        setSubjectPresetId(DEFAULT_PRESET_ID);
        try {
          setShowOnboardingBanner(!localStorage.getItem(dismissKey));
        } catch {
          setShowOnboardingBanner(true);
        }
      }
    } catch {
      if (localDraft?.subjects?.length) {
        setSubjects(sanitizeSubjectConfigs(localDraft.subjects));
        setSubjectPresetId(localDraft.presetId || DEFAULT_PRESET_ID);
      }
    }
  }, [token, userId]);

  const handleSaveSubjects = useCallback(
    async (
      nextPresetId: string,
      nextSubjects: SubjectConfig[]
    ): Promise<{ tableMissing?: boolean }> => {
      const cleaned = sanitizeSubjectConfigs(nextSubjects);
      setSubjects(cleaned);
      setSubjectPresetId(nextPresetId);
      setShowOnboardingBanner(false);

      if (userId) {
        try {
          localStorage.setItem(
            `stepwise_subjects_${userId}`,
            JSON.stringify({ presetId: nextPresetId, subjects: cleaned })
          );
          localStorage.setItem(`stepwise_onboarding_dismissed_${userId}`, '1');
        } catch {
          // Ignore storage errors
        }
      }

      if (!token) return { tableMissing: false };
      const res = await apiFetch<{
        ok: boolean;
        presetId: string;
        subjects: SubjectConfig[];
        tableMissing?: boolean;
      }>('/api/subjects', token, {
        method: 'PUT',
        body: JSON.stringify({ presetId: nextPresetId, subjects: cleaned }),
      });

      setSubjectTableMissing(Boolean(res.tableMissing));
      return { tableMissing: res.tableMissing };
    },
    [token, userId]
  );

  const dismissOnboardingBanner = useCallback(() => {
    setShowOnboardingBanner(false);
    if (userId) {
      try {
        localStorage.setItem(`stepwise_onboarding_dismissed_${userId}`, '1');
      } catch {
        // Ignore
      }
    }
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleNativeBack = (): boolean => {
      if (profileEditOpen) {
        setProfileEditOpen(false);
        return true;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (activeTab === 'study' && studyGoalOpen) {
        setStudyGoalOpen(false);
        return true;
      }
      if (showOnboardingBanner) {
        dismissOnboardingBanner();
        return true;
      }
      return false;
    };
    window.__stepwiseOnBack = handleNativeBack;
    return () => {
      if (window.__stepwiseOnBack === handleNativeBack) {
        delete window.__stepwiseOnBack;
      }
    };
  }, [profileEditOpen, settingsOpen, activeTab, studyGoalOpen, showOnboardingBanner, dismissOnboardingBanner]);

  const initFetchersRef = useRef({
    refreshSubjectsProfile,
    refreshUserProfile,
    refreshMaterials,
    refreshExams,
    refreshWrongBook,
    refreshWeakPoints,
    refreshTargetedReviews,
    syncCustomPwaIcon,
    syncBackgroundJobs,
  });

  useEffect(() => {
    initFetchersRef.current = {
      refreshSubjectsProfile,
      refreshUserProfile,
      refreshMaterials,
      refreshExams,
      refreshWrongBook,
      refreshWeakPoints,
      refreshTargetedReviews,
      syncCustomPwaIcon,
      syncBackgroundJobs,
    };
  });

  useEffect(() => {
    if (!token || !config?.schemaReady) return;
    const fetchers = initFetchersRef.current;
    Promise.all([
      fetchers.refreshSubjectsProfile(),
      fetchers.refreshUserProfile(),
      fetchers.refreshMaterials(),
      fetchers.refreshExams(),
      fetchers.refreshWrongBook(),
      fetchers.refreshWeakPoints(),
      fetchers.refreshTargetedReviews(),
      fetchers.syncCustomPwaIcon(),
      fetchers.syncBackgroundJobs(),
      fetchStudyGoalConfig(token)
        .then((res) => {
          if (res?.goal) setStudyGoalConfig(res.goal);
        })
        .catch(() => {}),
    ]).catch(() => {});
  }, [token, config?.schemaReady]);

  // Poll running background variant jobs every 2.5s globally across all tabs
  const runningJobs = useMemo(
    () => variantJobs.filter((j) => j.status === 'running'),
    [variantJobs]
  );

  useEffect(() => {
    if (!token || runningJobs.length === 0) return;

    const pollOnce = async () => {
      for (const job of runningJobs) {
        try {
          const res = await apiFetch<{ job?: BackgroundJobRecord }>(
            `/api/jobs/${job.id}`,
            token
          );
          if (!res?.job) continue;
          const updated = res.job;
          setVariantJobs((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item))
          );

          if (updated.status === 'done') {
            await Promise.all([refreshExams(), refreshWrongBook(), refreshWeakPoints()]);
          }
        } catch {
          // Keep polling quietly on transient network blips
        }
      }
    };

    const timer = setInterval(pollOnce, 2500);
    return () => clearInterval(timer);
  }, [token, runningJobs, refreshExams, refreshWrongBook, refreshWeakPoints]);

  const handleStartBackgroundRepractice = useCallback(
    async (wrongQuestionIds: string[], providerChoice: ProviderChoice): Promise<boolean> => {
      if (!token || wrongQuestionIds.length === 0) return false;
      const res = await apiFetch<{ job: BackgroundJobRecord }>('/api/jobs/repractice', token, {
        method: 'POST',
        body: JSON.stringify({
          wrongQuestionIds,
          providerChoice,
        }),
      });
      if (!res?.job) return false;
      setDismissedJobIds((prev) => prev.filter((id) => id !== res.job.id));
      setVariantJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)].slice(0, 12));
      return true;
    },
    [token]
  );

  const clearTimers = (timersRef: React.MutableRefObject<number[]>) => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  };

  useEffect(() => {
    return () => {
      clearTimers(examGenTimersRef);
      clearTimers(advisorTimersRef);
      if (studyToastTimerRef.current) {
        window.clearTimeout(studyToastTimerRef.current);
      }
      examGenAbortRef.current?.abort();
      advisorAbortRef.current?.abort();
      targetedReviewAbortRef.current?.abort();
      if (pdfBlobUrlRef.current) {
        URL.revokeObjectURL(pdfBlobUrlRef.current);
      }
    };
  }, []);

  const startExamGeneration = useCallback(
    async (payload: ExamGenPayload) => {
      if (!token) return;
      clearTimers(examGenTimersRef);
      examGenAbortRef.current?.abort();
      const prevServerJobId = examGenServerJobIdRef.current;
      examGenServerJobIdRef.current = null;
      if (prevServerJobId) {
        void apiFetch(`/api/exams/generate-jobs/${prevServerJobId}`, token, {
          method: 'DELETE',
        }).catch(() => {});
      }

      const controller = new AbortController();
      examGenAbortRef.current = controller;
      const taskId = `examgen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      examGenTaskIdRef.current = taskId;

      const labelTitle = payload.units.trim() || `${payload.subject} · ${payload.mode}`;
      setExamGenTask({
        id: taskId,
        status: 'running',
        subject: payload.subject,
        mode: payload.mode,
        title: labelTitle,
        stageIndex: 0,
        stageLabel: '检索本地教辅与考纲资料...',
        pct: 12,
        lastPayload: payload,
      });

      const waitAbortable = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (controller.signal.aborted) {
            const abortErr = new Error('已取消当前请求。');
            abortErr.name = 'AbortError';
            reject(abortErr);
            return;
          }
          const timer = window.setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            window.clearTimeout(timer);
            const abortErr = new Error('已取消当前请求。');
            abortErr.name = 'AbortError';
            reject(abortErr);
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
        });

      try {
        const enrichedPayload = {
          ...payload,
          subjectConfig: resolveSubjectConfig(payload.subject, subjects),
        };
        const startRes = await apiFetch<{
          jobId: string;
          status: 'running' | 'done' | 'error' | 'cancelled';
          stageIndex: number;
          stageLabel: string;
          pct: number;
        }>('/api/exams/generate-async', token, {
          method: 'POST',
          body: JSON.stringify(enrichedPayload),
          signal: controller.signal,
        });

        if (controller.signal.aborted || examGenTaskIdRef.current !== taskId) {
          void apiFetch(`/api/exams/generate-jobs/${startRes.jobId}`, token, {
            method: 'DELETE',
          }).catch(() => {});
          return;
        }
        examGenServerJobIdRef.current = startRes.jobId;

        let consecutiveNetErrors = 0;
        let finalResult: {
          exam: ExamRecord;
          questions: QuestionRecord[];
          usedProvider: string;
          ragChunkCount: number;
        } | null = null;

        while (!controller.signal.aborted && examGenTaskIdRef.current === taskId) {
          await waitAbortable(consecutiveNetErrors > 0 ? 2500 : 1800);
          if (controller.signal.aborted || examGenTaskIdRef.current !== taskId) return;

          try {
            const poll = await apiFetch<{
              jobId: string;
              status: 'running' | 'done' | 'error' | 'cancelled';
              stageIndex: number;
              stageLabel: string;
              pct: number;
              errorMessage?: string;
              result?: {
                exam: ExamRecord;
                questions: QuestionRecord[];
                usedProvider: string;
                ragChunkCount: number;
              };
            }>(`/api/exams/jobs/${startRes.jobId}`, token, {
              signal: controller.signal,
            });

            consecutiveNetErrors = 0;

            if (poll.status === 'cancelled') {
              examGenServerJobIdRef.current = null;
              setExamGenTask((prev) =>
                prev && prev.id === taskId
                  ? { ...prev, status: 'cancelled', stageLabel: poll.stageLabel || '已取消试卷生成' }
                  : prev
              );
              return;
            }

            if (poll.status === 'error') {
              throw new Error(poll.errorMessage || '智能出卷失败');
            }

            if (poll.status === 'done' && poll.result) {
              finalResult = poll.result;
              break;
            }

            setExamGenTask((prev) =>
              prev && prev.id === taskId && prev.status === 'running'
                ? {
                    ...prev,
                    stageIndex: poll.stageIndex,
                    stageLabel: poll.stageLabel || prev.stageLabel,
                    pct: Math.max(prev.pct, poll.pct || prev.pct),
                  }
                : prev
            );
          } catch (pollErr) {
            if (pollErr instanceof Error && pollErr.name === 'AbortError') {
              throw pollErr;
            }
            const msg = pollErr instanceof Error ? pollErr.message : String(pollErr);
            const isTransientPollErr =
              msg.includes('网络连接中断') ||
              msg.includes('解析超时') ||
              msg.includes('502') ||
              msg.includes('503') ||
              msg.includes('504');
            if (isTransientPollErr && consecutiveNetErrors < 5) {
              consecutiveNetErrors += 1;
              continue;
            }
            throw pollErr;
          }
        }

        if (!finalResult || examGenTaskIdRef.current !== taskId) return;
        examGenServerJobIdRef.current = null;

        setExams((prev) => [
          finalResult!.exam,
          ...prev.filter((e) => e.id !== finalResult!.exam.id),
        ]);
        setActiveExam(finalResult.exam);
        setActiveQuestions(finalResult.questions);

        setExamGenTask({
          id: taskId,
          status: 'done',
          subject: payload.subject,
          mode: payload.mode,
          title: labelTitle,
          stageIndex: 3,
          stageLabel: '试卷生成完成',
          pct: 100,
          examId: finalResult.exam.id,
          examTitle: finalResult.exam.title,
          questionCount: finalResult.questions.length,
          usedProvider: finalResult.usedProvider,
          ragChunkCount: finalResult.ragChunkCount,
          lastPayload: payload,
          completedAt: Date.now(),
        });
      } catch (err) {
        clearTimers(examGenTimersRef);
        if (examGenTaskIdRef.current !== taskId) return;
        examGenServerJobIdRef.current = null;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        setExamGenTask((prev) =>
          prev && prev.id === taskId
            ? {
                ...prev,
                status: isAbort ? 'cancelled' : 'error',
                stageLabel: isAbort ? '已取消试卷生成' : '试卷生成失败',
                error: isAbort
                  ? undefined
                  : err instanceof Error
                  ? err.message
                  : '智能出卷失败',
              }
            : prev
        );
      }
    },
    [token, subjects]
  );

  const cancelExamGeneration = useCallback(() => {
    clearTimers(examGenTimersRef);
    const serverJobId = examGenServerJobIdRef.current;
    examGenServerJobIdRef.current = null;
    examGenAbortRef.current?.abort();
    if (serverJobId && token) {
      void apiFetch(`/api/exams/generate-jobs/${serverJobId}`, token, {
        method: 'DELETE',
      }).catch(() => {});
    }
    setExamGenTask((prev) =>
      prev && prev.status === 'running'
        ? { ...prev, status: 'cancelled', stageLabel: '已取消试卷生成' }
        : prev
    );
  }, [token]);

  const retryExamGeneration = useCallback(() => {
    if (examGenTask?.lastPayload) {
      void startExamGeneration(examGenTask.lastPayload);
    }
  }, [examGenTask, startExamGeneration]);

  const startPdfExport = useCallback(
    async (
      element: HTMLElement,
      options: { examId: string; filename: string; headerText?: string }
    ) => {
      if (pdfBlobUrlRef.current) {
        URL.revokeObjectURL(pdfBlobUrlRef.current);
        pdfBlobUrlRef.current = null;
      }

      const taskId = `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setPdfExportTask({
        id: taskId,
        status: 'running',
        examId: options.examId,
        filename: `${options.filename}.pdf`,
        stageLabel: '正在准备排版与公式字体...',
        pct: 8,
      });

      try {
        const { exportExamElementToPdf } = await import('./lib/pdfExport');
        const result = await exportExamElementToPdf(element, {
          filename: options.filename,
          headerText: options.headerText,
          onProgressDetail: (detail) => {
            setPdfExportTask((prev) =>
              prev && prev.id === taskId && prev.status === 'running'
                ? { ...prev, stageLabel: detail.message, pct: detail.pct }
                : prev
            );
          },
        });

        pdfBlobUrlRef.current = result.blobUrl;
        setPdfExportTask({
          id: taskId,
          status: 'done',
          examId: options.examId,
          filename: result.filename,
          stageLabel: 'PDF 已下载完成',
          pct: 100,
          blobUrl: result.blobUrl,
          pageCount: result.pageCount,
          completedAt: Date.now(),
        });
      } catch (err) {
        setPdfExportTask((prev) =>
          prev && prev.id === taskId
            ? {
                ...prev,
                status: 'error',
                stageLabel: 'PDF 导出失败',
                error: err instanceof Error ? err.message : 'PDF 生成失败，请重试。',
              }
            : prev
        );
      }
    },
    []
  );

  const dismissPdfExport = useCallback(() => {
    if (pdfBlobUrlRef.current) {
      URL.revokeObjectURL(pdfBlobUrlRef.current);
      pdfBlobUrlRef.current = null;
    }
    setPdfExportTask(null);
  }, []);

  const startAdvisorAnalyze = useCallback(
    async (payload: AdvisorAnalyzePayload) => {
      if (!token) return;
      clearTimers(advisorTimersRef);
      advisorAbortRef.current?.abort();

      const controller = new AbortController();
      advisorAbortRef.current = controller;
      const taskId = `advisor_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      advisorTaskIdRef.current = taskId;
      const hasImage = Boolean(payload.imageBase64);

      setAdvisorTask({
        id: taskId,
        status: 'running',
        subject: payload.subject,
        hasImage,
        stepIndex: 0,
        stageLabel: hasImage ? '上传中（压缩截图与题干载荷）...' : '上传中（发送题干与卡壳思路）...',
        pct: 14,
        lastPayload: payload,
      });

      const stages: Array<[number, number, string, number]> = [
        [
          650,
          1,
          hasImage ? '识别题干中（AI 视觉公式识图）...' : '识别题干中（解析语义与考点）...',
          36,
        ],
        [2600, 2, '检索本地资料与联网深度剖析中...', 68],
        [7200, 3, '正在写入薄弱点记忆档案...', 89],
      ];

      for (const [delay, stepIndex, stageLabel, pct] of stages) {
        advisorTimersRef.current.push(
          window.setTimeout(() => {
            if (advisorTaskIdRef.current !== taskId) return;
            setAdvisorTask((prev) =>
              prev && prev.id === taskId && prev.status === 'running'
                ? { ...prev, stepIndex, stageLabel, pct }
                : prev
            );
          }, delay)
        );
      }

      try {
        const res = await apiFetch<ProblemAnalysisResult>('/api/advisor/analyze-problem', token, {
          method: 'POST',
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        clearTimers(advisorTimersRef);
        if (advisorTaskIdRef.current !== taskId) return;

        await refreshWeakPoints();

        setAdvisorTask({
          id: taskId,
          status: 'done',
          subject: payload.subject,
          hasImage,
          stepIndex: 3,
          stageLabel: '剖析已完成并写入薄弱点记忆',
          pct: 100,
          result: res,
          lastPayload: payload,
          completedAt: Date.now(),
        });
      } catch (err) {
        clearTimers(advisorTimersRef);
        if (advisorTaskIdRef.current !== taskId) return;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        setAdvisorTask((prev) =>
          prev && prev.id === taskId
            ? {
                ...prev,
                status: isAbort ? 'cancelled' : 'error',
                stageLabel: isAbort ? '已取消剖析' : '剖析失败',
                error: isAbort
                  ? undefined
                  : err instanceof Error
                  ? err.message
                  : '外部难题分析失败，请重试',
              }
            : prev
        );
      }
    },
    [token, refreshWeakPoints]
  );

  const cancelAdvisorAnalyze = useCallback(() => {
    clearTimers(advisorTimersRef);
    advisorAbortRef.current?.abort();
    setAdvisorTask((prev) =>
      prev && prev.status === 'running'
        ? { ...prev, status: 'cancelled', stageLabel: '已取消本次题目剖析' }
        : prev
    );
  }, []);

  const retryAdvisorAnalyze = useCallback(() => {
    if (advisorTask?.lastPayload) {
      void startAdvisorAnalyze(advisorTask.lastPayload);
    }
  }, [advisorTask, startAdvisorAnalyze]);

  const startTargetedReview = useCallback(
    async (payload: TargetedReviewPayload) => {
      if (!token || payload.weakPointIds.length === 0) return;
      targetedReviewAbortRef.current?.abort();
      const prevServerJobId = targetedReviewServerJobIdRef.current;
      targetedReviewServerJobIdRef.current = null;
      if (prevServerJobId) {
        void apiFetch(`/api/advisor/review-jobs/${prevServerJobId}`, token, {
          method: 'DELETE',
        }).catch(() => {});
      }

      const controller = new AbortController();
      targetedReviewAbortRef.current = controller;
      const taskId = `trev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      targetedReviewTaskIdRef.current = taskId;

      setTargetedReviewTask({
        id: taskId,
        status: 'running',
        subject: payload.subject,
        weakCount: payload.weakPointIds.length,
        stepIndex: 0,
        stageLabel: '正在读取薄弱知识点与历史避坑笔记...',
        pct: 12,
        lastPayload: payload,
      });

      const waitAbortable = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (controller.signal.aborted) {
            const abortErr = new Error('已取消串讲生成。');
            abortErr.name = 'AbortError';
            reject(abortErr);
            return;
          }
          const timer = window.setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            window.clearTimeout(timer);
            const abortErr = new Error('已取消串讲生成。');
            abortErr.name = 'AbortError';
            reject(abortErr);
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
        });

      try {
        const startRes = await apiFetch<{
          jobId: string;
          status: 'running' | 'done' | 'error' | 'cancelled';
          stepIndex: number;
          stageLabel: string;
          pct: number;
        }>('/api/advisor/targeted-review-async', token, {
          method: 'POST',
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (controller.signal.aborted || targetedReviewTaskIdRef.current !== taskId) {
          void apiFetch(`/api/advisor/review-jobs/${startRes.jobId}`, token, {
            method: 'DELETE',
          }).catch(() => {});
          return;
        }
        targetedReviewServerJobIdRef.current = startRes.jobId;

        let consecutiveNetErrors = 0;
        let finalResult: TargetedReviewResult | null = null;

        while (!controller.signal.aborted && targetedReviewTaskIdRef.current === taskId) {
          await waitAbortable(consecutiveNetErrors > 0 ? 2400 : 1600);
          if (controller.signal.aborted || targetedReviewTaskIdRef.current !== taskId) return;

          try {
            const poll = await apiFetch<{
              jobId: string;
              status: 'running' | 'done' | 'error' | 'cancelled';
              stepIndex: number;
              stageLabel: string;
              pct: number;
              errorMessage?: string;
              result?: TargetedReviewResult;
            }>(`/api/advisor/review-jobs/${startRes.jobId}`, token, {
              signal: controller.signal,
            });

            consecutiveNetErrors = 0;

            if (poll.status === 'cancelled') {
              targetedReviewServerJobIdRef.current = null;
              setTargetedReviewTask((prev) =>
                prev && prev.id === taskId
                  ? {
                      ...prev,
                      status: 'cancelled',
                      stageLabel: poll.stageLabel || '已取消本次串讲生成',
                    }
                  : prev
              );
              return;
            }
            if (poll.status === 'error') {
              throw new Error(poll.errorMessage || '生成串讲与微测验失败');
            }
            if (poll.status === 'done' && poll.result) {
              finalResult = poll.result;
              break;
            }

            setTargetedReviewTask((prev) =>
              prev && prev.id === taskId && prev.status === 'running'
                ? {
                    ...prev,
                    stepIndex: poll.stepIndex,
                    stageLabel: poll.stageLabel || prev.stageLabel,
                    pct: Math.max(prev.pct, poll.pct || prev.pct),
                  }
                : prev
            );
          } catch (pollErr) {
            if (pollErr instanceof Error && pollErr.name === 'AbortError') {
              throw pollErr;
            }
            const msg = pollErr instanceof Error ? pollErr.message : String(pollErr);
            const isTransientPollErr =
              msg.includes('网络连接中断') ||
              msg.includes('解析超时') ||
              msg.includes('502') ||
              msg.includes('503') ||
              msg.includes('504');
            if (isTransientPollErr && consecutiveNetErrors < 5) {
              consecutiveNetErrors += 1;
              continue;
            }
            throw pollErr;
          }
        }

        if (!finalResult || targetedReviewTaskIdRef.current !== taskId) return;
        targetedReviewServerJobIdRef.current = null;

        setTargetedReviewTask({
          id: taskId,
          status: 'done',
          subject: payload.subject,
          weakCount: payload.weakPointIds.length,
          stepIndex: 3,
          stageLabel: '串讲与微测验生成完成',
          pct: 100,
          result: finalResult,
          lastPayload: payload,
          completedAt: Date.now(),
        });
        void refreshTargetedReviews();
      } catch (err) {
        if (targetedReviewTaskIdRef.current !== taskId) return;
        targetedReviewServerJobIdRef.current = null;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        setTargetedReviewTask((prev) =>
          prev && prev.id === taskId
            ? {
                ...prev,
                status: isAbort ? 'cancelled' : 'error',
                stageLabel: isAbort ? '已取消串讲生成' : '串讲生成失败',
                error: isAbort
                  ? undefined
                  : err instanceof Error
                  ? err.message
                  : '生成串讲与微测验失败，请重试',
              }
            : prev
        );
      }
    },
    [token, refreshTargetedReviews]
  );

  const cancelTargetedReview = useCallback(() => {
    const serverJobId = targetedReviewServerJobIdRef.current;
    targetedReviewServerJobIdRef.current = null;
    targetedReviewAbortRef.current?.abort();
    if (serverJobId && token) {
      void apiFetch(`/api/advisor/review-jobs/${serverJobId}`, token, {
        method: 'DELETE',
      }).catch(() => {});
    }
    setTargetedReviewTask((prev) =>
      prev && prev.status === 'running'
        ? { ...prev, status: 'cancelled', stageLabel: '已取消本次串讲生成' }
        : prev
    );
  }, [token]);

  const retryTargetedReview = useCallback(() => {
    if (targetedReviewTask?.lastPayload) {
      void startTargetedReview(targetedReviewTask.lastPayload);
    }
  }, [targetedReviewTask, startTargetedReview]);

  const handleRenameExam = async (examId: string, newTitle: string) => {
    if (!token) return;
    const trimmed = newTitle.trim();
    if (!trimmed) throw new Error('试卷大标题不能为空');
    const res = await apiFetch<{ exam: ExamRecord }>(`/api/exams/${examId}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ title: trimmed }),
    });
    if (res.exam) {
      setExams((prev) => prev.map((e) => (e.id === examId ? res.exam : e)));
      setActiveExam((prev) => (prev && prev.id === examId ? res.exam : prev));
    }
  };

  const handleBulkDeleteExams = async (examIds: string[]) => {
    if (!token || examIds.length === 0) return;
    const res = await apiFetch<{ deletedIds: string[]; deletedCount: number }>(
      '/api/exams/bulk-delete',
      token,
      {
        method: 'POST',
        body: JSON.stringify({ examIds }),
      }
    );
    const removedSet = new Set(res.deletedIds || examIds);
    setExams((prev) => prev.filter((e) => !removedSet.has(e.id)));
    if (activeExam && removedSet.has(activeExam.id)) {
      setActiveExam(null);
      setActiveQuestions([]);
    }
    await Promise.all([refreshExams(), refreshWrongBook()]);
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

  // Concurrent multi-file upload pool (respects user fileConcurrency 1..3 & gzip compression preference)
  const processUploadQueue = useCallback(async (): Promise<boolean> => {
    if (processingQueueRef.current || !token) return true;
    processingQueueRef.current = true;
    let allSucceeded = true;
    let completedCount = 0;

    const runSingleTask = async (task: QueuedTask) => {
      const label =
        task.bookName.trim() || task.file.name.replace(/\.[^.]+$/, '') || task.file.name;
      const { getUploadPreferences, ingestStudyMaterial } = await import('./lib/materialIngest');
      const prefs = getUploadPreferences();

      setUploadState((prev) => ({
        ...prev,
        uploading: true,
        bookLabel: label,
        progress: `正在并发解析《${label}》...`,
        queue: prev.queue.map((q) =>
          q.id === task.id
            ? { ...q, status: 'parsing', progressPct: 5, progress: '开始本地解析...' }
            : q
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
          enableCompression: prefs.enableCompression,
          checkpoint: task.checkpoint,
          onCheckpoint: (cp) => {
            task.checkpoint = cp;
          },
          onStage: (stage, pct) =>
            setUploadState((prev) => ({
              ...prev,
              queue: prev.queue.map((q) =>
                q.id === task.id ? { ...q, status: stage, progressPct: pct } : q
              ),
            })),
          onProgress: (msg) =>
            setUploadState((prev) => ({
              ...prev,
              bookLabel: label,
              progress: msg,
              queue: prev.queue.map((q) => (q.id === task.id ? { ...q, progress: msg } : q)),
            })),
        });

        const title = result?.material?.book_name || result?.material?.filename || label;
        const chunkTotal = result?.material?.chunk_count ?? 0;
        completedCount += 1;
        taskMapRef.current.delete(task.id);
        await refreshMaterials();

        const doneSummary = `已入库《${title}》· ${result.chapterCount} 章 / ${chunkTotal} 切片${
          result.ocrPageCount > 0 ? `（含识图 ${result.ocrPageCount} 页）` : ''
        }`;

        setUploadState((prev) => ({
          ...prev,
          notice:
            completedCount > 1
              ? `并发队列已完成 ${completedCount} 本教辅入库，最新：${doneSummary}`
              : `${doneSummary}，原文件已本地丢弃。`,
          queue: prev.queue.map((q) =>
            q.id === task.id
              ? {
                  ...q,
                  status: 'done',
                  progressPct: 100,
                  bookLabel: title,
                  progress: doneSummary,
                  retryable: false,
                }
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
            q.id === task.id
              ? { ...q, status: 'error', progress: '', error: errMsg, retryable: true }
              : q
          ),
        }));
      }
    };

    try {
      const { getUploadPreferences } = await import('./lib/materialIngest');
      while (pendingTasksRef.current.length > 0) {
        const prefs = getUploadPreferences();
        const workerCount = Math.max(
          1,
          Math.min(prefs.fileConcurrency, pendingTasksRef.current.length)
        );
        const worker = async () => {
          while (pendingTasksRef.current.length > 0) {
            const nextTask = pendingTasksRef.current.shift();
            if (!nextTask) break;
            await runSingleTask(nextTask);
          }
        };
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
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
      items: StagedUploadFileInput[];
      skipOcr: boolean;
      pageRange?: string;
      providerChoice?: ProviderChoice;
    }): Promise<boolean> => {
      if (!token || params.items.length === 0) return false;

      const newTasks: QueuedTask[] = params.items.map((item, idx) => {
        const derivedName =
          item.bookName.trim() || item.file.name.replace(/\.[^.]+$/, '').trim() || item.file.name;
        const task: QueuedTask = {
          id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
          file: item.file,
          subject: item.subject,
          bookName: derivedName,
          defaultChapter: item.defaultChapter.trim() || '全书综合',
          skipOcr: params.skipOcr,
          pageRange: params.items.length === 1 ? params.pageRange : undefined,
          providerChoice: params.providerChoice,
        };
        taskMapRef.current.set(task.id, task);
        return task;
      });

      const queueEntries: UploadQueueItem[] = newTasks.map((t) => ({
        id: t.id,
        fileName: t.file.name,
        fileSize: t.file.size,
        bookLabel: t.bookName,
        subject: t.subject,
        subModule: t.defaultChapter,
        status: 'pending',
        progressPct: 0,
        progress: '排队等待并发解析...',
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

  const retryUploadQueueItem = useCallback(
    (itemId: string) => {
      const task = taskMapRef.current.get(itemId);
      if (!task) return;
      if (!pendingTasksRef.current.some((t) => t.id === itemId)) {
        pendingTasksRef.current.push(task);
      }
      setUploadState((prev) => ({
        ...prev,
        uploading: true,
        error: '',
        queue: prev.queue.map((q) =>
          q.id === itemId
            ? {
                ...q,
                status: 'pending',
                error: undefined,
                progress: task.checkpoint?.uploadedBatchIndices?.length
                  ? `断点续传中（已完成 ${task.checkpoint.uploadedBatchIndices.length} 批，跳过重复识图）...`
                  : '重新排队解析中（命中本地解析缓存）...',
              }
            : q
        ),
      }));
      void processUploadQueue();
    },
    [processUploadQueue]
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
    clearOfflineAuthHint();
    clearCachedUserProfile(userId);
    clearCachedUserProfile();
    setUserProfile(null);
    setProfileTableMissing(false);
    setProfileEditOpen(false);
    setOfflineFallbackUser(null);
    if (!supabase) return;
    await supabase.auth.signOut();
    pendingTasksRef.current = [];
    taskMapRef.current.clear();
    clearTimers(examGenTimersRef);
    clearTimers(advisorTimersRef);
    examGenAbortRef.current?.abort();
    advisorAbortRef.current?.abort();
    targetedReviewAbortRef.current?.abort();
    if (pdfBlobUrlRef.current) {
      URL.revokeObjectURL(pdfBlobUrlRef.current);
      pdfBlobUrlRef.current = null;
    }
    setExamGenTask(null);
    setPdfExportTask(null);
    setAdvisorTask(null);
    setTargetedReviewTask(null);
    setStudyToast(null);
    try {
      sessionStorage.removeItem(TARGETED_REVIEW_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setSubjects(getDefaultSubjectConfigs());
    setSubjectPresetId(DEFAULT_PRESET_ID);
    setSubjectTableMissing(false);
    setShowOnboardingBanner(false);
    setMaterials([]);
    setExams([]);
    setActiveExam(null);
    setActiveQuestions([]);
    setWrongQuestions([]);
    setWeakPoints([]);
    setVariantJobs([]);
    setUploadState({
      uploading: false,
      bookLabel: '',
      progress: '',
      notice: '',
      error: '',
      queue: [],
    });
  };

  const activeJobBanner = useMemo(() => {
    const visible = variantJobs.filter((j) => !dismissedJobIds.includes(j.id));
    if (visible.length === 0) return null;
    const running = visible.find((j) => j.status === 'running');
    if (running) return running;
    return visible.find((j) => j.status === 'done' || j.status === 'error') || null;
  }, [variantJobs, dismissedJobIds]);

  const activeUploadWorkers = useMemo(
    () =>
      uploadState.queue.filter((q) => q.status === 'parsing' || q.status === 'uploading').length,
    [uploadState.queue]
  );

  const enabledSubjects = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return active.length > 0 ? active : subjects;
  }, [subjects]);

  const essayTabLabel = useMemo(() => {
    const hasEng1 = enabledSubjects.some((s) => s.category === 'english1');
    const hasEng2 = enabledSubjects.some((s) => s.category === 'english2');
    if (hasEng2 && !hasEng1) return '英语二作文批改';
    if (hasEng1 && !hasEng2) return '英语一作文批改';
    return '英语作文批改';
  }, [enabledSubjects]);

  const activeWorkspace: PrimaryWorkspace = useMemo(() => {
    if (activeTab === 'study') return 'study';
    if (activeTab === 'exam') return 'exam';
    if (activeTab === 'wrong' || activeTab === 'advisor') return 'wrong_group';
    return 'library_group';
  }, [activeTab]);

  const handleSelectWorkspace = useCallback(
    (workspace: PrimaryWorkspace) => {
      if (workspace === 'study') {
        setActiveTab('study');
      } else if (workspace === 'exam') {
        setActiveTab('exam');
      } else if (workspace === 'wrong_group') {
        setActiveTab(lastWrongTab);
      } else {
        setActiveTab(lastLibraryTab);
      }
    },
    [lastWrongTab, lastLibraryTab]
  );

  const wallpaperBg = resolveWallpaperBackground(wallpaper);

  if (booting || !config) {
    // Web 端启动屏：横屏/桌面用 PC 横版图，竖屏手机网页用竖版图；APP 壳页动画不受影响
    return (
      <div
        style={{
          width: "100vw",
          height: "100dvh",
          background: "#f6f8fc",
          overflow: "hidden",
        }}
      >
        <style>{".stepwise-boot-img{display:block;width:100vw;height:100dvh;object-fit:cover;user-select:none;pointer-events:none}.stepwise-boot-portrait{display:none}@media (orientation:portrait){.stepwise-boot-landscape{display:none}.stepwise-boot-portrait{display:block}}"}</style>
        <img
          className="stepwise-boot-img stepwise-boot-landscape"
          src="/loading-pc.gif"
          alt="正在连接云端工作台"
          draggable={false}
        />
        <img
          className="stepwise-boot-img stepwise-boot-portrait"
          src="/loading.gif"
          alt="正在连接云端工作台"
          draggable={false}
        />
      </div>
    );
  }

  const allowOfflineFallback = Boolean(
    offlineFallbackUser && typeof navigator !== 'undefined' && !navigator.onLine
  );

  if (!config.supabaseConfigured || !config.schemaReady || (!session && !allowOfflineFallback)) {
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
    <div
      className={`min-h-screen relative flex flex-col text-[var(--text-primary)] ${
        wallpaperBg ? '' : 'bg-[var(--bg-canvas)]'
      }`}
    >
      {/* Full-Viewport Custom / Preset Wallpaper Layer + Independent Opacity & Fit Controls */}
      {wallpaperBg && (
        <div
          className="fixed inset-0 w-screen h-screen -z-10 pointer-events-none overflow-hidden bg-[var(--bg-canvas)] no-print"
          aria-hidden="true"
        >
          <div
            className={`absolute inset-0 bg-center transition-all duration-300 ${
              wallpaper.fitMode === 'contain' ? 'bg-contain bg-no-repeat' : 'bg-cover'
            }`}
            style={{
              ...(wallpaper.mode === 'custom'
                ? { backgroundImage: wallpaperBg }
                : { background: wallpaperBg }),
              opacity: wallpaper.wallpaperOpacity,
              filter: wallpaper.blurPx > 0 ? `blur(${wallpaper.blurPx}px)` : undefined,
              transform: wallpaper.blurPx > 0 && wallpaper.fitMode === 'cover' ? 'scale(1.04)' : undefined,
            }}
          />
          {wallpaper.overlayOpacity > 0 && (
            <div
              className="absolute inset-0 transition-opacity duration-200"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                opacity: wallpaper.overlayOpacity,
              }}
            />
          )}
        </div>
      )}

      {/* Clean Three-Zone Top Bar (4 Primary Workspaces + Unified Settings Entry) */}
      <header
        className="backdrop-blur-md border-b border-[var(--border-subtle)] sticky top-0 z-30 no-print transition-colors pt-[env(safe-area-inset-top)]"
        style={{
          backgroundColor: wallpaperBg ? 'var(--bg-surface-glass)' : 'var(--bg-surface)',
        }}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 sm:h-15 flex items-center justify-between gap-3 sm:gap-6">
          <UserMenu
            userId={userId}
            userEmail={session?.user?.email || offlineFallbackUser?.email || ''}
            token={token}
            profile={userProfile}
            tableMissing={profileTableMissing}
            editModalOpen={profileEditOpen}
            onEditModalOpenChange={setProfileEditOpen}
            onProfileChange={handleUserProfileChange}
            onOpenSettings={() => setSettingsOpen(true)}
            onSignOut={handleSignOut}
            onNotify={pushStudyToast}
          />

          <nav className="hidden md:flex items-center gap-2 lg:gap-4 h-full" aria-label="主导航">
            {PRIMARY_WORKSPACES.map(({ id, label, Icon }) => {
              const isActive = activeWorkspace === id;
              const isStudyRunning = id === 'study' && studySession.session?.status === 'running';
              const isBusy =
                (id === 'exam' &&
                  (examGenTask?.status === 'running' || pdfExportTask?.status === 'running')) ||
                (id === 'library_group' && uploadState.uploading) ||
                (id === 'wrong_group' &&
                  (runningJobs.length > 0 ||
                    advisorTask?.status === 'running' ||
                    targetedReviewTask?.status === 'running'));
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectWorkspace(id)}
                  className={`relative h-full px-3 lg:px-4 inline-flex items-center gap-2 text-sm transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[var(--accent-text)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                  {isBusy && (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-[var(--accent)]"
                      aria-label={`${label}后台任务运行中`}
                    />
                  )}
                  {isStudyRunning && (
                    <Clock3
                      className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"
                      aria-label="学习计时运行中"
                    />
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-3 right-3 lg:left-4 lg:right-4 h-0.5 rounded-full bg-[var(--accent)]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              title="全局知识检索（快捷键 Ctrl+K / ⌘K）"
              aria-label="全局知识检索"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              <span className="hidden sm:inline">检索</span>
              <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-mono text-[var(--text-muted)]">
                Ctrl K
              </kbd>
            </button>

            <PWAInstallButton />

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="科目配置、壁纸、主题、并发加速与独立 App 设置"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors whitespace-nowrap shrink-0"
            >
              <Sliders className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>设置</span>
            </button>
          </div>
        </div>
      </header>

      {/* Persistent Global Background Activity Banners (Uploads + Async Variant Exam Jobs) */}
      {(uploadState.uploading ||
        (activeTab !== 'materials' && (uploadState.notice || uploadState.error))) && (
        <div
          className="no-print border-b border-[var(--border-subtle)] backdrop-blur-md"
          style={{
            backgroundColor: wallpaperBg ? 'var(--bg-surface-glass)' : 'var(--bg-surface)',
          }}
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            {uploadState.uploading ? (
              <div className="flex items-center gap-2.5 min-w-0 text-[var(--text-primary)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                <span className="font-semibold truncate max-w-[200px] sm:max-w-xs">
                  {activeUploadWorkers > 1
                    ? `正在并发导入 ${activeUploadWorkers} 本教辅`
                    : `正在后台导入《${uploadState.bookLabel}》`}
                </span>
                <span className="text-[var(--text-muted)] truncate">
                  {uploadState.progress || '解析与 Gzip 入库中...'}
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
                  查看导入队列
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

      {activeJobBanner && (
        <div
          className="no-print border-b border-[var(--border-subtle)] backdrop-blur-md"
          style={{
            backgroundColor: wallpaperBg ? 'var(--bg-surface-glass)' : 'var(--bg-surface)',
          }}
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            {activeJobBanner.status === 'running' ? (
              <div className="flex items-center gap-2.5 min-w-0 text-[var(--text-primary)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                <span className="font-semibold truncate">
                  正在后台命制：{activeJobBanner.title}
                </span>
                <span className="hidden sm:inline text-[var(--text-muted)]">
                  可自由切换页面或刷新，完成后将自动提醒跳转
                </span>
              </div>
            ) : activeJobBanner.status === 'done' ? (
              <div className="flex items-center gap-2 min-w-0 text-emerald-700 dark:text-emerald-300">
                <Sparkles className="w-4 h-4 shrink-0" />
                <span className="font-medium truncate">
                  变式重练卷《
                  {activeJobBanner.examTitle || activeJobBanner.title}
                  》已后台生成完成（共 {activeJobBanner.questionCount || '-'} 题）
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0 text-red-600 dark:text-red-400">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  后台变式卷生成失败：{activeJobBanner.errorMessage || '请稍后重试'}
                </span>
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              {activeJobBanner.status === 'done' && activeJobBanner.examId && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      const targetId = activeJobBanner.examId;
                      if (targetId) {
                        await loadExamDetail(targetId);
                      }
                      setActiveTab('exam');
                      setExamView('preview');
                      setDismissedJobIds((prev) => [...prev, activeJobBanner.id]);
                    }}
                    className="px-3 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium transition-colors"
                  >
                    立即打开试卷
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('exam');
                      setExamView('preview');
                      setDismissedJobIds((prev) => [...prev, activeJobBanner.id]);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium hover:bg-[var(--bg-hover)]"
                  >
                    历史列表
                  </button>
                </>
              )}
              {activeJobBanner.status !== 'running' && (
                <button
                  type="button"
                  onClick={() =>
                    setDismissedJobIds((prev) => [...prev, activeJobBanner.id])
                  }
                  aria-label="关闭任务提醒"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Container (clears fixed bottom nav + safe area on mobile) */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 lg:px-8 pt-5 sm:pt-7 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-8 space-y-5">
        {showOnboardingBanner && (
          <section className="no-print academic-card rounded-2xl p-3.5 sm:p-4 border border-[var(--accent)]/30 bg-[var(--accent-soft)]/30 space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                <span>快速选择备考科目组合（后续可在右上角「设置」随时修改）</span>
              </div>
              <button
                type="button"
                onClick={dismissOnboardingBanner}
                aria-label="关闭科目引导"
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {SUBJECT_PRESETS.map((preset) => {
                const isSelected = preset.id === subjectPresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      void handleSaveSubjects(preset.id, clonePresetSubjects(preset.id));
                    }}
                    className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors text-left ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                + 自定义专业课
              </button>
              <button
                type="button"
                onClick={dismissOnboardingBanner}
                className="min-h-[36px] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                稍后再改
              </button>
            </div>
          </section>
        )}

        {activeTab === 'exam' && (
          <div className="space-y-5">
            {/* Consolidated Exam, Grader & English Essay Sub-View Switcher */}
            <div className="no-print flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setExamView('preview')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    examView === 'preview'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  智能出卷与预览
                </button>
                <button
                  type="button"
                  onClick={() => setExamView('grade')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    examView === 'grade'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <PenLine className="w-3.5 h-3.5" />
                  作答与批量批改
                </button>
                <button
                  type="button"
                  onClick={() => setExamView('essay')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    examView === 'essay'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <BookOpenCheck className="w-3.5 h-3.5" />
                  {essayTabLabel}
                </button>
              </div>

              {activeExam && examView !== 'essay' && (
                <div className="text-xs text-[var(--text-muted)] truncate max-w-md">
                  当前试卷：{activeExam.subject} · {activeExam.title}
                </div>
              )}
            </div>

            <Suspense fallback={<TabLoadingFallback />}>
              {examView === 'preview' ? (
                <ExamGeneratorTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  materials={materials}
                  wrongQuestions={wrongQuestions}
                  exams={exams}
                  activeExam={activeExam}
                  activeQuestions={activeQuestions}
                  examGenTask={examGenTask}
                  pdfExportTask={pdfExportTask}
                  onOpenMaterialsTab={() => setActiveTab('materials')}
                  onSelectExam={loadExamDetail}
                  onStartGenerateExam={startExamGeneration}
                  onCancelGenerateExam={cancelExamGeneration}
                  onRetryGenerateExam={retryExamGeneration}
                  onStartPdfExport={startPdfExport}
                  onDismissPdfExport={dismissPdfExport}
                  onRenameExam={handleRenameExam}
                  onBulkDeleteExams={handleBulkDeleteExams}
                  onDeleteExam={handleDeleteExam}
                  onMarkedWrongQuestions={async () => {
                    await Promise.all([refreshWrongBook(), refreshWeakPoints()]);
                  }}
                  onGoToGrader={() => setExamView('grade')}
                  prefillRequest={examPrefillRequest}
                />
              ) : examView === 'grade' ? (
                <VisionGraderTab
                  token={token}
                  config={config}
                  exams={exams}
                  activeExam={activeExam}
                  activeQuestions={activeQuestions}
                  onSelectExam={loadExamDetail}
                  onGoToExamTab={() => setExamView('preview')}
                  onGradedSuccess={async () => {
                    await Promise.all([refreshWrongBook(), refreshWeakPoints()]);
                  }}
                />
              ) : (
                <EssayGraderTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  onNotify={pushStudyToast}
                />
              )}
            </Suspense>
          </div>
        )}

        {(activeTab === 'wrong' || activeTab === 'advisor') && (
          <div className="space-y-5">
            <div className="no-print flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setActiveTab('wrong')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    activeTab === 'wrong'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <BookMarked className="w-3.5 h-3.5" />
                  错题本
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('advisor')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    activeTab === 'advisor'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <BrainCircuit className="w-3.5 h-3.5" />
                  查漏补缺
                </button>
              </div>

              <div className="text-xs text-[var(--text-muted)] tabular-nums">
                错题 {wrongQuestions.length} 题 · 薄弱知识点 {weakPoints.length} 项
              </div>
            </div>

            <Suspense fallback={<TabLoadingFallback />}>
              {activeTab === 'wrong' ? (
                <WrongBookTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  wrongQuestions={wrongQuestions}
                  runningRepractice={runningJobs.length > 0}
                  onRefreshWrongBook={refreshWrongBook}
                  onRefreshWeakPoints={refreshWeakPoints}
                  onStartBackgroundRepractice={handleStartBackgroundRepractice}
                  onGoToGradeTab={() => {
                    setActiveTab('exam');
                    setExamView('grade');
                  }}
                  onNotify={pushStudyToast}
                  focusWrongRequest={focusWrongRequest}
                />
              ) : (
                <ReviewAdvisorTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  weakPoints={weakPoints}
                  targetedReviews={targetedReviews}
                  advisorTask={advisorTask}
                  targetedReviewTask={targetedReviewTask}
                  reviewLectureJumpSeq={reviewLectureJumpSeq}
                  onStartAnalyzeProblem={startAdvisorAnalyze}
                  onCancelAnalyzeProblem={cancelAdvisorAnalyze}
                  onRetryAnalyzeProblem={retryAdvisorAnalyze}
                  onDismissAdvisorTask={() => setAdvisorTask(null)}
                  onStartTargetedReview={startTargetedReview}
                  onCancelTargetedReview={cancelTargetedReview}
                  onRetryTargetedReview={retryTargetedReview}
                  onDismissTargetedReview={() => setTargetedReviewTask(null)}
                  onRefreshTargetedReviews={refreshTargetedReviews}
                  onDeleteTargetedReview={handleDeleteTargetedReview}
                  onVerificationSuccess={async () => {
                    await Promise.all([refreshWeakPoints(), refreshWrongBook()]);
                  }}
                  onNotify={pushStudyToast}
                  prefillRequest={advisorPrefillRequest}
                  focusWeakPointRequest={focusWeakPointRequest}
                  focusArchiveRequest={focusArchiveRequest}
                />
              )}
            </Suspense>
          </div>
        )}

        {(activeTab === 'materials' || activeTab === 'past_exams') && (
          <div className="space-y-5">
            <div className="no-print flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setActiveTab('materials')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    activeTab === 'materials'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Library className="w-3.5 h-3.5" />
                  教辅资料库
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('past_exams')}
                  className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                    activeTab === 'past_exams'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ScrollText className="w-3.5 h-3.5" />
                  历年真题库
                </button>
              </div>

              <div className="text-xs text-[var(--text-muted)] tabular-nums">
                已入库教辅 {materials.length} 份
              </div>
            </div>

            <Suspense fallback={<TabLoadingFallback />}>
              {activeTab === 'materials' ? (
                <MaterialsLibraryTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  materials={materials}
                  uploadState={uploadState}
                  onStartUpload={startMaterialUpload}
                  onRetryQueueItem={retryUploadQueueItem}
                  onClearUploadFeedback={clearUploadFeedback}
                  onClearUploadQueue={clearUploadQueue}
                  onMaterialsChanged={refreshMaterials}
                  onRefreshConfig={loadConfig}
                  onGoToExamTab={() => {
                    setActiveTab('exam');
                    setExamView('preview');
                  }}
                  onOpenSettings={() => setSettingsOpen(true)}
                  focusMaterialRequest={focusMaterialRequest}
                />
              ) : (
                <PastExamsTab
                  token={token}
                  config={config}
                  subjects={subjects}
                  studySession={studySession}
                  onGoToExamTab={() => {
                    setActiveTab('exam');
                    setExamView('preview');
                  }}
                  onSendToAdvisor={({ subject: subj, problemText }) => {
                    setAdvisorPrefillRequest({
                      subject: subj,
                      problemText,
                      seq: Date.now(),
                    });
                    setActiveTab('advisor');
                    pushStudyToast('success', '已带入题干到「查漏补缺 · 外部难题剖析」');
                  }}
                  onWrongQuestionAdded={async () => {
                    await Promise.all([refreshWrongBook(), refreshWeakPoints()]);
                  }}
                  onNotify={pushStudyToast}
                  focusPaperRequest={focusPaperRequest}
                />
              )}
            </Suspense>
          </div>
        )}

        {activeTab === 'study' && (
          <div className="space-y-5">
            {config.studyCenterReady === false ? (
              <section className="academic-card rounded-2xl p-6 space-y-4 max-w-2xl mx-auto">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <h2 className="text-base font-semibold text-[var(--text-primary)]">
                      学习中心数据表（Stepwise 2.0）尚未初始化
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      原有五大模块（出卷练测、错题本、资料库、真题库、查漏补缺）可继续正常使用。请前往
                      Supabase Dashboard → SQL Editor 执行最新版{' '}
                      <code className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] font-mono text-[11px]">
                        supabase_schema.sql
                      </code>{' '}
                      第 13 节增量迁移语句后，点击下方按钮重新检测。
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('exam')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    返回出卷练测
                  </button>
                  <button
                    type="button"
                    disabled={checkingStudySchema}
                    onClick={() => void handleRecheckStudySchema()}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {checkingStudySchema ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    重新检测数据表
                  </button>
                </div>
              </section>
            ) : (
              <>
                <div className="no-print flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={() => setStudyView('dashboard')}
                      className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                        studyView === 'dashboard'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <LayoutDashboard className="w-3.5 h-3.5" />
                      督学站
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudyView('daily_review')}
                      className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                        studyView === 'daily_review'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <CalendarCheck2 className="w-3.5 h-3.5" />
                      每日复盘
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudyView('today_review')}
                      className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                        studyView === 'today_review'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      今日复习
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudyView('knowledge')}
                      className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                        studyView === 'knowledge'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      知识点记忆
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudyView('analytics')}
                      className={`min-h-[38px] px-3.5 sm:px-4 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-all ${
                        studyView === 'analytics'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <BarChart3 className="w-3.5 h-3.5" />
                      学习分析
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {studySession.session && (
                      <div className="text-xs text-[var(--text-muted)] tabular-nums">
                        正在计时：{studySession.session.subject} ·{' '}
                        {studySession.session.status === 'running' ? '计时中' : '已暂停'}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setStudyGoalOpen((v) => !v)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                        studyGoalOpen
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      }`}
                    >
                      <Target className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      <span>
                        {countdownExamYear ?? studyGoalConfig.exam_year} 考研目标
                        {studyGoalConfig.target_score ? ` · ${studyGoalConfig.target_score}分` : ''}
                      </span>
                    </button>
                  </div>
                </div>

                {studyGoalOpen && (
                  <Suspense fallback={<TabLoadingFallback />}>
                    <StudyGoalConfigPanel
                      token={token}
                      goalConfig={{
                        ...studyGoalConfig,
                        exam_year: countdownExamYear ?? studyGoalConfig.exam_year,
                      }}
                      subjects={subjects}
                      presetId={subjectPresetId}
                      onGoalSaved={(nextGoal) => {
                        setStudyGoalConfig(nextGoal);
                        setStudyGoalVersion((n) => n + 1);
                        if (
                          typeof nextGoal.exam_year === 'number' &&
                          nextGoal.exam_year !== getCountdownExamYear()
                        ) {
                          lastSyncedExamYearRef.current = nextGoal.exam_year;
                          setCountdownExamYear(nextGoal.exam_year);
                        }
                      }}
                      onSaveSubjects={handleSaveSubjects}
                      onOpenFullSubjectSettings={() => setSettingsOpen(true)}
                      onNotify={pushStudyToast}
                      onClose={() => setStudyGoalOpen(false)}
                    />
                  </Suspense>
                )}

                <Suspense fallback={<TabLoadingFallback />}>
                  {studyView === 'dashboard' && (
                    <StudyDashboardTab
                      token={token}
                      subjects={subjects}
                      studySession={studySession}
                      weeklyTargetMinutes={studyGoalConfig.weekly_target_minutes}
                      onOpenTodayReviewPlaceholder={() => setStudyView('today_review')}
                      onOpenKnowledgeReview={() => {
                        setStudyView('knowledge');
                        setKnowledgeSubTab('review');
                      }}
                      onNotify={pushStudyToast}
                      onSchemaMissing={() => {
                        setConfig((prev) => (prev ? { ...prev, studyCenterReady: false } : prev));
                      }}
                    />
                  )}

                  {studyView === 'daily_review' && (
                    <DailyReviewTab
                      token={token}
                      subjects={subjects}
                      onNotify={pushStudyToast}
                      onBackToDashboard={() => setStudyView('dashboard')}
                      onSchemaMissing={() => {
                        setConfig((prev) => (prev ? { ...prev, studyCenterReady: false } : prev));
                      }}
                    />
                  )}

                  {studyView === 'today_review' && (
                    <ReviewQueueTab
                      token={token}
                      subjects={subjects}
                      activeSessionId={studySession.session?.id ?? null}
                      onStartVariantRepractice={handleStartBackgroundRepractice}
                      onOpenAdvisor={() => setActiveTab('advisor')}
                      onBackToDashboard={() => setStudyView('dashboard')}
                      onNotify={pushStudyToast}
                      onSchemaMissing={() => {
                        setConfig((prev) => (prev ? { ...prev, studyCenterReady: false } : prev));
                      }}
                    />
                  )}

                  {studyView === 'knowledge' && (
                    <div className="space-y-4">
                      <div className="no-print flex items-center justify-between gap-3">
                        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                          <button
                            type="button"
                            onClick={() => setKnowledgeSubTab('review')}
                            className={`min-h-[34px] px-3.5 py-1 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                              knowledgeSubTab === 'review'
                                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            今日翻卡
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setKnowledgeDeckOnlyLeech(false);
                              setKnowledgeSubTab('deck');
                            }}
                            className={`min-h-[34px] px-3.5 py-1 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                              knowledgeSubTab === 'deck'
                                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            卡库
                          </button>
                        </div>
                      </div>

                      {knowledgeSubTab === 'review' ? (
                        <KnowledgeReviewSession
                          token={token}
                          userId={userId}
                          subjects={subjects}
                          srsReady={config?.srsReady ?? false}
                          onNotify={pushStudyToast}
                          onSchemaMissing={() => {
                            setConfig((prev) => (prev ? { ...prev, srsReady: false } : prev));
                          }}
                          onGoDeck={() => setKnowledgeSubTab('deck')}
                          onRecheckSrsReady={handleRecheckSrsSchema}
                        />
                      ) : (
                        <KnowledgeDeckTab
                          token={token}
                          subjects={subjects}
                          materials={materials}
                          srsReady={config?.srsReady ?? false}
                          initialOnlyLeech={knowledgeDeckOnlyLeech}
                          leechJumpSeq={knowledgeDeckLeechSeq}
                          searchJumpRequest={knowledgeSearchJumpRequest}
                          onNotify={pushStudyToast}
                          onSchemaMissing={() => {
                            setConfig((prev) => (prev ? { ...prev, srsReady: false } : prev));
                          }}
                          onGoReview={() => setKnowledgeSubTab('review')}
                          onRecheckSrsReady={handleRecheckSrsSchema}
                        />
                      )}
                    </div>
                  )}

                  {studyView === 'analytics' && (
                    <StudyAnalyticsTab
                      token={token}
                      subjects={subjects}
                      externalGoalVersion={studyGoalVersion}
                      onOpenGoalConfig={() => setStudyGoalOpen(true)}
                      onGoToDashboard={() => setStudyView('dashboard')}
                      onGoToReviewQueue={() => setStudyView('today_review')}
                      onGoToWrongBook={() => setActiveTab('wrong')}
                      onGoToAdvisor={() => setActiveTab('advisor')}
                      onGoToKnowledgeReview={() => {
                        setStudyView('knowledge');
                        setKnowledgeSubTab('review');
                      }}
                      onGoToKnowledgeDeckLeech={() => {
                        setKnowledgeDeckOnlyLeech(true);
                        setKnowledgeDeckLeechSeq((n) => n + 1);
                        setStudyView('knowledge');
                        setKnowledgeSubTab('deck');
                      }}
                      onPracticeSyllabusModule={(subj, subModule) => {
                        setExamPrefillRequest({
                          subject: subj,
                          units: subModule,
                          mode: '单元测验',
                          seq: Date.now(),
                        });
                        setActiveTab('exam');
                        setExamView('preview');
                        pushStudyToast(
                          'success',
                          `已为你预填「${subj} · ${subModule}」单元测验，可直接生成试卷`
                        );
                      }}
                      onNotify={pushStudyToast}
                      onSchemaMissing={() => {
                        setConfig((prev) => (prev ? { ...prev, studyCenterReady: false } : prev));
                      }}
                    />
                  )}
                </Suspense>
              </>
            )}
          </div>
        )}
      </main>

      <GlobalSearchModal
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        token={token}
        subjects={subjects}
        onNavigateResult={handleGlobalSearchNavigate}
      />

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsDrawer
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            token={token}
            userId={userId}
            userEmail={session?.user?.email || offlineFallbackUser?.email || ''}
            userProfile={userProfile}
            onOpenProfileEdit={() => {
              setSettingsOpen(false);
              setProfileEditOpen(true);
            }}
            theme={theme}
            onThemeChange={setTheme}
            wallpaper={wallpaper}
            onWallpaperChange={handleWallpaperChange}
            wallpaperSyncStatus={wallpaperSyncStatus}
            onRetryWallpaperSync={handleRetryWallpaperSync}
            iconState={pwaIconState}
            onIconStateChange={setPwaIconState}
            subjects={subjects}
            presetId={subjectPresetId}
            subjectTableMissing={subjectTableMissing}
            onSaveSubjects={handleSaveSubjects}
            onSignOut={handleSignOut}
          />
        </Suspense>
      )}

      <GlobalAsyncToast
        examGenTask={examGenTask}
        pdfExportTask={pdfExportTask}
        advisorTask={advisorTask}
        targetedReviewTask={targetedReviewTask}
        studyToast={studyToast}
        onDismissStudyToast={() => setStudyToast(null)}
        onCancelExamGen={cancelExamGeneration}
        onRetryExamGen={retryExamGeneration}
        onDismissExamGen={() => setExamGenTask(null)}
        onOpenGeneratedExam={async (examId) => {
          await loadExamDetail(examId);
          setActiveTab('exam');
          setExamView('preview');
        }}
        onDismissPdfExport={dismissPdfExport}
        onOpenExamById={async (examId) => {
          await loadExamDetail(examId);
          setActiveTab('exam');
          setExamView('preview');
        }}
        onCancelAdvisor={cancelAdvisorAnalyze}
        onRetryAdvisor={retryAdvisorAnalyze}
        onDismissAdvisor={() => setAdvisorTask(null)}
        onOpenAdvisorResult={() => {
          setActiveTab('advisor');
          setAdvisorTask((prev) =>
            prev && prev.status === 'done' ? { ...prev, completedAt: Date.now() } : prev
          );
        }}
        onCancelTargetedReview={cancelTargetedReview}
        onRetryTargetedReview={retryTargetedReview}
        onDismissTargetedReview={() => setTargetedReviewTask(null)}
        onOpenTargetedReview={() => {
          setActiveTab('advisor');
          setReviewLectureJumpSeq((n) => n + 1);
        }}
      />

      {/* Mobile Single-Hand 4-Workspace Bottom Navigation Bar */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 no-print border-t border-[var(--border-subtle)] backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
        style={{
          backgroundColor: wallpaperBg ? 'var(--bg-surface-glass)' : 'var(--bg-surface)',
        }}
        aria-label="移动端底部主导航"
      >
        <div className="grid grid-cols-4 h-14 px-1.5">
          {PRIMARY_WORKSPACES.map(({ id, label, Icon }) => {
            const isActive = activeWorkspace === id;
            const showTimerActive = id === 'study' && studySession.session?.status === 'running';
            const showBusy =
              (id === 'exam' &&
                (examGenTask?.status === 'running' || pdfExportTask?.status === 'running')) ||
              (id === 'library_group' && uploadState.uploading) ||
              (id === 'wrong_group' &&
                (runningJobs.length > 0 ||
                  advisorTask?.status === 'running' ||
                  targetedReviewTask?.status === 'running'));
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectWorkspace(id)}
                className={`relative flex flex-col items-center justify-center gap-1 text-[11px] leading-none font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? 'text-[var(--accent-text)] font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 w-7 h-0.5 rounded-full bg-[var(--accent)]"
                  />
                )}
                <span className="relative inline-flex items-center justify-center">
                  <Icon className="w-4 h-4 shrink-0" />
                  {showBusy && (
                    <Loader2 className="w-2.5 h-2.5 animate-spin text-[var(--accent)] absolute -top-1 -right-2.5" />
                  )}
                  {showTimerActive && (
                    <Clock3 className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400 absolute -top-1 -right-2.5" />
                  )}
                </span>
                <span className="whitespace-nowrap">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <OfflineIndicator
        userId={userId}
        token={token}
        onSynced={(count) => pushStudyToast('success', `已自动补传 ${count} 条离线翻卡记录`)}
      />
    </div>
  );
}
