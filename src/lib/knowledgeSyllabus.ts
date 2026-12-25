/**
 * 考研核心科目静态大纲章节骨架（零上传资料也可直接建卡、按章归类与浏览卡库）
 *
 * 科目名称与 src/lib/subjects.ts 中的 SubjectConfig.name 对齐（如 '408'、'数学一'、'英语一' 等），
 * 并额外覆盖数学二、数学三、英语二及政治，方便跨考或自定义科目快速选用。
 */

export interface SyllabusModuleGroup {
  subModule: string;
  chapters: string[];
}

export const KNOWLEDGE_SYLLABUS: Record<string, Record<string, string[]>> = {
  '408': {
    数据结构: [
      '绪论与复杂度分析',
      '线性表',
      '栈、队列和数组',
      '串与模式匹配',
      '树与二叉树',
      '图',
      '查找',
      '排序',
    ],
    计算机组成原理: [
      '计算机系统概述',
      '数据的表示和运算',
      '存储系统',
      '指令系统',
      '中央处理器（CPU）',
      '总线与输入/输出系统',
    ],
    操作系统: [
      '操作系统概述',
      '进程与线程管理',
      '处理机调度与死锁',
      '内存管理',
      '文件管理',
      '输入/输出（I/O）管理',
    ],
    计算机网络: [
      '计算机网络体系结构',
      '物理层',
      '数据链路层',
      '网络层',
      '传输层',
      '应用层',
    ],
  },
  数学一: {
    高等数学: [
      '函数、极限与连续',
      '一元函数微分学',
      '一元函数积分学',
      '向量代数与空间解析几何',
      '多元函数微分学',
      '多元函数积分学',
      '无穷级数',
      '常微分方程',
    ],
    线性代数: [
      '行列式',
      '矩阵',
      '向量',
      '线性方程组',
      '特征值与特征向量',
      '二次型',
    ],
    概率论与数理统计: [
      '随机事件与概率',
      '一维随机变量及其分布',
      '多维随机变量及其分布',
      '随机变量的数字特征',
      '大数定律与中心极限定理',
      '数理统计的基本概念',
      '参数估计与假设检验',
    ],
  },
  数学二: {
    高等数学: [
      '函数、极限与连续',
      '一元函数微分学',
      '一元函数积分学',
      '多元函数微分学',
      '二重积分',
      '常微分方程',
    ],
    线性代数: [
      '行列式',
      '矩阵',
      '向量',
      '线性方程组',
      '特征值与特征向量',
      '二次型',
    ],
  },
  数学三: {
    微积分与经济应用: [
      '函数、极限与连续',
      '一元函数微分学及经济应用',
      '一元函数积分学',
      '多元函数微分学',
      '二重积分',
      '无穷级数',
      '常微分方程与差分方程',
    ],
    线性代数: [
      '行列式',
      '矩阵',
      '向量',
      '线性方程组',
      '特征值与特征向量',
      '二次型',
    ],
    概率论与数理统计: [
      '随机事件与概率',
      '一维随机变量及其分布',
      '多维随机变量及其分布',
      '随机变量的数字特征',
      '大数定律与中心极限定理',
      '数理统计与参数估计',
    ],
  },
  英语一: {
    考研词汇与长难句: [
      '高频核心词与熟词僻义',
      '同近义词辨析与固定搭配',
      '长难句语法结构拆解',
    ],
    阅读理解: [
      '主旨大意与态度题',
      '细节定位与同义替换',
      '推理判断与例证题',
      '词义句意猜词题',
    ],
    完形与新题型: [
      '完形填空逻辑衔接',
      '七选五与段落排序',
      '小标题匹配',
    ],
    翻译: [
      '定语从句与名词性从句翻译',
      '被动语态与倒装强调处理',
      '词义引申与长句切分',
    ],
    考研写作: [
      '应用文小作文（书信/告示）',
      '图画大作文审题与框架',
      '高分话题词伙与亮点句型',
    ],
  },
  英语二: {
    考研词汇与长难句: [
      '高频核心词与熟词僻义',
      '核心词组与固定搭配',
      '长难句语法结构拆解',
    ],
    阅读理解: [
      '主旨大意与态度题',
      '细节定位与同义替换',
      '推理判断与例证题',
    ],
    完形与新题型: [
      '完形填空逻辑衔接',
      '多项对应与小标题匹配',
    ],
    英译汉段落翻译: [
      '语义连贯与顺译拆分',
      '高频经管科普表达',
    ],
    '考研写作（图表+应用文）': [
      '应用文小作文（书信/通知）',
      '图表大作文数据描述与归因',
    ],
  },
  政治: {
    马原: [
      '唯物论与辩证法',
      '认识论与唯物史观',
      '政治经济学原理',
      '科学社会主义',
    ],
    毛中特: [
      '毛泽东思想及其历史地位',
      '新民主主义革命与社会主义改造理论',
      '中国特色社会主义理论体系',
    ],
    习思想: [
      '新时代坚持和发展中国特色社会主义',
      '中国式现代化与高质量发展',
      '全面深化改革与全过程人民民主',
      '文化强国、生态文明与国家安全',
    ],
    史纲: [
      '近代反侵略与早期探索',
      '辛亥革命与新民主主义革命',
      '抗日战争与解放战争',
      '社会主义建立与改革开放',
    ],
    思修: [
      '人生观、理想信念与爱国主义',
      '社会主义核心价值观与道德建设',
      '中国特色社会主义法治体系',
    ],
  },
};

function resolveSyllabusKey(subject: string): string | null {
  const clean = (subject || '').trim();
  if (!clean) return null;
  if (KNOWLEDGE_SYLLABUS[clean]) return clean;

  const lower = clean.toLowerCase();
  if (/408|计算机/.test(lower)) return '408';
  if (/数学二|数二|math\s*2/.test(lower)) return '数学二';
  if (/数学三|数三|math\s*3/.test(lower)) return '数学三';
  if (/数学一|数一|math\s*1|高等数学/.test(lower)) return '数学一';
  if (/英语二|英二|english\s*2/.test(lower)) return '英语二';
  if (/英语一|英一|english\s*1|考研英语/.test(lower)) return '英语一';
  if (/政治|思政|肖秀荣|腿姐/.test(lower)) return '政治';
  return null;
}

/** 获取指定科目的静态大纲子模块与章节列表 */
export function getSyllabusChapters(subject: string): SyllabusModuleGroup[] {
  const key = resolveSyllabusKey(subject);
  if (!key) return [];
  const modules = KNOWLEDGE_SYLLABUS[key];
  return Object.entries(modules).map(([subModule, chapters]) => ({
    subModule,
    chapters: [...chapters],
  }));
}

/** 获取指定科目的静态大纲子模块名称列表 */
export function getSubjectSubModules(subject: string): string[] {
  return getSyllabusChapters(subject).map((item) => item.subModule);
}

/** 获取指定科目与子模块下的推荐章节列表 */
export function getChaptersForSubModule(subject: string, subModule: string): string[] {
  const groups = getSyllabusChapters(subject);
  const found = groups.find((g) => g.subModule === subModule);
  return found ? found.chapters : [];
}
