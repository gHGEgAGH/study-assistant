-- ============================================================================
-- 增量迁移：20261231_user_profiles.sql
-- 用途：新增用户个人资料表 public.user_profiles（存储用户自定义昵称与头像路径/版本号），
--       并开启 RLS 确保严格多账号隔离（auth.uid() = user_id）。
-- 幂等说明：使用 CREATE TABLE IF NOT EXISTS 与 DROP POLICY IF EXISTS / CREATE POLICY，
--          可在 Supabase SQL Editor 安全重复执行。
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
