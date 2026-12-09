import React, { useEffect, useState } from 'react';
import { Camera, CheckCircle2, FileWarning, Loader2, Sparkles, Upload } from 'lucide-react';
import { ExamRecord, ProviderChoice, PublicConfig, QuestionRecord } from '../types';
import { apiFetch } from '../lib/api';
import { compressImageToBase64 } from '../lib/imageUtils';
import { MathText } from './MathText';

interface VisionGraderTabProps {
  token: string;
  config: PublicConfig;
  exams: ExamRecord[];
  activeExam: ExamRecord | null;
  activeQuestions: QuestionRecord[];
  onSelectExam: (examId: string) => Promise<void>;
  onGradedSuccess: () => Promise<void>;
}

interface GradeResult {
  score: number;
  maxScore: number;
  isFullScore: boolean;
  recognizedWork: string;
  stepFeedback: string;
  errorReason: string;
  knowledgePoint: string;
  pitfallNote: string;
  usedProvider: string;
  archivedWrongQuestion: unknown;
}

export const VisionGraderTab: React.FC<VisionGraderTabProps> = ({
  token,
  config,
  exams,
  activeExam,
  activeQuestions,
  onSelectExam,
  onGradedSuccess,
}) => {
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>('');
  const [answerText, setAnswerText] = useState<string>('');
  const [imagePreview, setImagePreview] = useState<string>('');
  const [imageBase64, setImageBase64] = useState<string>('');
  const [imageMime, setImageMime] = useState<string>('image/jpeg');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');
  const [grading, setGrading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GradeResult | null>(null);

  useEffect(() => {
    if (activeQuestions.length > 0) {
      const exists = activeQuestions.some((q) => q.id === selectedQuestionId);
      if (!exists) {
        setSelectedQuestionId(activeQuestions[0].id);
      }
    } else {
      setSelectedQuestionId('');
    }
  }, [activeQuestions, selectedQuestionId]);

  const currentQuestion = activeQuestions.find((q) => q.id === selectedQuestionId) || null;

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setResult(null);

    try {
      const compressed = await compressImageToBase64(file);
      setImagePreview(compressed.dataUrl);
      setImageBase64(compressed.base64);
      setImageMime(compressed.mimeType);
    } catch (err) {
      setError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      e.target.value = '';
    }
  };

  const handleGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedQuestionId) {
      setError('请先选择要批改的题目。');
      return;
    }
    if (!answerText.trim() && !imageBase64) {
      setError('请输入你的作答答案或解题步骤，或附加作答照片。');
      return;
    }

    setGrading(true);
    setError('');
    setResult(null);

    try {
      const res = await apiFetch<GradeResult>('/api/grade', token, {
        method: 'POST',
        body: JSON.stringify({
          questionId: selectedQuestionId,
          answerText: answerText.trim() || undefined,
          imageBase64: imageBase64 || undefined,
          mimeType: imageBase64 ? imageMime : undefined,
          providerChoice,
        }),
      });
      setResult(res);
      await onGradedSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 批改失败');
    } finally {
      setGrading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Exam & Question Selector + Text/Photo Answer */}
      <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-base font-semibold text-slate-900">
            选择题目并提交作答
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            可直接输入解题步骤、代码或选项进行批改；未满分题目将自动归档错题本并更新薄弱点记忆
          </p>
        </div>

        <form onSubmit={handleGrade} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">关联试卷</label>
              <select
                value={activeExam?.id || ''}
                onChange={(e) => e.target.value && onSelectExam(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              >
                <option value="" disabled>
                  请选择试卷
                </option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    [{ex.subject}] {ex.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">对应题号</label>
              <select
                value={selectedQuestionId}
                onChange={(e) => {
                  setSelectedQuestionId(e.target.value);
                  setResult(null);
                }}
                disabled={activeQuestions.length === 0}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700 disabled:bg-slate-50"
              >
                {activeQuestions.length === 0 ? (
                  <option value="">请先选择含题目的试卷</option>
                ) : (
                  activeQuestions.map((q) => (
                    <option key={q.id} value={q.id}>
                      第 {q.q_num} 题 · {q.q_type}（{q.score_points}分）
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {currentQuestion && (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <div className="text-xs text-slate-500 flex items-center justify-between">
                <span>
                  第 {currentQuestion.q_num} 题 · {currentQuestion.knowledge_point}
                </span>
                <span className="font-mono tabular-nums">满分 {currentQuestion.score_points} 分</span>
              </div>
              <MathText content={currentQuestion.stem} className="text-sm" />
              {Array.isArray(currentQuestion.options_json) &&
                currentQuestion.options_json.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 text-xs text-slate-700">
                    {currentQuestion.options_json.map((opt, idx) => (
                      <MathText key={idx} content={opt} className="text-xs" />
                    ))}
                  </div>
                )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-700">
              输入你的作答答案或关键推导步骤
            </label>
            <textarea
              rows={5}
              value={answerText}
              onChange={(e) => setAnswerText(e.target.value)}
              placeholder="例如：选 B；或者写下关键推导步骤、C/C++ 算法思路、英语翻译/作文段落..."
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
            />
          </div>

          {config.llm.customReady && !imageBase64 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">批改引擎</label>
              <select
                value={providerChoice}
                onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              >
                <option value="auto">
                  默认引擎（{config.llm.defaultProvider === 'openai_compatible' ? config.llm.customTextModel : 'Gemini'}）
                </option>
                <option value="openai_compatible">{config.llm.customTextModel}</option>
                {config.llm.geminiReady && <option value="gemini">Gemini</option>}
              </select>
            </div>
          )}

          <details className="border border-slate-200 rounded-lg p-3 bg-slate-50/60">
            <summary className="text-xs font-medium text-slate-700 cursor-pointer">
              附带上传手写答题卡照片（可选）
            </summary>
            <div className="mt-3 space-y-2">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer transition-colors">
                  <Camera className="w-4 h-4 text-blue-700" />
                  手机拍照
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleImagePick}
                    className="hidden"
                  />
                </label>
                <label className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer transition-colors">
                  <Upload className="w-4 h-4 text-blue-700" />
                  选择图片
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImagePick}
                    className="hidden"
                  />
                </label>
              </div>

              {imagePreview && (
                <div className="relative border border-slate-200 rounded-lg overflow-hidden bg-white">
                  <img
                    src={imagePreview}
                    alt="手写答卷预览"
                    className="w-full max-h-60 object-contain mx-auto"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setImagePreview('');
                      setImageBase64('');
                    }}
                    className="absolute top-2 right-2 px-2 py-1 text-xs bg-white/90 border border-slate-200 rounded text-slate-700"
                  >
                    移除图片
                  </button>
                </div>
              )}
            </div>
          </details>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={grading || !selectedQuestionId || (!answerText.trim() && !imageBase64)}
            className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
          >
            {grading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                AI 逐步骤判分中...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                AI 采分点批改
              </>
            )}
          </button>
        </form>
      </div>

      {/* Right: AI Rubric Feedback Panel */}
      <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              逐步骤采分点批改报告
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              比对标准答案与步骤采分细则，自动识别扣分节点
            </p>
          </div>
          {result && (
            <span className="text-xs text-slate-500">{result.usedProvider}</span>
          )}
        </div>

        {result ? (
          <div className="space-y-5">
            <div
              className={`p-4 rounded-lg border flex items-center justify-between gap-4 ${
                result.isFullScore
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-amber-50 border-amber-200'
              }`}
            >
              <div className="flex items-center gap-3">
                {result.isFullScore ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                ) : (
                  <FileWarning className="w-6 h-6 text-amber-700 shrink-0" />
                )}
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    {result.isFullScore
                      ? '作答完整 · 全部采分点命中'
                      : `已自动归档错题本 · 归因：${result.errorReason}`}
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">
                    关联考点：{result.knowledgePoint}
                  </div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {result.score}{' '}
                  <span className="text-sm font-normal text-slate-500">/ {result.maxScore}</span>
                </div>
              </div>
            </div>

            {result.recognizedWork && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-slate-700">作答内容摘要</h3>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm">
                  <MathText content={result.recognizedWork} className="text-sm" />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-700">逐步骤纠错与采分反馈</h3>
              <div className="p-3.5 rounded-lg border border-slate-200 text-sm">
                <MathText content={result.stepFeedback} className="text-sm" />
              </div>
            </div>

            {result.pitfallNote && (
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-xs font-semibold text-slate-700">
                  已沉淀避坑笔记（同步至薄弱点记忆）
                </div>
                <MathText content={result.pitfallNote} className="text-xs text-slate-700" />
              </div>
            )}

            {currentQuestion && (
              <details className="pt-2 border-t border-slate-100">
                <summary className="text-xs font-medium text-blue-700 cursor-pointer hover:underline">
                  查看本题标准参考答案与完整解析
                </summary>
                <div className="mt-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-sm">
                  <div className="text-xs font-semibold text-slate-700">参考答案</div>
                  <MathText content={currentQuestion.answer} className="text-sm" />
                  <div className="text-xs font-semibold text-slate-700 pt-2">解析</div>
                  <MathText content={currentQuestion.analysis} className="text-sm" />
                </div>
              </details>
            )}
          </div>
        ) : (
          <div className="py-16 text-center space-y-2">
            <Sparkles className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-700">等待批改结果</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              在左侧选择试卷题号并输入你的答案或关键步骤，系统将按考研标准采分点逐行批改，未满分自动记入错题本。
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
