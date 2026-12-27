import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CS408_FULL_ESSAY_SCORES,
  MATH1_FULL_ESSAY_SCORES,
  PostProcessQuestion,
  auditExamQuestions,
  buildBatchSlotPlan,
  buildCompactCoveredSummary,
  classify408Submodule,
  classifyMath1Submodule,
  detectDuplicateQuestions,
  ensureFillBlankPlaceholder,
  formatBatchSlotPlanPrompt,
  hasFillBlankPlaceholder,
  mergeKnowledgeChecklists,
  reorderExamQuestions,
  stripBatchMetaFromTitle,
  validateQuestionQuality,
} from './examPostProcess.ts';
import { resolveExamDurationMin } from '../src/lib/examBlueprint.ts';

function makeQ(overrides: Partial<PostProcessQuestion> = {}): PostProcessQuestion {
  return {
    q_num: 1,
    q_type: '单选题',
    knowledge_point: '二叉树遍历',
    difficulty: '真题',
    score_points: 2,
    stem: '已知二叉树的中序遍历序列与层序遍历序列，求后序遍历序列（  ）。',
    options: ['A. D, E, B, F, C, A', 'B. D, E, F, B, C, A', 'C. E, D, B, F, C, A', 'D. D, E, B, C, F, A'],
    answer: 'A',
    analysis: '【采分步骤】由层序确定根结点，结合中序划分左右子树。',
    ...overrides,
  };
}

test('标题批次元信息清洗：408 / 数学一 / 英语一统一移除内部批次后缀', () => {
  assert.equal(
    stripBatchMetaFromTitle('408计算机学科专业基础综合阶段模拟试卷 (第1/5批)'),
    '408计算机学科专业基础综合阶段模拟试卷'
  );
  assert.equal(
    stripBatchMetaFromTitle('2026考研数学一全真模拟试卷（第 1 / 3 批）'),
    '2026考研数学一全真模拟试卷'
  );
  assert.equal(
    stripBatchMetaFromTitle('考研英语一全书考核模拟卷 - 第1/4批'),
    '考研英语一全书考核模拟卷'
  );
  assert.equal(
    stripBatchMetaFromTitle('408 阶段测验 [Batch 2/5]'),
    '408 阶段测验'
  );
});

