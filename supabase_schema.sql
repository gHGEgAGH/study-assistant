-- ============================================================================
-- Stepwise · 多专业考研智能备考与查漏补缺系统
-- Supabase PostgreSQL + RLS 多账号隔离 + Storage 初始化/增量升级脚本
-- 请在 Supabase Dashboard -> SQL Editor 中粘贴全部内容并点击 Run 执行
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. 教辅文档表 (materials)
CREATE TABLE IF NOT EXISTS public.materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  book_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  unit_tag TEXT NOT NULL DEFAULT '通用章节',
  file_type TEXT NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  char_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 教辅知识切片表 (material_chunks)
CREATE TABLE IF NOT EXISTS public.material_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  material_id UUID NOT NULL REFERENCES public.materials(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  unit_tag TEXT NOT NULL DEFAULT '通用章节',
  chapter TEXT NOT NULL DEFAULT '未分章节',
  filename TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  keywords TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 兼容旧版表结构增量迁移（已建表用户重复运行安全无副作用）
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS book_name TEXT NOT NULL DEFAULT '';
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS char_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.material_chunks ADD COLUMN IF NOT EXISTS chapter TEXT NOT NULL DEFAULT '未分章节';
UPDATE public.materials SET book_name = filename WHERE book_name = '';
UPDATE public.material_chunks SET chapter = unit_tag WHERE chapter = '未分章节' AND unit_tag <> '';

-- 3. 阶段试卷表 (exams)
CREATE TABLE IF NOT EXISTS public.exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  units TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('单元测验', '错题回顾', '错题重练', '全书考核', '查漏验收')),
  difficulty TEXT NOT NULL DEFAULT '强化',
  duration_min INTEGER NOT NULL DEFAULT 90,
  knowledge_checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
  web_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 结构化题目表 (questions)
CREATE TABLE IF NOT EXISTS public.questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  q_num INTEGER NOT NULL,
  q_type TEXT NOT NULL,
  knowledge_point TEXT NOT NULL,
  difficulty TEXT NOT NULL DEFAULT '强化',
  score_points NUMERIC(5,1) NOT NULL DEFAULT 10,
  stem TEXT NOT NULL,
  options_json JSONB DEFAULT NULL,
  answer TEXT NOT NULL,
  analysis TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. 错题本记录表 (wrong_questions)
CREATE TABLE IF NOT EXISTS public.wrong_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  unit_tag TEXT DEFAULT '',
  user_image_path TEXT DEFAULT '',
  score NUMERIC(5,1) NOT NULL DEFAULT 0,
  max_score NUMERIC(5,1) NOT NULL DEFAULT 10,
  ai_feedback TEXT NOT NULL,
  error_reason TEXT NOT NULL DEFAULT '概念理解偏差',
  thought_process TEXT NOT NULL DEFAULT '',
  mastery_status TEXT NOT NULL DEFAULT '待巩固' CHECK (mastery_status IN ('待巩固', '已重练', '已掌握')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.wrong_questions ADD COLUMN IF NOT EXISTS thought_process TEXT NOT NULL DEFAULT '';

-- GAP-03 变式卷/错题重练来源追踪（在 wrong_questions 建表后幂等追加外键列，兼容全新与存量库）
ALTER TABLE public.exams
  ADD COLUMN IF NOT EXISTS source_wrong_question_ids UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS source_wrong_question_id UUID
    REFERENCES public.wrong_questions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_questions_source_wq
  ON public.questions(user_id, source_wrong_question_id)
  WHERE source_wrong_question_id IS NOT NULL;

-- 6. 分科薄弱知识点长期记忆表 (weak_points)
CREATE TABLE IF NOT EXISTS public.weak_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  sub_module TEXT NOT NULL DEFAULT '核心模块',
  knowledge_point TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  ai_summary TEXT NOT NULL DEFAULT '',
  mastery_score INTEGER NOT NULL DEFAULT 30 CHECK (mastery_score >= 0 AND mastery_score <= 100),
  last_reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, subject, knowledge_point)
);

-- 7. 做题批改持久化草稿表 (grading_drafts)
CREATE TABLE IF NOT EXISTS public.grading_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  draft_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, exam_id)
);

-- 8. 后台异步任务持久化表 (background_jobs，支持变式重练卷等刷新不中断)
CREATE TABLE IF NOT EXISTS public.background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL DEFAULT 'repractice',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'error')),
  title TEXT NOT NULL DEFAULT '',
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 索引优化
CREATE INDEX IF NOT EXISTS idx_materials_user_subject ON public.materials(user_id, subject);
CREATE INDEX IF NOT EXISTS idx_chunks_user_subject ON public.material_chunks(user_id, subject);
CREATE INDEX IF NOT EXISTS idx_exams_user_created ON public.exams(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_questions_exam_num ON public.questions(exam_id, q_num);
CREATE INDEX IF NOT EXISTS idx_wrong_user_status ON public.wrong_questions(user_id, subject, mastery_status);
CREATE INDEX IF NOT EXISTS idx_weak_user_subject ON public.weak_points(user_id, subject, mastery_score);
CREATE INDEX IF NOT EXISTS idx_grading_drafts_user_exam ON public.grading_drafts(user_id, exam_id);
CREATE INDEX IF NOT EXISTS idx_background_jobs_user_created ON public.background_jobs(user_id, created_at DESC);

-- 启用行级安全策略 (Row Level Security) 确保多账号严格隔离
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wrong_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weak_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grading_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "materials_user_isolation" ON public.materials;
CREATE POLICY "materials_user_isolation" ON public.materials
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "chunks_user_isolation" ON public.material_chunks;
CREATE POLICY "chunks_user_isolation" ON public.material_chunks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exams_user_isolation" ON public.exams;
CREATE POLICY "exams_user_isolation" ON public.exams
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "questions_user_isolation" ON public.questions;
CREATE POLICY "questions_user_isolation" ON public.questions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "wrong_questions_user_isolation" ON public.wrong_questions;
CREATE POLICY "wrong_questions_user_isolation" ON public.wrong_questions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "weak_points_user_isolation" ON public.weak_points;
CREATE POLICY "weak_points_user_isolation" ON public.weak_points
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "grading_drafts_user_isolation" ON public.grading_drafts;
CREATE POLICY "grading_drafts_user_isolation" ON public.grading_drafts
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "background_jobs_user_isolation" ON public.background_jobs;
CREATE POLICY "background_jobs_user_isolation" ON public.background_jobs
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 9. 英语一作文批改记录表 (essay_gradings)
CREATE TABLE IF NOT EXISTS public.essay_gradings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  essay_type TEXT NOT NULL CHECK (essay_type IN ('small', 'large')),
  english_variant TEXT NOT NULL DEFAULT '英语一',
  prompt_title TEXT NOT NULL DEFAULT '',
  essay_text TEXT NOT NULL,
  score NUMERIC(4,1) NOT NULL DEFAULT 0,
  max_score NUMERIC(4,1) NOT NULL DEFAULT 20,
  tier_label TEXT NOT NULL DEFAULT '',
  sub_scores_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  cliche_warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sentence_deductions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  grammar_fixes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  polished_rewrite TEXT NOT NULL DEFAULT '',
  overall_feedback TEXT NOT NULL DEFAULT '',
  used_provider TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. 独立串讲与验收归档表 (targeted_reviews，含验收通过门禁字段)
CREATE TABLE IF NOT EXISTS public.targeted_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  review_title TEXT NOT NULL,
  lecture_markdown TEXT NOT NULL,
  verification_quiz_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  weak_point_ids UUID[] NOT NULL DEFAULT '{}',
  weak_points_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  web_sources_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  used_provider TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'passed')),
  quiz_answers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  pass_score INTEGER NOT NULL DEFAULT 0,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. 近二十年历年真题库独立表 (past_exam_papers，不与普通教辅切片混用)
CREATE TABLE IF NOT EXISTS public.past_exam_papers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  exam_year INTEGER NOT NULL CHECK (exam_year >= 1995 AND exam_year <= 2035),
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'file', 'ocr')),
  paper_content TEXT NOT NULL,
  answer_content TEXT NOT NULL DEFAULT '',
  tags TEXT[] NOT NULL DEFAULT '{}',
  char_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_essay_gradings_user_created ON public.essay_gradings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_targeted_reviews_user_subj ON public.targeted_reviews(user_id, subject, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_past_exam_papers_user_subj_year ON public.past_exam_papers(user_id, subject, exam_year DESC);

ALTER TABLE public.essay_gradings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.targeted_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.past_exam_papers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "essay_gradings_user_isolation" ON public.essay_gradings;
CREATE POLICY "essay_gradings_user_isolation" ON public.essay_gradings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "targeted_reviews_user_isolation" ON public.targeted_reviews;
CREATE POLICY "targeted_reviews_user_isolation" ON public.targeted_reviews
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "past_exam_papers_user_isolation" ON public.past_exam_papers;
CREATE POLICY "past_exam_papers_user_isolation" ON public.past_exam_papers
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 11B. 多专业/多科目可扩展架构增量迁移（安全移除旧版 3 科目 CHECK 限制 + 补齐字段 + 用户科目配置表）
ALTER TABLE public.essay_gradings
  ADD COLUMN IF NOT EXISTS english_variant TEXT NOT NULL DEFAULT '英语一';

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT con.conname, rel.relname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname IN (
        'materials',
        'material_chunks',
        'exams',
        'wrong_questions',
        'weak_points',
        'targeted_reviews',
        'past_exam_papers'
      )
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%subject%'
  LOOP
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', r.relname, r.conname);
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS public.user_subject_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  preset_id TEXT NOT NULL DEFAULT 'kaoyan_cs',
  subjects_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_subject_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_subject_profiles_isolation" ON public.user_subject_profiles;
CREATE POLICY "user_subject_profiles_isolation" ON public.user_subject_profiles
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 12. 私有 Storage 存储桶（存放手写答题卡照片、难题截图与自定义 PWA 图标）
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'kaoyan-uploads',
  'kaoyan-uploads',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "kaoyan_storage_select" ON storage.objects;
CREATE POLICY "kaoyan_storage_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'kaoyan-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "kaoyan_storage_insert" ON storage.objects;
CREATE POLICY "kaoyan_storage_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'kaoyan-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "kaoyan_storage_delete" ON storage.objects;
CREATE POLICY "kaoyan_storage_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'kaoyan-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================================
-- 13. Stepwise 2.0 学习中心增量迁移（幂等追加，零破坏旧表结构）
-- 新增 6 张核心业务表：
--   1. study_plans      学习日计划
--   2. review_schedule  间隔重复复习调度队列（关联 wrong_questions / weak_points）
--   3. study_tasks      每日学习任务（可关联学习计划与复习调度）
--   4. study_sessions   专注学习计时会话（单用户同时仅允许 1 个活动会话）
--   5. daily_reviews    每日学习复盘记录
--   6. review_attempts  复习作答与纠错不可变历史记录（append-only）
-- ============================================================================

-- 13.1 学习日计划表 (study_plans)
CREATE TABLE IF NOT EXISTS public.study_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_date DATE NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  goal_summary TEXT NOT NULL DEFAULT '',
  target_minutes INTEGER NOT NULL DEFAULT 240 CHECK (target_minutes BETWEEN 15 AND 960),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_confirmed')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_study_plans_id_user UNIQUE (id, user_id),
  CONSTRAINT uq_study_plans_user_date UNIQUE (user_id, plan_date)
);

