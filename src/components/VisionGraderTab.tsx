import React, { useEffect, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  FileText,
  FileWarning,
  Loader2,
  Sparkles,
  Upload,
} from 'lucide-react';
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
  onGoToExamTab?: () => void;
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

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

function extractOptionLetter(opt: string, idx: number): string {
  const m = opt.trim().match(/^([A-F])[\.\s、:：)）]/i);
  return m ? m[1].toUpperCase() : OPTION_LETTERS[idx] || String(idx + 1);
}

export const VisionGraderTab: React.FC<VisionGraderTabProps> = ({
  token,
  config,
  exams,
  activeExam,
  activeQuestions,
  onSelectExam,
  onGoToExamTab,
  onGradedSuccess,
}) => {
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>('');
  const [selectedOptionIdx, setSelectedOptionIdx] = useState<number | null>(null);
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
        setSelectedOptionIdx(null);
      }
    } else {
      setSelectedQuestionId('');
      setSelectedOptionIdx(null);
    }
  }, [activeQuestions, selectedQuestionId]);

  const currentQuestion = activeQuestions.find((q) => q.id === selectedQuestionId) || null;

  const handleOptionCardClick = (opt: string, idx: number) => {
    if (selectedOptionIdx === idx) {
      setSelectedOptionIdx(null);
      setAnswerText('');
      return;
    }
    const letter = extractOptionLetter(opt, idx);
    setSelectedOptionIdx(idx);
    setAnswerText(`选择 ${letter}`);
  };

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

  if (exams.length === 0) {
    return (
      <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5 max-w-2xl mx-auto">
        <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
          <FileText className="w-6 h-6" />
        </div>
        <div className="space-y-2">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            还没有可批改的模拟试卷
          </h2>
          <p className="text-xs text-[var(--text-secondary)] leading-[1.75] max-w-md mx-auto">
            先前往「阶段出卷」定制一份模拟卷，即可回到这里按题号提交答案或手写拍照，AI 会自动比对采分点并把未满分错题归档至错题本。
          </p>
        </div>
        {onGoToExamTab && (
          <button
            type="button"
            onClick={onGoToExamTab}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            前往阶段出卷生成试卷
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
      {/* Left: Exam & Question Selector + Text/Photo Answer */}
      <div className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="border-b border-[var(--border-subtle)] pb-4">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            选择题目并提交作答
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
            可直接点击选项卡片、输入解题步骤/代码，或附带拍照上传；未满分题目将自动归档错题本并更新薄弱点记忆
          </p>
        </div>

        <form onSubmit={handleGrade} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">关联试卷</label>
              <select
                value={activeExam?.id || ''}
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedOptionIdx(null);
                    setResult(null);
                    onSelectExam(e.target.value);
                  }
                }}
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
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

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">对应题号</label>
              <select
                value={selectedQuestionId}
                onChange={(e) => {
                  setSelectedQuestionId(e.target.value);
                  setSelectedOptionIdx(null);
                  setResult(null);
                }}
                disabled={activeQuestions.length === 0}
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl disabled:opacity-60"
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
            <div className="p-5 rounded-xl academic-subtle space-y-4">
              <div className="text-xs text-[var(--text-muted)] flex items-center justify-between gap-2">
                <span>
                  第 {currentQuestion.q_num} 题 · {currentQuestion.knowledge_point}
                </span>
                <span className="font-mono tabular-nums shrink-0">
                  满分 {currentQuestion.score_points} 分
                </span>
              </div>
              <MathText content={currentQuestion.stem} className="text-[15px]" />
              {Array.isArray(currentQuestion.options_json) &&
                currentQuestion.options_json.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      点击选项卡片可快速填入作答：
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {currentQuestion.options_json.map((opt, idx) => {
                        const isSelected = selectedOptionIdx === idx;
                        const letter = OPTION_LETTERS[idx] || String(idx + 1);
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => handleOptionCardClick(opt, idx)}
                            aria-pressed={isSelected}
                            className={`group text-left p-3 rounded-xl border transition-all flex items-start gap-2.5 ${
                              isSelected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30 shadow-xs'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <span
                              className={`w-5 h-5 rounded-md text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                                isSelected
                                  ? 'bg-[var(--accent)] text-white'
                                  : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] group-hover:text-[var(--accent-text)]'
                              }`}
                            >
                              {isSelected ? <Check className="w-3 h-3" /> : letter}
                            </span>
                            <div className="flex-1 min-w-0">
                              <MathText content={opt} className="text-xs" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              输入你的作答答案或关键推导步骤
            </label>
            <textarea
              rows={5}
              value={answerText}
              onChange={(e) => {
                setAnswerText(e.target.value);
                if (selectedOptionIdx !== null) setSelectedOptionIdx(null);
              }}
              placeholder="例如：选 B；或者写下关键推导步骤、C/C++ 算法思路、英语翻译/作文段落..."
              className="w-full px-3.5 py-3 text-sm academic-input rounded-xl leading-[1.7]"
            />
          </div>

          {config.llm.customReady && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                {imageBase64 ? '识图与批改引擎' : '批改引擎'}
              </label>
              <select
                value={providerChoice}
                onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
              >
                <option value="auto">
                  默认引擎（
                  {config.llm.defaultProvider === 'openai_compatible'
                    ? imageBase64
                      ? config.llm.customVisionModel || config.llm.customTextModel
                      : config.llm.customTextModel
                    : 'Gemini'}
                  ）
                </option>
                <option value="openai_compatible">
                  {imageBase64
                    ? config.llm.customVisionModel || config.llm.customTextModel
                    : config.llm.customTextModel}
                </option>
                {config.llm.geminiReady && <option value="gemini">Gemini</option>}
              </select>
            </div>
          )}

          <details className="border border-[var(--border-subtle)] rounded-xl p-3.5 bg-[var(--bg-subtle)]">
            <summary className="text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none">
              附带上传手写答题卡照片（可选）
            </summary>
            <div className="mt-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  <Camera className="w-4 h-4 text-[var(--accent-text)]" />
                  手机拍照
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleImagePick}
                    className="hidden"
                  />
                </label>
                <label className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  <Upload className="w-4 h-4 text-[var(--accent-text)]" />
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
                <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-surface)]">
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
                    className="absolute top-2 right-2 px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    移除图片
                  </button>
                </div>
              )}
            </div>
          </details>

          {error && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={grading || !selectedQuestionId || (!answerText.trim() && !imageBase64)}
            className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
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
      <div className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="border-b border-[var(--border-subtle)] pb-4 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              逐步骤采分点批改报告
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              比对标准答案与步骤采分细则，自动识别扣分节点
            </p>
          </div>
          {result && (
            <span className="text-xs text-[var(--text-muted)] px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)]">
              {result.usedProvider}
            </span>
          )}
        </div>

        {result ? (
          <div className="space-y-5 max-w-3xl">
            <div
              className={`p-4 rounded-xl border flex items-center justify-between gap-4 ${
                result.isFullScore
                  ? 'bg-emerald-500/10 border-emerald-500/25'
                  : 'bg-amber-500/10 border-amber-500/25'
              }`}
            >
              <div className="flex items-center gap-3">
                {result.isFullScore ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <FileWarning className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">
                    {result.isFullScore
                      ? '作答完整 · 全部采分点命中'
                      : `已自动归档错题本 · 归因：${result.errorReason}`}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    关联考点：{result.knowledgePoint}
                  </div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
                  {result.score}{' '}
                  <span className="text-sm font-normal text-[var(--text-muted)]">
                    / {result.maxScore}
                  </span>
                </div>
              </div>
            </div>

            {result.recognizedWork && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--text-secondary)]">作答内容摘要</h3>
                <div className="p-4 rounded-xl academic-subtle text-sm">
                  <MathText content={result.recognizedWork} className="text-sm" />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)]">
                逐步骤纠错与采分反馈
              </h3>
              <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm">
                <MathText content={result.stepFeedback} className="text-sm" />
              </div>
            </div>

            {result.pitfallNote && (
              <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  已沉淀避坑笔记（同步至薄弱点记忆）
                </div>
                <MathText
                  content={result.pitfallNote}
                  className="text-xs text-[var(--text-secondary)]"
                />
              </div>
            )}

            {currentQuestion && (
              <details className="pt-3 border-t border-[var(--border-subtle)]">
                <summary className="text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline select-none">
                  查看本题标准参考答案与完整解析
                </summary>
                <div className="mt-3 p-4 rounded-xl academic-subtle space-y-2.5 text-sm">
                  <div className="text-xs font-semibold text-[var(--accent-text)]">参考答案</div>
                  <MathText content={currentQuestion.answer} className="text-sm" />
                  <div className="text-xs font-semibold text-[var(--text-secondary)] pt-2">
                    解析
                  </div>
                  <MathText content={currentQuestion.analysis} className="text-sm" />
                </div>
              </details>
            )}
          </div>
        ) : (
          <div className="py-16 px-4 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
              <Sparkles className="w-6 h-6" />
            </div>
            <div className="space-y-1.5 max-w-sm mx-auto">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                等待提交作答并批改
              </p>
              <p className="text-xs text-[var(--text-muted)] leading-[1.75]">
                在左侧选择试卷题号、点击选项卡片或输入推导步骤后点击「AI 采分点批改」，即可获得逐步骤得分反馈与错题归因。
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
