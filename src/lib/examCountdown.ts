export interface ExamCountdownConfig {
  targetDate: string;
  visible: boolean;
}

export type ExamPrepStageKey =
  | 'foundation'
  | 'reinforcement'
  | 'past_exams'
  | 'sprint'
  | 'ended';

export interface ExamPrepStage {
  key: ExamPrepStageKey;
  label: string;
  hint: string;
  /** 阶段对应的天数区间说明，便于 UI 展示与核验 */
  thresholdDesc: string;
}

export interface StudyReminderIcsOptions {
  /** 初试目标日期（YYYY-MM-DD） */
  targetDate: string;
  /** 循环提醒起始日期（YYYY-MM-DD，默认 Asia/Shanghai 今日） */
  startDate?: string;
  /** 每日提醒小时（0~23，默认 21） */
  reminderHour?: number;
  /** 每日提醒分钟（0~59，默认 0） */
  reminderMinute?: number;
  /** 日程持续分钟数（默认 30） */
  durationMinutes?: number;
  /** 考研届别（如 2028），默认按 targetDate 自动推算 */
  examYear?: number;
  /** 当前备考阶段标签（可选） */
  stageLabel?: string;
  /** 覆盖 DTSTAMP 时间（主要用于单元测试确定性校验） */
  now?: Date;
  /** 自定义 UID（可选） */
  uid?: string;
}

export const EXAM_COUNTDOWN_STORAGE_KEY = 'study_assistant_exam_countdown_v1';
export const EXAM_COUNTDOWN_CHANGE_EVENT = 'study-assistant-exam-countdown-change';
export const DEFAULT_EXAM_DATE = '2027-12-25';
export const DEFAULT_WEEKLY_TARGET_MINUTES = 1800; // 默认每周 30 小时

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_EXAM_COUNTDOWN_CONFIG: ExamCountdownConfig = {
  targetDate: DEFAULT_EXAM_DATE,
  visible: true,
};

