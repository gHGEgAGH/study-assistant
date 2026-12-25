-- ============================================================================
-- 增量迁移：20261225_srs_phase1.sql
-- 用途：Stepwise 知识点间隔重复记忆系统（SRS · Phase 1 MVP）数据库迁移脚本。
--       新增知识点记忆卡主表 (public.knowledge_cards)、复习日志表 (public.knowledge_card_reviews)、
--       必需索引、RLS 多账号隔离策略、updated_at 自动更新触发器与原子提交 RPC (public.srs_submit_review)。
-- 幂等说明：本脚本完全幂等（CREATE TABLE/INDEX IF NOT EXISTS + DROP/CREATE POLICY +
--           DROP/CREATE TRIGGER + CREATE OR REPLACE FUNCTION），
--           可在 Supabase Dashboard -> SQL Editor 直接粘贴并安全重复执行。
-- ============================================================================

-- ============================================================================
-- 15. 知识点间隔重复记忆系统 (SRS Phase 1)
-- 15.1 知识点记忆卡主表 (knowledge_cards)
-- 说明：ease_factor 存库约束为 [1.30, 3.00]，应用层调度器 (src/lib/srsScheduler.ts)
--       严格钳制在 [1.50, 2.80] 以根治 Ease Hell，同时为未来迁移/导入保留兼容余量。
-- ============================================================================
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

-- ============================================================================
-- 15.2 知识点复习日志表 (knowledge_card_reviews)
-- append-only 复习历史记录，完整留存状态迁移与耗时，天然兼容未来升级 FSRS 历史重放
-- ============================================================================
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

-- ============================================================================
-- 15.3 索引与部分唯一约束
-- ============================================================================
-- 加速每日复习队列拉取
CREATE INDEX IF NOT EXISTS idx_kc_user_due
  ON public.knowledge_cards(user_id, card_status, srs_state, due_date ASC, due_at ASC);

-- 加速章节树聚合统计与筛选
CREATE INDEX IF NOT EXISTS idx_kc_user_tree
  ON public.knowledge_cards(user_id, subject, sub_module, chapter);

-- 防止 AI 提炼或批量导入重复建卡（已归档卡不阻塞重建）
CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_hash
  ON public.knowledge_cards(user_id, content_hash)
  WHERE content_hash <> '' AND card_status <> 'archived';

-- 防止同一错题重复转为记忆卡
CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_wq
  ON public.knowledge_cards(user_id, source_wrong_question_id)
  WHERE source_wrong_question_id IS NOT NULL AND card_status <> 'archived';

-- 防止同一薄弱点重复转为记忆卡
CREATE UNIQUE INDEX IF NOT EXISTS uq_kc_user_wp
  ON public.knowledge_cards(user_id, source_weak_point_id)
  WHERE source_weak_point_id IS NOT NULL AND card_status <> 'archived';

-- 离线批量补传严格幂等
CREATE UNIQUE INDEX IF NOT EXISTS uq_kcr_client_id
  ON public.knowledge_card_reviews(user_id, client_review_id)
  WHERE client_review_id <> '';

-- 加速今日已复统计与 7/30 天记忆保持率统计
CREATE INDEX IF NOT EXISTS idx_kcr_user_date
  ON public.knowledge_card_reviews(user_id, study_date DESC);

-- 加速单卡复习历史回溯
CREATE INDEX IF NOT EXISTS idx_kcr_card_reviewed
  ON public.knowledge_card_reviews(card_id, reviewed_at DESC);

-- ============================================================================
-- 15.4 行级安全策略 (RLS)
-- ============================================================================
ALTER TABLE public.knowledge_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_card_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "knowledge_cards_user_isolation" ON public.knowledge_cards;
CREATE POLICY "knowledge_cards_user_isolation" ON public.knowledge_cards
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "knowledge_card_reviews_user_isolation" ON public.knowledge_card_reviews;
CREATE POLICY "knowledge_card_reviews_user_isolation" ON public.knowledge_card_reviews
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ============================================================================
-- 15.5 updated_at 自动更新触发器（复用已有 stepwise_v2_touch_updated_at 函数）
-- 为确保独立执行本迁移文件时不依赖执行顺序，幂等声明同签名触发器函数
-- ============================================================================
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

DROP TRIGGER IF EXISTS trg_srs_knowledge_cards_updated_at ON public.knowledge_cards;
CREATE TRIGGER trg_srs_knowledge_cards_updated_at
  BEFORE UPDATE ON public.knowledge_cards
  FOR EACH ROW EXECUTE FUNCTION public.stepwise_v2_touch_updated_at();

-- ============================================================================
-- 15.6 原子复习提交 RPC (public.srs_submit_review)
-- 架构约定：
--   1. 调度算法唯一真源在 TS 共享纯函数 src/lib/srsScheduler.ts（scheduleCard），
--      由调用方算好下一状态（next_*）后传入本 RPC，彻底避免 TS 与 SQL 两套算法漂移。
--   2. 本 RPC 负责原子事务保障：行级排他锁 (FOR UPDATE) + 身份与归属校验 (auth.uid() = user_id)
--      + 参数合法性校验 + client_review_id 幂等去重 + 更新卡状态 + 追加 review 日志，
--      最终返回更新后的 public.knowledge_cards 卡行。
--   3. 权限兼容：默认支持用户 JWT (authenticated 角色，强制校验 auth.uid())，
--      同时兼容服务端 service_role 传入 p_user_id 调用（匿名角色 anon 禁止执行）。
-- ============================================================================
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
