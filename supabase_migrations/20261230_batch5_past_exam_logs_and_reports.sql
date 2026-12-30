-- ============================================================================
-- 增量迁移：20261230_batch5_past_exam_logs_and_reports.sql
-- 用途：Batch 5 历年真题刷题打卡（GAP-06）与学习分析报告持久化（GAP-10）：
--       1. public.past_exam_papers 新增 practice_logs_json JSONB 列；
--       2. 新建 public.study_reports 归档表 + 索引 + RLS 隔离策略。
-- 幂等说明：全部使用 ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS /
--          CREATE INDEX IF NOT EXISTS / DROP POLICY IF EXISTS，可安全重复执行。
-- ============================================================================

-- 1. 历年真题表新增刷题打卡日志列（一刷/二刷/三刷记录）
ALTER TABLE public.past_exam_papers
  ADD COLUMN IF NOT EXISTS practice_logs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. 学习质量报告与目标差距评估持久化归档表
CREATE TABLE IF NOT EXISTS public.study_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL CHECK (report_type IN ('quality_weekly', 'goal_gap')),
  period_start DATE,
  period_end DATE,
  title TEXT NOT NULL DEFAULT '',
  snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  report_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_study_reports_user_type_created
  ON public.study_reports(user_id, report_type, created_at DESC);

ALTER TABLE public.study_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "study_reports_user_isolation" ON public.study_reports;
CREATE POLICY "study_reports_user_isolation" ON public.study_reports
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
