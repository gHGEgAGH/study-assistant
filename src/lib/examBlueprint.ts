import type {
  ExamMode,
  QuestionTypeSpec,
  Subject,
  SubjectCategory,
  SubjectConfig,
} from '../types';
import {
  DEFAULT_CUSTOM_MAJOR_SPECS,
  resolveSubjectConfig,
} from './subjects';

export type { QuestionTypeSpec };

const MATH_SPECS: QuestionTypeSpec[] = [
  {
    key: 'choice',
    label: '选择题',
    unit: '题',
    max: 10,
    defaultPoints: 5,
    realExamNote: '真题上限 10 题 · 每题 5 分（共 50 分）',
    promptHint: '单项选择题（4选1，options 必须包含 A/B/C/D 四个选项，q_type 写“选择题”）',
  },
  {
    key: 'fill',
    label: '填空题',
    unit: '题',
    max: 6,
    defaultPoints: 5,
    realExamNote: '真题上限 6 题 · 每题 5 分（共 30 分）',
    promptHint: '填空题（options 为 null，stem 给出清晰填空位置，q_type 写“填空题”）',
  },
  {
    key: 'essay',
    label: '解答题（大题）',
    unit: '题',
    max: 6,
    defaultPoints: 12,
    realExamNote: '真题上限 6 题 · 约 10–12 分/题（共 70 分）',
    promptHint: '综合计算或证明解答题（options 为 null，分步采分，q_type 写“解答题”）',
  },
];

const ENGLISH1_SPECS: QuestionTypeSpec[] = [
  {
    key: 'cloze',
    label: '完形填空',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（含 20 空）· 共 10 分',
    promptHint:
      '完形填空整篇（1 项即 1 篇完整短文，stem 含约 240 词短文及 (1)-(20) 空与每空 A/B/C/D 选项，options 为 null，answer 与 analysis 给出 1-20 逐空答案与词汇语法辨析，q_type 写“完形填空”）',
  },
  {
    key: 'reading',
    label: '阅读理解（Part A）',
    unit: '篇',
    max: 4,
    defaultPoints: 10,
    realExamNote: '真题上限 4 篇（每篇 5 题）· 共 40 分',
    promptHint:
      '阅读理解 Part A 单篇（每项为 1 篇约 400 词学术短文及 5 道 4 选 1 题目，完整写入 stem，options 为 null，answer 与 analysis 给出 5 题答案及干扰项剖析，q_type 写“阅读理解”）',
  },
  {
    key: 'new_type',
    label: '新题型（Part B）',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（七选五/排序/小标题）· 共 10 分',
    promptHint:
      '新题型 Part B 整篇（七选五、段落排序或小标题匹配，stem 包含完整文章与选项段落，options 为 null，q_type 写“新题型”）',
  },
  {
    key: 'translation',
    label: '翻译（Part C）',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（5 处划线句）· 共 10 分',
    promptHint:
      '英译汉翻译整篇（stem 包含一篇学术短文，标出 (1)-(5) 处长难句要求翻译，options 为 null，answer 与 analysis 给出参考译文及句法采分点，q_type 写“翻译”）',
  },
  {
    key: 'small_writing',
    label: '小作文（应用文）',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（约 100 词）· 共 10 分',
    promptHint:
      '应用文小作文写作任务（书信/通知/备忘录等，stem 明确交际情景与要点，options 为 null，answer 给出高分范文，q_type 写“小作文”）',
  },
  {
    key: 'large_writing',
    label: '大作文（图画作文）',
    unit: '篇',
    max: 1,
    defaultPoints: 20,
    realExamNote: '真题上限 1 篇（160–200 词）· 共 20 分',
    promptHint:
      '图画/图意大作文写作任务（stem 用文字详细描述漫画寓意并给出写作指令，options 为 null，answer 给出高分范文，q_type 写“大作文”）',
  },
];