test('408 完整卷（40选+7大题）按 DS→CO→OS→CN 重排重编号并启用真题大纲配分 15/8/13/10/8/7/9', () => {
  const choices: PostProcessQuestion[] = [];
  // Intentionally cycle CN -> OS -> CO -> DS across 4 batches (40 choices: 11 DS, 11 CO, 10 OS, 8 CN)
  const templates: Array<{ kp: string; stem: string; count: number; ans: string }> = [
    { kp: 'TCP拥塞控制', stem: 'TCP慢开始门限与拥塞窗口变化', count: 8, ans: 'CN' },
    { kp: '分页与LRU置换', stem: '操作系统虚拟内存请求分页缺页次数', count: 10, ans: 'OS' },
    { kp: 'Cache组相联映射', stem: '主存地址标记位与组号位数计算', count: 11, ans: 'CO' },
    { kp: '平衡二叉树AVL', stem: '数据结构二叉排序树旋转调整', count: 11, ans: 'DS' },
  ];
  let idx = 1;
  for (let round = 0; round < 11; round += 1) {
    for (const tpl of templates) {
      if (round < tpl.count) {
        choices.push(
          makeQ({
            q_num: idx++,
            q_type: '单选题',
            knowledge_point: `${tpl.kp}-${round + 1}`,
            stem: `${tpl.stem} 题干变体 ${round + 1}`,
            answer: `${tpl.ans}-${round + 1}`,
            analysis: `解析-${tpl.ans}-${round + 1}`,
            score_points: 2,
          })
        );
      }
    }
  }

  // 7 essays intentionally out of order: CN, OS, CO, DS, OS, CO, DS
  const essays: PostProcessQuestion[] = [
    makeQ({ q_num: 41, q_type: '综合应用题', knowledge_point: 'VLSM与路由表', stem: '路由器R1子网划分', options: null, score_points: 10, answer: 'ANS_CN' }),
    makeQ({ q_num: 42, q_type: '综合应用题', knowledge_point: '银行家算法', stem: '进程资源分配与安全序列', options: null, score_points: 10, answer: 'ANS_OS_1' }),
    makeQ({ q_num: 43, q_type: '综合应用题', knowledge_point: '主存芯片扩展', stem: 'ROM与SRAM片选译码逻辑', options: null, score_points: 10, answer: 'ANS_CO_1' }),
    makeQ({ q_num: 44, q_type: '综合应用题', knowledge_point: '二叉树LCA算法', stem: '给定二叉树求最近公共祖先', options: null, score_points: 10, answer: 'ANS_DS_1' }),
    makeQ({ q_num: 45, q_type: '综合应用题', knowledge_point: '混合索引inode', stem: '文件系统索引结点最大文件长度', options: null, score_points: 10, answer: 'ANS_OS_2' }),
    makeQ({ q_num: 46, q_type: '综合应用题', knowledge_point: 'IEEE 754浮点加法', stem: '单精度浮点数对阶尾数相加规格化', options: null, score_points: 10, answer: 'ANS_CO_2' }),
    makeQ({ q_num: 47, q_type: '综合应用题', knowledge_point: 'Dijkstra最短路径', stem: '无向带权连通图邻接矩阵最短路径', options: null, score_points: 10, answer: 'ANS_DS_2' }),
  ];

  const ordered = reorderExamQuestions([...choices, ...essays], 'cs408');
  assert.equal(ordered.length, 47);

  // Verify sequential numbering 1..47
  ordered.forEach((q, i) => assert.equal(q.q_num, i + 1));

  // Verify choices 1..40 follow DS(1-11) -> CO(12-22) -> OS(23-32) -> CN(33-40)
  for (let i = 0; i < 11; i += 1) assert.equal(classify408Submodule(ordered[i]), '数据结构');
  for (let i = 11; i < 22; i += 1) assert.equal(classify408Submodule(ordered[i]), '计算机组成原理');
  for (let i = 22; i < 32; i += 1) assert.equal(classify408Submodule(ordered[i]), '操作系统');
  for (let i = 32; i < 40; i += 1) assert.equal(classify408Submodule(ordered[i]), '计算机网络');

  // Verify answers stayed paired with moved questions
  assert.ok(ordered[0].answer.startsWith('DS-'));
  assert.ok(ordered[39].answer.startsWith('CN-'));

  // Verify essays 41..47 order (DS, DS, CO, CO, OS, OS, CN) and scores (15/8/13/10/8/7/9 = 70)
  const essaySlice = ordered.slice(40);
  assert.deepEqual(
    essaySlice.map((q) => classify408Submodule(q)),
    ['数据结构', '数据结构', '计算机组成原理', '计算机组成原理', '操作系统', '操作系统', '计算机网络']
  );
  assert.deepEqual(
    essaySlice.map((q) => q.score_points),
    Array.from(CS408_FULL_ESSAY_SCORES)
  );
  assert.equal(essaySlice[6].answer, 'ANS_CN');

  const totalScore = ordered.reduce((s, q) => s + q.score_points, 0);
  assert.equal(totalScore, 150);
});

