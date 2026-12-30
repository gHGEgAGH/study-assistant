-- ============================================================================
-- 增量迁移：20261230_batch1_gap03_variant_writeback.sql
-- 用途：GAP-03 遗留闭环——变式卷/错题重练来源追踪与批改回写复习调度。
--       1. public.exams 新增 source_wrong_question_ids UUID[]（记录本卷关联的源错题 ID 列表）；
--       2. public.questions 新增 source_wrong_question_id UUID（单题粒度精准绑定源错题，ON DELETE SET NULL）；
--       3. 新增部分索引 idx_questions_source_wq 加速溯源查询。
-- 幂等说明：本脚本完全幂等（ADD COLUMN IF NOT EXISTS + CREATE INDEX IF NOT EXISTS），
--           可在 Supabase Dashboard -> SQL Editor 直接粘贴并安全重复执行。
-- ============================================================================

ALTER TABLE public.exams
  ADD COLUMN IF NOT EXISTS source_wrong_question_ids UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS source_wrong_question_id UUID
    REFERENCES public.wrong_questions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_questions_source_wq
  ON public.questions(user_id, source_wrong_question_id)
  WHERE source_wrong_question_id IS NOT NULL;