const ENGLISH2_SPECS: QuestionTypeSpec[] = [
  {
    key: 'cloze',
    label: '完形填空',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（含 20 空）· 共 10 分',
    promptHint:
      '英语二完形填空整篇（stem 含约 300–350 词短文及 (1)-(20) 空与每空 A/B/C/D 选项，options 为 null，answer 与 analysis 给出逐空解析，q_type 写“完形填空”）',
  },
  {
    key: 'reading',
    label: '阅读理解（Part A）',
    unit: '篇',
    max: 4,
    defaultPoints: 10,
    realExamNote: '真题上限 4 篇（每篇 5 题）· 共 40 分',
    promptHint:
      '英语二阅读理解 Part A 单篇（偏向经济、职场、社会生活与科普应用文风，含约 400 词短文及 5 道 4 选 1 题目，完整写入 stem，options 为 null，q_type 写“阅读理解”）',
  },
  {
    key: 'new_type',
    label: '新题型（Part B）',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（多项对应/小标题）· 共 10 分',
    promptHint:
      '英语二新题型 Part B（多项对应匹配题或小标题匹配题，stem 包含完整文章与 5 题匹配项，options 为 null，q_type 写“新题型”）',
  },
  {
    key: 'translation',
    label: '段落翻译（Part C）',
    unit: '篇',
    max: 1,
    defaultPoints: 15,
    realExamNote: '真题上限 1 篇（约 150 词整段英译汉）· 共 15 分',
    promptHint:
      '英语二整段英译汉翻译（stem 给出一整段约 150 词通顺英文短文要求全文翻译，options 为 null，answer 与 analysis 给出整体译文及句段采分点，q_type 写“翻译”）',
  },
  {
    key: 'small_writing',
    label: '小作文（应用文）',
    unit: '篇',
    max: 1,
    defaultPoints: 10,
    realExamNote: '真题上限 1 篇（约 100 词）· 共 10 分',
    promptHint:
      '应用文小作文写作任务（书信/通知/邮件等，stem 明确交际情景与要点，options 为 null，answer 给出高分范文，q_type 写“小作文”）',
  },
  {
    key: 'large_writing',
    label: '大作文（图表作文）',
    unit: '篇',
    max: 1,
    defaultPoints: 15,
    realExamNote: '真题上限 1 篇（约 150 词图表分析）· 共 15 分',
    promptHint:
      '英语二图表大作文写作任务（stem 给出柱状图/饼图/折线图/表格的清晰文字版数据与维度，要求描述变化趋势、分析原因并给出评论，options 为 null，answer 给出高分范文，q_type 写“大作文”）',
  },
];

const CS408_SPECS: QuestionTypeSpec[] = [
  {
    key: 'choice',
    label: '单项选择题',
    unit: '题',
    max: 40,
    defaultPoints: 2,
    realExamNote: '真题上限 40 题 · 每题 2 分（共 80 分）',
    promptHint: '单项选择题（4选1，options 必须包含 A/B/C/D 四个选项，q_type 写“单选题”）',
  },
  {
    key: 'essay',
    label: '综合应用题（大题）',
    unit: '题',
    max: 7,
    defaultPoints: 10,
    realExamNote: '真题上限 7 题（算法/计组/OS/计网）· 共 70 分',
    promptHint:
      '408 综合应用大题（options 为 null，如算法设计代码题/PV操作/地址映射/网络协议综合分析；涉及树/图/拓扑/时序可用 ```mermaid 配图，页表/Cache/路由表用 Markdown 表格，q_type 写“综合应用题”）',
  },
];

export const CATEGORY_QUESTION_SPECS: Record<SubjectCategory, QuestionTypeSpec[]> = {
  math1: MATH_SPECS,
  math2: MATH_SPECS,
  math3: MATH_SPECS,
  english1: ENGLISH1_SPECS,
  english2: ENGLISH2_SPECS,
  cs408: CS408_SPECS,
  custom_major: DEFAULT_CUSTOM_MAJOR_SPECS,
};

export const SUBJECT_QUESTION_SPECS: Record<string, QuestionTypeSpec[]> = {
  '数学一': MATH_SPECS,
  '数学二': MATH_SPECS,
  '数学三': MATH_SPECS,
  '英语一': ENGLISH1_SPECS,
  '英语二': ENGLISH2_SPECS,
  '408': CS408_SPECS,
};

export const FULL_BOOK_SCOPE_DESC: Record<string, string> = {
  '数学一': '高等数学、线性代数与概率论全书综合（对标考研数一真题难度）',
  '数学二': '高等数学（不含级数与多元积分）与线性代数全书综合（对标考研数二真题难度）',
  '数学三': '微积分（含经济应用）、线性代数与概率论全书综合（对标考研数三真题难度）',
  '英语一': '完形填空、阅读理解、新题型、翻译与图画大小作文全卷（对标英一真题难度）',
  '英语二': '完形填空、阅读理解、新题型、段落翻译与图表作文全卷（对标英二真题难度）',
  '408': '数据结构、计算机组成原理、操作系统与计算机网络全书综合（对标 408 真题难度）',
};

