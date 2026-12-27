import type { SubjectCategory } from '../src/types.ts';

export interface PostProcessQuestion {
  q_num: number;
  q_type: string;
  knowledge_point: string;
  difficulty: string;
  score_points: number;
  stem: string;
  options: string[] | null;
  answer: string;
  analysis: string;
}

export interface KnowledgeChecklistItem {
  topic: string;
  requirement: string;
}

export type Submodule408 = '数据结构' | '计算机组成原理' | '操作系统' | '计算机网络';
export type SubmoduleMath1 = '高等数学' | '线性代数' | '概率论与数理统计';

export const CS408_SUBMODULE_ORDER: readonly Submodule408[] = [
  '数据结构',
  '计算机组成原理',
  '操作系统',
  '计算机网络',
] as const;

export const MATH1_SUBMODULE_ORDER: readonly SubmoduleMath1[] = [
  '高等数学',
  '线性代数',
  '概率论与数理统计',
] as const;

/** Authentic 408 full-paper essay point distribution (Q41-Q47: DS 15+8, CO 13+10, OS 8+7, CN 9 = 70) */
export const CS408_FULL_ESSAY_SCORES: readonly number[] = [15, 8, 13, 10, 8, 7, 9] as const;

/** Authentic Math 1 full-paper essay point distribution (Q17-Q22: HighMath 10+12+12+12, LinAlg 12, Prob 12 = 70) */
export const MATH1_FULL_ESSAY_SCORES: readonly number[] = [10, 12, 12, 12, 12, 12] as const;

export interface DuplicateConflict {
  duplicateIndex: number;
  originalIndex: number;
  reason: string;
}

export interface QualityIssue {
  code:
    | 'unbalanced_dollar'
    | 'dollar_in_code_block'
    | 'unbalanced_left_right'
    | 'unbalanced_latex_env'
    | 'invalid_options_count'
    | 'duplicate_options'
    | 'contradictory_option'
    | 'fill_has_options'
    | 'fill_missing_blank'
    | 'fill_empty_answer'
    | 'subquestion_score_mismatch'
    | 'dangling_figure_reference';
  message: string;
}

export interface QuestionQualityReport {
  index: number;
  q_num: number;
  issues: QualityIssue[];
}

export interface BatchSlotSpec {
  qNum: number;
  qTypeLabel: string;
  submodule?: string;
  targetPoints: number;
  note?: string;
}

// ============================================================================
// 1. Title Batch Metadata Cleanup (applies to all subjects incl. 408 / Math1 / English1)
// ============================================================================

export function stripBatchMetaFromTitle(rawTitle: string): string {
  let title = String(rawTitle || '').trim();
  if (!title) return '';

  // Remove parenthesized/bracketed batch tags such as (第1/5批), （第 2 / 5 批）, [第1/3批], 【第1批】
  title = title.replace(
    /\s*[\(（\[【]\s*(?:第\s*\d+\s*(?:\/\s*\d+\s*)?批(?:次)?|批次\s*\d+(?:\s*\/\s*\d+)?|batch\s*\d+(?:\s*\/\s*\d+)?)\s*[\)）\]】]/gi,
    ''
  );
  // Remove trailing or separated bare batch tags such as "- 第1/5批", "· 第1/5批", "_第1_5批"
  title = title.replace(
    /(?:\s*[-—·_:,，]\s*|\s+)(?:第\s*\d+\s*(?:[\/_]\s*\d+\s*)?批(?:次)?|batch\s*\d+(?:\s*\/\s*\d+)?)\s*$/gi,
    ''
  );
  // Remove standalone inline "第1/5批" remnants
  title = title.replace(/第\s*\d+\s*\/\s*\d+\s*批(?:次)?/g, '');
  // Collapse redundant spaces or dangling separators
  title = title
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s\-—·_:,，]+$/g, '')
    .replace(/^[\s\-—·_:,，]+/g, '')
    .trim();

  return title;
}

// ============================================================================
// 2. Question Type Helpers & Submodule Classifiers (408 & Math 1)
// ============================================================================

export function isChoiceQuestionType(q: Pick<PostProcessQuestion, 'q_type' | 'options'>): boolean {
  const t = String(q.q_type || '').toLowerCase();
  if (t.includes('选择') || t.includes('单选') || t.includes('多选')) return true;
  if (t.includes('填空') || t.includes('解答') || t.includes('综合') || t.includes('计算') || t.includes('证明')) {
    return false;
  }
  return Array.isArray(q.options) && q.options.length > 0;
}

export function isFillQuestionType(q: Pick<PostProcessQuestion, 'q_type'>): boolean {
  const t = String(q.q_type || '').toLowerCase();
  return t.includes('填空');
}

export function isEssayQuestionType(q: Pick<PostProcessQuestion, 'q_type' | 'options'>): boolean {
  return !isChoiceQuestionType(q) && !isFillQuestionType(q);
}