export function isValidExamDateString(value: string): boolean {
  if (!DATE_REGEX.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function loadExamCountdownConfig(): ExamCountdownConfig {
  if (typeof window === 'undefined') return DEFAULT_EXAM_COUNTDOWN_CONFIG;
  try {
    const raw = window.localStorage.getItem(EXAM_COUNTDOWN_STORAGE_KEY);
    if (!raw) return DEFAULT_EXAM_COUNTDOWN_CONFIG;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_EXAM_COUNTDOWN_CONFIG;
    const obj = parsed as Record<string, unknown>;
    const rawDate = typeof obj.targetDate === 'string' ? obj.targetDate : DEFAULT_EXAM_DATE;
    return {
      targetDate: isValidExamDateString(rawDate) ? rawDate : DEFAULT_EXAM_DATE,
      visible: typeof obj.visible === 'boolean' ? obj.visible : true,
    };
  } catch {
    return DEFAULT_EXAM_COUNTDOWN_CONFIG;
  }
}

export function saveExamCountdownConfig(config: ExamCountdownConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(EXAM_COUNTDOWN_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage quota errors
  }
}

/** 初试在 12 月举行，届别为考试年份的次年（如 2027-12-25 初试 → 2028 考研） */
export function getExamYearFromDate(targetDate: string): number {
  return Number(targetDate.slice(0, 4)) + 1;
}

/** 读取倒计时配置对应的考研届别（如 2028） */
export function getCountdownExamYear(): number | null {
  if (typeof window === 'undefined') return null;
  const cfg = loadExamCountdownConfig();
  const year = getExamYearFromDate(cfg.targetDate);
  return Number.isFinite(year) ? year : null;
}

/** 按考研届别设置倒计时日期（默认取该届初试首日：届别-1 年 12 月 25 日），并通知页面其他处同步 */
export function setCountdownExamYear(examYear: number): void {
  if (typeof window === 'undefined' || !Number.isFinite(examYear)) return;
  const next: ExamCountdownConfig = {
    ...loadExamCountdownConfig(),
    targetDate: `${examYear - 1}-12-25`,
  };
  saveExamCountdownConfig(next);
  window.dispatchEvent(new CustomEvent(EXAM_COUNTDOWN_CHANGE_EVENT, { detail: next }));
}

/**
 * GAP-14：按距初试剩余天数自动映射备考阶段（明确闭合边界）：
 * - daysRemaining > 210        → 基础筑基
 * - 121 <= daysRemaining <= 210 → 强化刷题
 * - 46  <= daysRemaining <= 120 → 真题二刷
 * - 0   <= daysRemaining <= 45  → 冲刺模考
 * - daysRemaining < 0           → 初试已过
 */
export function getExamPrepStage(daysRemaining: number): ExamPrepStage {
  const days = Number.isFinite(daysRemaining) ? Math.trunc(daysRemaining) : 0;
  if (days < 0) {
    return {
      key: 'ended',
      label: '初试已过',
      hint: '整理复盘初试情况，准备复试与调剂材料',
      thresholdDesc: '< 0 天',
    };
  }
  if (days <= 45) {
    return {
      key: 'sprint',
      label: '冲刺模考',
      hint: '全真限时模考、高频错题收口与英语作文定型',
      thresholdDesc: '0–45 天',
    };
  }
  if (days <= 120) {
    return {
      key: 'past_exams',
      label: '真题二刷',
      hint: '历年真题二刷限时演练与薄弱点专题串讲',
      thresholdDesc: '46–120 天',
    };
  }
  if (days <= 210) {
    return {
      key: 'reinforcement',
      label: '强化刷题',
      hint: '题型强化突破、建立错题本与 SRS 知识卡库',
      thresholdDesc: '121–210 天',
    };
  }
  return {
    key: 'foundation',
    label: '基础筑基',
    hint: '系统过一遍教材考纲，夯实概念与基本计算',
    thresholdDesc: '> 210 天',
  };
}

/**
 * GAP-14：结合每周目标投入分钟数计算「距初试剩余有效投入小时数」。
 * 公式：round((daysRemaining / 7) * (weeklyTargetMinutes / 60))
 */
export function computeRemainingEffectiveHours(
  daysRemaining: number,
  weeklyTargetMinutes: number
): number {
  if (!Number.isFinite(daysRemaining) || daysRemaining <= 0) return 0;
  if (!Number.isFinite(weeklyTargetMinutes) || weeklyTargetMinutes <= 0) return 0;
  const remainingWeeks = daysRemaining / 7;
  const weeklyHours = weeklyTargetMinutes / 60;
  return Math.max(0, Math.round(remainingWeeks * weeklyHours));
}

function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

function formatUtcIcsTimestamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

function getChinaTodayDateFallback(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** RFC 5545 Section 3.3.11 文本值转义 */
export function escapeIcsText(raw: string): string {
  return String(raw ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function utf8CharByteLength(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

/**
 * RFC 5545 Section 3.1 内容行折行：每行不超过 75 UTF-8 字节，续行以 CRLF + 单个空格开头。
 * 按完整 Unicode 码点切分，绝不截断中文或 Emoji 多字节序列。
 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  const limit = Math.max(16, maxOctets);
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = utf8CharByteLength(ch);
    const activeLimit = chunks.length === 0 ? limit : limit - 1; // 续行首字节为前置空格
    if (currentBytes + chBytes > activeLimit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks.join('\r\n ');
}

/**
 * GAP-14：生成标准 RFC 5545 `.ics` 每日复盘与复习循环提醒日程文件。
 * - 包含完整 `VTIMEZONE`（Asia/Shanghai，UTC+08:00）
 * - 默认每日 21:00–21:30 循环至初试日，含 `UID`、`DTSTAMP`、`RRULE`、`VALARM`
 * - 全文使用 CRLF（\r\n）与 75-octet RFC 5545 折行
 */
export function generateStudyReminderIcs(options: StudyReminderIcsOptions): string {
  const targetDate = isValidExamDateString(options.targetDate)
    ? options.targetDate
    : DEFAULT_EXAM_DATE;
  const rawStartDate =
    options.startDate && isValidExamDateString(options.startDate)
      ? options.startDate
      : getChinaTodayDateFallback();
  // 若起始日期晚于目标日期，则回退为目标日期当天单次提醒
  const startDate = rawStartDate <= targetDate ? rawStartDate : targetDate;

  const hour = Math.min(23, Math.max(0, Math.trunc(options.reminderHour ?? 21)));
  const minute = Math.min(59, Math.max(0, Math.trunc(options.reminderMinute ?? 0)));
  const durationMinutes = Math.min(180, Math.max(10, Math.trunc(options.durationMinutes ?? 30)));

  const totalEndMin = hour * 60 + minute + durationMinutes;
  const endHour = Math.min(23, Math.floor(totalEndMin / 60));
  const endMinute = totalEndMin >= 24 * 60 ? 59 : totalEndMin % 60;

  const startCompact = startDate.replace(/-/g, '');
  const targetCompact = targetDate.replace(/-/g, '');
  const examYear = options.examYear ?? getExamYearFromDate(targetDate);
  const now = options.now ?? new Date();
  const dtStamp = formatUtcIcsTimestamp(now);
  const uid =
    (options.uid || '').trim() ||
    `stepwise-daily-review-${targetCompact}-${pad2(hour)}${pad2(minute)}@stepwise.local`;

  // Asia/Shanghai 当日 23:59:59 对应 UTC 当日 15:59:59Z（满足 RFC 5545 TZID+UNTIL(UTC) 要求）
  const untilUtc = `${targetCompact}T155959Z`;

  const stagePart = options.stageLabel ? `（${options.stageLabel}）` : '';
  const summary = `Stepwise ${examYear} 考研每日复盘与 SRS 复习${stagePart}`;
  const description = [
    `目标初试日期：${targetDate}（${examYear} 考研）`,
    options.stageLabel ? `当前备考阶段：${options.stageLabel}` : '',
    '每日 21:00 闭环清单：',
    '1. 完成今日到期错题复习与 SRS 知识点翻卡',
    '2. 在学习中心提交今日复盘并确认明日计划',
    '3. 检查薄弱知识点与真题刷题进度',
  ]
    .filter(Boolean)
    .join('\n');

  const rawLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Stepwise//Kaoyan Study Reminder//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`Stepwise ${examYear} 考研复习提醒`)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=Asia/Shanghai:${startCompact}T${pad2(hour)}${pad2(minute)}00`,
    `DTEND;TZID=Asia/Shanghai:${startCompact}T${pad2(endHour)}${pad2(endMinute)}00`,
    `RRULE:FREQ=DAILY;UNTIL=${untilUtc}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    'STATUS:CONFIRMED',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText('距今日考研复盘与复习提醒还有 10 分钟')}`,
    'TRIGGER:-PT10M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return `${rawLines.map((l) => foldIcsLine(l)).join('\r\n')}\r\n`;
}

/** 浏览器触发 `.ics` 日历文件下载 */
export function downloadIcsFile(icsContent: string, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const safeName = filename.endsWith('.ics') ? filename : `${filename}.ics`;
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