export function getQuestionSpecsForSubject(
  subject: Subject,
  subjectConfigs?: SubjectConfig[]
): QuestionTypeSpec[] {
  const cfg = resolveSubjectConfig(subject, subjectConfigs);
  if (cfg.customQuestionSpecs && cfg.customQuestionSpecs.length > 0) {
    return cfg.customQuestionSpecs;
  }
  return CATEGORY_QUESTION_SPECS[cfg.category] || DEFAULT_CUSTOM_MAJOR_SPECS;
}

export function getFullBookScopeDesc(
  subject: Subject,
  subjectConfigs?: SubjectConfig[]
): string {
  const cfg = resolveSubjectConfig(subject, subjectConfigs);
  if (cfg.syllabusNotes && cfg.category === 'custom_major') {
    return `${cfg.name}全书综合（${cfg.subModules.filter((m) => m !== '全书综合').join('、') || '核心章节'}）`;
  }
  if (FULL_BOOK_SCOPE_DESC[cfg.name]) {
    return FULL_BOOK_SCOPE_DESC[cfg.name];
  }
  if (cfg.category === 'math1') return FULL_BOOK_SCOPE_DESC['数学一'];
  if (cfg.category === 'math2') return FULL_BOOK_SCOPE_DESC['数学二'];
  if (cfg.category === 'math3') return FULL_BOOK_SCOPE_DESC['数学三'];
  if (cfg.category === 'english1') return FULL_BOOK_SCOPE_DESC['英语一'];
  if (cfg.category === 'english2') return FULL_BOOK_SCOPE_DESC['英语二'];
  if (cfg.category === 'cs408') return FULL_BOOK_SCOPE_DESC['408'];
  const mods = cfg.subModules.filter((m) => m !== '全书综合');
  return mods.length > 0
    ? `${cfg.name}全书综合（覆盖${mods.join('、')}，对标真题难度）`
    : `${cfg.name}全书核心章节综合测评（对标考研真题难度）`;
}

export function clampQuestionCounts(
  subject: Subject,
  rawCounts?: Record<string, number> | null,
  subjectConfigs?: SubjectConfig[]
): Record<string, number> {
  const specs = getQuestionSpecsForSubject(subject, subjectConfigs);
  const out: Record<string, number> = {};
  for (const spec of specs) {
    const val = Number(rawCounts?.[spec.key] ?? 0);
    out[spec.key] = Number.isFinite(val)
      ? Math.max(0, Math.min(spec.max, Math.round(val)))
      : 0;
  }
  return out;
}

export function getRealExamFullCounts(
  subject: Subject,
  subjectConfigs?: SubjectConfig[]
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const spec of getQuestionSpecsForSubject(subject, subjectConfigs)) {
    out[spec.key] = spec.max;
  }
  return out;
}

export function sumQuestionCounts(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
}

export function isFullRealExamCounts(
  subject: Subject,
  counts: Record<string, number> | null | undefined,
  subjectConfigs?: SubjectConfig[]
): boolean {
  if (!counts) return false;
  const specs = getQuestionSpecsForSubject(subject, subjectConfigs);
  if (specs.length === 0) return false;
  return specs.every((spec) => (Number(counts[spec.key]) || 0) >= spec.max);
}

export function resolveExamDurationMin(params: {
  subject: Subject;
  mode: ExamMode | string;
  counts?: Record<string, number> | null;
  requestedDurationMin: number;
  subjectConfigs?: SubjectConfig[];
}): number {
  const { subject, mode, counts, requestedDurationMin, subjectConfigs } = params;
  const safeReq = Math.max(15, Math.min(240, Math.round(Number(requestedDurationMin) || 90)));
  if (isFullRealExamCounts(subject, counts, subjectConfigs)) {
    return safeReq < 150 ? 180 : safeReq;
  }
  if (mode === '全书考核' && safeReq < 150) {
    return 180;
  }
  return safeReq;
}