const CS408_KEYWORDS: Record<Submodule408, RegExp[]> = {
  数据结构: [
    /数据结构|时间复杂度|空间复杂度|线性表|顺序表|单?链表|双链表|循环链表|栈|队列|循环队列|双端队列/,
    /串|KMP|nextval|next数组|稀疏矩阵|广义表|三元组/,
    /二叉树|满二叉树|完全二叉树|线索二叉树|二叉排序树|BST|平衡二叉树|AVL|红黑树|哈夫曼|Huffman|WPL|并查集|森林|树与二叉树|LCA|最近公共祖先/,
    /无向图|有向图|带权图|连通图|邻接矩阵|邻接表|十字链表|DFS|BFS|最小生成树|Prim|Kruskal|最短路径|Dijkstra|Floyd|拓扑排序|关键路径|AOE|AOV/,
    /折半查找|二分查找|分块查找|B树|B\+树|B-树|散列表|哈希表|散列函数|线性探测|平方探测|拉链法|ASL|装填因子/,
    /插入排序|希尔排序|冒泡排序|快速排序|挖坑填数|简单选择排序|堆排序|大根堆|小根堆|归并排序|基数排序|LSD|外部排序|败者树|置换-选择/,
  ],
  计算机组成原理: [
    /计算机组成|计组|冯[·•]?诺依曼|CPI|MIPS|FLOPS|主频|时钟周期|执行时间|吞吐率|加速比/,
    /定点数|原码|反码|补码|移码|Booth|布斯|原码一位乘|IEEE\s*754|浮点数|阶码|尾数|规格化|舍入|溢出|海明码|汉明码|CRC|奇偶校验|大端|小端|边界对齐/,
    /主存|SRAM|DRAM|ROM|EPROM|闪存|Flash|多体交叉|字扩展|位扩展|片选|译码器|地址线|数据线|存储芯片|Cache|相联映射|直接映射|组相联|写直达|写回|命中率|块内地址|标记位/,
    /指令格式|操作码|寻址方式|相对寻址|变址寻址|基址寻址|间接寻址|有效地址|形式地址|CISC|RISC|PC|IR|MAR|MDR|微程序|硬布线|控制信号|数据通路/,
    /指令流水线|数据冒险|控制冒险|结构冒险|旁路|转发|分支预测|超标量|总线|同步总线|异步总线|总线带宽|突发传送|I\/O|程序查询|中断隐指令|中断向量|DMA|通道/,
  ],
  操作系统: [
    /操作系统|OS|进程|线程|PCB|管程|临界区|互斥|同步|信号量|PV操作|P操作|V操作|生产者|消费者|读者|写者|哲学家/,
    /处理机调度|作业调度|进程调度|FCFS|SJF|SRTF|时间片轮转|优先级调度|多级反馈队列|周转时间|响应比|死锁|银行家算法|安全序列|资源分配图|Available|Allocation|Need/,
    /内存管理|连续分配|首次适应|最佳适应|分区分配|分页|分段|段页式|页表|二级页表|页目录|快表|TLB|虚拟内存|虚存|请求分页|缺页|页面置换|OPT|FIFO|LRU|CLOCK|工作集|抖动/,
    /文件系统|FCB|索引结点|inode|直接地址|间接地址|混合索引|FAT|成组链接|位示图|目录|硬链接|软链接|符号链接|磁盘调度|电梯调度|SCAN|CSCAN|SSTF|LOOK|寻道|柱面|扇区|SPOOLing|假脱机|设备独立/,
  ],
  计算机网络: [
    /计算机网络|计网|OSI|TCP\/IP|香农|奈奎斯特|波特率|比特率|曼彻斯特|差分曼彻斯特|电路交换|报文交换|分组交换|时延|传播时延|传输时延|RTT/,
    /数据链路|帧定界|透明传输|差错控制|停等协议|GBN|后退N帧|SR|选择重传|介质访问|ALOHA|CSMA\/CD|CSMA\/CA|争用期|退避|以太网|MAC地址|VLAN|交换机|自学习|网桥|最小帧长/,
    /网络层|IP地址|IPv4|IPv6|子网划分|子网掩码|CIDR|路由聚合|VLSM|最长前缀匹配|NAT|IP数据报|分片|片偏移|MTU|ARP|ICMP|DHCP|路由协议|RIP|距离向量|OSPF|链路状态|BGP|路由表|直连路由|下一跳/,
    /传输层|运输层|TCP|UDP|三次握手|四次挥手|SYN|ACK|FIN|序号|确认号|滑动窗口|流量控制|rwnd|拥塞控制|cwnd|慢开始|ssthresh|拥塞避免|快重传|快恢复|MSS|TIME_WAIT/,
    /应用层|DNS|HTTP|HTTPS|FTP|SMTP|POP3|IMAP|URL|Cookie|持久连接/,
  ],
};

