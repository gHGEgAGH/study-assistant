import React, { useState } from 'react';
import {
  BrainCircuit,
  Camera,
  CheckCircle2,
  Loader2,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  ProviderChoice,
  PublicConfig,
  Subject,
  WeakPointRecord,
  WebSource,
} from '../types';
import { apiFetch } from '../lib/api';
import { compressImageToBase64 } from '../lib/imageUtils';
import { MathText } from './MathText';

interface ReviewAdvisorTabProps {
  token: string;
  config: PublicConfig;
  weakPoints: WeakPointRecord[];
  onRefreshWeakPoints: () => Promise<void>;
}

interface ProblemAnalysisResult {
  analysis: {
    transcribed_problem: string;
    sub_module: string;
    knowledge_point: string;
    difficulty_tag: string;
    solution_steps: string;
    key_takeaways: string;
    pitfall_note: string;
  };
  usedProvider: string;
  localRefsCount: number;
  webSources: WebSource[];
}

interface TargetedReviewResult {
  review: {
    review_title: string;
    lecture_markdown: string;
    verification_quiz: Array<{
      q_num: number;
      knowledge_point: string;
      stem: string;
      options: string[] | null;
      answer: string;
      analysis: string;
    }>;
  };
  webSources: WebSource[];
  usedProvider: string;
}

const SUBJECTS: Subject[] = ['数学一', '英语一', '408'];

