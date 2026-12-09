import { useCallback, useEffect, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { Loader2, LogOut } from 'lucide-react';
import {
  ExamRecord,
  PublicConfig,
  QuestionRecord,
  StudyMaterial,
  WeakPointRecord,
  WrongQuestionRecord,
} from './types';
import { getBrowserSupabase } from './lib/supabaseClient';
import { apiFetch } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { ExamGeneratorTab } from './components/ExamGeneratorTab';
import { VisionGraderTab } from './components/VisionGraderTab';
import { WrongBookTab } from './components/WrongBookTab';
import { ReviewAdvisorTab } from './components/ReviewAdvisorTab';

type ActiveTab = 'exam' | 'grade' | 'wrong' | 'advisor';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string }> = [
  { id: 'exam', label: '阶段出卷' },
  { id: 'grade', label: '作答批改' },
  { id: 'wrong', label: '错题本' },
  { id: 'advisor', label: '查漏补缺' },
];

export default function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>('exam');

  // Cloud-synced user workspace state
  const [materials, setMaterials] = useState<StudyMaterial[]>([]);
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [activeExam, setActiveExam] = useState<ExamRecord | null>(null);
  const [activeQuestions, setActiveQuestions] = useState<QuestionRecord[]>([]);
  const [wrongQuestions, setWrongQuestions] = useState<WrongQuestionRecord[]>([]);
  const [weakPoints, setWeakPoints] = useState<WeakPointRecord[]>([]);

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
    const res = await apiFetch<{ materials: StudyMaterial[] }>('/api/materials', token);
    setMaterials(res.materials);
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

  useEffect(() => {
    if (!token || !config?.schemaReady) return;
    Promise.all([
      refreshMaterials(),
      refreshExams(),
      refreshWrongBook(),
      refreshWeakPoints(),
    ]).catch(() => {});
  }, [token, config?.schemaReady, refreshMaterials, refreshExams, refreshWrongBook, refreshWeakPoints]);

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

  const handleSignOut = async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    setMaterials([]);
    setExams([]);
    setActiveExam(null);
    setActiveQuestions([]);
    setWrongQuestions([]);
    setWeakPoints([]);
  };

  if (booting || !config) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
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
        onRefreshConfig={loadConfig}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Three-Zone Top Bar Contract */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('exam')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            研途智测
          </button>

          <nav className="hidden md:flex items-center gap-6">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === item.id
                    ? 'text-blue-700 border-blue-700'
                    : 'text-slate-600 border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500 max-w-[160px] truncate">
              {session.user.email}
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              退出
            </button>
          </div>
        </div>

        {/* Mobile Compact Tab Strip (keeps total sticky height <= 15% of mobile viewport) */}
        <nav className="md:hidden border-t border-slate-100 px-2 py-1.5 flex items-center justify-around">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                activeTab === item.id
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'exam' && (
          <ExamGeneratorTab
            token={token}
            config={config}
            materials={materials}
            exams={exams}
            activeExam={activeExam}
            activeQuestions={activeQuestions}
            onMaterialsChanged={refreshMaterials}
            onSelectExam={loadExamDetail}
            onExamCreated={handleExamCreated}
            onDeleteExam={handleDeleteExam}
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
            onVariantExamGenerated={handleExamCreated}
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
    </div>
  );
}