const MATH1_KEYWORDS: Record<SubmoduleMath1, RegExp[]> = {
  线性代数: [
    /线性代数|线代|矩阵|方阵|伴随矩阵|逆矩阵|转置|初等变换|初等矩阵|分块矩阵|阶梯形|行列式|余子式|代数余子式|范德蒙/,
    /向量组|线性相关|线性无关|极大无关组|向量空间|基底|维数|过渡矩阵|施密特|正交化|内积|规范正交基/,
    /线性方程组|齐次|非齐次|基础解系|通解空间|系数矩阵|增广矩阵|矩阵的秩|秩为|r\(A\)|R\(A\)/,
    /特征值|特征向量|特征多项式|相似矩阵|相似对角化|实对称矩阵|正交矩阵|正交变换|合同矩阵/,
    /二次型|惯性指数|规范形|标准形|正定矩阵|正定二次型|负定|配方法|拉格朗日配方法/,
    /\\begin\{[pbvBV]?matrix\}/,
  ],
  概率论与数理统计: [
    /概率论|数理统计|随机事件|条件概率|全概率|贝叶斯|Bayes|独立性|互不相容|伯努利|几何概型|古典概型/,
    /随机变量|分布函数|概率密度|密度函数|分布律|边缘分布|边缘密度|条件分布|条件密度|二维随机变量/,
    /数学期望|期望|方差|标准差|协方差|相关系数|矩|切比雪夫|大数定律|中心极限定理/,
    /正态分布|标准正态|泊松分布|指数分布|均匀分布|二项分布|几何分布|卡方分布|\\chi\^2|t分布|F分布/,
    /简单随机样本|抽样分布|样本均值|样本方差|点估计|矩估计|极大似然|最大似然|MLE|无偏估计|有效性|一致性|置信区间|假设检验|拒绝域|显著性水平|两类错误/,
    /\b(?:Cov|Var)\s*\(|(?:^|[^A-Za-z])(?:E|D|P)\s*\(\s*[XY\d]/,
  ],
  高等数学: [
    /高等数学|高数|极限|无穷小|无穷大|洛必达|泰勒|麦克劳林|连续|间断点|导数|高阶导数|隐函数求导|参数方程求导|微分|弹性/,
    /中值定理|罗尔|拉格朗日中值|柯西中值|单调性|极值|最值|凹凸性|拐点|渐近线|曲率/,
    /不定积分|定积分|变上限积分|反常积分|广义积分|旋转体|弧长|面积|体积/,
    /多元函数|偏导数|全微分|方向导数|梯度|切平面|法线|条件极值|拉格朗日乘数|隐函数存在定理/,
    /二重积分|三重积分|极坐标|柱面坐标|球面坐标|曲线积分|曲面积分|格林公式|高斯公式|斯托克斯|通量|散度|旋度|路径无关/,
    /无穷级数|常数项级数|正项级数|交错级数|幂级数|收敛半径|收敛域|和函数|傅里叶级数|Fourier/,
    /微分方程|可分离变量|齐次方程|一阶线性|伯努利方程|欧拉方程|二阶常系数|特征方程|特解|空间解析几何|平面方程|直线方程|旋转曲面/,
  ],
};

function scoreByKeywordTable<T extends string>(
  order: readonly T[],
  table: Record<T, RegExp[]>,
  q: Pick<PostProcessQuestion, 'knowledge_point' | 'stem' | 'analysis'>,
  defaultVal: T
): T {
  const kp = String(q.knowledge_point || '');
  const stem = String(q.stem || '');
  const analysis = String(q.analysis || '');

  // Explicit prefix check first (e.g. "[数据结构]..." or "操作系统 - ...")
  for (const mod of order) {
    if (kp.includes(mod)) return mod;
  }

  let bestMod: T = defaultVal;
  let bestScore = -1;

  for (const mod of order) {
    let score = 0;
    for (const re of table[mod]) {
      if (re.test(kp)) score += 6;
      if (re.test(stem)) score += 3;
      if (re.test(analysis)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestMod = mod;
    }
  }

  return bestScore > 0 ? bestMod : defaultVal;
}

export function classify408Submodule(
  q: Pick<PostProcessQuestion, 'knowledge_point' | 'stem' | 'analysis'>
): Submodule408 {
  return scoreByKeywordTable(CS408_SUBMODULE_ORDER, CS408_KEYWORDS, q, '数据结构');
}

export function classifyMath1Submodule(
  q: Pick<PostProcessQuestion, 'knowledge_point' | 'stem' | 'analysis'>
): SubmoduleMath1 {
  return scoreByKeywordTable(MATH1_SUBMODULE_ORDER, MATH1_KEYWORDS, q, '高等数学');
}

// ============================================================================
// 3. Batch-Level Submodule & Target-Score Prompt Guidance (Anti-Pitfall #1)
// ============================================================================

export function buildBatchSlotPlan(params: {
  category: SubjectCategory;
  totalCounts: Record<string, number>;
  batchStartQNum: number;
  batchTasks: Array<{ key: string; label: string; count: number; defaultPoints: number }>;
}): BatchSlotSpec[] | null {
  const { category, totalCounts, batchStartQNum, batchTasks } = params;

  // Full 408 paper: 40 choices (11 DS, 11 CO, 10 OS, 8 CN) + 7 essays (DS 15+8, CO 13+10, OS 8+7, CN 9)
  if (category === 'cs408' && totalCounts.choice === 40 && totalCounts.essay === 7) {
    const fullSlots: BatchSlotSpec[] = [];
    const choiceQuotas: Array<[Submodule408, number]> = [
      ['数据结构', 11],
      ['计算机组成原理', 11],
      ['操作系统', 10],
      ['计算机网络', 8],
    ];
    let qNum = 1;
    for (const [sub, cnt] of choiceQuotas) {
      for (let i = 0; i < cnt; i += 1) {
        fullSlots.push({
          qNum,
          qTypeLabel: '单选题',
          submodule: sub,
          targetPoints: 2,
        });
        qNum += 1;
      }
    }
    const essayPlan: Array<{ sub: Submodule408; pts: number; note: string }> = [
      { sub: '数据结构', pts: 15, note: '算法设计代码题（C/C++）与时空复杂度分析' },
      { sub: '数据结构', pts: 8, note: '树/图/查找/排序综合应用题' },
      { sub: '计算机组成原理', pts: 13, note: '数据表示/存储系统/指令与CPU综合题' },
      { sub: '计算机组成原理', pts: 10, note: 'Cache/虚存/流水线/I/O综合题' },
      { sub: '操作系统', pts: 8, note: '进程同步PV/调度/死锁或内存管理综合题' },
      { sub: '操作系统', pts: 7, note: '文件系统/虚拟存储/磁盘管理综合题' },
      { sub: '计算机网络', pts: 9, note: '路由/子网VLSM/TCP拥塞与滑动窗口综合题' },
    ];
    for (const item of essayPlan) {
      fullSlots.push({
        qNum,
        qTypeLabel: '综合应用题',
        submodule: item.sub,
        targetPoints: item.pts,
        note: item.note,
      });
      qNum += 1;
    }

    const batchCount = batchTasks.reduce((s, t) => s + t.count, 0);
    const startIdx = Math.max(0, batchStartQNum - 1);
    const slice = fullSlots.slice(startIdx, startIdx + batchCount);
    return slice.length === batchCount ? slice : null;
  }

  // Full Math 1 paper: 10 choices (4+3+3, 5pts) + 6 fills (4+1+1, 5pts) + 6 essays (17:10, 18-20:12 HighMath, 21:12 LinAlg, 22:12 Prob)
  if (
    category === 'math1' &&
    totalCounts.choice === 10 &&
    totalCounts.fill === 6 &&
    totalCounts.essay === 6
  ) {
    const fullSlots: BatchSlotSpec[] = [];
    let qNum = 1;
    const addSlots = (
      qTypeLabel: string,
      entries: Array<[SubmoduleMath1, number, number]>
    ) => {
      for (const [sub, cnt, pts] of entries) {
        for (let i = 0; i < cnt; i += 1) {
          fullSlots.push({ qNum, qTypeLabel, submodule: sub, targetPoints: pts });
          qNum += 1;
        }
      }
    };
    addSlots('选择题', [
      ['高等数学', 4, 5],
      ['线性代数', 3, 5],
      ['概率论与数理统计', 3, 5],
    ]);
    addSlots('填空题', [
      ['高等数学', 4, 5],
      ['线性代数', 1, 5],
      ['概率论与数理统计', 1, 5],
    ]);
    addSlots('解答题', [
      ['高等数学', 1, 10],
      ['高等数学', 3, 12],
      ['线性代数', 1, 12],
      ['概率论与数理统计', 1, 12],
    ]);

    const batchCount = batchTasks.reduce((s, t) => s + t.count, 0);
    const startIdx = Math.max(0, batchStartQNum - 1);
    const slice = fullSlots.slice(startIdx, startIdx + batchCount);
    return slice.length === batchCount ? slice : null;
  }

  return null;
}

export function formatBatchSlotPlanPrompt(
  category: SubjectCategory,
  slots: BatchSlotSpec[] | null
): string {
  if (!slots || slots.length === 0) return '';

  // Summarize consecutive identical (qTypeLabel + submodule + targetPoints) runs to keep prompt compact
  const lines: string[] = [];
  let i = 0;
  while (i < slots.length) {
    const start = slots[i];
    let j = i;
    while (
      j + 1 < slots.length &&
      slots[j + 1].qTypeLabel === start.qTypeLabel &&
      slots[j + 1].submodule === start.submodule &&
      slots[j + 1].targetPoints === start.targetPoints &&
      !start.note &&
      !slots[j + 1].note
    ) {
      j += 1;
    }
    const rangeStr =
      i === j ? `第 ${start.qNum} 题` : `第 ${start.qNum}～${slots[j].qNum} 题（共 ${j - i + 1} 题）`;
    const subStr = start.submodule ? `[${start.submodule}] ` : '';
    const noteStr = start.note ? `（${start.note}）` : '';
    lines.push(`  * ${rangeStr}：${subStr}${start.qTypeLabel}，目标分值 ${start.targetPoints} 分${noteStr}`);
    i = j + 1;
  }

  const hasEssay = slots.some((s) => !s.qTypeLabel.includes('选择') && !s.qTypeLabel.includes('填空'));
  const hasFill = slots.some((s) => s.qTypeLabel.includes('填空'));

  const extraRules: string[] = [];
  if (hasEssay) {
    extraRules.push(
      '每道大题的 score_points 必须严格等于上述目标分值，且题干各小问标注分值之和、analysis 采分步骤分值之和必须严格等于该题 score_points，不得出现总分矛盾！'
    );
  }
  if (category === 'math1' && hasFill) {
    extraRules.push(
      '填空题必须设置 options 为 null，题干中必须包含明确的下划线填空占位（如 ______），且 reference answer 给出明确最终表达式。'
    );
  }
  if (category === 'math1') {
    extraRules.push(
      '严禁在未附真实图示（mermaid/图片）时在题干出现「如图所示」「见下图」「图略」等悬空引用；所有 LaTeX 须保证 $、$$、\\left/\\right、\\begin{...}/\\end{...} 严格成对闭合。'
    );
  }
  if (category === 'cs408') {
    extraRules.push(
      '严禁在 ```cpp 等围栏代码块内部使用 $...$ LaTeX 定界符；选择题 4 个选项须互异且逻辑自洽（例如分片总数不得小于所提到的第 N 片）。'
    );
  }

  return [
    '- 【本批科目顺序与目标分值硬约束（请严格按顺序命制）】：',
    ...lines,
    ...extraRules.map((r) => `  * ${r}`),
  ].join('\n');
}

// ============================================================================
// 4. Reordering & Renumbering (408 & Math 1; English 1 strictly untouched)
// ============================================================================

export function reorderExamQuestions<T extends PostProcessQuestion>(
  questions: T[],
  category: SubjectCategory
): T[] {
  if (!Array.isArray(questions) || questions.length === 0) return [];

  // Strictly protect English 1 / English 2 and other non-408/non-math1 subjects
  if (category !== 'cs408' && category !== 'math1') {
    return questions.map((q, idx) => ({ ...q, q_num: idx + 1 }));
  }

  const indexed = questions.map((q, originalIdx) => ({ q, originalIdx }));

  if (category === 'cs408') {
    const choices = indexed.filter((item) => isChoiceQuestionType(item.q));
    const essays = indexed.filter((item) => !isChoiceQuestionType(item.q));

    const orderMap = new Map<Submodule408, number>(
      CS408_SUBMODULE_ORDER.map((m, i) => [m, i])
    );
    const sortBy408 = (a: (typeof indexed)[number], b: (typeof indexed)[number]) => {
      const oa = orderMap.get(classify408Submodule(a.q)) ?? 99;
      const ob = orderMap.get(classify408Submodule(b.q)) ?? 99;
      return oa !== ob ? oa - ob : a.originalIdx - b.originalIdx;
    };

    choices.sort(sortBy408);
    essays.sort(sortBy408);

    const isFull408 = choices.length === 40 && essays.length === 7;
    const out: T[] = [];

    choices.forEach((item, idx) => {
      out.push({
        ...item.q,
        q_num: idx + 1,
        score_points: isFull408 ? 2 : Number(item.q.score_points) || 2,
      });
    });

    essays.forEach((item, idx) => {
      out.push({
        ...item.q,
        q_num: choices.length + idx + 1,
        score_points: isFull408
          ? CS408_FULL_ESSAY_SCORES[idx]
          : Number(item.q.score_points) || 10,
      });
    });

    return out;
  }

  // category === 'math1'
  const choices = indexed.filter((item) => isChoiceQuestionType(item.q));
  const fills = indexed.filter(
    (item) => !isChoiceQuestionType(item.q) && isFillQuestionType(item.q)
  );
  const essays = indexed.filter(
    (item) => !isChoiceQuestionType(item.q) && !isFillQuestionType(item.q)
  );

  const orderMap = new Map<SubmoduleMath1, number>(
    MATH1_SUBMODULE_ORDER.map((m, i) => [m, i])
  );
  const sortByMath1 = (a: (typeof indexed)[number], b: (typeof indexed)[number]) => {
    const oa = orderMap.get(classifyMath1Submodule(a.q)) ?? 99;
    const ob = orderMap.get(classifyMath1Submodule(b.q)) ?? 99;
    return oa !== ob ? oa - ob : a.originalIdx - b.originalIdx;
  };

  choices.sort(sortByMath1);
  fills.sort(sortByMath1);
  essays.sort(sortByMath1);

  const isFullMath1 = choices.length === 10 && fills.length === 6 && essays.length === 6;
  const out: T[] = [];

  choices.forEach((item, idx) => {
    out.push({
      ...item.q,
      q_num: idx + 1,
      score_points: isFullMath1 ? 5 : Number(item.q.score_points) || 5,
    });
  });

  fills.forEach((item, idx) => {
    out.push({
      ...item.q,
      q_num: choices.length + idx + 1,
      options: null,
      score_points: isFullMath1 ? 5 : Number(item.q.score_points) || 5,
    });
  });

  essays.forEach((item, idx) => {
    out.push({
      ...item.q,
      q_num: choices.length + fills.length + idx + 1,
      options: null,
      score_points: isFullMath1
        ? MATH1_FULL_ESSAY_SCORES[idx]
        : Number(item.q.score_points) || 12,
    });
  });

  return out;
}

// ============================================================================
// 5. All-Batch Knowledge Checklist Merging & Subject Grouping
// ============================================================================

function normalizeTopicKey(topic: string): string {
  return topic
    .replace(/^[\[【（(]\s*(?:数据结构|计算机组成原理|计组|操作系统|计算机网络|计网|高等数学|高数|线性代数|线代|概率论与数理统计|概率统计|概率论)\s*[\]】）)]\s*/g, '')
    .toLowerCase()
    .replace(/[\s·•、,，。.;；:：\-—_()（）[\]【】]+/g, '')
    .trim();
}

function stripSubmodulePrefix(topic: string): string {
  return topic
    .replace(/^[\[【（(]\s*(?:数据结构|计算机组成原理|计组|操作系统|计算机网络|计网|高等数学|高数|线性代数|线代|概率论与数理统计|概率统计|概率论)\s*[\]】）)]\s*/g, '')
    .trim();
}

function buildCharBigrams(str: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i < str.length - 1; i += 1) {
    grams.add(str.slice(i, i + 2));
  }
  return grams;
}

function isChecklistTopicSimilar(aKey: string, bKey: string): boolean {
  if (!aKey || !bKey) return false;
  if (aKey === bKey) return true;
  const shorter = aKey.length <= bKey.length ? aKey : bKey;
  const longer = aKey.length <= bKey.length ? bKey : aKey;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return true;
  }
  if (aKey.length >= 4 && bKey.length >= 4) {
    const aGrams = buildCharBigrams(aKey);
    const bGrams = buildCharBigrams(bKey);
    let inter = 0;
    for (const g of aGrams) {
      if (bGrams.has(g)) inter += 1;
    }
    const union = aGrams.size + bGrams.size - inter;
    if (union > 0 && inter / union >= 0.65) {
      return true;
    }
  }
  return false;
}

export function mergeKnowledgeChecklists(params: {
  batchChecklists: Array<KnowledgeChecklistItem[] | undefined | null>;
  questions: PostProcessQuestion[];
  category: SubjectCategory;
}): KnowledgeChecklistItem[] {
  const { batchChecklists, questions, category } = params;

  const entries: Array<{
    key: string;
    topic: string;
    requirement: string;
    groupIdx: number;
    groupLabel?: string;
    seq: number;
  }> = [];
  let seq = 0;

  const resolveGroup = (
    topic: string,
    q?: PostProcessQuestion
  ): { groupIdx: number; groupLabel?: string } => {
    if (category === 'cs408') {
      const sub = classify408Submodule(
        q || { knowledge_point: topic, stem: topic, analysis: '' }
      );
      return {
        groupIdx: CS408_SUBMODULE_ORDER.indexOf(sub),
        groupLabel: sub,
      };
    }
    if (category === 'math1') {
      const sub = classifyMath1Submodule(
        q || { knowledge_point: topic, stem: topic, analysis: '' }
      );
      return {
        groupIdx: MATH1_SUBMODULE_ORDER.indexOf(sub),
        groupLabel: sub,
      };
    }
    return { groupIdx: 0 };
  };

  const addEntry = (
    rawTopic: string,
    rawReq: string,
    q?: PostProcessQuestion,
    isFallback = false
  ) => {
    const cleanTopic = stripSubmodulePrefix(String(rawTopic || '').trim());
    if (!cleanTopic) return;
    const key = normalizeTopicKey(cleanTopic);
    if (!key) return;

    const cleanReq = String(rawReq || '').trim() || '掌握并综合运用';
    const { groupIdx, groupLabel } = resolveGroup(rawTopic, q);
    const displayTopic = groupLabel ? `【${groupLabel}】${cleanTopic}` : cleanTopic;

    const existing = entries.find(
      (item) =>
        item.key === key ||
        (item.groupIdx === groupIdx && isChecklistTopicSimilar(item.key, key))
    );
    if (existing) {
      // If a non-fallback batch item provides a more specific topic than a generic one, upgrade it
      if (!isFallback && key.length > existing.key.length) {
        existing.key = key;
        existing.topic = displayTopic;
      }
      if (existing.requirement === '掌握并综合运用' && cleanReq !== '掌握并综合运用') {
        existing.requirement = cleanReq;
      }
      return;
    }

    entries.push({
      key,
      topic: displayTopic,
      requirement: cleanReq,
      groupIdx,
      groupLabel,
      seq: seq++,
    });
  };

  // 1. Collect from every batch checklist (not just batch 0)
  for (const list of batchChecklists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      addEntry(item.topic, item.requirement, undefined, false);
    }
  }

  // 2. Backfill any question knowledge_points missed by batch checklists (skip if already covered)
  for (const q of questions) {
    const kp = String(q.knowledge_point || '').trim();
    if (!kp) continue;
    const inferredReq = isEssayQuestionType(q) ? '综合运用与规范推导' : '理解与熟练计算';
    addEntry(kp, inferredReq, q, true);
  }

  if (category === 'cs408' || category === 'math1') {
    entries.sort((a, b) => (a.groupIdx !== b.groupIdx ? a.groupIdx - b.groupIdx : a.seq - b.seq));
  } else {
    entries.sort((a, b) => a.seq - b.seq);
  }

  return entries.map(({ topic, requirement }) => ({ topic, requirement }));
}