export const ReviewAdvisorTab: React.FC<ReviewAdvisorTabProps> = ({
  token,
  config,
  weakPoints,
  onRefreshWeakPoints,
}) => {
  const [subject, setSubject] = useState<Subject>('数学一');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  // Left: External problem states
  const [problemText, setProblemText] = useState('');
  const [imagePreview, setImagePreview] = useState('');
  const [imageBase64, setImageBase64] = useState('');
  const [imageMime, setImageMime] = useState('image/jpeg');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState('');
  const [analysisResult, setAnalysisResult] = useState<ProblemAnalysisResult | null>(null);

  // Right: Weak points & targeted review states
  const [selectedWeakIds, setSelectedWeakIds] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [reviewResult, setReviewResult] = useState<TargetedReviewResult | null>(null);
  const [showQuizAnswers, setShowQuizAnswers] = useState(false);
  const [passingQuiz, setPassingQuiz] = useState(false);
  const [passNotice, setPassNotice] = useState('');

  const subjectWeakPoints = weakPoints.filter((w) => w.subject === subject);

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAnalyzeError('');
    try {
      const compressed = await compressImageToBase64(file);
      setImagePreview(compressed.dataUrl);
      setImageBase64(compressed.base64);
      setImageMime(compressed.mimeType);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      e.target.value = '';
    }
  };

  const handleAnalyzeProblem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!problemText.trim() && !imageBase64) {
      setAnalyzeError('请输入难题题干或上传习题截图。');
      return;
    }

    setAnalyzing(true);
    setAnalyzeError('');
    setAnalysisResult(null);

    try {
      const res = await apiFetch<ProblemAnalysisResult>(
        '/api/advisor/analyze-problem',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            subject,
            problemText: problemText.trim() || undefined,
            imageBase64: imageBase64 || undefined,
            mimeType: imageBase64 ? imageMime : undefined,
            providerChoice,
          }),
        }
      );
      setAnalysisResult(res);
      await onRefreshWeakPoints();
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : '外部难题分析失败');
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleWeakId = (id: string) => {
    setSelectedWeakIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleGenerateTargetedReview = async () => {
    if (selectedWeakIds.length === 0) return;
    setReviewing(true);
    setReviewError('');
    setReviewResult(null);
    setShowQuizAnswers(false);
    setPassNotice('');

    try {
      const res = await apiFetch<TargetedReviewResult>(
        '/api/advisor/targeted-review',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            subject,
            weakPointIds: selectedWeakIds,
            providerChoice,
          }),
        }
      );
      setReviewResult(res);
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : '生成串讲与验收微测验失败');
    } finally {
      setReviewing(false);
    }
  };

  const handlePassVerification = async () => {
    if (selectedWeakIds.length === 0) return;
    setPassingQuiz(true);
    try {
      await apiFetch('/api/weak-points/pass-verification', token, {
        method: 'POST',
        body: JSON.stringify({ weakPointIds: selectedWeakIds }),
      });
      setPassNotice('已验收过关！对应薄弱点掌握度评分已上调 +25 分。');
      setSelectedWeakIds([]);
      await onRefreshWeakPoints();
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : '更新掌握度失败');
    } finally {
      setPassingQuiz(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Subject Top Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {SUBJECTS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setSubject(s);
                setSelectedWeakIds([]);
                setReviewResult(null);
                setAnalysisResult(null);
              }}
              className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subject === s
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span>
            「{subject}」已记录{' '}
            <strong className="font-mono tabular-nums text-slate-900">
              {subjectWeakPoints.length}
            </strong>{' '}
            个核心薄弱点
          </span>
          {config.llm.customReady && (
            <select
              value={providerChoice}
              onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none"
            >
              <option value="auto">默认推理引擎</option>
              <option value="openai_compatible">{config.llm.customTextModel}</option>
              {config.llm.geminiReady && <option value="gemini">Gemini</option>}
            </select>
          )}
        </div>
      </div>

      {/* Two-column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: External Problem Dissection */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              01. 外部难题联合剖析（本地教辅 + 联网）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              遇到 1000 题 / 王道习题 / 真题疑难点随时粘贴或拍照，AI 自动翻书联网讲解并记住弱点
            </p>
          </div>

          <form onSubmit={handleAnalyzeProblem} className="space-y-4">
            <textarea
              rows={4}
              value={problemText}
              onChange={(e) => setProblemText(e.target.value)}
              placeholder={`在此粘贴【${subject}】外部难题题干或卡壳思路（也可直接下方拍照/上传习题截图）...`}
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
            />

            <div className="grid grid-cols-2 gap-3">
              <label className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer transition-colors">
                <Camera className="w-4 h-4 text-blue-700" />
                拍题上传
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleImagePick}
                  className="hidden"
                />
              </label>
              <label className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer transition-colors">
                <Upload className="w-4 h-4 text-blue-700" />
                上传习题截图
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleImagePick}
                  className="hidden"
                />
              </label>
            </div>

            {imagePreview && (
              <div className="relative border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                <img
                  src={imagePreview}
                  alt="外部难题截图"
                  className="w-full max-h-52 object-contain mx-auto"
                />
                <button
                  type="button"
                  onClick={() => {
                    setImagePreview('');
                    setImageBase64('');
                  }}
                  className="absolute top-2 right-2 px-2 py-1 text-xs bg-white/90 border border-slate-200 rounded text-slate-700 hover:bg-white"
                >
                  清除截图
                </button>
              </div>
            )}

            {analyzeError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {analyzeError}
              </div>
            )}

            <button
              type="submit"
              disabled={analyzing}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
            >
              {analyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在检索讲义与联网深度剖析...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  联合剖析并记入薄弱点
                </>
              )}
            </button>
          </form>

          {analysisResult && (
            <div className="pt-4 border-t border-slate-200 space-y-4">
              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-900">
                  {analysisResult.analysis.sub_module}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-blue-700 font-medium">
                  考点：{analysisResult.analysis.knowledge_point}
                </span>
                <span aria-hidden="true">·</span>
                <span>匹配本地讲义 {analysisResult.localRefsCount} 段</span>
              </div>

              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-xs font-semibold text-slate-700">题目还原</div>
                <MathText
                  content={analysisResult.analysis.transcribed_problem}
                  className="text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">分步拆解与思路切入</div>
                <MathText
                  content={analysisResult.analysis.solution_steps}
                  className="text-sm"
                />
              </div>

              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1">
                <div className="text-xs font-semibold text-amber-900">
                  已记忆避坑笔记
                </div>
                <MathText
                  content={analysisResult.analysis.pitfall_note}
                  className="text-xs text-amber-900"
                />
              </div>

              {analysisResult.webSources.length > 0 && (
                <div className="space-y-1 text-xs text-slate-500">
                  <div className="font-semibold text-slate-600">联网参考来源</div>
                  <ul className="space-y-1 text-blue-700">
                    {analysisResult.webSources
                      .filter((s) => /^https?:\/\//i.test(s.url || ''))
                      .map((s, idx) => (
                        <li key={idx} className="truncate">
                          <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                            {s.title || s.url}
                          </a>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Weak Points Memory Dashboard & Targeted Verification */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="border-b border-slate-100 pb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                02. 分科薄弱点画像与验收闭环
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                按掌握度由低到高排序；勾选薄弱点一键生成“专题串讲 + 验收微测验”
              </p>
            </div>
            <button
              type="button"
              disabled={selectedWeakIds.length === 0 || reviewing}
              onClick={handleGenerateTargetedReview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {reviewing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  生成中...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  生成串讲 + 验收（{selectedWeakIds.length}）
                </>
              )}
            </button>
          </div>

          {reviewError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {reviewError}
            </div>
          )}
          {passNotice && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {passNotice}
            </div>
          )}

          {subjectWeakPoints.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <BrainCircuit className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                「{subject}」暂无记录的薄弱点
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                通过「拍照批改」失分记录或左侧「外部难题剖析」，系统会自动持续沉淀并归纳你的高频漏洞。
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
              {subjectWeakPoints.map((wp) => {
                const checked = selectedWeakIds.includes(wp.id);
                const masteryColor =
                  wp.mastery_score >= 75
                    ? 'text-emerald-700'
                    : wp.mastery_score >= 45
                    ? 'text-amber-700'
                    : 'text-red-700';
                return (
                  <label
                    key={wp.id}
                    className={`block p-3.5 rounded-lg border cursor-pointer transition-colors ${
                      checked
                        ? 'border-blue-700 bg-blue-50/40'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleWeakId(wp.id)}
                        className="mt-1 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {wp.knowledge_point}
                          </span>
                          <span className={`text-xs font-mono tabular-nums font-semibold shrink-0 ${masteryColor}`}>
                            掌握度 {wp.mastery_score}/100
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 flex items-center gap-2">
                          <span>{wp.sub_module}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            暴露 {wp.hit_count} 次
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed">
                          {wp.ai_summary}
                        </p>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {/* Targeted Review Lecture + Verification Micro-Quiz */}
          {reviewResult && (
            <div className="pt-4 border-t border-slate-200 space-y-4">
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900">
                  {reviewResult.review.review_title}
                </h3>
                <p className="text-xs text-slate-500">
                  专属漏洞串讲笔记与定点验收微测验（{reviewResult.usedProvider}）
                </p>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <MathText
                  content={reviewResult.review.lecture_markdown}
                  className="text-sm"
                />
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-900">
                    验收微测验（{reviewResult.review.verification_quiz.length} 题）
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowQuizAnswers((v) => !v)}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    {showQuizAnswers ? '收起答案与解析' : '核对答案与解析'}
                  </button>
                </div>

                {reviewResult.review.verification_quiz.map((q) => (
                  <div
                    key={q.q_num}
                    className="p-3.5 rounded-lg border border-slate-200 space-y-2"
                  >
                    <div className="text-xs text-slate-500">
                      验收第 {q.q_num} 题 · {q.knowledge_point}
                    </div>
                    <MathText content={q.stem} className="text-sm" />
                    {Array.isArray(q.options) && q.options.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-700">
                        {q.options.map((o, idx) => (
                          <MathText key={idx} content={o} className="text-xs" />
                        ))}
                      </div>
                    )}
                    {showQuizAnswers && (
                      <div className="mt-2 pt-2 border-t border-slate-100 space-y-1 text-xs">
                        <div className="font-semibold text-emerald-700">
                          答案：<MathText content={q.answer} className="inline text-xs" />
                        </div>
                        <MathText content={q.analysis} className="text-xs text-slate-600" />
                      </div>
                    )}
                  </div>
                ))}

                <button
                  type="button"
                  disabled={passingQuiz}
                  onClick={handlePassVerification}
                  className="w-full py-2.5 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {passingQuiz ? '更新掌握度中...' : '确认已完成验收并上调掌握度'}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
