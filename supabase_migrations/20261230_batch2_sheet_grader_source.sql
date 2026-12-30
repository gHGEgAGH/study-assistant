-- ============================================================================
-- 增量迁移：20261230_batch2_sheet_grader_source.sql
-- 用途：Batch 2 整张答题卡识别批改支持——放宽 public.exam_submissions.source 的 CHECK 约束，
--       新增来源类型 'sheet_grader'（兼容既有 'vision_grader' / 'exam_generator' / 'manual'）。
-- 幂等说明：动态移除旧 source 约束后重建同名约束，可在 Supabase SQL Editor 安全重复执行。
-- ============================================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'exam_submissions'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%source%'
  LOOP
    EXECUTE format('ALTER TABLE public.exam_submissions DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.exam_submissions
  ADD CONSTRAINT exam_submissions_source_check
  CHECK (source IN ('vision_grader', 'exam_generator', 'sheet_grader', 'manual'));