// ============================================================================
// 6. Compact Cross-Batch Anti-Duplication Summary & Fingerprint Detection
// ============================================================================

const CS408_TEMPLATE_PATTERNS: Array<{ tag: string; re: RegExp }> = [
  { tag: 'inode_index', re: /inode|索引结点|直接(?:地址|块|指针).{0,20}一级间接/ },
  { tag: 'relative_addr', re: /相对寻址.{0,40}(?:补码|位移|偏移|有效地址|目标地址)/ },
  { tag: 'banker_algo', re: /银行家算法|Available.{0,40}(?:Allocation|Max|Need)/ },
  { tag: 'dma_ratio', re: /DMA.{0,60}(?:传输率|时钟周期|主频|百分比|比例)/ },
  { tag: 'ieee754_float', re: /IEEE\s*754|单精度浮点/ },
  { tag: 'cache_mapping', re: /Cache.{0,50}(?:组相联|直接映射|标记|组号|块内地址)/ },
  { tag: 'tcp_cwnd', re: /cwnd|拥塞窗口|慢开始门限|ssthresh/ },
  { tag: 'ip_fragment', re: /IP数据报.{0,40}(?:MTU|分片|片偏移)/ },
  { tag: 'avl_rotate', re: /AVL|平衡二叉树.{0,40}(?:旋转|不平衡)/ },
  { tag: 'kmp_next', re: /KMP|nextval|模式串/ },
  { tag: 'page_replace', re: /缺页|页面置换|LRU|FIFO|OPT/ },
  { tag: 'disk_scan', re: /磁道|SCAN|电梯调度|SSTF/ },
  { tag: 'rip_routing', re: /RIP|路由表.{0,40}下一跳/ },
  { tag: 'cidr_vlsm', re: /CIDR|VLSM|路由聚合|子网掩码/ },
  { tag: 'two_level_page', re: /二级页表|页目录索引|页表索引/ },
  { tag: 'heap_sort', re: /大根堆|小根堆|堆排序/ },
  { tag: 'hash_asl', re: /散列表|线性探测|ASL/ },
  { tag: 'mst_graph', re: /最小生成树|Prim|Kruskal/ },
];