-- 13.2 间隔重复复习调度表 (review_schedule)
-- 新表 -> 旧表采用单列外键 ON DELETE SET NULL + 同用户归属触发器 + 快照字段
-- 当原错题或薄弱点被删除置空时，BEFORE UPDATE 触发器自动置为 status = 'archived'，避免与二选一约束冲突
CREATE TABLE IF NOT EXISTS public.review_schedule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  wrong_question_id UUID REFERENCES public.wrong_questions(id) ON DELETE SET NULL,
  weak_point_id UUID REFERENCES public.weak_points(id) ON DELETE SET NULL,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  knowledge_point TEXT NOT NULL DEFAULT '',
  source_title TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL CHECK (source_type IN ('wrong_question', 'weak_point')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
  archived_reason TEXT NOT NULL DEFAULT '',
  step_index INTEGER NOT NULL DEFAULT 0 CHECK (step_index BETWEEN 0 AND 4),
  interval_days INTEGER NOT NULL DEFAULT 1 CHECK (interval_days >= 1 AND interval_days <= 365),
  due_date DATE NOT NULL DEFAULT CURRENT_DATE,
  consecutive_correct INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_correct >= 0),
  repeat_error_count INTEGER NOT NULL DEFAULT 0 CHECK (repeat_error_count >= 0),
  schedule_epoch_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_reviewed_at TIMESTAMPTZ,
  understanding_score NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (understanding_score >= 0 AND understanding_score <= 100),
  application_score NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (application_score >= 0 AND application_score <= 100),
  stability_score NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (stability_score >= 0 AND stability_score <= 100),
  overall_mastery NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (overall_mastery >= 0 AND overall_mastery <= 100),
  mastery_label TEXT NOT NULL DEFAULT 'insufficient_data' CHECK (mastery_label IN ('insufficient_data', 'not_mastered', 'unstable', 'fragile_application', 'mastered')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_review_schedule_id_user UNIQUE (id, user_id),
  CONSTRAINT chk_review_schedule_source_xor CHECK (
    (status = 'archived') OR ((wrong_question_id IS NOT NULL) <> (weak_point_id IS NOT NULL))
  ),
  CONSTRAINT chk_review_schedule_source_type_match CHECK (
    (status = 'archived')
    OR (source_type = 'wrong_question' AND wrong_question_id IS NOT NULL AND weak_point_id IS NULL)
    OR (source_type = 'weak_point' AND weak_point_id IS NOT NULL AND wrong_question_id IS NULL)
  )
);

-- 13.3 每日学习任务表 (study_tasks)
CREATE TABLE IF NOT EXISTS public.study_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL,
  review_schedule_id UUID,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  task_type TEXT NOT NULL DEFAULT 'study' CHECK (task_type IN ('study', 'review', 'practice', 'mock_exam', 'summary')),
  planned_minutes INTEGER NOT NULL DEFAULT 45 CHECK (planned_minutes BETWEEN 5 AND 600),
  completed_minutes INTEGER NOT NULL DEFAULT 0 CHECK (completed_minutes >= 0),
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 5),
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'skipped')),
  notes TEXT NOT NULL DEFAULT '',
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_study_tasks_id_user UNIQUE (id, user_id),
  CONSTRAINT fk_study_tasks_plan FOREIGN KEY (plan_id, user_id)
    REFERENCES public.study_plans(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_study_tasks_schedule FOREIGN KEY (review_schedule_id, user_id)
    REFERENCES public.review_schedule(id, user_id) MATCH SIMPLE ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);

-- 13.4 专注学习计时会话表 (study_sessions)
CREATE TABLE IF NOT EXISTS public.study_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id UUID,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  activity_type TEXT NOT NULL DEFAULT 'deep_study' CHECK (activity_type IN ('deep_study', 'review', 'practice', 'mock_exam')),
  title TEXT NOT NULL DEFAULT '',
  study_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'completed', 'aborted')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  segment_started_at TIMESTAMPTZ DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  accumulated_seconds INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_seconds >= 0),
  focus_score INTEGER CHECK (focus_score IS NULL OR (focus_score BETWEEN 1 AND 5)),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_study_sessions_id_user UNIQUE (id, user_id),
  CONSTRAINT fk_study_sessions_task FOREIGN KEY (task_id, user_id)
    REFERENCES public.study_tasks(id, user_id) MATCH SIMPLE ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT chk_study_sessions_state CHECK (
    (status = 'running' AND segment_started_at IS NOT NULL AND ended_at IS NULL AND segment_started_at >= started_at)
    OR (status = 'paused' AND segment_started_at IS NULL AND ended_at IS NULL)
    OR (status IN ('completed', 'aborted') AND segment_started_at IS NULL AND ended_at IS NOT NULL AND ended_at >= started_at)
  )
);

-- 13.5 每日复盘记录表 (daily_reviews)
CREATE TABLE IF NOT EXISTS public.daily_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  review_date DATE NOT NULL,
  study_minutes INTEGER NOT NULL DEFAULT 0 CHECK (study_minutes >= 0),
  completed_tasks INTEGER NOT NULL DEFAULT 0 CHECK (completed_tasks >= 0),
  reviewed_items INTEGER NOT NULL DEFAULT 0 CHECK (reviewed_items >= 0),
  mood_score INTEGER CHECK (mood_score IS NULL OR (mood_score BETWEEN 1 AND 5)),
  efficiency_score INTEGER CHECK (efficiency_score IS NULL OR (efficiency_score BETWEEN 1 AND 5)),
  summary_text TEXT NOT NULL DEFAULT '',
  blockers_text TEXT NOT NULL DEFAULT '',
  tomorrow_focus TEXT NOT NULL DEFAULT '',
  ai_draft_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_confirmed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_daily_reviews_user_date UNIQUE (user_id, review_date)
);

-- 13.6 复习作答与纠错不可变历史记录表 (review_attempts)
CREATE TABLE IF NOT EXISTS public.review_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  schedule_id UUID,
  session_id UUID,
  wrong_question_id UUID REFERENCES public.wrong_questions(id) ON DELETE SET NULL,
  weak_point_id UUID REFERENCES public.weak_points(id) ON DELETE SET NULL,
  question_id UUID REFERENCES public.questions(id) ON DELETE SET NULL,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  knowledge_point TEXT NOT NULL DEFAULT '',
  attempt_kind TEXT NOT NULL DEFAULT 'attempt' CHECK (attempt_kind IN ('attempt', 'correction')),
  correction_of_attempt_id UUID,
  practice_mode TEXT NOT NULL DEFAULT 'original' CHECK (practice_mode IN ('original', 'variant', 'recall')),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'skipped')),
  rating TEXT NOT NULL CHECK (rating IN ('again', 'hard', 'good', 'easy', 'skipped')),
  is_correct BOOLEAN,
  objective_verified BOOLEAN NOT NULL DEFAULT FALSE,
  objective_score NUMERIC(6,2),
  objective_max_score NUMERIC(6,2),
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  client_attempt_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  study_date DATE NOT NULL DEFAULT CURRENT_DATE,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_review_attempts_id_user UNIQUE (id, user_id),
  CONSTRAINT fk_review_attempts_schedule FOREIGN KEY (schedule_id, user_id)
    REFERENCES public.review_schedule(id, user_id) MATCH SIMPLE ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT fk_review_attempts_session FOREIGN KEY (session_id, user_id)
    REFERENCES public.study_sessions(id, user_id) MATCH SIMPLE ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT fk_review_attempts_correction FOREIGN KEY (correction_of_attempt_id, user_id)
    REFERENCES public.review_attempts(id, user_id) MATCH SIMPLE ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT chk_review_attempts_outcome_rating CHECK (
    (outcome = 'skipped' AND rating = 'skipped' AND is_correct IS NULL)
    OR (outcome = 'completed' AND rating IN ('again', 'hard', 'good', 'easy') AND is_correct IS NOT NULL)
  ),
  CONSTRAINT chk_review_attempts_correction_link CHECK (
    (attempt_kind = 'attempt' AND correction_of_attempt_id IS NULL)
    OR (attempt_kind = 'correction' AND correction_of_attempt_id IS NOT NULL)
  ),
  CONSTRAINT chk_review_attempts_objective_integrity CHECK (
    (objective_verified = FALSE AND objective_score IS NULL AND objective_max_score IS NULL)
    OR (
      objective_verified = TRUE
      AND objective_score IS NOT NULL
      AND objective_max_score IS NOT NULL
      AND objective_max_score > 0
      AND objective_max_score <= 1000
      AND objective_score >= 0
      AND objective_score <= objective_max_score
      AND outcome = 'completed'
    )
  )
);

-- 13.7 索引与单用户并发约束索引
CREATE INDEX IF NOT EXISTS idx_study_plans_user_date
  ON public.study_plans(user_id, plan_date DESC);

