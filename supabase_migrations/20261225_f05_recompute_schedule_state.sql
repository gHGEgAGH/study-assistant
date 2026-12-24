-- ============================================================================
-- Stepwise 2.0 增量迁移：F-05 复习调度状态重算 RPC 与 TS 规则对齐
-- 文件：supabase_migrations/20261225_f05_recompute_schedule_state.sql
--
-- 用途：
--   更新 public.stepwise_v2_recompute_schedule_state(UUID, UUID)，使其与
--   server/reviewScheduler.ts 的纯函数调度与掌握度算法完全一致：
--   1. 间隔阶梯升级为 5 档 [1, 3, 7, 14, 30]；
--   2. 对齐 normalizeObjectiveResult 五分类（skipped / failed / assisted /
--      subjective_pass / objective_pass），取消 easy 跳档，纯主观自评不得推进
--      长周期且能力分封顶 70 分；
--   3. 对齐 mastery_label 判定（objectiveVerifiedPassCount < 2 拦截、失败无客观
--      通过时判 not_mastered）及 status = 'completed' 结业门禁（step_index >= 4
--      且 mastery_label = 'mastered'）。
--
-- 幂等性说明：
--   仅使用 CREATE OR REPLACE FUNCTION，不修改任何表结构、索引、触发器或历史数据，
--   可在 Supabase Dashboard -> SQL Editor 中安全粘贴并重复执行。
--   函数签名 (p_user_id UUID, p_schedule_id UUID) RETURNS public.review_schedule
--   与既有权限配置保持不变。
-- ============================================================================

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
