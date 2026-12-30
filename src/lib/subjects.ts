import type {
  QuestionTypeSpec,
  SubjectCategory,
  SubjectColorTheme,
  SubjectConfig,
  SubjectPreset,
} from '../types';

export const SUBJECT_COLOR_THEMES: Record<
  SubjectColorTheme,
  { badge: string; bar: string; iconText: string }
> = {
  indigo: {
    badge: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
    bar: 'bg-indigo-600 dark:bg-indigo-400',
    iconText: 'text-indigo-600 dark:text-indigo-400',
  },
  emerald: {
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
    bar: 'bg-emerald-600 dark:bg-emerald-400',
    iconText: 'text-emerald-600 dark:text-emerald-400',
  },
  amber: {
    badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
    bar: 'bg-amber-600 dark:bg-amber-400',
    iconText: 'text-amber-600 dark:text-amber-400',
  },
  sky: {
    badge: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25',
    bar: 'bg-sky-600 dark:bg-sky-400',
    iconText: 'text-sky-600 dark:text-sky-400',
  },
  rose: {
    badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
    bar: 'bg-rose-600 dark:bg-rose-400',
    iconText: 'text-rose-600 dark:text-rose-400',
  },
  violet: {
    badge: 'bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/25',
    bar: 'bg-violet-600 dark:bg-violet-400',
    iconText: 'text-violet-600 dark:text-violet-400',
  },
};

export const CATEGORY_LABELS: Record<SubjectCategory, string> = {
  math1: '考研数学一（高数+线代+概率）',
  math2: '考研数学二（高数+线代 · 无概率/级数/曲线面积分）',
  math3: '考研数学三（微积分+线代+概率 · 经管方向）',
  english1: '考研英语一（图画大作文20分 + 10分句译）',
  english2: '考研英语二（图表大作文15分 + 15分段译）',
  cs408: '计算机 408 统考专项',
  custom_major: '自命题 / 通用专业课（按教辅与真题动态出题）',
};

export const DEFAULT_CUSTOM_MAJOR_SPECS: QuestionTypeSpec[] = [
  {
    key: 'choice',
    label: '选择 / 判断题',
    unit: '题',
    max: 20,
    defaultPoints: 3,
    realExamNote: '基础客观题 · 建议每题 2–4 分',
    promptHint:
      '单项选择题或概念辨析选择题（4选1，options 必须包含 A/B/C/D 四个选项，q_type 写“选择题”）',
  },
  {
    key: 'fill',
    label: '填空 / 简答题',
    unit: '题',
    max: 12,
    defaultPoints: 6,
    realExamNote: '概念与原理简答 · 建议每题 5–8 分',
    promptHint:
      '填空或简答题（options 为 null，考查核心定义、公式条件、机构/系统原理或简明推导，q_type 写“简答题”）',
  },
  {
    key: 'essay',
    label: '计算 / 综合分析大题',
    unit: '题',
    max: 8,
    defaultPoints: 15,
    realExamNote: '压轴计算与综合设计 · 建议每题 12–20 分',
    promptHint:
      '专业课综合计算或分析设计大题（options 为 null，给出完整分步推导过程与采分标准，q_type 写“计算分析题”）',
  },
];

