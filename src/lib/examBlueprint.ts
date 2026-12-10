import type { ExamMode, Subject } from '../types';

export interface QuestionTypeSpec {
  key: string;
  label: string;
  unit: '题' | '篇';
  max: number;
  defaultPoints: number;
  realExamNote: string;
  promptHint: string;
}

export const SUBJECT_QUESTION_SPECS: Record<Subject, QuestionTypeSpec[]> = {
  '数学一': [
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
  ],
  '英语一': [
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
      realExamNote: '真题上限 1 篇（含 5 空/排序/小标题）· 共 10 分',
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
        '图画/图意大作文写作任务（stem 用文字详细描述漫画或图表寓意并给出写作指令，options 为 null，answer 给出高分范文，q_type 写“大作文”）',
    },
  ],
  '408': [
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
      promptHint: '408 综合应用大题（options 为 null，如算法设计代码题/PV操作/地址映射/网络协议综合分析，q_type 写“综合应用题”）',
    },
  ],
};

export function clampQuestionCounts(
  subject: Subject,
  rawCounts?: Record<string, number> | null
): Record<string, number> {
  const specs = SUBJECT_QUESTION_SPECS[subject];
  const out: Record<string, number> = {};
  for (const spec of specs) {
    const val = Number(rawCounts?.[spec.key] ?? 0);
    out[spec.key] = Number.isFinite(val)
      ? Math.max(0, Math.min(spec.max, Math.round(val)))
      : 0;
  }
  return out;
}

export function getRealExamFullCounts(subject: Subject): Record<string, number> {
  const out: Record<string, number> = {};
  for (const spec of SUBJECT_QUESTION_SPECS[subject]) {
    out[spec.key] = spec.max;
  }
  return out;
}

export function sumQuestionCounts(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
}

export const FULL_BOOK_SCOPE_DESC: Record<Subject, string> = {
  '数学一': '高等数学、线性代数与概率论全书综合（对标考研真题难度）',
  '英语一': '完形填空、阅读理解、新题型、翻译与大小作文全卷（对标考研真题难度）',
  '408': '数据结构、计算机组成原理、操作系统与计算机网络全书综合（对标考研真题难度）',
};

export function computeSmartQuestionCounts(params: {
  subject: Subject;
  durationMin: number;
  mode: ExamMode;
  units?: string;
}): Record<string, number> {
  const { subject, durationMin, mode, units = '' } = params;
  const dur = Math.max(15, Math.min(240, Number(durationMin) || 90));
  const unitText = units.toLowerCase();

  if (mode === '全书考核' && dur >= 150) {
    return getRealExamFullCounts(subject);
  }

  if (subject === '数学一') {
    if (dur >= 165) {
      return { choice: 10, fill: 6, essay: 6 };
    }
    const scale = Math.max(0.25, Math.min(1, dur / 180));
    const choice = Math.max(2, Math.min(10, Math.round(10 * scale)));
    const fill = Math.max(1, Math.min(6, Math.round(6 * scale)));
    const essay = Math.max(mode === '单元测验' ? 2 : 1, Math.min(6, Math.round(6 * scale)));
    return clampQuestionCounts(subject, { choice, fill, essay });
  }

  if (subject === '408') {
    if (dur >= 165) {
      return { choice: 40, essay: 7 };
    }
    const scale = Math.max(0.15, Math.min(1, dur / 180));
    const choice = Math.max(4, Math.min(40, Math.round(28 * scale)));
    const essay = Math.max(1, Math.min(7, Math.round(7 * scale)));
    return clampQuestionCounts(subject, { choice, essay });
  }

  // 英语一: respect explicit keywords if user targets specific sections, else scale cleanly by duration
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
  if (/新题型|七选五|排序|小标题/.test(unitText)) {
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
    return clampQuestionCounts('英语一', targeted);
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
