import React, { useState } from 'react';
import {
  BookOpen,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Loader2,
  Printer,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  ExamDifficulty,
  ExamMode,
  ExamRecord,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  StudyMaterial,
  Subject,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  extractDocumentInBrowser,
  splitTextIntoUploadBatches,
} from '../lib/docParser';
import { MathText } from './MathText';

interface ExamGeneratorTabProps {
  token: string;
  config: PublicConfig;
  materials: StudyMaterial[];
  exams: ExamRecord[];
  activeExam: ExamRecord | null;
  activeQuestions: QuestionRecord[];
  onMaterialsChanged: () => Promise<void>;
  onSelectExam: (examId: string) => Promise<void>;
  onExamCreated: (exam: ExamRecord, questions: QuestionRecord[]) => void;
  onDeleteExam: (examId: string) => Promise<void>;
}

const SUBJECTS: Subject[] = ['数学一', '英语一', '408'];

export const ExamGeneratorTab: React.FC<ExamGeneratorTabProps> = ({
  token,
  config,
  materials,
  exams,
  activeExam,
  activeQuestions,
  onMaterialsChanged,
  onSelectExam,
  onExamCreated,
  onDeleteExam,
}) => {
  // Material Upload States
  const [uploadSubject, setUploadSubject] = useState<Subject>('数学一');
  const [uploadUnitTag, setUploadUnitTag] = useState('第2章 一元函数微分学');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [uploadNotice, setUploadNotice] = useState('');
  const [uploadError, setUploadError] = useState('');

  // Exam Generation States
  const [subject, setSubject] = useState<Subject>('数学一');
  const [units, setUnits] = useState('导数概念、中值定理与泰勒公式');
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([]);
  const [mode, setMode] = useState<ExamMode>('单元测验');
  const [difficulty, setDifficulty] = useState<ExamDifficulty>('强化');
  const [durationMin, setDurationMin] = useState(90);
  const [questionCount, setQuestionCount] = useState(6);
  const [useWeb, setUseWeb] = useState(true);
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState('');
  const [genMeta, setGenMeta] = useState('');

  // Paper View States
  const [showAnswers, setShowAnswers] = useState(true);

  const subjectMaterials = materials.filter((m) => m.subject === subject);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError('');
    setUploadNotice('');
    setUploadProgress('');

    if (file.size > 150 * 1024 * 1024) {
      setUploadError('文件超过 150MB 上限，请拆分为单本或单章后再上传。');
      e.target.value = '';
      return;
    }

    setUploading(true);
    let createdMaterialId = '';

    try {
      const parsed = await extractDocumentInBrowser(file, (msg) => {
        setUploadProgress(msg);
      });

      if (parsed.needsServerVisionFallback) {
        setUploadProgress('正在通过服务端识图提取内容...');
        const formData = new FormData();
        formData.append('file', file);
        formData.append('subject', uploadSubject);
        formData.append('unitTag', uploadUnitTag.trim() || '通用章节');

        const res = await apiFetch<{ material: StudyMaterial; usedVisionOcr: boolean }>(
          '/api/materials/upload',
          token,
          {
            method: 'POST',
            body: formData,
          }
        );

        setUploadNotice(
          `已入库「${res.material.filename}」· 共 ${res.material.chunk_count} 个知识切片${
            res.usedVisionOcr ? '（已启用扫描识图）' : ''
          }`
        );
        await onMaterialsChanged();
        return;
      }

      if (!parsed.text || parsed.text.length < 20) {
        throw new Error('未能从文件中提取到有效文字内容，请检查文件是否为空或加密。');
      }

      const batches = splitTextIntoUploadBatches(parsed.text);
      setUploadProgress('正在创建云端教辅索引...');

      const { materialId } = await apiFetch<{ materialId: string }>(
        '/api/materials/ingest-init',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            filename: file.name,
            subject: uploadSubject,
            unitTag: uploadUnitTag.trim() || '通用章节',
            fileType: parsed.fileType,
            summary: parsed.text.slice(0, 180),
          }),
        }
      );
      createdMaterialId = materialId;

      let nextIndex = 0;
      for (let i = 0; i < batches.length; i++) {
        setUploadProgress(`正在同步知识切片（第 ${i + 1} / ${batches.length} 批）...`);
        const batchRes = await apiFetch<{ insertedCount: number; nextIndex: number }>(
          '/api/materials/ingest-batch',
          token,
          {
            method: 'POST',
            body: JSON.stringify({
              materialId,
              textSegment: batches[i],
              startIndex: nextIndex,
            }),
          }
        );
        nextIndex = batchRes.nextIndex;
      }

      const finalRes = await apiFetch<{ material: StudyMaterial }>(
        '/api/materials/ingest-finalize',
        token,
        {
          method: 'POST',
          body: JSON.stringify({ materialId }),
        }
      );

      setUploadNotice(
        `已入库「${finalRes.material.filename}」· 共 ${finalRes.material.chunk_count} 个知识切片`
      );
      await onMaterialsChanged();
    } catch (err) {
      if (createdMaterialId) {
        await apiFetch(`/api/materials/${createdMaterialId}`, token, {
          method: 'DELETE',
        }).catch(() => {});
      }
      setUploadError(err instanceof Error ? err.message : '教辅上传解析失败');
    } finally {
      setUploading(false);
      setUploadProgress('');
      e.target.value = '';
    }
  };

  const handleDeleteMaterial = async (id: string) => {
    try {
      await apiFetch(`/api/materials/${id}`, token, { method: 'DELETE' });
      setSelectedMaterialIds((prev) => prev.filter((item) => item !== id));
      await onMaterialsChanged();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '删除教辅失败');
    }
  };

  const toggleMaterial = (id: string) => {
    setSelectedMaterialIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleGenerateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setGenError('');
    setGenMeta('');

    try {
      const res = await apiFetch<{
        exam: ExamRecord;
        questions: QuestionRecord[];
        usedProvider: string;
        ragChunkCount: number;
      }>('/api/exams/generate', token, {
        method: 'POST',
        body: JSON.stringify({
          subject,
          units,
          materialIds: selectedMaterialIds.length > 0 ? selectedMaterialIds : undefined,
          durationMin,
          difficulty,
          questionCount,
          useWeb,
          mode,
          providerChoice,
        }),
      });

      setGenMeta(
        `命题完成（引擎：${res.usedProvider} · 检索本地讲义 ${res.ragChunkCount} 段）`
      );
      onExamCreated(res.exam, res.questions);
    } catch (err) {
      setGenError(err instanceof Error ? err.message : '智能出卷失败');
    } finally {
      setGenerating(false);
    }
  };

  const handlePrintPdf = () => {
    setShowAnswers(true);
    setTimeout(() => {
      window.print();
    }, 120);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Column: Material Ingestion + Exam Parameters */}
      <div className="lg:col-span-5 space-y-6 no-print">
        {/* Section 1: Local Study Materials RAG */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                01. 电子教辅知识库
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                支持 PDF / Word(.docx) / TXT / 扫描件截图自动切片入库
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {materials.length} 份资料
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">资料科目</label>
              <select
                value={uploadSubject}
                onChange={(e) => setUploadSubject(e.target.value as Subject)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              >
                {SUBJECTS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">单元 / 章节标签</label>
              <input
                type="text"
                value={uploadUnitTag}
                onChange={(e) => setUploadUnitTag(e.target.value)}
                placeholder="例如：数据结构第2章线性表"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              />
            </div>
          </div>

          <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 text-sm font-medium text-slate-700 cursor-pointer transition-colors">
            {uploading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
                <span className="truncate">{uploadProgress || '正在解析并建立知识切片...'}</span>
              </>
            ) : (
              <>
                <Upload className="w-4 h-4 text-blue-700 shrink-0" />
                <span>点击上传教辅文件（支持最大 150MB）</span>
              </>
            )}
            <input
              type="file"
              accept=".pdf,.docx,.txt,.md,image/*"
              onChange={handleFileUpload}
              disabled={uploading}
              className="hidden"
            />
          </label>

          {uploadNotice && (
            <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              {uploadNotice}
            </p>
          )}
          {uploadError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {uploadError}
            </p>
          )}

          {subjectMaterials.length > 0 ? (
            <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              <div className="text-xs text-slate-500">
                勾选作为「{subject}」出卷检索范围（不勾默认检索本科全部资料）：
              </div>
              {subjectMaterials.map((mat) => {
                const checked = selectedMaterialIds.includes(mat.id);
                return (
                  <div
                    key={mat.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMaterial(mat.id)}
                        className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-900 truncate">
                          {mat.filename}
                        </div>
                        <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                          <span className="truncate">{mat.unit_tag}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums shrink-0">
                            {mat.chunk_count} 段
                          </span>
                        </div>
                      </div>
                    </label>
                    <button
                      type="button"
                      onClick={() => handleDeleteMaterial(mat.id)}
                      title="删除教辅"
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-slate-500 py-1">
              当前科目「{subject}」暂无本地资料，也可直接基于考纲联网出卷。
            </p>
          )}
        </section>

        {/* Section 2: Stage Exam Generator Form */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <form onSubmit={handleGenerateExam} className="space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                02. 阶段模拟卷定制
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                结构化 JSON 落库 + 数学/408 自动审题验算
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">目标科目</label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {SUBJECTS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSubject(s)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      subject === s
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">
                考查单元与核心考点范围
              </label>
              <input
                type="text"
                required
                value={units}
                onChange={(e) => setUnits(e.target.value)}
                placeholder="例如：线性表与栈队列 / 中值定理与积分 / 阅读主旨与推理题"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">难度梯度</label>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as ExamDifficulty)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                >
                  <option value="基础">基础巩固</option>
                  <option value="强化">强化综合</option>
                  <option value="真题">真题模拟</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">测验模式</label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ExamMode)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                >
                  <option value="单元测验">单元测验</option>
                  <option value="查漏验收">查漏验收</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">
                  题量（<span className="font-mono tabular-nums">{questionCount}</span> 题）
                </label>
                <input
                  type="range"
                  min={3}
                  max={12}
                  value={questionCount}
                  onChange={(e) => setQuestionCount(Number(e.target.value))}
                  className="w-full accent-blue-700"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">
                  作答时长（<span className="font-mono tabular-nums">{durationMin}</span> 分钟）
                </label>
                <input
                  type="range"
                  min={30}
                  max={180}
                  step={15}
                  value={durationMin}
                  onChange={(e) => setDurationMin(Number(e.target.value))}
                  className="w-full accent-blue-700"
                />
              </div>
            </div>

            {config.llm.customReady && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">命题推理引擎</label>
                <select
                  value={providerChoice}
                  onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                >
                  <option value="auto">
                    自动优选（当前：{config.llm.defaultProvider === 'openai_compatible' ? config.llm.customTextModel : 'Gemini'}）
                  </option>
                  <option value="openai_compatible">
                    第三方接口（{config.llm.customTextModel}）
                  </option>
                  {config.llm.geminiReady && <option value="gemini">Gemini 引擎</option>}
                </select>
              </div>
            )}

            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-blue-700 shrink-0" />
                <div>
                  <div className="text-xs font-medium text-slate-900">开启联网考纲与真题校准</div>
                  <div className="text-xs text-slate-500">
                    结合最新考试大纲与近年命题风向
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={useWeb}
                onChange={(e) => setUseWeb(e.target.checked)}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
            </label>

            {genError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {genError}
              </div>
            )}

            {genMeta && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">
                {genMeta}
              </div>
            )}

            <button
              type="submit"
              disabled={generating}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              {generating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在检索教辅、命题并验算中...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  生成阶段模拟试卷
                </>
              )}
            </button>
          </form>
        </section>
      </div>

      {/* Right Column: Live Exam Paper Preview & Print Export */}
      <div className="lg:col-span-7 space-y-4">
        {/* Paper Toolbar */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            <FileText className="w-4 h-4 text-slate-500 shrink-0" />
            <select
              value={activeExam?.id || ''}
              onChange={(e) => e.target.value && onSelectExam(e.target.value)}
              className="w-full px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
            >
              <option value="" disabled>
                选择历史阶段试卷（共 {exams.length} 份）
              </option>
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  [{ex.subject}] {ex.title}
                </option>
              ))}
            </select>
          </div>

          {activeExam && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowAnswers((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                {showAnswers ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showAnswers ? '隐藏答案' : '显示答案'}
              </button>

              <button
                type="button"
                onClick={handlePrintPdf}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                打印 / 导出 PDF
              </button>

              <button
                type="button"
                onClick={() => onDeleteExam(activeExam.id)}
                title="删除当前试卷"
                className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg border border-slate-200 hover:border-red-200 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Paper Canvas */}
        {activeExam ? (
          <article className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6 print:border-none print:p-0">
            {/* Exam Header */}
            <header className="border-b border-slate-200 pb-5 space-y-2 text-center">
              <div className="text-xs text-slate-500 flex items-center justify-center gap-2">
                <span>{activeExam.subject}</span>
                <span aria-hidden="true">·</span>
                <span>{activeExam.mode}</span>
                <span aria-hidden="true">·</span>
                <span>{activeExam.difficulty}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{activeExam.duration_min} 分钟</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                {activeExam.title}
              </h1>
              <p className="text-xs text-slate-500">
                考查范围：{activeExam.units}
              </p>
            </header>

            {/* Knowledge Self-Assessment Checklist */}
            {Array.isArray(activeExam.knowledge_checklist) &&
              activeExam.knowledge_checklist.length > 0 && (
                <section className="print-avoid-break space-y-2">
                  <h3 className="text-xs font-semibold text-slate-700">
                    卷首 · 单元知识点自评表
                  </h3>
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2 px-3 font-medium">核心考点</th>
                          <th className="py-2 px-3 font-medium">考纲要求</th>
                          <th className="py-2 px-3 font-medium text-right">自评情况</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeExam.knowledge_checklist.map((item, idx) => (
                          <tr key={idx}>
                            <td className="py-2 px-3 text-slate-800 font-medium">{item.topic}</td>
                            <td className="py-2 px-3 text-slate-600">{item.requirement}</td>
                            <td className="py-2 px-3 text-right text-slate-400 font-mono">
                              [ ] 熟练 [ ] 待巩固
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

            {/* Questions Section (Front Paper) */}
            <section className="space-y-6">
              {activeQuestions.map((q) => (
                <div
                  key={q.id}
                  className="print-avoid-break pb-5 border-b border-slate-100 last:border-b-0 space-y-3"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <div className="text-xs text-slate-500 flex items-center gap-2">
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        第 {q.q_num} 题
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{q.q_type}</span>
                      <span aria-hidden="true">·</span>
                      <span>{q.knowledge_point}</span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
                      ({q.score_points} 分)
                    </span>
                  </div>

                  <MathText content={q.stem} className="text-sm" />

                  {Array.isArray(q.options_json) && q.options_json.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 pl-1">
                      {q.options_json.map((opt, idx) => (
                        <div key={idx} className="text-sm text-slate-800">
                          <MathText content={opt} className="text-sm" />
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Space for written answers when printing */}
                  {!Array.isArray(q.options_json) && (
                    <div className="hidden print:block h-28 border border-dashed border-slate-200 rounded" />
                  )}
                </div>
              ))}
            </section>

            {/* Answer & Rubric Section (Isolated on new page in print mode) */}
            {showAnswers && activeQuestions.length > 0 && (
              <section className="print-page-break pt-6 border-t-2 border-slate-200 space-y-5">
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-slate-900">
                    参考答案与采分点解析
                  </h2>
                  <p className="text-xs text-slate-500">
                    {activeExam.title} · 答案解析独立分页区
                  </p>
                </div>

                <div className="space-y-5">
                  {activeQuestions.map((q) => (
                    <div
                      key={`ans-${q.id}`}
                      className="print-avoid-break pb-4 border-b border-slate-100 last:border-b-0 space-y-2"
                    >
                      <div className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                        <span className="font-mono tabular-nums">第 {q.q_num} 题</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-600 font-normal">{q.knowledge_point}</span>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-3 space-y-2 text-sm">
                        <div className="text-xs font-semibold text-blue-800">参考答案</div>
                        <MathText content={q.answer} className="text-sm" />
                      </div>
                      <div className="text-sm text-slate-700 pl-1">
                        <div className="text-xs font-semibold text-slate-600 mb-1">
                          详细解析与采分点
                        </div>
                        <MathText content={q.analysis} className="text-sm text-slate-700" />
                      </div>
                    </div>
                  ))}
                </div>

                {Array.isArray(activeExam.web_sources) && activeExam.web_sources.length > 0 && (
                  <div className="no-print pt-4 border-t border-slate-100 space-y-1.5">
                    <div className="text-xs font-semibold text-slate-600">
                      联网考纲校准参考来源
                    </div>
                    <ul className="space-y-1 text-xs text-blue-700">
                      {activeExam.web_sources
                        .filter((src) => /^https?:\/\//i.test(src.url || ''))
                        .map((src, idx) => (
                          <li key={idx} className="truncate">
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:underline"
                            >
                              {src.title || src.url}
                            </a>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
          </article>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
            <BookOpen className="w-8 h-8 text-slate-300 mx-auto" />
            <h3 className="text-base font-semibold text-slate-900">尚未生成或选择试卷</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              在左侧上传你的电子教辅（可选），设定科目、单元范围与难度后点击「生成阶段模拟试卷」，即可在此处实时预览并导出打印版 PDF。
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