export const SUBJECT_PRESETS: SubjectPreset[] = [
  {
    id: 'kaoyan_cs',
    label: '工学 408（默认）',
    description: '数学一 + 英语一 + 计算机学科专业基础 408',
    subjects: [
      {
        id: '数学一',
        name: '数学一',
        category: 'math1',
        enabled: true,
        subModules: ['全书综合', '高等数学', '线性代数', '概率论与数理统计'],
        colorTheme: 'indigo',
        syllabusNotes: '高等数学约60%、线性代数约20%、概率论与数理统计约20%',
      },
      {
        id: '英语一',
        name: '英语一',
        category: 'english1',
        enabled: true,
        subModules: ['全书综合', '考研词汇与长难句', '阅读理解', '完形与新题型', '翻译', '考研写作'],
        colorTheme: 'emerald',
        syllabusNotes: 'Part B 新题型含七选五/排序/小标题；Part C 5句划线翻译（10分）；大作文图画作文（20分）',
      },
      {
        id: '408',
        name: '408',
        category: 'cs408',
        enabled: true,
        subModules: ['全书综合', '数据结构', '计算机组成原理', '操作系统', '计算机网络'],
        colorTheme: 'amber',
        syllabusNotes: '40道单选（80分）+ 7道综合应用大题（70分），含算法 C/C++ 代码与硬件/OS/计网综合分析',
      },
    ],
  },
  {
    id: 'kaoyan_mech_eng2',
    label: '工科专硕（数二 / 英二 / 机械原理）',
    description: '数学二 + 英语二 + 机械原理（可继续新增其他自命题科目）',
    subjects: [
      {
        id: '数学二',
        name: '数学二',
        category: 'math2',
        enabled: true,
        subModules: ['全书综合', '高等数学', '线性代数'],
        colorTheme: 'indigo',
        syllabusNotes:
          '高等数学约78%（不含三重积分、曲线曲面积分、无穷级数、空间解析几何与向量代数）+ 线性代数约22%，严禁出现概率论与数理统计',
      },
      {
        id: '英语二',
        name: '英语二',
        category: 'english2',
        enabled: true,
        subModules: [
          '全书综合',
          '考研词汇与长难句',
          '阅读理解',
          '完形与新题型',
          '英译汉段落翻译',
          '考研写作（图表+应用文）',
        ],
        colorTheme: 'emerald',
        syllabusNotes: 'Part B 多项对应/小标题；Part C 整段约150词英译汉（15分）；大作文图表作文（15分）',
      },
      {
        id: '机械原理',
        name: '机械原理',
        category: 'custom_major',
        enabled: true,
        subModules: [
          '全书综合',
          '机构结构分析与自由度',
          '平面连杆机构与运动分析',
          '凸轮与齿轮机构及啮合',
          '轮系传动比计算',
          '机械运转调速与平衡',
        ],
        colorTheme: 'sky',
        syllabusNotes:
          '重点考查平面机构自由度计算（含复合铰链/局部自由度/虚约束）、瞬心法与矢量方程图解法、四杆机构急回与传动角/死点、渐开线标准/变位齿轮几何尺寸与重合度、周转/复合轮系传动比方向判断、飞轮转动惯量与刚性转子静动平衡。',
        customQuestionSpecs: [
          {
            key: 'choice',
            label: '选择 / 判断题',
            unit: '题',
            max: 15,
            defaultPoints: 3,
            realExamNote: '基础概念与机构特性辨析 · 每题 2–4 分',
            promptHint:
              '单项选择题（4选1，options 包含 A/B/C/D，考查自由度判定、压力角、根切条件、自锁条件等，q_type 写“选择题”）',
          },
          {
            key: 'fill',
            label: '填空 / 简答题',
            unit: '题',
            max: 10,
            defaultPoints: 6,
            realExamNote: '原理推导与结构简答 · 每题 5–8 分',
            promptHint:
              '填空或简答题（options 为 null，考查机构演化、正确啮合条件、动静平衡条件等，q_type 写“简答题”）',
          },
          {
            key: 'essay',
            label: '计算与机构分析大题',
            unit: '题',
            max: 8,
            defaultPoints: 15,
            realExamNote: '核心计算与综合分析大题 · 每题 12–20 分',
            promptHint:
              '机械原理计算与综合分析大题（options 为 null，含自由度 F=3n-2PL-PH 拆解、复合轮系转向与传动比计算、凸轮/齿轮几何或飞轮调速方程求解，步骤需标注符号与转向判断，q_type 写“计算分析题”）',
          },
        ],
      },
    ],
  },
  {
    id: 'kaoyan_econ',
    label: '经管专硕（数三 / 英二 / 专业课）',
    description: '数学三 + 英语二 + 可自定义专业课综合',
    subjects: [
      {
        id: '数学三',
        name: '数学三',
        category: 'math3',
        enabled: true,
        subModules: ['全书综合', '微积分与经济应用', '线性代数', '概率论与数理统计'],
        colorTheme: 'indigo',
        syllabusNotes: '微积分约60%（含边际/弹性等经济应用，不含曲面积分/傅里叶级数）+ 线代约20% + 概率约20%',
      },
      {
        id: '英语二',
        name: '英语二',
        category: 'english2',
        enabled: true,
        subModules: [
          '全书综合',
          '考研词汇与长难句',
          '阅读理解',
          '完形与新题型',
          '英译汉段落翻译',
          '考研写作（图表+应用文）',
        ],
        colorTheme: 'emerald',
        syllabusNotes: 'Part C 整段英译汉（15分）；大作文图表作文（15分）',
      },
      {
        id: '专业课综合',
        name: '专业课综合',
        category: 'custom_major',
        enabled: true,
        subModules: ['全书综合', '核心概念与原理', '案例分析与论述', '计算与综合应用'],
        colorTheme: 'violet',
        syllabusNotes: '基于已上传教辅与历年真题库，围绕专业课核心考点动态命制试卷',
      },
    ],
  },
];