const MATH1_TEMPLATE_PATTERNS: Array<{ tag: string; re: RegExp }> = [
  { tag: 'limit_taylor', re: /极限|等价无穷小|泰勒|洛必达|\\lim/ },
  { tag: 'mean_value_thm', re: /中值定理|罗尔|拉格朗日|柯西中值|存在.*\\xi/ },
  { tag: 'ode_solve', re: /微分方程|通解|特解|y''|y'/ },
  { tag: 'double_integral', re: /二重积分|\\iint/ },
  { tag: 'triple_integral', re: /三重积分|\\iiint/ },
  { tag: 'line_integral', re: /曲线积分|格林公式|\\oint/ },
  { tag: 'surface_gauss', re: /曲面积分|高斯公式|斯托克斯|通量|散度/ },
  { tag: 'power_series', re: /幂级数|收敛域|收敛半径|和函数|展开成/ },
  { tag: 'fourier_series', re: /傅里叶级数|Fourier/ },
  { tag: 'eigen_diag', re: /特征值|特征向量|相似对角化|实对称矩阵/ },
  { tag: 'quadratic_form', re: /二次型|正交变换|惯性指数|正定|规范形/ },
  { tag: 'linear_system', re: /线性方程组|基础解系|增广矩阵|同解/ },
  { tag: 'vector_rank', re: /线性相关|线性无关|极大无关组|矩阵的秩/ },
  { tag: 'mle_estimate', re: /极大似然|最大似然|MLE/ },
  { tag: 'moment_estimate', re: /矩估计|无偏估计/ },
  { tag: 'normal_dist', re: /正态分布|N\s*\([^)]+\)/ },
  { tag: 'chi_t_f_dist', re: /卡方分布|\\chi\^2|t分布|F分布|抽样分布/ },
  { tag: 'cov_corr', re: /协方差|相关系数|Cov\(/ },
  { tag: 'hypothesis_ci', re: /置信区间|假设检验|拒绝域/ },
];

export interface QuestionFingerprint {
  submodule: string;
  templateTags: string[];
  paramTokens: string[];
  mathExprTokens: string[];
  shingles: Set<string>;
}

function normalizeMathToken(raw: string): string {
  return raw
    .replace(/\s+/g, '')
    .replace(/\\left|\\right/g, '')
    .replace(/\\,|\\;|\\:|\\!/g, '')
    .toLowerCase();
}

function buildTextShingles(text: string): Set<string> {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
    .toLowerCase();
  const out = new Set<string>();
  if (cleaned.length < 3) {
    if (cleaned) out.add(cleaned);
    return out;
  }
  for (let i = 0; i <= cleaned.length - 3; i += 1) {
    out.add(cleaned.slice(i, i + 3));
  }
  return out;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) {
    if (large.has(token)) intersect += 1;
  }
  return intersect / (a.size + b.size - intersect);
}

