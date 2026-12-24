-- ============================================================================
-- 增量迁移：20261225_gap01_exam_submissions.sql
-- 用途：新增交卷成绩单表 (public.exam_submissions) 及其索引与 RLS 隔离策略，
--       记录历次完整交卷成绩单（含满分题与错题），支撑分科成绩曲线与真实正确率统计。
-- 幂等说明：本脚本完全幂等（CREATE TABLE/INDEX IF NOT EXISTS + DROP/CREATE POLICY），
--           可在 Supabase Dashboard -> SQL Editor 直接粘贴并安全重复执行。
-- ============================================================================

-- ============================================================================
-- 14. 交卷成绩单表 (exam_submissions)
-- 记录历次交卷完整成绩单（含满分题与错题），支撑分科成绩曲线与真实正确率统计
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.exam_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  exam_id UUID REFERENCES public.exams(id) ON DELETE SET NULL,
  subject TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'vision_grader' CHECK (source IN ('vision_grader', 'exam_generator', 'manual')),
  total_questions INTEGER NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  correct_count INTEGER NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  total_score NUMERIC(8,2) NOT NULL DEFAULT 0,
  max_score NUMERIC(8,2) NOT NULL DEFAULT 0,
  accuracy_pct NUMERIC(5,2),
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  per_question_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exam_submissions_user_created
  ON public.exam_submissions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_submissions_user_subject_created
  ON public.exam_submissions(user_id, subject, created_at DESC);

ALTER TABLE public.exam_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "exam_submissions_user_isolation" ON public.exam_submissions;
CREATE POLICY "exam_submissions_user_isolation" ON public.exam_submissions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