export const DEFAULT_PRESET_ID = 'kaoyan_cs';

/**
 * GAP-11（D1 收敛项）：考研思想政治理论标准 SubjectConfig 构造器
 */
export function createPoliticsSubjectConfig(): SubjectConfig {
  return {
    id: '政治',
    name: '政治',
    category: 'custom_major',
    enabled: true,
    subModules: [
      '全书综合',
      '马原',
      '毛中特与新思想',
      '史纲',
      '思修法基',
      '时政与分析题',
    ],
    colorTheme: 'rose',
    syllabusNotes:
      '考研思想政治理论（100分）：单选16题（16分）+ 多选17题（34分）+ 材料分析题5题（50分），涵盖马原、毛中特与习近平新时代中国特色社会主义思想、中国近现代史纲要、思想道德与法治及形势与政策。',
    customQuestionSpecs: [
      {
        key: 'choice',
        label: '单项选择题',
        unit: '题',
        max: 20,
        defaultPoints: 1,
        realExamNote: '单选 · 真题 16 题共 16 分',
        promptHint: '单项选择题（4选1，options 包含 A/B/C/D，q_type 写“单选题”）',
      },
      {
        key: 'multi_choice',
        label: '多项选择题',
        unit: '题',
        max: 20,
        defaultPoints: 2,
        realExamNote: '多选 · 真题 17 题共 34 分（多选少选均不得分）',
        promptHint:
          '多项选择题（4选2~4，options 包含 A/B/C/D，answer 写明全部正确字母如 ABD，q_type 写“多选题”）',
      },
      {
        key: 'essay',
        label: '材料分析题',
        unit: '题',
        max: 6,
        defaultPoints: 10,
        realExamNote: '材料分析大题 · 真题 5 题共 50 分',
        promptHint:
          '考研政治材料分析大题（options 为 null，结合材料分点作答并标明核心原理与采分点，q_type 写“材料分析题”）',
      },
    ],
  };
}

/**
 * 一键添加（或重新启用）考研政治科目（纯函数，幂等防重）
 */
export function addPoliticsSubject(subjects: SubjectConfig[]): {
  subjects: SubjectConfig[];
  status: 'added' | 'reactivated' | 'already_enabled';
} {
  const existingIdx = subjects.findIndex((s) => s.name.includes('政治') || s.id === '政治');
  if (existingIdx >= 0) {
    if (subjects[existingIdx].enabled) {
      return { subjects, status: 'already_enabled' };
    }
    const next = subjects.map((s, idx) =>
      idx === existingIdx ? { ...s, enabled: true } : s
    );
    return { subjects: next, status: 'reactivated' };
  }
  return {
    subjects: [...subjects, createPoliticsSubjectConfig()],
    status: 'added',
  };
}

export function clonePresetSubjects(presetId: string): SubjectConfig[] {
  const found =
    SUBJECT_PRESETS.find((p) => p.id === presetId) || SUBJECT_PRESETS[0];
  return found.subjects.map((s) => ({
    ...s,
    subModules: [...s.subModules],
    customQuestionSpecs: s.customQuestionSpecs
      ? s.customQuestionSpecs.map((q) => ({ ...q }))
      : undefined,
  }));
}

export function getDefaultSubjectConfigs(): SubjectConfig[] {
  return clonePresetSubjects(DEFAULT_PRESET_ID);
}