export function extractQuestionFingerprint(
  q: Pick<PostProcessQuestion, 'knowledge_point' | 'stem' | 'analysis'>,
  category: SubjectCategory
): QuestionFingerprint {
  const stem = String(q.stem || '');
  const kp = String(q.knowledge_point || '');
  const combined = `${kp} ${stem}`;

  const submodule =
    category === 'cs408'
      ? classify408Submodule(q)
      : category === 'math1'
      ? classifyMath1Submodule(q)
      : '';

  const patterns =
    category === 'cs408'
      ? CS408_TEMPLATE_PATTERNS
      : category === 'math1'
      ? MATH1_TEMPLATE_PATTERNS
      : [];
  const templateTags: string[] = [];
  for (const p of patterns) {
    if (p.re.test(combined)) templateTags.push(p.tag);
  }

  // Extract salient numerical / hex / unit / tuple parameters
  const paramSet = new Set<string>();
  const hexMatches = stem.match(/\b(?:0x[0-9a-fA-F]{2,}|[0-9A-F]{3,}H)\b/g) || [];
  for (const m of hexMatches) paramSet.add(m.toUpperCase());

  const tupleMatches = stem.match(/\(\s*-?\d+(?:\s*,\s*-?\d+){1,5}\s*\)/g) || [];
  for (const m of tupleMatches) paramSet.add(m.replace(/\s+/g, ''));

  const unitMatches =
    stem.match(
      /\b\d+(?:\.\d+)?\s*(?:GB|MB\/s|MB|KB|B|Hz|MHz|GHz|ns|μs|us|ms|位|字节|块|级|路|MSS|个直接|个一级|个二级|个三级)\b/gi
    ) || [];
  for (const m of unitMatches) paramSet.add(m.replace(/\s+/g, '').toUpperCase());

  const ipMatches = stem.match(/\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?\b/g) || [];
  for (const m of ipMatches) paramSet.add(m);

  // Extract salient math expressions (for Math 1 anti-duplication)
  const mathExprSet = new Set<string>();
  if (category === 'math1' || category === 'math2' || category === 'math3') {
    const strippedCode = stem.replace(/```[\s\S]*?```/g, ' ');
    const exprRe = /\$\$([\s\S]+?)\$\$|\$([^$\n]{3,80})\$/g;
    let m: RegExpExecArray | null;
    while ((m = exprRe.exec(strippedCode)) !== null) {
      const body = normalizeMathToken(m[1] || m[2] || '');
      if (body.length >= 4 && !/^[a-z0-9_]+$/.test(body)) {
        mathExprSet.add(body.slice(0, 40));
      }
    }
    const distMatches = stem.match(/[NBU]\s*\([^)]{1,20}\)|\\chi\^2\s*\(\d+\)/g) || [];
    for (const d of distMatches) mathExprSet.add(normalizeMathToken(d));
  }

  return {
    submodule,
    templateTags,
    paramTokens: Array.from(paramSet).slice(0, 12),
    mathExprTokens: Array.from(mathExprSet).slice(0, 8),
    shingles: buildTextShingles(stem),
  };
}

/**
 * Generates a token-efficient 1-line-per-question summary for subsequent batch prompts
 * so DeepSeek does not repeat parameter templates (e.g. 2000H, Available=(3,3,2), same inode, same math matrix/integral).
 */
export function buildCompactCoveredSummary(
  questions: PostProcessQuestion[],
  category: SubjectCategory,
  maxLines = 42
): string {
  if (!Array.isArray(questions) || questions.length === 0) return '';

  const lines = questions.slice(-maxLines).map((q, idx) => {
    const fp = extractQuestionFingerprint(q, category);
    const prefix = fp.submodule ? `[${fp.submodule}] ` : '';
    const kp = String(q.knowledge_point || '综合考点')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 26);

    const features: string[] = [];
    if (fp.paramTokens.length > 0) {
      features.push(...fp.paramTokens.slice(0, 4));
    }
    if (fp.mathExprTokens.length > 0) {
      features.push(...fp.mathExprTokens.slice(0, 2));
    }
    if (features.length === 0) {
      // Fall back to short scene snippet (<= 22 chars)
      const snippet = String(q.stem || '')
        .replace(/```[\s\S]*?```/g, '[代码]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 22);
      if (snippet) features.push(snippet);
    }

    const qNum = q.q_num || idx + 1;
    return `  ${qNum}. ${prefix}${kp} | 特征: ${features.join(', ')}`;
  });

  return [
    `- 【已出题目精简摘要（共 ${questions.length} 题，严禁复用相同题型参数模板/数值/核心表达式；如 408 禁止重复 2000H 相对寻址、同组银行家矩阵、同参数 inode/DMA；数一禁止在选择/填空/解答间撞题）】：`,
    ...lines,
  ].join('\n');
}