CREATE INDEX IF NOT EXISTS idx_study_tasks_plan_sort
  ON public.study_tasks(plan_id, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_study_tasks_user_status
  ON public.study_tasks(user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_study_sessions_user_date
  ON public.study_sessions(user_id, study_date DESC, started_at DESC);
-- 强制单用户同时仅允许 1 个活动会话（running / paused）
CREATE UNIQUE INDEX IF NOT EXISTS uq_study_sessions_one_active_per_user
  ON public.study_sessions(user_id)
  WHERE status IN ('running', 'paused');

CREATE INDEX IF NOT EXISTS idx_daily_reviews_user_date
  ON public.daily_reviews(user_id, review_date DESC);

CREATE INDEX IF NOT EXISTS idx_review_schedule_user_due
  ON public.review_schedule(user_id, status, due_date ASC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_schedule_live_wq
  ON public.review_schedule(user_id, wrong_question_id)
  WHERE wrong_question_id IS NOT NULL AND status IN ('active', 'paused');
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_schedule_live_wp
  ON public.review_schedule(user_id, weak_point_id)
  WHERE weak_point_id IS NOT NULL AND status IN ('active', 'paused');

CREATE INDEX IF NOT EXISTS idx_review_attempts_user_answered
  ON public.review_attempts(user_id, answered_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_attempts_schedule_created
  ON public.review_attempts(schedule_id, created_at DESC, id DESC)
  WHERE schedule_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_review_attempts_correction
  ON public.review_attempts(correction_of_attempt_id, created_at DESC, id DESC)
  WHERE correction_of_attempt_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_attempts_client_id
  ON public.review_attempts(user_id, client_attempt_id)
  WHERE client_attempt_id <> '';

-- 13.8 行级安全策略 (RLS)
ALTER TABLE public.study_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "study_plans_user_isolation" ON public.study_plans;
CREATE POLICY "study_plans_user_isolation" ON public.study_plans
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "review_schedule_user_isolation" ON public.review_schedule;
CREATE POLICY "review_schedule_user_isolation" ON public.review_schedule
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "study_tasks_user_isolation" ON public.study_tasks;
CREATE POLICY "study_tasks_user_isolation" ON public.study_tasks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "study_sessions_user_isolation" ON public.study_sessions;
CREATE POLICY "study_sessions_user_isolation" ON public.study_sessions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "daily_reviews_user_isolation" ON public.daily_reviews;
CREATE POLICY "daily_reviews_user_isolation" ON public.daily_reviews
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "review_attempts_user_select" ON public.review_attempts;
CREATE POLICY "review_attempts_user_select" ON public.review_attempts
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "review_attempts_user_insert" ON public.review_attempts;
CREATE POLICY "review_attempts_user_insert" ON public.review_attempts
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 13.9 触发器函数与约束联动保护
CREATE OR REPLACE FUNCTION public.stepwise_v2_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- 校验 review_schedule 对旧表 wrong_questions / weak_points 的同用户归属
CREATE OR REPLACE FUNCTION public.stepwise_v2_verify_review_schedule_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.wrong_question_id IS NOT NULL THEN
    PERFORM 1
    FROM public.wrong_questions w
    WHERE w.id = NEW.wrong_question_id AND w.user_id = NEW.user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'wrong_question_id % does not belong to user %', NEW.wrong_question_id, NEW.user_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.weak_point_id IS NOT NULL THEN
    PERFORM 1
    FROM public.weak_points wp
    WHERE wp.id = NEW.weak_point_id AND wp.user_id = NEW.user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'weak_point_id % does not belong to user %', NEW.weak_point_id, NEW.user_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 当旧错题或薄弱点删除触发 ON DELETE SET NULL 时，自动将 review_schedule 置为 archived，避免违反 XOR 约束
CREATE OR REPLACE FUNCTION public.stepwise_v2_review_schedule_auto_archive()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.wrong_question_id IS NULL AND NEW.weak_point_id IS NULL AND NEW.status <> 'archived' THEN
    NEW.status := 'archived';
    IF COALESCE(NEW.archived_reason, '') = '' THEN
      NEW.archived_reason := 'source_deleted';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 校验 review_attempts 对旧表（wrong_questions / weak_points / questions）的同用户归属
CREATE OR REPLACE FUNCTION public.stepwise_v2_verify_review_attempts_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.wrong_question_id IS NOT NULL THEN
    PERFORM 1
    FROM public.wrong_questions w
    WHERE w.id = NEW.wrong_question_id AND w.user_id = NEW.user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'wrong_question_id % does not belong to user %', NEW.wrong_question_id, NEW.user_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.weak_point_id IS NOT NULL THEN
    PERFORM 1
    FROM public.weak_points wp
    WHERE wp.id = NEW.weak_point_id AND wp.user_id = NEW.user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'weak_point_id % does not belong to user %', NEW.weak_point_id, NEW.user_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.question_id IS NOT NULL THEN
    PERFORM 1
    FROM public.questions q
    WHERE q.id = NEW.question_id AND q.user_id = NEW.user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'question_id % does not belong to user %', NEW.question_id, NEW.user_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 父表 AFTER DELETE 清理外键（在父行已被移除后执行，保证 review_attempts 不可变检查安全通过）
CREATE OR REPLACE FUNCTION public.stepwise_v2_on_review_schedule_after_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.study_tasks
  SET review_schedule_id = NULL
  WHERE review_schedule_id = OLD.id;

  UPDATE public.review_attempts
  SET schedule_id = NULL
  WHERE schedule_id = OLD.id;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_on_study_sessions_after_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.review_attempts
  SET session_id = NULL
  WHERE session_id = OLD.id;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_on_study_tasks_after_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.study_sessions
  SET task_id = NULL
  WHERE task_id = OLD.id;

  RETURN NULL;
END;
$$;

-- 保护 review_attempts 不可篡改：仅当对应父记录已被删除时才允许合法置空对应外键
CREATE OR REPLACE FUNCTION public.stepwise_v2_review_attempts_immutable_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.knowledge_point IS DISTINCT FROM OLD.knowledge_point
     OR NEW.attempt_kind IS DISTINCT FROM OLD.attempt_kind
     OR NEW.correction_of_attempt_id IS DISTINCT FROM OLD.correction_of_attempt_id
     OR NEW.practice_mode IS DISTINCT FROM OLD.practice_mode
     OR NEW.outcome IS DISTINCT FROM OLD.outcome
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.is_correct IS DISTINCT FROM OLD.is_correct
     OR NEW.objective_verified IS DISTINCT FROM OLD.objective_verified
     OR NEW.objective_score IS DISTINCT FROM OLD.objective_score
     OR NEW.objective_max_score IS DISTINCT FROM OLD.objective_max_score
     OR NEW.duration_seconds IS DISTINCT FROM OLD.duration_seconds
     OR NEW.client_attempt_id IS DISTINCT FROM OLD.client_attempt_id
     OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.study_date IS DISTINCT FROM OLD.study_date
     OR NEW.answered_at IS DISTINCT FROM OLD.answered_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'review_attempts history is append-only and cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.schedule_id IS DISTINCT FROM OLD.schedule_id THEN
    IF NEW.schedule_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.review_schedule rs WHERE rs.id = OLD.schedule_id) THEN
      RAISE EXCEPTION 'review_attempts.schedule_id can only be cleared when parent schedule is deleted'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.session_id IS DISTINCT FROM OLD.session_id THEN
    IF NEW.session_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.study_sessions ss WHERE ss.id = OLD.session_id) THEN
      RAISE EXCEPTION 'review_attempts.session_id can only be cleared when parent session is deleted'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.wrong_question_id IS DISTINCT FROM OLD.wrong_question_id THEN
    IF NEW.wrong_question_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.wrong_questions wq WHERE wq.id = OLD.wrong_question_id) THEN
      RAISE EXCEPTION 'review_attempts.wrong_question_id can only be cleared when parent wrong_question is deleted'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.weak_point_id IS DISTINCT FROM OLD.weak_point_id THEN
    IF NEW.weak_point_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.weak_points wp WHERE wp.id = OLD.weak_point_id) THEN
      RAISE EXCEPTION 'review_attempts.weak_point_id can only be cleared when parent weak_point is deleted'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.question_id IS DISTINCT FROM OLD.question_id THEN
    IF NEW.question_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.questions q WHERE q.id = OLD.question_id) THEN
      RAISE EXCEPTION 'review_attempts.question_id can only be cleared when parent question is deleted'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_review_attempts_block_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
    RAISE EXCEPTION 'review_attempts history cannot be deleted while user exists'
      USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_v2_study_plans_updated_at ON public.study_plans;
CREATE TRIGGER trg_v2_study_plans_updated_at
  BEFORE UPDATE ON public.study_plans
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

DROP TRIGGER IF EXISTS trg_v2_study_tasks_updated_at ON public.study_tasks;
CREATE TRIGGER trg_v2_study_tasks_updated_at
  BEFORE UPDATE ON public.study_tasks
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

DROP TRIGGER IF EXISTS trg_v2_study_sessions_updated_at ON public.study_sessions;
CREATE TRIGGER trg_v2_study_sessions_updated_at
  BEFORE UPDATE ON public.study_sessions
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

DROP TRIGGER IF EXISTS trg_v2_daily_reviews_updated_at ON public.daily_reviews;
CREATE TRIGGER trg_v2_daily_reviews_updated_at
  BEFORE UPDATE ON public.daily_reviews
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

DROP TRIGGER IF EXISTS trg_v2_review_schedule_updated_at ON public.review_schedule;
CREATE TRIGGER trg_v2_review_schedule_updated_at
  BEFORE UPDATE ON public.review_schedule
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

DROP TRIGGER IF EXISTS trg_v2_review_schedule_verify_owner ON public.review_schedule;
CREATE TRIGGER trg_v2_review_schedule_verify_owner
  BEFORE INSERT OR UPDATE ON public.review_schedule
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_verify_review_schedule_owner();

DROP TRIGGER IF EXISTS trg_v2_review_schedule_auto_archive ON public.review_schedule;
CREATE TRIGGER trg_v2_review_schedule_auto_archive
  BEFORE UPDATE ON public.review_schedule
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_review_schedule_auto_archive();

DROP TRIGGER IF EXISTS trg_v2_review_schedule_after_delete ON public.review_schedule;
CREATE TRIGGER trg_v2_review_schedule_after_delete
  AFTER DELETE ON public.review_schedule
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_on_review_schedule_after_delete();

DROP TRIGGER IF EXISTS trg_v2_study_sessions_after_delete ON public.study_sessions;
CREATE TRIGGER trg_v2_study_sessions_after_delete
  AFTER DELETE ON public.study_sessions
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_on_study_sessions_after_delete();

DROP TRIGGER IF EXISTS trg_v2_study_tasks_after_delete ON public.study_tasks;
CREATE TRIGGER trg_v2_study_tasks_after_delete
  AFTER DELETE ON public.study_tasks
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_on_study_tasks_after_delete();