export function normalizeSubjectName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export function inferSubjectCategory(subjectName: string): SubjectCategory {
  const s = (subjectName || '').trim();
  const lower = s.toLowerCase();
  if (/数学二|数二|math\s*2/.test(lower)) return 'math2';
  if (/数学三|数三|math\s*3/.test(lower)) return 'math3';
  if (/数学一|数一|math\s*1|高等数学/.test(lower)) return 'math1';
  if (/英语二|英二|english\s*2/.test(lower)) return 'english2';
  if (/英语一|英一|english\s*1|考研英语/.test(lower)) return 'english1';
  if (/408|计算机学科专业基础/.test(lower)) return 'cs408';
  return 'custom_major';
}

export function inferDefaultSubModules(
  name: string,
  category: SubjectCategory
): string[] {
  if (category === 'math1' || category === 'math3') {
    return ['全书综合', '高等数学', '线性代数', '概率论与数理统计'];
  }
  if (category === 'math2') {
    return ['全书综合', '高等数学', '线性代数'];
  }
  if (category === 'english1') {
    return ['全书综合', '考研词汇与长难句', '阅读理解', '完形与新题型', '翻译', '考研写作'];
  }
  if (category === 'english2') {
    return ['全书综合', '考研词汇与长难句', '阅读理解', '完形与新题型', '英译汉段落翻译', '考研写作（图表+应用文）'];
  }
  if (category === 'cs408') {
    return ['全书综合', '数据结构', '计算机组成原理', '操作系统', '计算机网络'];
  }
  if (/机械原理|机原/.test(name)) {
    return clonePresetSubjects('kaoyan_mech_eng2')[2].subModules;
  }
  if (/政治/.test(name)) {
    return [...createPoliticsSubjectConfig().subModules];
  }
  return ['全书综合', '核心概念与原理', '计算与推导', '综合应用大题'];
}

export function resolveSubjectConfig(
  subjectName: string,
  configs?: SubjectConfig[]
): SubjectConfig {
  const cleanName = normalizeSubjectName(subjectName) || '数学一';
  if (Array.isArray(configs) && configs.length > 0) {
    const exact = configs.find((c) => c.name === cleanName || c.id === cleanName);
    if (exact) return exact;
  }
  // Search built-in presets before generic inference
  for (const preset of SUBJECT_PRESETS) {
    const match = preset.subjects.find((s) => s.name === cleanName);
    if (match) return match;
  }
  const category = inferSubjectCategory(cleanName);
  return {
    id: cleanName,
    name: cleanName,
    category,
    enabled: true,
    subModules: inferDefaultSubModules(cleanName, category),
    colorTheme: 'sky',
  };
}

