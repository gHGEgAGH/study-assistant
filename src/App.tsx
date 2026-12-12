import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import {
  AlertCircle,
  BookMarked,
  BookOpenCheck,
  BrainCircuit,
  CheckCircle2,
  FileText,
  Library,
  Loader2,
  PenLine,
  ScrollText,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AdvisorAnalyzePayload,
  BackgroundJobRecord,
  ExamGenPayload,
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
import {
  getUploadPreferences,
  ingestStudyMaterial,
  UploadResumeCheckpoint,
} from './lib/materialIngest';
import { exportExamElementToPdf } from './lib/pdfExport';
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
  resolveWallpaperBackground,
  saveWallpaperConfig,
  WallpaperConfig,
} from './lib/wallpaper';
import { AuthGate } from './components/AuthGate';
import { ExamGeneratorTab } from './components/ExamGeneratorTab';
import {
  GlobalUploadState,
  MaterialsLibraryTab,
  StagedUploadFileInput,
  UploadQueueItem,
} from './components/MaterialsLibraryTab';
import { VisionGraderTab } from './components/VisionGraderTab';
import { EssayGraderTab } from './components/EssayGraderTab';
import { PastExamsTab } from './components/PastExamsTab';
import { WrongBookTab } from './components/WrongBookTab';
import { ReviewAdvisorTab } from './components/ReviewAdvisorTab';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsDrawer } from './components/SettingsDrawer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GlobalAsyncToast } from './components/GlobalAsyncToast';

type ActiveTab = 'exam' | 'wrong' | 'materials' | 'past_exams' | 'advisor';
type ExamSubView = 'preview' | 'grade' | 'essay';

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

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'exam', label: '出卷练测', Icon: FileText },
  { id: 'wrong', label: '错题本', Icon: BookMarked },
  { id: 'materials', label: '资料库', Icon: Library },
  { id: 'past_exams', label: '真题库', Icon: ScrollText },
  { id: 'advisor', label: '查漏补缺', Icon: BrainCircuit },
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