DROP TRIGGER IF EXISTS trg_v2_review_attempts_verify_owner ON public.review_attempts;
CREATE TRIGGER trg_v2_review_attempts_verify_owner
  BEFORE INSERT ON public.review_attempts
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_verify_review_attempts_owner();

DROP TRIGGER IF EXISTS trg_v2_review_attempts_immutable_update ON public.review_attempts;
CREATE TRIGGER trg_v2_review_attempts_immutable_update
  BEFORE UPDATE ON public.review_attempts
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_review_attempts_immutable_update();

DROP TRIGGER IF EXISTS trg_v2_review_attempts_block_delete ON public.review_attempts;
CREATE TRIGGER trg_v2_review_attempts_block_delete
  BEFORE DELETE ON public.review_attempts
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_review_attempts_block_delete();

-- 13.10 原子化学习计时、复习入队与作答提交 RPC（仅授权 service_role 执行）
CREATE OR REPLACE FUNCTION public.stepwise_v2_start_study_session(
  p_user_id UUID,
  p_task_id UUID,
  p_subject TEXT,
  p_activity_type TEXT DEFAULT 'deep_study',
  p_title TEXT DEFAULT '',
  p_study_date DATE DEFAULT CURRENT_DATE
)
RETURNS public.study_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task public.study_tasks;
  v_subject TEXT;
  v_title TEXT;
  v_created public.study_sessions;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required' USING ERRCODE = '22023';
  END IF;

  IF p_task_id IS NOT NULL THEN
    SELECT * INTO v_task
    FROM public.study_tasks
    WHERE id = p_task_id AND user_id = p_user_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'study_task not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_task.status = 'pending' THEN
      UPDATE public.study_tasks SET status = 'in_progress' WHERE id = v_task.id;
    END IF;
    v_subject := COALESCE(NULLIF(trim(p_subject), ''), v_task.subject);
    v_title := COALESCE(NULLIF(trim(p_title), ''), v_task.title);
  ELSE
    v_subject := trim(COALESCE(p_subject, ''));
    v_title := trim(COALESCE(p_title, ''));
  END IF;

  IF char_length(v_subject) < 1 OR char_length(v_subject) > 60 THEN
    RAISE EXCEPTION 'invalid subject' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.study_sessions (
    user_id, task_id, subject, activity_type, title, study_date,
    status, started_at, segment_started_at, ended_at, accumulated_seconds
  )
  VALUES (
    p_user_id,
    p_task_id,
    v_subject,
    COALESCE(NULLIF(p_activity_type, ''), 'deep_study'),
    v_title,
    COALESCE(p_study_date, CURRENT_DATE),
    'running',
    NOW(),
    NOW(),
    NULL,
    0
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_transition_study_session(
  p_user_id UUID,
  p_session_id UUID,
  p_action TEXT,
  p_focus_score INTEGER DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS public.study_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task_id UUID;
  v_sess public.study_sessions;
  v_now TIMESTAMPTZ;
  v_delta_sec INTEGER := 0;
  v_next_accum INTEGER;
  v_added_min INTEGER := 0;
  v_updated public.study_sessions;
BEGIN
  IF p_action NOT IN ('pause', 'resume', 'complete', 'abort') THEN
    RAISE EXCEPTION 'invalid session action: %', p_action USING ERRCODE = '22023';
  END IF;

  -- 先读取 task_id 并按 study_tasks -> study_sessions 顺序加锁，避免死锁
  SELECT task_id INTO v_task_id
  FROM public.study_sessions
  WHERE id = p_session_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'study_session not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_task_id IS NOT NULL AND p_action IN ('complete', 'abort') THEN
    PERFORM 1 FROM public.study_tasks WHERE id = v_task_id AND user_id = p_user_id FOR UPDATE;
  END IF;

  SELECT * INTO v_sess
  FROM public.study_sessions
  WHERE id = p_session_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'study_session not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := GREATEST(NOW(), v_sess.started_at, COALESCE(v_sess.segment_started_at, v_sess.started_at));

  IF p_action = 'pause' THEN
    IF v_sess.status <> 'running' THEN
      RAISE EXCEPTION 'only running session can be paused' USING ERRCODE = 'P0001';
    END IF;
    v_delta_sec := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_sess.segment_started_at)))::INTEGER);
    v_next_accum := v_sess.accumulated_seconds + v_delta_sec;

    UPDATE public.study_sessions
    SET status = 'paused',
        segment_started_at = NULL,
        accumulated_seconds = v_next_accum,
        note = COALESCE(p_note, note)
    WHERE id = v_sess.id
    RETURNING * INTO v_updated;

  ELSIF p_action = 'resume' THEN
    IF v_sess.status <> 'paused' THEN
      RAISE EXCEPTION 'only paused session can be resumed' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.study_sessions
    SET status = 'running',
        segment_started_at = v_now,
        note = COALESCE(p_note, note)
    WHERE id = v_sess.id
    RETURNING * INTO v_updated;

  ELSE
    IF v_sess.status NOT IN ('running', 'paused') THEN
      RAISE EXCEPTION 'session already finished' USING ERRCODE = 'P0001';
    END IF;
    IF v_sess.status = 'running' AND v_sess.segment_started_at IS NOT NULL THEN
      v_delta_sec := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_sess.segment_started_at)))::INTEGER);
    END IF;
    v_next_accum := v_sess.accumulated_seconds + v_delta_sec;

    UPDATE public.study_sessions
    SET status = CASE WHEN p_action = 'complete' THEN 'completed' ELSE 'aborted' END,
        segment_started_at = NULL,
        ended_at = v_now,
        accumulated_seconds = v_next_accum,
        focus_score = COALESCE(p_focus_score, focus_score),
        note = COALESCE(p_note, note)
    WHERE id = v_sess.id
    RETURNING * INTO v_updated;

    IF p_action = 'complete' AND v_sess.task_id IS NOT NULL THEN
      v_added_min := GREATEST(0, ROUND(v_next_accum / 60.0)::INTEGER);
      IF v_added_min > 0 THEN
        UPDATE public.study_tasks
        SET completed_minutes = completed_minutes + v_added_min
        WHERE id = v_sess.task_id AND user_id = p_user_id;
      END IF;
    END IF;
  END IF;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_enqueue_review_schedule(
  p_user_id UUID,
  p_source_type TEXT,
  p_source_id UUID,
  p_due_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_wq RECORD;
  v_wp RECORD;
  v_subject TEXT;
  v_kp TEXT;
  v_title TEXT;
  v_existing public.review_schedule;
  v_row public.review_schedule;
BEGIN
  IF p_source_type NOT IN ('wrong_question', 'weak_point') THEN
    RAISE EXCEPTION 'invalid source_type' USING ERRCODE = '22023';
  END IF;

  IF p_source_type = 'wrong_question' THEN
    SELECT w.id, w.subject, w.unit_tag, COALESCE(q.knowledge_point, w.unit_tag, '错题巩固') AS kp,
           left(COALESCE(q.stem, w.unit_tag, '错题记录'), 120) AS title
    INTO v_wq
    FROM public.wrong_questions w
    LEFT JOIN public.questions q ON q.id = w.question_id
    WHERE w.id = p_source_id AND w.user_id = p_user_id
    FOR KEY SHARE OF w;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'wrong_question not found' USING ERRCODE = 'P0002';
    END IF;
    v_subject := v_wq.subject;
    v_kp := v_wq.kp;
    v_title := v_wq.title;
  ELSE
    SELECT wp.id, wp.subject, wp.knowledge_point, wp.sub_module
    INTO v_wp
    FROM public.weak_points wp
    WHERE wp.id = p_source_id AND wp.user_id = p_user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'weak_point not found' USING ERRCODE = 'P0002';
    END IF;
    v_subject := v_wp.subject;
    v_kp := v_wp.knowledge_point;
    v_title := '[' || COALESCE(v_wp.sub_module, '核心模块') || '] ' || v_wp.knowledge_point;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('enqueue:' || p_user_id::text || ':' || p_source_id::text));

  IF p_source_type = 'wrong_question' THEN
    SELECT * INTO v_existing
    FROM public.review_schedule
    WHERE user_id = p_user_id AND wrong_question_id = p_source_id AND status IN ('active', 'paused')
    FOR UPDATE;
  ELSE
    SELECT * INTO v_existing
    FROM public.review_schedule
    WHERE user_id = p_user_id AND weak_point_id = p_source_id AND status IN ('active', 'paused')
    FOR UPDATE;
  END IF;

  IF FOUND THEN
    RETURN jsonb_build_object('schedule', to_jsonb(v_existing), 'already_exists', true);
  END IF;

  INSERT INTO public.review_schedule (
    user_id,
    wrong_question_id,
    weak_point_id,
    subject,
    knowledge_point,
    source_title,
    source_type,
    status,
    step_index,
    interval_days,
    due_date,
    consecutive_correct,
    schedule_epoch_at
  )
  VALUES (
    p_user_id,
    CASE WHEN p_source_type = 'wrong_question' THEN p_source_id ELSE NULL END,
    CASE WHEN p_source_type = 'weak_point' THEN p_source_id ELSE NULL END,
    v_subject,
    v_kp,
    v_title,
    p_source_type,
    'active',
    0,
    1,
    COALESCE(p_due_date, CURRENT_DATE),
    0,
    NOW()
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('schedule', to_jsonb(v_row), 'already_exists', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_recompute_schedule_state(
  p_user_id UUID,
  p_schedule_id UUID
)
RETURNS public.review_schedule
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sched public.review_schedule;
  v_now TIMESTAMPTZ := NOW();
  v_intervals INTEGER[] := ARRAY[1, 3, 7, 14, 30];
  v_max_step INTEGER := array_length(v_intervals, 1) - 1;
  v_step INTEGER := 0;
  v_interval INTEGER := 1;
  v_due DATE;
  v_consec INTEGER := 0;
  v_obj_pass_in_epoch INTEGER := 0;
  v_status TEXT;
  v_repeat_errors INTEGER := 0;
  v_last_rev TIMESTAMPTZ := NULL;
  v_u_num NUMERIC := 0;
  v_u_den NUMERIC := 0;
  v_a_num NUMERIC := 0;
  v_a_den NUMERIC := 0;
  v_s_num NUMERIC := 0;
  v_s_den NUMERIC := 0;
  v_u_score NUMERIC(5,2) := 0;
  v_a_score NUMERIC(5,2) := 0;
  v_s_score NUMERIC(5,2) := 0;
  v_overall NUMERIC(5,2) := 0;
  v_label TEXT := 'insufficient_data';
  v_n_completed INTEGER := 0;
  v_obj_verified_pass_count INTEGER := 0;
  v_completed_dates DATE[] := ARRAY[]::DATE[];
  v_d_distinct INTEGER := 0;
  v_min_ans TIMESTAMPTZ := NULL;
  v_max_ans TIMESTAMPTZ := NULL;
  v_span_days NUMERIC := 0;
  v_rec RECORD;
  v_obj_ratio NUMERIC;
  v_q NUMERIC;
  v_is_obj_pass BOOLEAN;
  v_class TEXT;
  v_eff_score NUMERIC;
  v_age_days NUMERIC;
  v_wu NUMERIC;
  v_wa NUMERIC;
  v_ws NUMERIC;
  v_updated public.review_schedule;
BEGIN
  SELECT * INTO v_sched
  FROM public.review_schedule
  WHERE id = p_schedule_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'review_schedule not found' USING ERRCODE = 'P0002';
  END IF;

  v_due := (v_sched.schedule_epoch_at AT TIME ZONE 'Asia/Shanghai')::DATE;
  v_status := CASE WHEN v_sched.status IN ('paused', 'archived') THEN v_sched.status ELSE 'active' END;
  v_interval := v_intervals[1];

  FOR v_rec IN
    WITH dedup AS (
      SELECT DISTINCT ON (COALESCE(a.correction_of_attempt_id, a.id))
        a.id,
        a.practice_mode,
        a.outcome,
        a.rating,
        a.is_correct,
        a.objective_verified,
        a.objective_score,
        a.objective_max_score,
        COALESCE(parent.study_date, a.study_date) AS eff_study_date,
        COALESCE(parent.answered_at, a.answered_at) AS eff_answered_at
      FROM public.review_attempts a
      LEFT JOIN public.review_attempts parent
        ON parent.id = a.correction_of_attempt_id
       AND parent.user_id = p_user_id
      WHERE a.user_id = p_user_id AND a.schedule_id = p_schedule_id
      ORDER BY COALESCE(a.correction_of_attempt_id, a.id), a.created_at DESC, a.id DESC
    )
    SELECT * FROM dedup ORDER BY eff_answered_at ASC, id ASC
  LOOP
    -- 与 TS normalizeObjectiveResult 对齐的统一作答归一化与分类
    v_obj_ratio := NULL;
    v_is_obj_pass := FALSE;

    IF v_rec.outcome = 'skipped' OR v_rec.rating = 'skipped' THEN
      v_q := 0.0;
      v_is_obj_pass := FALSE;
      v_class := 'skipped';
    ELSIF COALESCE(v_rec.objective_verified, FALSE)
          AND (
            v_rec.objective_score IS NULL
            OR v_rec.objective_max_score IS NULL
            OR v_rec.objective_max_score <= 0
          ) THEN
      v_q := 0.0;
      v_is_obj_pass := FALSE;
      v_class := 'failed';
    ELSE
      IF COALESCE(v_rec.objective_verified, FALSE) THEN
        v_obj_ratio := LEAST(1.0, GREATEST(0.0, v_rec.objective_score / v_rec.objective_max_score));
        v_q := v_obj_ratio;
      ELSE
        v_q := CASE WHEN v_rec.is_correct IS TRUE THEN 1.0 ELSE 0.0 END;
      END IF;

      -- 1. 客观答错（< 60%）或自评仍然不会 / is_correct = false -> failed，重置间隔为 1 天
      IF v_rec.rating = 'again'
         OR v_rec.is_correct IS FALSE
         OR (v_obj_ratio IS NOT NULL AND v_obj_ratio < 0.60) THEN
        v_is_obj_pass := FALSE;
        v_class := 'failed';
      -- 2. 需明显提示才能完成（hard）或客观得分处于临界区间（60% ~ 79%）-> assisted，停留或小幅回退
      ELSIF v_rec.rating = 'hard'
         OR (v_obj_ratio IS NOT NULL AND v_obj_ratio < 0.80) THEN
        v_is_obj_pass := FALSE;
        v_class := 'assisted';
      -- 3. 独立且客观验证达标（>= 80%）-> objective_pass，推进 1 -> 3 -> 7 -> 14 -> 30 阶梯
      ELSIF COALESCE(v_rec.objective_verified, FALSE)
         AND v_obj_ratio IS NOT NULL
         AND v_obj_ratio >= 0.80 THEN
        v_is_obj_pass := TRUE;
        v_class := 'objective_pass';
      -- 4. 仅主观自评（未经过客观验收）-> subjective_pass，不得推进长周期、不得判为掌握
      ELSE
        v_is_obj_pass := FALSE;
        v_class := 'subjective_pass';
      END IF;
    END IF;

    IF v_rec.outcome = 'completed' THEN
      v_n_completed := v_n_completed + 1;
      IF v_rec.eff_study_date IS NOT NULL AND NOT (v_rec.eff_study_date = ANY(v_completed_dates)) THEN
        v_completed_dates := array_append(v_completed_dates, v_rec.eff_study_date);
      END IF;

      IF v_last_rev IS NULL OR v_rec.eff_answered_at > v_last_rev THEN
        v_last_rev := v_rec.eff_answered_at;
      END IF;
      IF v_min_ans IS NULL OR v_rec.eff_answered_at < v_min_ans THEN
        v_min_ans := v_rec.eff_answered_at;
      END IF;
      IF v_max_ans IS NULL OR v_rec.eff_answered_at > v_max_ans THEN
        v_max_ans := v_rec.eff_answered_at;
      END IF;

      IF v_class = 'failed' THEN
        v_repeat_errors := v_repeat_errors + 1;
      END IF;
      IF v_is_obj_pass THEN
        v_obj_verified_pass_count := v_obj_verified_pass_count + 1;
      END IF;

      v_age_days := GREATEST(0.0, EXTRACT(EPOCH FROM (v_now - v_rec.eff_answered_at)) / 86400.0);
      v_wu := EXP(-LN(2.0) * v_age_days / 21.0);
      v_wa := EXP(-LN(2.0) * v_age_days / 14.0);
      v_ws := EXP(-LN(2.0) * v_age_days / 28.0);

      -- 纯主观未验证记录在能力分中封顶 70 分，避免主观自评虚高直接判掌握
      v_eff_score := CASE
        WHEN COALESCE(v_rec.objective_verified, FALSE) THEN v_q * 100.0
        ELSE LEAST(70.0, v_q * 100.0)
      END;

      IF v_rec.practice_mode IN ('original', 'recall') THEN
        v_u_num := v_u_num + v_wu * v_eff_score;
        v_u_den := v_u_den + v_wu;
      END IF;
      IF v_rec.practice_mode = 'variant' THEN
        v_a_num := v_a_num + v_wa * v_eff_score;
        v_a_den := v_a_den + v_wa;
      END IF;
      v_s_num := v_s_num + v_ws * v_eff_score;
      v_s_den := v_s_den + v_ws;
    END IF;

    -- 仅当前复习周期（>= schedule_epoch_at）推进间隔与到期日期
    IF v_rec.eff_answered_at >= v_sched.schedule_epoch_at THEN
      IF v_class = 'skipped' THEN
        v_interval := 1;
        v_due := v_rec.eff_study_date + 1;
      ELSIF v_class = 'failed' THEN
        v_step := 0;
        v_interval := v_intervals[1];
        v_consec := 0;
        v_obj_pass_in_epoch := 0;
        v_due := v_rec.eff_study_date + 1;
      ELSIF v_class = 'assisted' THEN
        -- 有提示才能完成：停留在当前或小幅回退一步，严禁延长间隔
        v_step := GREATEST(0, v_step - 1);
        v_interval := v_intervals[v_step + 1];
        v_consec := 0;
        v_obj_pass_in_epoch := LEAST(v_obj_pass_in_epoch, v_step);
        v_due := v_rec.eff_study_date + v_interval;
      ELSIF v_class = 'subjective_pass' THEN
        -- 纯主观自评（未做客观校验）：不允许推进 1->3->7->14->30 长周期，保持 1 天复查
        v_step := 0;
        v_interval := v_intervals[1];
        v_due := v_rec.eff_study_date + 1;
      ELSE
        -- 独立且客观答对：严格按 1 -> 3 -> 7 -> 14 -> 30 递增
        v_consec := v_consec + 1;
        v_obj_pass_in_epoch := v_obj_pass_in_epoch + 1;
        v_step := LEAST(v_max_step, GREATEST(0, v_obj_pass_in_epoch - 1));
        v_interval := v_intervals[v_step + 1];
        v_due := v_rec.eff_study_date + v_interval;
      END IF;
    END IF;
  END LOOP;

  v_d_distinct := COALESCE(array_length(v_completed_dates, 1), 0);

  IF v_min_ans IS NOT NULL AND v_max_ans IS NOT NULL THEN
    v_span_days := EXTRACT(EPOCH FROM (v_max_ans - v_min_ans)) / 86400.0;
  END IF;

  v_u_score := CASE WHEN v_u_den > 0 THEN ROUND(v_u_num / v_u_den, 2) ELSE 0 END;
  v_a_score := CASE WHEN v_a_den > 0 THEN ROUND(v_a_num / v_a_den, 2) ELSE v_u_score END;
  v_s_score := CASE WHEN v_s_den > 0 THEN ROUND(v_s_num / v_s_den, 2) ELSE 0 END;
  v_overall := ROUND(0.35 * v_u_score + 0.35 * v_a_score + 0.30 * v_s_score, 2);

  -- 严禁仅凭一次答对或纯主观自评直接判为完全掌握
  IF v_n_completed < 3
     OR v_d_distinct < 2
     OR v_span_days < 1.0
     OR v_obj_verified_pass_count < 2 THEN
    IF v_n_completed >= 1 AND v_repeat_errors > 0 AND v_obj_verified_pass_count = 0 THEN
      v_label := 'not_mastered';
    ELSE
      v_label := 'insufficient_data';
    END IF;
  ELSIF v_overall >= 80 AND v_s_score >= 70 AND v_a_score >= 70 THEN
    v_label := 'mastered';
  ELSIF v_u_score >= 70 AND v_a_score < 60 THEN
    v_label := 'fragile_application';
  ELSIF v_overall >= 55 THEN
    v_label := 'unstable';
  ELSE
    v_label := 'not_mastered';
  END IF;

  -- 仅当达到最高阶梯（30 天）且真正达到 mastered 标准时，才将 active 自动结业为 completed
  IF v_status = 'active'
     AND v_step >= v_max_step
     AND v_label = 'mastered' THEN
    v_status := 'completed';
  END IF;

  UPDATE public.review_schedule
  SET step_index = v_step,
      interval_days = v_interval,
      due_date = v_due,
      consecutive_correct = v_consec,
      repeat_error_count = v_repeat_errors,
      last_reviewed_at = v_last_rev,
      status = v_status,
      understanding_score = v_u_score,
      application_score = v_a_score,
      stability_score = v_s_score,
      overall_mastery = v_overall,
      mastery_label = v_label
  WHERE id = v_sched.id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_submit_review_attempt(
  p_user_id UUID,
  p_schedule_id UUID,
  p_session_id UUID DEFAULT NULL,
  p_practice_mode TEXT DEFAULT 'original',
  p_outcome TEXT DEFAULT 'completed',
  p_rating TEXT DEFAULT 'good',
  p_is_correct BOOLEAN DEFAULT TRUE,
  p_objective_verified BOOLEAN DEFAULT FALSE,
  p_objective_score NUMERIC DEFAULT NULL,
  p_objective_max_score NUMERIC DEFAULT NULL,
  p_duration_seconds INTEGER DEFAULT 0,
  p_client_attempt_id TEXT DEFAULT '',
  p_note TEXT DEFAULT '',
  p_study_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pre_wq_id UUID;
  v_pre_wp_id UUID;
  v_question_id UUID := NULL;
  v_sched public.review_schedule;
  v_existing public.review_attempts;
  v_attempt public.review_attempts;
  v_updated_sched public.review_schedule;
  v_clean_cid TEXT := trim(COALESCE(p_client_attempt_id, ''));
  v_eff_correct BOOLEAN;
  v_eff_obj_verified BOOLEAN;
  v_constraint TEXT;
BEGIN
  IF p_user_id IS NULL OR p_schedule_id IS NULL THEN
    RAISE EXCEPTION 'user_id and schedule_id are required' USING ERRCODE = '22023';
  END IF;

  -- 无锁预读关联外键 ID，确保后续按 questions -> wrong_questions/weak_points -> review_schedule -> study_sessions -> review_attempts 单向加锁
  SELECT wrong_question_id, weak_point_id
  INTO v_pre_wq_id, v_pre_wp_id
  FROM public.review_schedule
  WHERE id = p_schedule_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'review_schedule not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('schedule:' || p_user_id::text || ':' || p_schedule_id::text));

  IF v_clean_cid <> '' THEN
    SELECT * INTO v_existing
    FROM public.review_attempts
    WHERE user_id = p_user_id AND client_attempt_id = v_clean_cid;
    IF FOUND THEN
      IF v_existing.schedule_id IS DISTINCT FROM p_schedule_id THEN
        RAISE EXCEPTION 'client_attempt_id conflict with another schedule' USING ERRCODE = '23505';
      END IF;
      SELECT * INTO v_updated_sched FROM public.review_schedule WHERE id = p_schedule_id AND user_id = p_user_id;
      RETURN jsonb_build_object('attempt', to_jsonb(v_existing), 'schedule', to_jsonb(v_updated_sched), 'idempotent', true);
    END IF;
  END IF;

  IF v_pre_wq_id IS NOT NULL THEN
    SELECT w.question_id INTO v_question_id
    FROM public.wrong_questions w
    WHERE w.id = v_pre_wq_id AND w.user_id = p_user_id;

    IF v_question_id IS NOT NULL THEN
      PERFORM 1 FROM public.questions q WHERE q.id = v_question_id AND q.user_id = p_user_id FOR KEY SHARE;
    END IF;
    PERFORM 1 FROM public.wrong_questions w WHERE w.id = v_pre_wq_id AND w.user_id = p_user_id FOR KEY SHARE;
  END IF;

  IF v_pre_wp_id IS NOT NULL THEN
    PERFORM 1 FROM public.weak_points wp WHERE wp.id = v_pre_wp_id AND wp.user_id = p_user_id FOR KEY SHARE;
  END IF;

  SELECT * INTO v_sched
  FROM public.review_schedule
  WHERE id = p_schedule_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'review_schedule not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_sched.status = 'archived' THEN
    RAISE EXCEPTION 'cannot submit attempt for archived schedule' USING ERRCODE = 'P0001';
  END IF;

  IF p_session_id IS NOT NULL THEN
    PERFORM 1 FROM public.study_sessions WHERE id = p_session_id AND user_id = p_user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'study_session not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_outcome = 'skipped' THEN
    v_eff_obj_verified := FALSE;
    v_eff_correct := NULL;
  ELSIF COALESCE(p_objective_verified, FALSE) THEN
    v_eff_obj_verified := TRUE;
    IF p_objective_score IS NULL OR p_objective_max_score IS NULL OR p_objective_max_score <= 0 OR p_objective_max_score > 1000 OR p_objective_score < 0 OR p_objective_score > p_objective_max_score THEN
      RAISE EXCEPTION 'invalid objective score range' USING ERRCODE = '22023';
    END IF;
    v_eff_correct := (p_objective_score / p_objective_max_score) >= 0.60;
  ELSE
    v_eff_obj_verified := FALSE;
    v_eff_correct := COALESCE(p_is_correct, p_rating IN ('good', 'easy'));
  END IF;

  BEGIN
    INSERT INTO public.review_attempts (
      user_id, schedule_id, session_id, wrong_question_id, weak_point_id, question_id,
      subject, knowledge_point, attempt_kind, practice_mode, outcome, rating,
      is_correct, objective_verified, objective_score, objective_max_score,
      duration_seconds, client_attempt_id, note, study_date, answered_at, created_at
    )
    VALUES (
      p_user_id, v_sched.id, p_session_id, v_sched.wrong_question_id, v_sched.weak_point_id,
      CASE WHEN v_sched.wrong_question_id IS NOT NULL THEN v_question_id ELSE NULL END,
      v_sched.subject, v_sched.knowledge_point, 'attempt', p_practice_mode, p_outcome,
      CASE WHEN p_outcome = 'skipped' THEN 'skipped' ELSE p_rating END,
      v_eff_correct, v_eff_obj_verified,
      CASE WHEN v_eff_obj_verified THEN p_objective_score ELSE NULL END,
      CASE WHEN v_eff_obj_verified THEN p_objective_max_score ELSE NULL END,
      GREATEST(0, COALESCE(p_duration_seconds, 0)),
      v_clean_cid, COALESCE(p_note, ''), COALESCE(p_study_date, CURRENT_DATE), NOW(), clock_timestamp()
    )
    RETURNING * INTO v_attempt;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_clean_cid <> '' AND v_constraint = 'uq_review_attempts_client_id' THEN
        SELECT * INTO v_existing
        FROM public.review_attempts
        WHERE user_id = p_user_id AND client_attempt_id = v_clean_cid;
        IF FOUND AND v_existing.schedule_id = p_schedule_id THEN
          SELECT * INTO v_updated_sched FROM public.review_schedule WHERE id = p_schedule_id AND user_id = p_user_id;
          RETURN jsonb_build_object('attempt', to_jsonb(v_existing), 'schedule', to_jsonb(v_updated_sched), 'idempotent', true);
        END IF;
      END IF;
      RAISE;
  END;

  v_updated_sched := public.stepwise_v2_recompute_schedule_state(p_user_id, v_sched.id);

  RETURN jsonb_build_object('attempt', to_jsonb(v_attempt), 'schedule', to_jsonb(v_updated_sched), 'idempotent', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.stepwise_v2_submit_attempt_correction(
  p_user_id UUID,
  p_target_attempt_id UUID,
  p_outcome TEXT DEFAULT 'completed',
  p_rating TEXT DEFAULT 'good',
  p_is_correct BOOLEAN DEFAULT TRUE,
  p_objective_verified BOOLEAN DEFAULT FALSE,
  p_objective_score NUMERIC DEFAULT NULL,
  p_objective_max_score NUMERIC DEFAULT NULL,
  p_client_attempt_id TEXT DEFAULT '',
  p_note TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent public.review_attempts;
  v_sched public.review_schedule;
  v_existing public.review_attempts;
  v_corr public.review_attempts;
  v_updated_sched public.review_schedule;
  v_clean_cid TEXT := trim(COALESCE(p_client_attempt_id, ''));
  v_eff_correct BOOLEAN;
  v_eff_obj_verified BOOLEAN;
  v_constraint TEXT;
BEGIN
  IF p_user_id IS NULL OR p_target_attempt_id IS NULL THEN
    RAISE EXCEPTION 'user_id and target_attempt_id are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_parent
  FROM public.review_attempts
  WHERE id = p_target_attempt_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_parent.attempt_kind <> 'attempt' THEN
    RAISE EXCEPTION 'correction target must be an original attempt' USING ERRCODE = '22023';
  END IF;

  IF v_parent.schedule_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('schedule:' || p_user_id::text || ':' || v_parent.schedule_id::text));
  END IF;

  IF v_clean_cid <> '' THEN
    SELECT * INTO v_existing
    FROM public.review_attempts
    WHERE user_id = p_user_id AND client_attempt_id = v_clean_cid;
    IF FOUND THEN
      IF v_existing.correction_of_attempt_id IS DISTINCT FROM p_target_attempt_id THEN
        RAISE EXCEPTION 'client_attempt_id conflict with another target attempt' USING ERRCODE = '23505';
      END IF;
      IF v_existing.schedule_id IS NOT NULL THEN
        SELECT * INTO v_updated_sched FROM public.review_schedule WHERE id = v_existing.schedule_id AND user_id = p_user_id;
      END IF;
      RETURN jsonb_build_object('attempt', to_jsonb(v_existing), 'schedule', to_jsonb(v_updated_sched), 'idempotent', true);
    END IF;
  END IF;

  IF v_parent.question_id IS NOT NULL THEN
    PERFORM 1 FROM public.questions q WHERE q.id = v_parent.question_id AND q.user_id = p_user_id FOR KEY SHARE;
  END IF;
  IF v_parent.wrong_question_id IS NOT NULL THEN
    PERFORM 1 FROM public.wrong_questions w WHERE w.id = v_parent.wrong_question_id AND w.user_id = p_user_id FOR KEY SHARE;
  END IF;
  IF v_parent.weak_point_id IS NOT NULL THEN
    PERFORM 1 FROM public.weak_points wp WHERE wp.id = v_parent.weak_point_id AND wp.user_id = p_user_id FOR KEY SHARE;
  END IF;

  IF v_parent.schedule_id IS NOT NULL THEN
    SELECT * INTO v_sched
    FROM public.review_schedule
    WHERE id = v_parent.schedule_id AND user_id = p_user_id
    FOR UPDATE;
  END IF;

  IF v_parent.session_id IS NOT NULL THEN
    PERFORM 1 FROM public.study_sessions WHERE id = v_parent.session_id AND user_id = p_user_id FOR KEY SHARE;
  END IF;
  PERFORM 1 FROM public.review_attempts WHERE id = v_parent.id AND user_id = p_user_id FOR KEY SHARE;

  IF p_outcome = 'skipped' THEN
    v_eff_obj_verified := FALSE;
    v_eff_correct := NULL;
  ELSIF COALESCE(p_objective_verified, FALSE) THEN
    v_eff_obj_verified := TRUE;
    IF p_objective_score IS NULL OR p_objective_max_score IS NULL OR p_objective_max_score <= 0 OR p_objective_max_score > 1000 OR p_objective_score < 0 OR p_objective_score > p_objective_max_score THEN
      RAISE EXCEPTION 'invalid objective score range' USING ERRCODE = '22023';
    END IF;
    v_eff_correct := (p_objective_score / p_objective_max_score) >= 0.60;
  ELSE
    v_eff_obj_verified := FALSE;
    v_eff_correct := COALESCE(p_is_correct, p_rating IN ('good', 'easy'));
  END IF;

  BEGIN
    INSERT INTO public.review_attempts (
      user_id, schedule_id, session_id, wrong_question_id, weak_point_id, question_id,
      subject, knowledge_point, attempt_kind, correction_of_attempt_id,
      practice_mode, outcome, rating, is_correct,
      objective_verified, objective_score, objective_max_score,
      duration_seconds, client_attempt_id, note, study_date, answered_at, created_at
    )
    VALUES (
      p_user_id, v_parent.schedule_id, v_parent.session_id,
      v_parent.wrong_question_id, v_parent.weak_point_id, v_parent.question_id,
      v_parent.subject, v_parent.knowledge_point, 'correction', v_parent.id,
      v_parent.practice_mode, p_outcome,
      CASE WHEN p_outcome = 'skipped' THEN 'skipped' ELSE p_rating END,
      v_eff_correct, v_eff_obj_verified,
      CASE WHEN v_eff_obj_verified THEN p_objective_score ELSE NULL END,
      CASE WHEN v_eff_obj_verified THEN p_objective_max_score ELSE NULL END,
      v_parent.duration_seconds, v_clean_cid, COALESCE(p_note, ''),
      v_parent.study_date, v_parent.answered_at, clock_timestamp()
    )
    RETURNING * INTO v_corr;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_clean_cid <> '' AND v_constraint = 'uq_review_attempts_client_id' THEN
        SELECT * INTO v_existing
        FROM public.review_attempts
        WHERE user_id = p_user_id AND client_attempt_id = v_clean_cid;
        IF FOUND AND v_existing.correction_of_attempt_id = p_target_attempt_id THEN
          IF v_existing.schedule_id IS NOT NULL THEN
            SELECT * INTO v_updated_sched FROM public.review_schedule WHERE id = v_existing.schedule_id AND user_id = p_user_id;
          END IF;
          RETURN jsonb_build_object('attempt', to_jsonb(v_existing), 'schedule', to_jsonb(v_updated_sched), 'idempotent', true);
        END IF;
      END IF;
      RAISE;
  END;

  IF v_parent.schedule_id IS NOT NULL AND v_sched.id IS NOT NULL THEN
    v_updated_sched := public.stepwise_v2_recompute_schedule_state(p_user_id, v_sched.id);
  END IF;

  RETURN jsonb_build_object('attempt', to_jsonb(v_corr), 'schedule', to_jsonb(v_updated_sched), 'idempotent', false);
END;
$$;

REVOKE ALL ON FUNCTION public.stepwise_v2_recompute_schedule_state(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stepwise_v2_start_study_session(UUID, UUID, TEXT, TEXT, TEXT, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stepwise_v2_start_study_session(UUID, UUID, TEXT, TEXT, TEXT, DATE) TO service_role;
REVOKE ALL ON FUNCTION public.stepwise_v2_transition_study_session(UUID, UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stepwise_v2_transition_study_session(UUID, UUID, TEXT, INTEGER, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.stepwise_v2_enqueue_review_schedule(UUID, TEXT, UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stepwise_v2_enqueue_review_schedule(UUID, TEXT, UUID, DATE) TO service_role;
REVOKE ALL ON FUNCTION public.stepwise_v2_submit_review_attempt(UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, INTEGER, TEXT, TEXT, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stepwise_v2_submit_review_attempt(UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, INTEGER, TEXT, TEXT, DATE) TO service_role;
REVOKE ALL ON FUNCTION public.stepwise_v2_submit_attempt_correction(UUID, UUID, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stepwise_v2_submit_attempt_correction(UUID, UUID, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 14. 交卷成绩单表 (exam_submissions)
-- 记录历次交卷完整成绩单（含满分题与错题），支撑分科成绩曲线与真实正确率统计
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.exam_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  exam_id UUID REFERENCES public.exams(id) ON DELETE SET NULL,
  subject TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'vision_grader' CHECK (source IN ('vision_grader', 'exam_generator', 'sheet_grader', 'manual')),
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

-- ============================================================================
-- 15. 知识点间隔重复记忆系统 (SRS Phase 1)
-- 与增量迁移 supabase_migrations/20261225_srs_phase1.sql 保持完全一致
-- 包含：knowledge_cards、knowledge_card_reviews、索引、RLS、触发器与 srs_submit_review RPC
-- ============================================================================

-- 15.1 知识点记忆卡主表 (knowledge_cards)
-- 说明：ease_factor 存库约束为 [1.30, 3.00]，应用层调度器 (src/lib/srsScheduler.ts)
--       严格钳制在 [1.50, 2.80] 以根治 Ease Hell，同时为未来迁移/导入保留兼容余量。
CREATE TABLE IF NOT EXISTS public.knowledge_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 60),
  sub_module TEXT NOT NULL DEFAULT '全书综合',
  chapter TEXT NOT NULL DEFAULT '未分章节',
  card_type TEXT NOT NULL DEFAULT 'qa' CHECK (card_type IN ('qa', 'cloze', 'contrast', 'formula')),
  front TEXT NOT NULL CHECK (char_length(trim(front)) BETWEEN 1 AND 1000),
  back TEXT NOT NULL CHECK (char_length(trim(back)) BETWEEN 1 AND 4000),
  hint TEXT NOT NULL DEFAULT '',
  tags TEXT[] NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL DEFAULT '', -- SHA256(subject+sub_module+norm(front)) 去重
  source_type TEXT NOT NULL DEFAULT 'manual'
    CHECK (source_type IN ('manual', 'material_ai', 'wrong_question', 'weak_point', 'import')),
  source_material_id UUID REFERENCES public.materials(id) ON DELETE SET NULL,
  source_chunk_id UUID REFERENCES public.material_chunks(id) ON DELETE SET NULL,
  source_wrong_question_id UUID REFERENCES public.wrong_questions(id) ON DELETE SET NULL,
  source_weak_point_id UUID REFERENCES public.weak_points(id) ON DELETE SET NULL,
  source_excerpt TEXT NOT NULL DEFAULT '',
  card_status TEXT NOT NULL DEFAULT 'active'
    CHECK (card_status IN ('draft', 'active', 'suspended', 'archived')),
  srs_state TEXT NOT NULL DEFAULT 'new'
    CHECK (srs_state IN ('new', 'learning', 'review', 'relearning')),
  learning_step SMALLINT NOT NULL DEFAULT 0 CHECK (learning_step >= 0),
  ease_factor NUMERIC(4,2) NOT NULL DEFAULT 2.50 CHECK (ease_factor BETWEEN 1.30 AND 3.00),
  interval_days INTEGER NOT NULL DEFAULT 0 CHECK (interval_days BETWEEN 0 AND 365),
  reps INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
  lapses INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  is_leech BOOLEAN NOT NULL DEFAULT FALSE,
  due_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15.2 知识点复习日志表 (knowledge_card_reviews)
-- append-only 复习历史记录，完整留存状态迁移与耗时，天然兼容未来升级 FSRS 历史重放
CREATE TABLE IF NOT EXISTS public.knowledge_card_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id UUID NOT NULL REFERENCES public.knowledge_cards(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('again', 'hard', 'good')),
  prev_state TEXT NOT NULL CHECK (prev_state IN ('new', 'learning', 'review', 'relearning')),
  next_state TEXT NOT NULL CHECK (next_state IN ('new', 'learning', 'review', 'relearning')),
  prev_interval_days INTEGER NOT NULL DEFAULT 0 CHECK (prev_interval_days >= 0),
  next_interval_days INTEGER NOT NULL DEFAULT 0 CHECK (next_interval_days >= 0),
  elapsed_days INTEGER NOT NULL DEFAULT 0 CHECK (elapsed_days >= 0),
  prev_ease NUMERIC(4,2) NOT NULL DEFAULT 2.50 CHECK (prev_ease BETWEEN 1.30 AND 3.00),
  next_ease NUMERIC(4,2) NOT NULL DEFAULT 2.50 CHECK (next_ease BETWEEN 1.30 AND 3.00),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 600000),
  study_date DATE NOT NULL DEFAULT CURRENT_DATE,
  client_review_id TEXT NOT NULL DEFAULT '', -- PWA 离线补传幂等键
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15.3 索引与部分唯一约束
CREATE INDEX IF NOT EXISTS idx_kc_user_due
  ON public.knowledge_cards(user_id, card_status, srs_state, due_date ASC, due_at ASC);

CREATE INDEX IF NOT EXISTS idx_kc_user_tree
  ON public.knowledge_cards(user_id, subject, sub_module, chapter);

CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_hash
  ON public.knowledge_cards(user_id, content_hash)
  WHERE content_hash <> '' AND card_status <> 'archived';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_wq
  ON public.knowledge_cards(user_id, source_wrong_question_id)
  WHERE source_wrong_question_id IS NOT NULL AND card_status <> 'archived';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_wp
  ON public.knowledge_cards(user_id, source_weak_point_id)
  WHERE source_weak_point_id IS NOT NULL AND card_status <> 'archived';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kcr_client_id
  ON public.knowledge_card_reviews(user_id, client_review_id)
  WHERE client_review_id <> '';

CREATE INDEX IF NOT EXISTS idx_kcr_user_date
  ON public.knowledge_card_reviews(user_id, study_date DESC);

CREATE INDEX IF NOT EXISTS idx_kcr_card_reviewed
  ON public.knowledge_card_reviews(card_id, reviewed_at DESC);

-- 15.4 行级安全策略 (RLS)
ALTER TABLE public.knowledge_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_card_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "knowledge_cards_user_isolation" ON public.knowledge_cards;
CREATE POLICY "knowledge_cards_user_isolation" ON public.knowledge_cards
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "knowledge_card_reviews_user_isolation" ON public.knowledge_card_reviews;
CREATE POLICY "knowledge_card_reviews_user_isolation" ON public.knowledge_card_reviews
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 15.5 updated_at 自动更新触发器（复用第 13.9 节 stepwise_v2_touch_updated_at()）
DROP TRIGGER IF EXISTS trg_srs_knowledge_cards_updated_at ON public.knowledge_cards;
CREATE TRIGGER trg_srs_knowledge_cards_updated_at
  BEFORE UPDATE ON public.knowledge_cards
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

-- 15.6 原子复习提交 RPC (public.srs_submit_review)
-- 架构约定：TS 共享纯函数 (src/lib/srsScheduler.ts) 算好 next state 后传入本 RPC，
--           SQL 侧只做行锁 + 归属校验 + 参数校验 + 幂等去重 + 原子更新与插日志，避免两套算法漂移。
CREATE OR REPLACE FUNCTION public.srs_submit_review(
  p_card_id UUID,
  p_rating TEXT,
  p_next_state TEXT,
  p_next_learning_step SMALLINT,
  p_next_ease NUMERIC(4,2),
  p_next_interval_days INTEGER,
  p_next_reps INTEGER,
  p_next_lapses INTEGER,
  p_is_leech BOOLEAN,
  p_next_due_date DATE,
  p_next_due_at TIMESTAMPTZ,
  p_elapsed_days INTEGER DEFAULT 0,
  p_duration_ms INTEGER DEFAULT 0,
  p_study_date DATE DEFAULT NULL,
  p_client_review_id TEXT DEFAULT '',
  p_reviewed_at TIMESTAMPTZ DEFAULT NOW(),
  p_user_id UUID DEFAULT NULL
)
RETURNS public.knowledge_cards
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID;
  v_user_id UUID;
  v_card public.knowledge_cards;
  v_updated public.knowledge_cards;
  v_existing_review public.knowledge_card_reviews;
  v_clean_cid TEXT := trim(COALESCE(p_client_review_id, ''));
  v_reviewed_at TIMESTAMPTZ := COALESCE(p_reviewed_at, NOW());
  v_study_date DATE;
  v_constraint TEXT;
BEGIN
  -- 1. 解析并校验调用者身份（authenticated 强制绑定 auth.uid()；service_role 需显式传 p_user_id）
  v_auth_uid := auth.uid();
  IF v_auth_uid IS NOT NULL THEN
    IF p_user_id IS NOT NULL AND p_user_id <> v_auth_uid THEN
      RAISE EXCEPTION 'forbidden: p_user_id does not match auth.uid()' USING ERRCODE = '42501';
    END IF;
    v_user_id := v_auth_uid;
  ELSIF current_setting('role', true) = 'service_role'
        OR current_user IN ('postgres', 'service_role', 'supabase_admin') THEN
    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'p_user_id is required when auth.uid() is null' USING ERRCODE = '22023';
    END IF;
    v_user_id := p_user_id;
  ELSE
    RAISE EXCEPTION 'unauthenticated: auth.uid() is required' USING ERRCODE = '42501';
  END IF;

  -- 2. 基础参数合法性校验
  IF p_card_id IS NULL THEN
    RAISE EXCEPTION 'p_card_id is required' USING ERRCODE = '22023';
  END IF;
  IF p_rating NOT IN ('again', 'hard', 'good') THEN
    RAISE EXCEPTION 'invalid rating: %', p_rating USING ERRCODE = '22023';
  END IF;
  IF p_next_state NOT IN ('new', 'learning', 'review', 'relearning') THEN
    RAISE EXCEPTION 'invalid next_state: %', p_next_state USING ERRCODE = '22023';
  END IF;
  IF p_next_learning_step IS NULL OR p_next_learning_step < 0 THEN
    RAISE EXCEPTION 'invalid next_learning_step' USING ERRCODE = '22023';
  END IF;
  IF p_next_ease IS NULL OR p_next_ease < 1.30 OR p_next_ease > 3.00 THEN
    RAISE EXCEPTION 'invalid next_ease (expected 1.30..3.00): %', p_next_ease USING ERRCODE = '22023';
  END IF;
  IF p_next_interval_days IS NULL OR p_next_interval_days < 0 OR p_next_interval_days > 365 THEN
    RAISE EXCEPTION 'invalid next_interval_days (expected 0..365): %', p_next_interval_days USING ERRCODE = '22023';
  END IF;
  IF p_next_reps IS NULL OR p_next_reps < 0 OR p_next_lapses IS NULL OR p_next_lapses < 0 THEN
    RAISE EXCEPTION 'invalid reps or lapses' USING ERRCODE = '22023';
  END IF;
  IF p_next_due_date IS NULL OR p_next_due_at IS NULL THEN
    RAISE EXCEPTION 'p_next_due_date and p_next_due_at are required' USING ERRCODE = '22023';
  END IF;

  -- 3. 行级排他锁 (FOR UPDATE) 锁定目标卡片并校验归属权与状态
  SELECT * INTO v_card
  FROM public.knowledge_cards
  WHERE id = p_card_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'knowledge_card not found: %', p_card_id USING ERRCODE = 'P0002';
  END IF;
  IF v_card.user_id IS DISTINCT FROM v_user_id THEN
    RAISE EXCEPTION 'forbidden: knowledge_card does not belong to current user' USING ERRCODE = '42501';
  END IF;
  IF v_card.card_status = 'archived' THEN
    RAISE EXCEPTION 'cannot review archived knowledge_card' USING ERRCODE = 'P0001';
  END IF;

  -- 4. 按 client_review_id 幂等去重（离线重传或网络超时重试时直接返回当前卡行，不重复记账）
  IF v_clean_cid <> '' THEN
    SELECT * INTO v_existing_review
    FROM public.knowledge_card_reviews
    WHERE user_id = v_user_id AND client_review_id = v_clean_cid;

    IF FOUND THEN
      IF v_existing_review.card_id IS DISTINCT FROM p_card_id THEN
        RAISE EXCEPTION 'client_review_id already bound to another card' USING ERRCODE = '23505';
      END IF;
      RETURN v_card;
    END IF;
  END IF;

  -- 5. 计算 UTC+8 归属学习日（若调用方未显式传入则按 Asia/Shanghai 归日）
  v_study_date := COALESCE(p_study_date, (v_reviewed_at AT TIME ZONE 'Asia/Shanghai')::DATE);

  -- 6. 原子写入复习日志（prev_* 严格取自已加锁卡行快照，防止客户端伪造旧状态）
  BEGIN
    INSERT INTO public.knowledge_card_reviews (
      user_id,
      card_id,
      subject,
      rating,
      prev_state,
      next_state,
      prev_interval_days,
      next_interval_days,
      elapsed_days,
      prev_ease,
      next_ease,
      duration_ms,
      study_date,
      client_review_id,
      reviewed_at
    )
    VALUES (
      v_user_id,
      v_card.id,
      v_card.subject,
      p_rating,
      v_card.srs_state,
      p_next_state,
      v_card.interval_days,
      p_next_interval_days,
      GREATEST(0, COALESCE(p_elapsed_days, 0)),
      v_card.ease_factor,
      p_next_ease,
      LEAST(600000, GREATEST(0, COALESCE(p_duration_ms, 0))),
      v_study_date,
      v_clean_cid,
      v_reviewed_at
    );
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_clean_cid <> '' AND v_constraint = 'uq_kcr_client_id' THEN
        SELECT * INTO v_existing_review
        FROM public.knowledge_card_reviews
        WHERE user_id = v_user_id AND client_review_id = v_clean_cid;
        IF FOUND AND v_existing_review.card_id = p_card_id THEN
          RETURN v_card;
        END IF;
      END IF;
      RAISE;
  END;

  -- 7. 原子更新卡片调度状态并返回最新卡行
  UPDATE public.knowledge_cards
  SET srs_state = p_next_state,
      learning_step = p_next_learning_step,
      ease_factor = p_next_ease,
      interval_days = p_next_interval_days,
      reps = p_next_reps,
      lapses = p_next_lapses,
      is_leech = COALESCE(p_is_leech, FALSE),
      due_date = p_next_due_date,
      due_at = p_next_due_at,
      last_reviewed_at = v_reviewed_at
  WHERE id = v_card.id AND user_id = v_user_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.srs_submit_review(
  UUID, TEXT, TEXT, SMALLINT, NUMERIC, INTEGER, INTEGER, INTEGER, BOOLEAN, DATE, TIMESTAMPTZ, INTEGER, INTEGER, DATE, TEXT, TIMESTAMPTZ, UUID
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.srs_submit_review(
  UUID, TEXT, TEXT, SMALLINT, NUMERIC, INTEGER, INTEGER, INTEGER, BOOLEAN, DATE, TIMESTAMPTZ, INTEGER, INTEGER, DATE, TEXT, TIMESTAMPTZ, UUID
) TO authenticated, service_role;



-- ============================================================================
-- 16. 用户个人资料表 (user_profiles)
-- 存储用户自定义昵称与自定义头像路径/版本号，严格按 user_id 隔离
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 32),
  avatar_path TEXT,
  avatar_version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_profiles_user_isolation" ON public.user_profiles;
CREATE POLICY "user_profiles_user_isolation" ON public.user_profiles
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ============================================================================
-- 17. Batch 5 历年真题刷题打卡日志与学习报告持久化 (past_exam_papers / study_reports)
-- 与增量迁移 supabase_migrations/20261230_batch5_past_exam_logs_and_reports.sql 一致
-- ============================================================================

ALTER TABLE public.past_exam_papers
  ADD COLUMN IF NOT EXISTS practice_logs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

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
