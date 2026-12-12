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