export function computeSmartQuestionCounts(params: {
  subject: Subject;
  durationMin: number;
  mode: ExamMode;
  units?: string;
  subjectConfigs?: SubjectConfig[];
}): Record<string, number> {
  const { subject, durationMin, mode, units = '', subjectConfigs } = params;
  const dur = Math.max(15, Math.min(240, Number(durationMin) || 90));
  const unitText = units.toLowerCase();
  const cfg = resolveSubjectConfig(subject, subjectConfigs);
  const cat = cfg.category;

  if (mode === '全书考核' && dur >= 150) {
    return getRealExamFullCounts(subject, subjectConfigs);
  }

  if (cat === 'math1' || cat === 'math2' || cat === 'math3') {
    if (dur >= 165) {
      return { choice: 10, fill: 6, essay: 6 };
    }
    const scale = Math.max(0.25, Math.min(1, dur / 180));
    const choice = Math.max(2, Math.min(10, Math.round(10 * scale)));
    const fill = Math.max(1, Math.min(6, Math.round(6 * scale)));
    const essay = Math.max(mode === '单元测验' ? 2 : 1, Math.min(6, Math.round(6 * scale)));
    return clampQuestionCounts(subject, { choice, fill, essay }, subjectConfigs);
  }

  if (cat === 'cs408') {
    if (dur >= 165) {
      return { choice: 40, essay: 7 };
    }
    const scale = Math.max(0.15, Math.min(1, dur / 180));
    const choice = Math.max(4, Math.min(40, Math.round(28 * scale)));
    const essay = Math.max(1, Math.min(7, Math.round(7 * scale)));
    return clampQuestionCounts(subject, { choice, essay }, subjectConfigs);
  }

  if (cat === 'english1' || cat === 'english2') {
    if (dur >= 150) {
      return {
        cloze: 1,
        reading: 4,
        new_type: 1,
        translation: 1,
        small_writing: 1,
        large_writing: 1,
      };
    }

    const targeted: Record<string, number> = {
      cloze: 0,
      reading: 0,
      new_type: 0,
      translation: 0,
      small_writing: 0,
      large_writing: 0,
    };
    let hasKeyword = false;

    if (/完形|完型|cloze/.test(unitText)) {
      targeted.cloze = 1;
      hasKeyword = true;
    }
    if (/阅读|reading/.test(unitText)) {
      targeted.reading = dur >= 90 ? 3 : 2;
      hasKeyword = true;
    }
    if (/新题型|七选五|排序|小标题|多项对应/.test(unitText)) {
      targeted.new_type = 1;
      hasKeyword = true;
    }
    if (/翻译|英译汉|长难句/.test(unitText)) {
      targeted.translation = 1;
      hasKeyword = true;
    }
    if (/小作文|应用文|书信/.test(unitText)) {
      targeted.small_writing = 1;
      hasKeyword = true;
    }
    if (/大作文|图画|图表/.test(unitText)) {
      targeted.large_writing = 1;
      hasKeyword = true;
    }
    if (/作文|写作/.test(unitText) && !targeted.small_writing && !targeted.large_writing) {
      targeted.small_writing = 1;
      targeted.large_writing = 1;
      hasKeyword = true;
    }

    if (hasKeyword) {
      return clampQuestionCounts(subject, targeted, subjectConfigs);
    }

    if (dur >= 105) {
      return {
        cloze: 1,
        reading: 2,
        new_type: 1,
        translation: 0,
        small_writing: 1,
        large_writing: 0,
      };
    }
    if (dur >= 75) {
      return {
        cloze: 1,
        reading: 2,
        new_type: 0,
        translation: 0,
        small_writing: 0,
        large_writing: 0,
      };
    }
    if (dur >= 45) {
      return {
        cloze: 0,
        reading: 1,
        new_type: 1,
        translation: 0,
        small_writing: 0,
        large_writing: 0,
      };
    }
    return {
      cloze: 0,
      reading: 1,
      new_type: 0,
      translation: 0,
      small_writing: 0,
      large_writing: 0,
    };
  }

  // Generic / Custom Major Course (e.g., 机械原理 / 自控原理 / 专业课综合)
  const specs = getQuestionSpecsForSubject(subject, subjectConfigs);
  const scale = Math.max(0.3, Math.min(1, dur / 180));
  const out: Record<string, number> = {};
  for (const spec of specs) {
    if (dur >= 165 && mode === '全书考核') {
      out[spec.key] = spec.max;
    } else if (spec.key === 'choice') {
      out[spec.key] = Math.max(2, Math.min(spec.max, Math.round(spec.max * scale * 0.6)));
    } else if (spec.key === 'essay') {
      out[spec.key] = Math.max(mode === '单元测验' ? 2 : 1, Math.min(spec.max, Math.round(spec.max * scale * 0.75)));
    } else {
      out[spec.key] = Math.max(1, Math.min(spec.max, Math.round(spec.max * scale * 0.55)));
    }
  }
  return clampQuestionCounts(subject, out, subjectConfigs);
}