export function detectDuplicateQuestions(
  questions: PostProcessQuestion[],
  category: SubjectCategory
): DuplicateConflict[] {
  const fps = questions.map((q) => extractQuestionFingerprint(q, category));
  const conflicts: DuplicateConflict[] = [];
  const flagged = new Set<number>();

  for (let i = 0; i < questions.length; i += 1) {
    if (flagged.has(i)) continue;
    for (let j = i + 1; j < questions.length; j += 1) {
      if (flagged.has(j)) continue;

      const fpA = fps[i];
      const fpB = fps[j];
      const sim = jaccardSimilarity(fpA.shingles, fpB.shingles);

      // Rule 1: High stem textual similarity
      if (sim >= 0.48) {
        flagged.add(j);
        conflicts.push({
          duplicateIndex: j,
          originalIndex: i,
          reason: `题干与第 ${questions[i].q_num || i + 1} 题高度相似（相似度 ${Math.round(sim * 100)}%）`,
        });
        continue;
      }

      const sharedTemplates = fpA.templateTags.filter((t) => fpB.templateTags.includes(t));
      const sharedParams = fpA.paramTokens.filter((p) => fpB.paramTokens.includes(p));
      const sharedMath = fpA.mathExprTokens.filter((e) => fpB.mathExprTokens.includes(e));

      // Rule 2: Same classic template + overlapping numeric/parameter signature (catches 2000H, inode 1KB+4B, DMA 4KB+20MB/s, Banker (3,3,2))
      const hasStrongSignature =
        sharedParams.length >= 2 ||
        sharedParams.some((p) => /^0X|H$|^\(\d+,\d+,\d+/.test(p));

      if (sharedTemplates.length > 0 && hasStrongSignature) {
        flagged.add(j);
        conflicts.push({
          duplicateIndex: j,
          originalIndex: i,
          reason: `与第 ${questions[i].q_num || i + 1} 题命中相同模板 [${sharedTemplates[0]}] 且复用核心参数（${sharedParams.slice(0, 3).join('、')}）`,
        });
        continue;
      }

      // Rule 3: Math 1 template + shared core math expression OR moderate similarity on same knowledge_point
      if (category === 'math1') {
        const sameKp =
          normalizeTopicKey(questions[i].knowledge_point || '') !== '' &&
          normalizeTopicKey(questions[i].knowledge_point || '') ===
            normalizeTopicKey(questions[j].knowledge_point || '');
        if (
          (sharedTemplates.length > 0 && sharedMath.length >= 1 && sim >= 0.22) ||
          (sameKp && sim >= 0.36) ||
          (sharedMath.length >= 2 && sim >= 0.28)
        ) {
          flagged.add(j);
          conflicts.push({
            duplicateIndex: j,
            originalIndex: i,
            reason: `与第 ${questions[i].q_num || i + 1} 题数学表达式/考点模板高度撞题（${sharedMath.slice(0, 2).join('、') || questions[i].knowledge_point}）`,
          });
          continue;
        }
      }

      // Rule 4: Cross-question identical parameter cluster (3+ shared non-trivial parameters with moderate text overlap)
      if (sharedParams.length >= 3 && sim >= 0.25) {
        flagged.add(j);
        conflicts.push({
          duplicateIndex: j,
          originalIndex: i,
          reason: `与第 ${questions[i].q_num || i + 1} 题复用相同参数组（${sharedParams.slice(0, 4).join('、')}）`,
        });
      }
    }
  }

  return conflicts;
}

// ============================================================================
// 7. Lightweight Format, Math-1 LaTeX, Sub-question Score & Consistency Checks
// ============================================================================

function stripFencedAndInlineCode(text: string): {
  stripped: string;
  fencedBlocks: Array<{ lang: string; body: string }>;
} {
  const fencedBlocks: Array<{ lang: string; body: string }> = [];
  let stripped = text.replace(
    /^[ \t]*(```|~~~)[ \t]*([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm,
    (_m, _fence, lang: string, body: string) => {
      fencedBlocks.push({ lang: (lang || '').toLowerCase(), body });
      return ' ';
    }
  );
  // Also strip inline code spans
  stripped = stripped.replace(/`[^`\n]+`/g, ' ');
  return { stripped, fencedBlocks };
}

function hasUnbalancedDollarDelimiters(textWithoutCode: string): boolean {
  // Remove escaped dollars \$
  const s = textWithoutCode.replace(/\\\$/g, '');
  // Count display $$ pairs
  const displayMatches = s.match(/\$\$/g) || [];
  if (displayMatches.length % 2 !== 0) return true;
  // Remove paired $$...$$ blocks before counting single $
  const withoutDisplay = s.replace(/\$\$[\s\S]*?\$\$/g, '');
  const singleMatches = withoutDisplay.match(/\$/g) || [];
  return singleMatches.length % 2 !== 0;
}

function hasDollarMathInsideCodeBlock(
  fencedBlocks: Array<{ lang: string; body: string }>
): boolean {
  for (const blk of fencedBlocks) {
    if (blk.lang === 'mermaid' || blk.lang === 'latex' || blk.lang === 'tex') continue;
    // Detect obvious LaTeX $...$ injected inside C/C++/Python/Java code (e.g., $sum=0$, $i<=n$, $i*=2$)
    if (/\$[^$\n]{1,40}\$/.test(blk.body)) {
      return true;
    }
  }
  return false;
}

function hasUnbalancedLeftRight(textWithoutCode: string): boolean {
  const leftCount = (textWithoutCode.match(/\\left(?![A-Za-z])/g) || []).length;
  const rightCount = (textWithoutCode.match(/\\right(?![A-Za-z])/g) || []).length;
  return leftCount !== rightCount;
}

function hasUnbalancedLatexEnvironments(textWithoutCode: string): boolean {
  const tokenRe = /\\(begin|end)\{([a-zA-Z*]+)\}/g;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(textWithoutCode)) !== null) {
    const kind = m[1];
    const env = m[2];
    if (kind === 'begin') {
      stack.push(env);
    } else {
      const top = stack.pop();
      if (top !== env) return true;
    }
  }
  return stack.length > 0;
}

function parseCnOrArabicInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const map: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  return map[trimmed] ?? null;
}

export function hasContradictoryOptionStatement(optionText: string): string | null {
  const s = String(optionText || '');
  // Catch e.g. "2片，第三片的片偏移为296" or "共3个分片，第4片..."
  const re =
    /(?:共\s*)?(\d+|[一二两三四五六七八九十])\s*(片|个分片|个子网|块|页|段)[^。；\n]{0,18}?第\s*(\d+|[一二三四五六七八九十])\s*(?:片|个分片|个子网|块|页|段)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const total = parseCnOrArabicInt(m[1]);
    const ordinal = parseCnOrArabicInt(m[3]);
    if (total !== null && ordinal !== null && total > 0 && ordinal > total) {
      return `选项逻辑矛盾（总数 ${total}${m[2]}，却提及第 ${ordinal} 项）`;
    }
  }
  return null;
}

function stripOptionLetterPrefix(opt: string): string {
  return String(opt || '')
    .trim()
    .replace(/^[（(]?[A-Fa-f][）).．、:\s]+/, '')
    .trim();
}