function getInitialNavState(): { tab: ActiveTab; view: ExamSubView } {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlTab = params.get('tab');
    const urlView = params.get('view');

    if (urlTab === 'grade') {
      return { tab: 'exam', view: 'grade' };
    }
    if (urlTab === 'essay') {
      return { tab: 'exam', view: 'essay' };
    }
    if (
      urlTab === 'exam' ||
      urlTab === 'wrong' ||
      urlTab === 'materials' ||
      urlTab === 'past_exams' ||
      urlTab === 'advisor'
    ) {
      return {
        tab: urlTab,
        view: urlView === 'grade' ? 'grade' : urlView === 'essay' ? 'essay' : 'preview',
      };
    }

    const storedTab = sessionStorage.getItem('day_in_day_out_active_tab');
    const storedView = sessionStorage.getItem('day_in_day_out_exam_view');
    if (storedTab === 'grade') {
      return { tab: 'exam', view: 'grade' };
    }
    if (storedTab === 'essay') {
      return { tab: 'exam', view: 'essay' };
    }
    if (
      storedTab === 'exam' ||
      storedTab === 'wrong' ||
      storedTab === 'materials' ||
      storedTab === 'past_exams' ||
      storedTab === 'advisor'
    ) {
      return {
        tab: storedTab,
        view: storedView === 'grade' ? 'grade' : storedView === 'essay' ? 'essay' : 'preview',
      };
    }
  } catch {
    // Ignore storage/URL errors
  }
  return { tab: 'exam', view: 'preview' };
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
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialNav.tab);
  const [examView, setExamView] = useState<ExamSubView>(initialNav.view);
  const [settingsOpen, setSettingsOpen] = useState(false);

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
  const [reviewLectureJumpSeq, setReviewLectureJumpSeq] = useState(0);

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    applyWallpaperStateToDocument(wallpaper);
  }, [wallpaper]);

  const handleWallpaperChange = useCallback((next: WallpaperConfig) => {
    setWallpaper(next);
    saveWallpaperConfig(next);
    applyWallpaperStateToDocument(next);
  }, []);

  useEffect(() => {
    applyPwaIconToDocument(pwaIconState);
  }, [pwaIconState]);

  useEffect(() => {
    try {
      sessionStorage.setItem('day_in_day_out_active_tab', activeTab);
      sessionStorage.setItem('day_in_day_out_exam_view', examView);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', activeTab);
      if (activeTab === 'exam') {
        url.searchParams.set('view', examView);
      } else {
        url.searchParams.delete('view');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore storage/history errors
    }
  }, [activeTab, examView]);

  useEffect(() => {
    writeStoredJobs(variantJobs);
  }, [variantJobs]);

  useEffect(() => {
    writeStoredTargetedReviewTask(targetedReviewTask);
  }, [targetedReviewTask]);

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

  const userId = session?.user?.id || '';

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
    if (!token || !config?.schemaReady) return;
    Promise.all([
      refreshSubjectsProfile(),
      refreshMaterials(),
      refreshExams(),
      refreshWrongBook(),
      refreshWeakPoints(),
      refreshTargetedReviews(),
      syncCustomPwaIcon(),
      syncBackgroundJobs(),
    ]).catch(() => {});
  }, [
    token,
    config?.schemaReady,
    refreshSubjectsProfile,
    refreshMaterials,
    refreshExams,
    refreshWrongBook,
    refreshWeakPoints,
    refreshTargetedReviews,
    syncCustomPwaIcon,
    syncBackgroundJobs,
  ]);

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
          status: 'running' | 'done' | 'error';
          stageIndex: number;
          stageLabel: string;
          pct: number;
        }>('/api/exams/generate-async', token, {
          method: 'POST',
          body: JSON.stringify(enrichedPayload),
          signal: controller.signal,
        });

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
              status: 'running' | 'done' | 'error';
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
    examGenAbortRef.current?.abort();
    setExamGenTask((prev) =>
      prev && prev.status === 'running'
        ? { ...prev, status: 'cancelled', stageLabel: '已取消试卷生成' }
        : prev
    );
  }, []);

  const retryExamGeneration = useCallback(() => {
    if (examGenTask?.lastPayload) {
      void startExamGeneration(examGenTask.lastPayload);
    }
  }, [examGenTask, startExamGeneration]);

  const startPdfExport = useCallback(
    async (element: HTMLElement, options: { examId: string; filename: string }) => {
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
        const result = await exportExamElementToPdf(element, {
          filename: options.filename,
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
          status: 'running' | 'done' | 'error';
          stepIndex: number;
          stageLabel: string;
          pct: number;
        }>('/api/advisor/targeted-review-async', token, {
          method: 'POST',
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        let consecutiveNetErrors = 0;
        let finalResult: TargetedReviewResult | null = null;

        while (!controller.signal.aborted && targetedReviewTaskIdRef.current === taskId) {
          await waitAbortable(consecutiveNetErrors > 0 ? 2400 : 1600);
          if (controller.signal.aborted || targetedReviewTaskIdRef.current !== taskId) return;

          try {
            const poll = await apiFetch<{
              jobId: string;
              status: 'running' | 'done' | 'error';
              stepIndex: number;
              stageLabel: string;
              pct: number;
              errorMessage?: string;
              result?: TargetedReviewResult;
            }>(`/api/advisor/review-jobs/${startRes.jobId}`, token, {
              signal: controller.signal,
            });

            consecutiveNetErrors = 0;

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
    targetedReviewAbortRef.current?.abort();
    setTargetedReviewTask((prev) =>
      prev && prev.status === 'running'
        ? { ...prev, status: 'cancelled', stageLabel: '已取消本次串讲生成' }
        : prev
    );
  }, []);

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

  const activeSubjectsBadgeText = useMemo(
    () => enabledSubjects.slice(0, 3).map((s) => s.name).join(' · '),
    [enabledSubjects]
  );

  const wallpaperBg = resolveWallpaperBackground(wallpaper);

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

      {/* Clean Three-Zone Top Bar (Consolidated 4 Primary Tabs + Unified Settings Trigger) */}
      <header
        className="backdrop-blur-md border-b border-[var(--border-subtle)] sticky top-0 z-30 no-print transition-colors"
        style={{
          backgroundColor: wallpaperBg ? 'var(--bg-surface-glass)' : 'var(--bg-surface)',
        }}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-3 sm:gap-6">
          <button
            type="button"
            onClick={() => {
              setActiveTab('exam');
              setExamView('preview');
            }}
            className="inline-flex items-center gap-2 text-base sm:text-lg font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            <img
              src={pwaIconState.hasCustomIcon ? pwaIconState.icons.icon192 : '/icon.svg'}
              alt=""
              className="w-6 h-6 rounded-md object-cover border border-[var(--border-subtle)] shrink-0"
            />
            <span>Stepwise</span>
          </button>

          <nav className="hidden md:flex items-center gap-2 h-full" aria-label="主导航">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`relative h-full px-3.5 inline-flex items-center gap-2 text-sm transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[var(--accent-text)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                  {id === 'exam' &&
                    (examGenTask?.status === 'running' || pdfExportTask?.status === 'running') && (
                      <Loader2
                        className="w-3.5 h-3.5 animate-spin text-[var(--accent)]"
                        aria-label="出卷或导出进行中"
                      />
                    )}
                  {id === 'materials' && uploadState.uploading && (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-[var(--accent)]"
                      aria-label="后台导入中"
                    />
                  )}
                  {id === 'wrong' && runningJobs.length > 0 && (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-amber-500"
                      aria-label="变式卷后台生成中"
                    />
                  )}
                  {id === 'advisor' && advisorTask?.status === 'running' && (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-[var(--accent)]"
                      aria-label="难题深度剖析中"
                    />
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-3.5 right-3.5 h-0.5 rounded-full bg-[var(--accent)]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="点击切换考试科目组合或新增自定义专业课"
              className="hidden sm:inline-flex items-center gap-1.5 min-h-[36px] max-w-[220px] px-2.5 py-1 text-[11px] font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
              <span className="truncate">{activeSubjectsBadgeText}</span>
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

        {/* Mobile Compact 5-Tab Strip */}
        <nav
          className="md:hidden border-t border-[var(--border-subtle)] px-1.5 py-1.5 grid grid-cols-5 gap-1"
          aria-label="移动端主导航"
        >
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`min-h-[38px] inline-flex items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium rounded-lg whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{label}</span>
                {id === 'exam' &&
                  (examGenTask?.status === 'running' || pdfExportTask?.status === 'running') && (
                    <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
                  )}
                {id === 'materials' && uploadState.uploading && (
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
                )}
                {id === 'wrong' && runningJobs.length > 0 && (
                  <Loader2 className="w-3 h-3 animate-spin text-amber-500 shrink-0" />
                )}
                {id === 'advisor' &&
                  (advisorTask?.status === 'running' || targetedReviewTask?.status === 'running') && (
                    <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
                  )}
              </button>
            );
          })}
        </nav>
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

      {/* Main Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 lg:px-8 py-6 sm:py-7 space-y-5">
        {showOnboardingBanner && (
          <section className="no-print academic-card rounded-2xl p-4 sm:p-5 border border-[var(--accent)]/35 bg-[var(--accent-soft)]/35 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                  <span>欢迎使用 Stepwise · 先选择你的目标专业与备考科目</span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  每个账号的科目配置、教辅资料、试卷与错题均独立隔离。选择一套预设即可自动切换数一/数二考纲、英一/英二作文标准与专业课出题规则：
                </p>
              </div>
              <button
                type="button"
                onClick={dismissOnboardingBanner}
                aria-label="关闭科目引导"
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors text-left ${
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
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                + 自定义专业课 / 细分模块
              </button>
              <button
                type="button"
                onClick={dismissOnboardingBanner}
                className="min-h-[38px] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                保持默认（稍后再改）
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
              <EssayGraderTab token={token} config={config} subjects={subjects} />
            )}
          </div>
        )}

        {activeTab === 'wrong' && (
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
          />
        )}

        {activeTab === 'materials' && (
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
          />
        )}

        {activeTab === 'past_exams' && (
          <PastExamsTab
            token={token}
            config={config}
            subjects={subjects}
            onGoToExamTab={() => {
              setActiveTab('exam');
              setExamView('preview');
            }}
          />
        )}

        {activeTab === 'advisor' && (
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
          />
        )}
      </main>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        token={token}
        userEmail={session.user.email}
        theme={theme}
        onThemeChange={setTheme}
        wallpaper={wallpaper}
        onWallpaperChange={handleWallpaperChange}
        iconState={pwaIconState}
        onIconStateChange={setPwaIconState}
        subjects={subjects}
        presetId={subjectPresetId}
        subjectTableMissing={subjectTableMissing}
        onSaveSubjects={handleSaveSubjects}
        onSignOut={handleSignOut}
      />

      <GlobalAsyncToast
        examGenTask={examGenTask}
        pdfExportTask={pdfExportTask}
        advisorTask={advisorTask}
        targetedReviewTask={targetedReviewTask}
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

      <OfflineIndicator />
    </div>
  );
}