test('数学一完整卷（22题）按 高数→线代→概率 重排重编号，配分 50+30+70=150，非完整卷保持动态分值', () => {
  const mkM1 = (q_type: string, kp: string, stem: string, pts: number, opts: string[] | null): PostProcessQuestion =>
    makeQ({ q_type, knowledge_point: kp, stem, score_points: pts, options: opts, answer: `ANS_${kp}` });

  // Shuffled 10 choices: 3 prob, 3 linalg, 4 highmath
  const m1Choices = [
    mkM1('选择题', '极大似然估计', '总体服从指数分布求参数极大似然估计', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '实对称矩阵正交对角化', '设3阶实对称矩阵A的特征值为1,2,3', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '无穷小阶数与极限', '当x趋于0时等价无穷小比较', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '中心极限定理', '独立同分布随机变量序列依分布收敛', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '二次型正定判定', '二次型经正交变换化为标准形', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '幂级数收敛域', '求幂级数的收敛半径与收敛域', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '条件概率与贝叶斯', '已知事件A发生的条件下事件B的条件概率', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '向量组线性相关', '判断4维向量组的极大无关组与秩', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '二重积分交换次序', '在极坐标下计算二重积分', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
    mkM1('选择题', '二阶常系数微分方程', '求二阶线性非齐次微分方程特解形式', 5, ['A. 1', 'B. 2', 'C. 3', 'D. 4']),
  ];

  // Shuffled 6 fills: 1 prob, 1 linalg, 4 highmath
  const m1Fills = [
    mkM1('填空题', '卡方分布抽样分布', '来自正态总体简单随机样本的卡方分布自由度为 ______。', 5, null),
    mkM1('填空题', '伴随矩阵行列式', '设3阶方阵行列式为2，则伴随矩阵行列式为 ______。', 5, null),
    mkM1('填空题', '全微分计算', '多元函数在点(1,1)处的全微分为 ______。', 5, null),
    mkM1('填空题', '曲线积分格林公式', '由格林公式计算闭合曲线积分结果为 ______。', 5, null),
    mkM1('填空题', '隐函数求导', '由方程确定隐函数一阶导数为 ______。', 5, null),
    mkM1('填空题', '反常积分收敛', '计算无穷区间反常积分值为 ______。', 5, null),
  ];

  // Shuffled 6 essays: 1 prob, 1 linalg, 4 highmath
  const m1Essays = [
    mkM1('解答题', '二维随机变量边缘密度与协方差', '已知二维连续型随机变量联合概率密度，求边缘密度与协方差', 12, null),
    mkM1('解答题', '线性方程组基础解系与相似矩阵', '求非齐次线性方程组通解并讨论相似对角化', 12, null),
    mkM1('解答题', '拉格朗日中值定理证明', '证明存在中值点满足等式', 10, null),
    mkM1('解答题', '高斯公式计算曲面积分', '利用高斯公式计算闭曲面上第二类曲面积分', 12, null),
    mkM1('解答题', '傅里叶级数与幂级数和函数', '求幂级数和函数并计算常数项级数和', 12, null),
    mkM1('解答题', '多元函数条件极值', '用拉格朗日乘数法求椭球面上最值', 12, null),
  ];

  const ordered = reorderExamQuestions([...m1Choices, ...m1Fills, ...m1Essays], 'math1');
  assert.equal(ordered.length, 22);
  ordered.forEach((q, i) => assert.equal(q.q_num, i + 1));

  // Choices 1..10: 4 HighMath, 3 LinAlg, 3 Prob
  assert.deepEqual(
    ordered.slice(0, 10).map((q) => classifyMath1Submodule(q)),
    [
      '高等数学', '高等数学', '高等数学', '高等数学',
      '线性代数', '线性代数', '线性代数',
      '概率论与数理统计', '概率论与数理统计', '概率论与数理统计',
    ]
  );
  // Fills 11..16: 4 HighMath, 1 LinAlg, 1 Prob
  assert.deepEqual(
    ordered.slice(10, 16).map((q) => classifyMath1Submodule(q)),
    ['高等数学', '高等数学', '高等数学', '高等数学', '线性代数', '概率论与数理统计']
  );
  // Essays 17..22: 4 HighMath, 1 LinAlg, 1 Prob with scores [10, 12, 12, 12, 12, 12]
  assert.deepEqual(
    ordered.slice(16, 22).map((q) => classifyMath1Submodule(q)),
    ['高等数学', '高等数学', '高等数学', '高等数学', '线性代数', '概率论与数理统计']
  );
  assert.deepEqual(
    ordered.slice(16, 22).map((q) => q.score_points),
    Array.from(MATH1_FULL_ESSAY_SCORES)
  );
  assert.equal(ordered.reduce((s, q) => s + q.score_points, 0), 150);

  // Non-full custom Math 1 exam keeps dynamic score_points untouched
  const partial = reorderExamQuestions([m1Essays[0], m1Essays[2]], 'math1');
  assert.equal(partial[0].score_points, 10);
  assert.equal(partial[1].score_points, 12);
});

test('英语一保护：严禁触发 408/数一科目重排，保持完形/阅读/新题型/翻译/写作原有顺序且合并全部批次自评表', () => {
  const engQuestions: PostProcessQuestion[] = [
    makeQ({ q_num: 1, q_type: '完形填空', knowledge_point: '完形上下文逻辑衔接', stem: 'Cloze passage...', options: null, score_points: 10 }),
    makeQ({ q_num: 2, q_type: '阅读理解', knowledge_point: '学术阅读主旨推理', stem: 'Reading Text 1...', options: null, score_points: 10 }),
    makeQ({ q_num: 3, q_type: '新题型', knowledge_point: '七选五段落衔接', stem: 'Part B passage...', options: null, score_points: 10 }),
    makeQ({ q_num: 4, q_type: '翻译', knowledge_point: '定语从句与被动语态英译汉', stem: 'Part C translation...', options: null, score_points: 10 }),
    makeQ({ q_num: 5, q_type: '小作文', knowledge_point: '建议信格式与语气', stem: 'Write a letter...', options: null, score_points: 10 }),
    makeQ({ q_num: 6, q_type: '大作文', knowledge_point: '图画作文立意与论证', stem: 'Study the drawing...', options: null, score_points: 20 }),
  ];

  const ordered = reorderExamQuestions(engQuestions, 'english1');
  assert.deepEqual(
    ordered.map((q) => q.q_type),
    ['完形填空', '阅读理解', '新题型', '翻译', '小作文', '大作文']
  );
  assert.deepEqual(
    ordered.map((q) => q.score_points),
    [10, 10, 10, 10, 10, 20]
  );

  const mergedChecklist = mergeKnowledgeChecklists({
    batchChecklists: [
      [{ topic: '完形上下文逻辑衔接', requirement: '熟练掌握' }],
      [{ topic: '学术阅读主旨推理', requirement: '深入理解' }],
      [{ topic: '图画作文立意与论证', requirement: '综合运用' }],
    ],
    questions: ordered,
    category: 'english1',
  });
  assert.equal(mergedChecklist.length, 6);
  // Ensure no 408/Math 1 submodule prefixes leaked onto English 1 checklist items
  assert.ok(mergedChecklist.every((item) => !item.topic.startsWith('【')));
});

test('分批目标分值前置注入：408 大题批下发 15/8/13/10/8/7/9，数一大题批下发 10/12/12/12/12/12', () => {
  const cs408EssayBatch = buildBatchSlotPlan({
    category: 'cs408',
    totalCounts: { choice: 40, essay: 7 },
    batchStartQNum: 41,
    batchTasks: [{ key: 'essay', label: '综合应用题', count: 7, defaultPoints: 10 }],
  });
  assert.ok(cs408EssayBatch);
  assert.deepEqual(
    cs408EssayBatch.map((s) => s.targetPoints),
    [15, 8, 13, 10, 8, 7, 9]
  );
  const cs408Prompt = formatBatchSlotPlanPrompt('cs408', cs408EssayBatch);
  assert.ok(cs408Prompt.includes('目标分值 15 分'));
  assert.ok(cs408Prompt.includes('目标分值 9 分'));

  const math1Batch2 = buildBatchSlotPlan({
    category: 'math1',
    totalCounts: { choice: 10, fill: 6, essay: 6 },
    batchStartQNum: 11,
    batchTasks: [
      { key: 'fill', label: '填空题', count: 6, defaultPoints: 5 },
      { key: 'essay', label: '解答题', count: 4, defaultPoints: 12 },
    ],
  });
  assert.ok(math1Batch2);
  assert.deepEqual(
    math1Batch2.slice(6).map((s) => s.targetPoints),
    [10, 12, 12, 12]
  );
  const math1Batch3 = buildBatchSlotPlan({
    category: 'math1',
    totalCounts: { choice: 10, fill: 6, essay: 6 },
    batchStartQNum: 21,
    batchTasks: [{ key: 'essay', label: '解答题', count: 2, defaultPoints: 12 }],
  });
  assert.ok(math1Batch3);
  assert.deepEqual(
    math1Batch3.map((s) => [s.submodule, s.targetPoints]),
    [
      ['线性代数', 12],
      ['概率论与数理统计', 12],
    ]
  );
});

test('全批次 knowledge_checklist 合并去重并按 408 / 数学一 科目分组补齐', () => {
  const csQuestions = [
    makeQ({ q_num: 1, knowledge_point: 'TCP拥塞控制', stem: 'cwnd 变化' }),
    makeQ({ q_num: 2, knowledge_point: '二叉树遍历', stem: '二叉树后序' }),
    makeQ({ q_num: 3, knowledge_point: '银行家算法', stem: 'Available 安全序列' }),
    makeQ({ q_num: 4, knowledge_point: 'Cache映射', stem: '组相联地址划分' }),
  ];
  const csMerged = mergeKnowledgeChecklists({
    batchChecklists: [
      [{ topic: 'TCP拥塞控制', requirement: '掌握' }],
      [{ topic: 'TCP拥塞控制', requirement: '掌握' }, { topic: '银行家算法', requirement: '综合运用' }],
    ],
    questions: csQuestions,
    category: 'cs408',
  });
  assert.equal(csMerged.length, 4);
  assert.deepEqual(
    csMerged.map((x) => x.topic),
    [
      '【数据结构】二叉树遍历',
      '【计算机组成原理】Cache映射',
      '【操作系统】银行家算法',
      '【计算机网络】TCP拥塞控制',
    ]
  );

  const m1Merged = mergeKnowledgeChecklists({
    batchChecklists: [
      [{ topic: '极大似然估计', requirement: '掌握' }],
      [{ topic: '实对称矩阵正交对角化', requirement: '综合运用' }],
    ],
    questions: [
      makeQ({ q_num: 1, knowledge_point: '曲面积分高斯公式', stem: '用高斯公式求第二类曲面积分' }),
    ],
    category: 'math1',
  });
  assert.deepEqual(
    m1Merged.map((x) => x.topic),
    [
      '【高等数学】曲面积分高斯公式',
      '【线性代数】实对称矩阵正交对角化',
      '【概率论与数理统计】极大似然估计',
    ]
  );
});

test('跨批防重摘要与去重指纹检测：捕获 408 经典撞题（inode/2000H/银行家/DMA）与数学一跨题型撞题', () => {
  const csDupQuestions: PostProcessQuestion[] = [
    makeQ({
      q_num: 15,
      knowledge_point: 'DMA传送时间占比',
      stem: '某磁盘块大小为4KB，磁盘数据传输率为20MB/s。采用DMA方式传送一个磁盘块，预处理共1000个时钟周期，CPU主频1GHz。',
    }),
    makeQ({
      q_num: 16,
      knowledge_point: '相对寻址',
      stem: '某16位计算机指令字长为16位，采用相对寻址方式。某转移指令存放地址为2000H，指令占2字节，位移量字段为F6H（补码）。',
    }),
    makeQ({
      q_num: 18,
      knowledge_point: 'inode混合索引',
      stem: '某文件系统的索引结点中有10个直接块指针、1个一级间接块指针和1个二级间接块指针。磁盘块大小为1KB，每个块指针占4B。',
    }),
    makeQ({
      q_num: 25,
      knowledge_point: 'DMA中断占比',
      stem: '某计算机采用DMA方式从磁盘读入数据，磁盘数据传输率为20 MB/s，每次DMA传送一个4 KB的数据块，求CPU处理DMA中断时间占比。',
    }),
    makeQ({
      q_num: 26,
      knowledge_point: '相对寻址有效地址',
      stem: '某计算机指令长度为4字节，采用相对寻址方式。某条指令存放在地址2000H处，指令中的8位形式地址为FAH（补码表示位移量）。',
    }),
    makeQ({
      q_num: 37,
      knowledge_point: '银行家算法',
      stem: '系统中有5个进程P0~P4和3类资源A、B、C，当前Available=(3,3,2)，已知Max和Allocation矩阵求安全序列。',
    }),
    makeQ({
      q_num: 38,
      knowledge_point: 'inode最大文件长度',
      stem: '某文件系统的索引结点(inode)中包含10个直接指针、1个一级间接指针和1个二级间接指针；磁盘块大小为1KB，每个指针占4B。',
    }),
    makeQ({
      q_num: 45,
      q_type: '综合应用题',
      options: null,
      score_points: 8,
      knowledge_point: '死锁避免银行家算法',
      stem: '某系统有A、B、C三类资源，当前5个进程P0~P4，Available=(3,3,2)，Allocation与Max如下表，判断安全性。',
    }),
  ];

  const csDups = detectDuplicateQuestions(csDupQuestions, 'cs408');
  const dupQNums = csDups.map((d) => csDupQuestions[d.duplicateIndex].q_num).sort((a, b) => a - b);
  assert.deepEqual(dupQNums, [25, 26, 38, 45]);

  const compactSummary = buildCompactCoveredSummary(csDupQuestions.slice(0, 3), 'cs408');
  assert.ok(compactSummary.includes('2000H'));
  assert.ok(compactSummary.includes('4KB'));

  // Math 1 cross-type duplicate detection (choice vs fill sharing same Gauss surface integral template & expression)
  const math1Questions: PostProcessQuestion[] = [
    makeQ({
      q_num: 1,
      q_type: '选择题',
      score_points: 5,
      knowledge_point: '高斯公式曲面积分',
      stem: '设闭曲面 $\\Sigma$ 为球面 $x^2+y^2+z^2=R^2$ 外侧，利用高斯公式计算曲面积分 $\\iint_{\\Sigma} x\\,dy\\,dz$ 的值为（  ）。',
    }),
    makeQ({
      q_num: 11,
      q_type: '填空题',
      options: null,
      score_points: 5,
      knowledge_point: '高斯公式曲面积分',
      stem: '设闭曲面 $\\Sigma$ 为球面 $x^2+y^2+z^2=R^2$ 外侧，利用高斯公式求曲面积分 $\\iint_{\\Sigma} x\\,dy\\,dz=$ ______。',
    }),
    makeQ({
      q_num: 15,
      q_type: '填空题',
      options: null,
      score_points: 5,
      knowledge_point: '矩阵特征值',
      stem: '设3阶矩阵 $A$ 满足 $A^2-3A+2E=O$，求 $A$ 的特征值可能为 ______。',
    }),
  ];
  const m1Dups = detectDuplicateQuestions(math1Questions, 'math1');
  assert.equal(m1Dups.length, 1);
  assert.equal(m1Dups[0].duplicateIndex, 1);
});

test('轻量格式与一致性自检：拦截代码内$、选项逻辑矛盾、数一LaTeX未闭合、填空规范、小问分值不匹配与悬空图引用', () => {
  // 1. 408: $ inside fenced code block + contradictory option ("2片，第三片...")
  const bad408Choice = makeQ({
    q_num: 40,
    stem: '分析代码复杂度：\n```cpp\nfor (int i = 1; $i<=n$; $i*=2$) sum++;\n```',
    options: [
      'A. 2片，第二片的片偏移为185',
      'B. 3片，第三片的片偏移为370',
      'C. 3片，第三片的片偏移为185',
      'D. 2片，第三片的片偏移为296',
    ],
  });
  const bad408Codes = validateQuestionQuality(bad408Choice, 'cs408').map((i) => i.code);
  assert.ok(bad408Codes.includes('dollar_in_code_block'));
  assert.ok(bad408Codes.includes('contradictory_option'));

  // 2. 408 essay: sub-question points sum (3+4+3=10) != target score_points (15)
  const bad408Essay = makeQ({
    q_num: 41,
    q_type: '综合应用题',
    options: null,
    score_points: 15,
    stem: '设计算法求LCA：\n(1) 给出思想。(3分)\n(2) 写出C++代码。(4分)\n(3) 分析复杂度。(3分)',
  });
  const essayIssues = validateQuestionQuality(bad408Essay, 'cs408').map((i) => i.code);
  assert.ok(essayIssues.includes('subquestion_score_mismatch'));

  // 3. Math 1: unbalanced \left/\right, unbalanced \begin{pmatrix}...\end{bmatrix}, dangling figure reference
  const badMath1Essay = makeQ({
    q_num: 18,
    q_type: '解答题',
    options: null,
    score_points: 12,
    stem: '如图所示，设矩阵 $A=\\begin{pmatrix}1 & 0\\\\0 & 2\\end{bmatrix}$，求 $\\left(x+1)$：\n(I) 求极值。（5分）\n(II) 求积分。（5分）',
  });
  const m1Issues = validateQuestionQuality(badMath1Essay, 'math1').map((i) => i.code);
  assert.ok(m1Issues.includes('unbalanced_left_right'));
  assert.ok(m1Issues.includes('unbalanced_latex_env'));
  assert.ok(m1Issues.includes('subquestion_score_mismatch'));
  assert.ok(m1Issues.includes('dangling_figure_reference'));

  // 4. Math 1 fill-in-the-blank checks & auto-placeholder helper
  const badMath1Fill = makeQ({
    q_num: 12,
    q_type: '填空题',
    options: ['A. 1', 'B. 2'],
    score_points: 5,
    stem: '计算极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$ 的值。',
    answer: '略',
  });
  const fillIssues = validateQuestionQuality(badMath1Fill, 'math1').map((i) => i.code);
  assert.ok(fillIssues.includes('fill_has_options'));
  assert.ok(fillIssues.includes('fill_missing_blank'));
  assert.ok(fillIssues.includes('fill_empty_answer'));

  const fixedFillStem = ensureFillBlankPlaceholder(badMath1Fill.stem);
  assert.ok(fixedFillStem.includes('______'));

  // 5. Valid question with Mermaid diagram should NOT trigger dangling_figure_reference
  const validWithDiagram = makeQ({
    q_num: 42,
    q_type: '综合应用题',
    options: null,
    score_points: 8,
    stem: '对下图二叉树求解：\n```mermaid\nflowchart TD\n  A -->|左| B\n  A -->|右| C\n```\n(1) 写出遍历序列。（4分）\n(2) 求高度。（4分）',
  });
  const auditRes = auditExamQuestions([validWithDiagram], 'cs408');
  assert.equal(auditRes.problematicIndices.length, 0);
});

test('终验回归：填空占位符补齐、自评表同科目精简去重、数一/408 完整卷 180 分钟时长解析', () => {
  // 1. Fill-in-the-blank stems ending in 为 / = / 。 must be flagged and normalized to ______
  assert.equal(hasFillBlankPlaceholder('幂级数的收敛域为'), false);
  assert.equal(hasFillBlankPlaceholder('若矩阵不可逆，则 $a=$。'), false);
  assert.equal(hasFillBlankPlaceholder('设 $A$ 为三阶矩阵，则 $|A|=$'), false);

  assert.equal(ensureFillBlankPlaceholder('幂级数的收敛域为'), '幂级数的收敛域为 ______');
  assert.equal(ensureFillBlankPlaceholder('幂级数的收敛域为。'), '幂级数的收敛域为 ______。');
  assert.equal(ensureFillBlankPlaceholder('若矩阵不可逆，则 $a=$。'), '若矩阵不可逆，则 $a=$ ______。');
  assert.equal(ensureFillBlankPlaceholder('设 $A$ 为三阶矩阵，则 $|A|=$'), '设 $A$ 为三阶矩阵，则 $|A|=$ ______');
  assert.equal(hasFillBlankPlaceholder(ensureFillBlankPlaceholder('若矩阵不可逆，则 $a=$。')), true);

  // 2. Checklist dedup: generic question fallback must not duplicate an already-refined topic in same submodule
  const dedupedChecklist = mergeKnowledgeChecklists({
    batchChecklists: [
      [
        { topic: '二维随机变量联合密度与边缘密度', requirement: '综合运用与规范推导' },
        { topic: '幂级数收敛域与和函数', requirement: '熟练掌握' },
      ],
    ],
    questions: [
      makeQ({ q_num: 16, q_type: '填空题', knowledge_point: '二维随机变量', stem: '二维随机变量边缘概率密度' }),
      makeQ({ q_num: 11, q_type: '填空题', knowledge_point: '幂级数收敛域', stem: '幂级数收敛域计算' }),
      makeQ({ q_num: 15, q_type: '填空题', knowledge_point: '矩阵特征值与相似对角化', stem: '矩阵特征值' }),
    ],
    category: 'math1',
  });
  assert.deepEqual(
    dedupedChecklist.map((item) => item.topic),
    [
      '【高等数学】幂级数收敛域与和函数',
      '【线性代数】矩阵特征值与相似对角化',
      '【概率论与数理统计】二维随机变量联合密度与边缘密度',
    ]
  );

  // 3. Full real-exam duration resolution: 150-pt Math 1 & 408 default to 180 min; small quiz stays 90 min
  assert.equal(
    resolveExamDurationMin({
      subject: '数学一',
      mode: '单元测验',
      counts: { choice: 10, fill: 6, essay: 6 },
      requestedDurationMin: 90,
    }),
    180
  );
  assert.equal(
    resolveExamDurationMin({
      subject: '408',
      mode: '单元测验',
      counts: { choice: 40, essay: 7 },
      requestedDurationMin: 90,
    }),
    180
  );
  assert.equal(
    resolveExamDurationMin({
      subject: '数学一',
      mode: '单元测验',
      counts: { choice: 5, fill: 3, essay: 2 },
      requestedDurationMin: 90,
    }),
    90
  );
});