export function sanitizeSubjectConfigs(raw: unknown): SubjectConfig[] {
  if (!Array.isArray(raw)) return getDefaultSubjectConfigs();
  const seen = new Set<string>();
  const validCategories = new Set<SubjectCategory>([
    'math1',
    'math2',
    'math3',
    'english1',
    'english2',
    'cs408',
    'custom_major',
  ]);
  const validColors = new Set<SubjectColorTheme>([
    'indigo',
    'emerald',
    'amber',
    'sky',
    'rose',
    'violet',
  ]);

  const cleaned: SubjectConfig[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = normalizeSubjectName(obj.name ?? obj.id);
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const catRaw = String(obj.category || '');
    const category = validCategories.has(catRaw as SubjectCategory)
      ? (catRaw as SubjectCategory)
      : inferSubjectCategory(name);

    const colorRaw = String(obj.colorTheme || '');
    const colorTheme = validColors.has(colorRaw as SubjectColorTheme)
      ? (colorRaw as SubjectColorTheme)
      : category.startsWith('math')
      ? 'indigo'
      : category.startsWith('english')
      ? 'emerald'
      : category === 'cs408'
      ? 'amber'
      : 'sky';

    const subModules = Array.isArray(obj.subModules)
      ? Array.from(
          new Set(
            obj.subModules
              .map((m) => normalizeSubjectName(m))
              .filter(Boolean)
          )
        ).slice(0, 12)
      : inferDefaultSubModules(name, category);

    let customSpecs: QuestionTypeSpec[] | undefined;
    if (Array.isArray(obj.customQuestionSpecs) && obj.customQuestionSpecs.length > 0) {
      const specs: QuestionTypeSpec[] = [];
      for (const sp of obj.customQuestionSpecs.slice(0, 8)) {
        if (!sp || typeof sp !== 'object') continue;
        const sObj = sp as Record<string, unknown>;
        const key = String(sObj.key || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
        const label = normalizeSubjectName(sObj.label);
        if (!key || !label) continue;
        const max = Math.max(1, Math.min(50, Math.round(Number(sObj.max) || 10)));
        const defaultPoints = Math.max(
          1,
          Math.min(50, Math.round((Number(sObj.defaultPoints) || 5) * 2) / 2)
        );
        specs.push({
          key,
          label,
          unit: sObj.unit === '篇' ? '篇' : '题',
          max,
          defaultPoints,
          realExamNote: String(sObj.realExamNote || `上限 ${max} 题 · 每题 ${defaultPoints} 分`).slice(0, 100),
          promptHint: String(sObj.promptHint || `${label}（q_type 写“${label}”）`).slice(0, 300),
        });
      }
      if (specs.length > 0) customSpecs = specs;
    }

    cleaned.push({
      id: name,
      name,
      category,
      enabled: obj.enabled !== false,
      subModules: subModules.length > 0 ? subModules : ['全书综合'],
      colorTheme,
      syllabusNotes: typeof obj.syllabusNotes === 'string'
        ? obj.syllabusNotes.trim().slice(0, 500)
        : undefined,
      customQuestionSpecs: customSpecs,
    });
  }

  if (cleaned.length === 0) return getDefaultSubjectConfigs();
  if (!cleaned.some((s) => s.enabled)) {
    cleaned[0].enabled = true;
  }
  return cleaned;
}

export function getSubjectColorStyle(
  subjectName: string,
  configs?: SubjectConfig[]
): { badge: string; bar: string; iconText: string } {
  const cfg = resolveSubjectConfig(subjectName, configs);
  return SUBJECT_COLOR_THEMES[cfg.colorTheme] || SUBJECT_COLOR_THEMES.sky;
}

/**
 * Syllabus exclusion filters for Math 2 / Math 3 RAG chunk retrieval so out-of-scope
 * chunks (e.g. Probability or Surface Integrals from a shared calculus book) are filtered out.
 */
export function getExcludedSyllabusTerms(category: SubjectCategory): string[] {
  if (category === 'math2') {
    return [
      '概率论',
      '数理统计',
      '随机变量',
      '分布函数',
      '概率密度',
      '期望与方差',
      '大数定律',
      '中心极限定理',
      '假设检验',
      '参数估计',
      '区间估计',
      '三重积分',
      '第一类曲线积分',
      '第二类曲线积分',
      '曲线积分',
      '曲面积分',
      '格林公式',
      '高斯公式',
      '斯托克斯公式',
      '傅里叶级数',
      '幂级数',
      '无穷级数',
      '空间解析几何',
      '向量代数',
      '方向导数',
      '散度',
      '旋度',
    ];
  }
  if (category === 'math3') {
    return [
      '曲线积分',
      '曲面积分',
      '格林公式',
      '高斯公式',
      '斯托克斯公式',
      '傅里叶级数',
      '空间解析几何',
      '向量代数',
      '方向导数',
      '散度',
      '旋度',
      '欧拉方程',
    ];
  }
  return [];
}

export function isChunkOutOfSyllabus(
  chunk: { chapter?: string; unit_tag?: string; content?: string },
  category: SubjectCategory,
  explicitUnits = ''
): boolean {
  const excluded = getExcludedSyllabusTerms(category);
  if (excluded.length === 0) return false;
  const userRequested = explicitUnits.trim();
  const chapterText = `${chunk.chapter || ''} ${chunk.unit_tag || ''}`;
  const bodyHead = (chunk.content || '').slice(0, 220);

  for (const term of excluded) {
    if (userRequested.includes(term)) continue;
    if (chapterText.includes(term) || bodyHead.includes(term)) {
      return true;
    }
  }
  return false;
}
