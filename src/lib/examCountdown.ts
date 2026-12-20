export interface ExamCountdownConfig {
  targetDate: string;
  visible: boolean;
}

export const EXAM_COUNTDOWN_STORAGE_KEY = 'study_assistant_exam_countdown_v1';
export const EXAM_COUNTDOWN_CHANGE_EVENT = 'study-assistant-exam-countdown-change';
export const DEFAULT_EXAM_DATE = '2027-12-25';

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