export function extractSubquestionScoreSum(stem: string): { count: number; sum: number } {
  const text = String(stem || '');
  // Match sub-question point annotations like (3分), （4分）, (6 分)
  // Avoid matching question-level score prefix at very start if present
  const matches = Array.from(text.matchAll(/[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/g));
  if (matches.length < 2) {
    return { count: matches.length, sum: matches.reduce((s, m) => s + Number(m[1]), 0) };
  }
  const sum = matches.reduce((acc, m) => acc + Number(m[1]), 0);
  return { count: matches.length, sum: Math.round(sum * 100) / 100 };
}

export function hasFillBlankPlaceholder(stem: string): boolean {
  const s = String(stem || '');
  return (
    /_{2,}/.test(s) ||
    /\\underline\b/.test(s) ||
    /[（(]\s{2,}[）)]/.test(s)
  );
}

export function ensureFillBlankPlaceholder(stem: string): string {
  const s = String(stem || '').trim();
  if (!s || hasFillBlankPlaceholder(s)) return s;
  const punctMatch = s.match(/([。．.?？])$/);
  if (punctMatch) {
    return `${s.slice(0, -1).trimEnd()} ______${punctMatch[1]}`;
  }
  return `${s} ______`;
}

function hasValidEmbeddedVisual(stem: string): boolean {
  const s = String(stem || '');
  return (
    /(?:```|~~~)\s*mermaid\b/i.test(s) ||
    /!\[[^\]]*\]\([^)]+\)/.test(s) ||
    /<svg\b/i.test(s)
  );
}

export function validateQuestionQuality(
  q: PostProcessQuestion,
  category: SubjectCategory
): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const fieldsToCheck = [
    { name: '题干', text: String(q.stem || '') },
    { name: '参考答案', text: String(q.answer || '') },
    { name: '解析', text: String(q.analysis || '') },
  ];

  // 1. LaTeX $ / $$ & code-block isolation check
  for (const field of fieldsToCheck) {
    const { stripped, fencedBlocks } = stripFencedAndInlineCode(field.text);
    if (hasDollarMathInsideCodeBlock(fencedBlocks)) {
      issues.push({
        code: 'dollar_in_code_block',
        message: `${field.name}的围栏代码块内混入了 LaTeX $ 定界符`,
      });
    }
    if (hasUnbalancedDollarDelimiters(stripped)) {
      issues.push({
        code: 'unbalanced_dollar',
        message: `${field.name}存在未成对闭合的 LaTeX $ / $$ 定界符`,
      });
    }
    if (category === 'math1' || category === 'math2' || category === 'math3') {
      if (hasUnbalancedLeftRight(stripped)) {
        issues.push({
          code: 'unbalanced_left_right',
          message: `${field.name}存在未配对的 \\left / \\right`,
        });
      }
      if (hasUnbalancedLatexEnvironments(stripped)) {
        issues.push({
          code: 'unbalanced_latex_env',
          message: `${field.name}存在未闭合的 \\begin{...} / \\end{...} 环境`,
        });
      }
    }
  }

  // 2. Choice question checks
  if (isChoiceQuestionType(q)) {
    const opts = Array.isArray(q.options) ? q.options : [];
    const nonEmpty = opts.map((o) => String(o || '').trim()).filter(Boolean);
    if (nonEmpty.length !== 4) {
      issues.push({
        code: 'invalid_options_count',
        message: `选择题选项数量为 ${nonEmpty.length}（要求恰为 4 个）`,
      });
    } else {
      const normalizedBodies = nonEmpty.map((o) =>
        stripOptionLetterPrefix(o).toLowerCase().replace(/\s+/g, '')
      );
      if (new Set(normalizedBodies).size < 4) {
        issues.push({
          code: 'duplicate_options',
          message: '选择题存在重复选项',
        });
      }
      for (const opt of nonEmpty) {
        const { stripped } = stripFencedAndInlineCode(opt);
        if (hasUnbalancedDollarDelimiters(stripped)) {
          issues.push({
            code: 'unbalanced_dollar',
            message: '选项中存在未成对闭合的 LaTeX $ 定界符',
          });
          break;
        }
        const contradiction = hasContradictoryOptionStatement(opt);
        if (contradiction) {
          issues.push({
            code: 'contradictory_option',
            message: contradiction,
          });
          break;
        }
      }
    }
  }

  // 3. Math 1 fill-in-the-blank checks
  if (category === 'math1' && isFillQuestionType(q)) {
    if (Array.isArray(q.options) && q.options.length > 0) {
      issues.push({
        code: 'fill_has_options',
        message: '填空题不得包含 options 选项列表',
      });
    }
    if (!hasFillBlankPlaceholder(q.stem || '')) {
      issues.push({
        code: 'fill_missing_blank',
        message: '填空题题干缺少下划线填空占位符',
      });
    }
    const cleanAns = String(q.answer || '').trim();
    if (!cleanAns || /^(?:略|见解析|无)$/.test(cleanAns)) {
      issues.push({
        code: 'fill_empty_answer',
        message: '填空题参考答案缺少明确最终表达式',
      });
    }
  }

  // 4. Essay sub-question score sum check (408 & Math 1)
  if ((category === 'cs408' || category === 'math1') && isEssayQuestionType(q)) {
    const targetPts = Number(q.score_points) || 0;
    const sub = extractSubquestionScoreSum(q.stem || '');
    if (targetPts > 0 && sub.count >= 2 && Math.abs(sub.sum - targetPts) > 0.01) {
      issues.push({
        code: 'subquestion_score_mismatch',
        message: `题干小问分值之和（${sub.sum}分）与本题目标分值（${targetPts}分）不一致`,
      });
    }
  }

  // 5. Dangling figure reference check (Math 1 & 408)
  if (category === 'math1' || category === 'cs408') {
    const hasFigRef =
      /(?:如图(?:所示|\d*所示)?|见下图|如下图|上图所示|图略|图中阴影|图中所示)/.test(
        String(q.stem || '')
      );
    if (hasFigRef && !hasValidEmbeddedVisual(q.stem || '')) {
      issues.push({
        code: 'dangling_figure_reference',
        message: '题干包含「如图所示/见下图/图略」等悬空引用但未附有效题图',
      });
    }
  }

  return issues;
}

export function auditExamQuestions(
  questions: PostProcessQuestion[],
  category: SubjectCategory
): {
  duplicates: DuplicateConflict[];
  qualityReports: QuestionQualityReport[];
  problematicIndices: number[];
} {
  const duplicates = detectDuplicateQuestions(questions, category);
  const qualityReports: QuestionQualityReport[] = [];
  const badSet = new Set<number>();

  for (const dup of duplicates) {
    badSet.add(dup.duplicateIndex);
  }

  questions.forEach((q, index) => {
    const issues = validateQuestionQuality(q, category);
    if (issues.length > 0) {
      qualityReports.push({ index, q_num: q.q_num || index + 1, issues });
      badSet.add(index);
    }
  });

  return {
    duplicates,
    qualityReports,
    problematicIndices: Array.from(badSet).sort((a, b) => a - b),
  };
}
