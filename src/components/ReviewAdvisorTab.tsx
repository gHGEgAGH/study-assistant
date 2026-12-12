import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BrainCircuit,
  Camera,
  Check,
  CheckCircle2,
  Crop,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AdvisorAnalyzePayload,
  GlobalAdvisorTask,
  GlobalTargetedReviewTask,
  ProviderChoice,
  PublicConfig,
  Subject,
  TargetedReviewPayload,
  WeakPointRecord,
} from '../types';
import { apiFetch } from '../lib/api';
import { compressImageToBase64 } from '../lib/imageUtils';
import { MathText } from './MathText';
import { ImageCropperModal } from './ImageCropperModal';
import { VoiceInputControl } from './VoiceInputControl';

interface ReviewAdvisorTabProps {
  token: string;
  config: PublicConfig;
  weakPoints: WeakPointRecord[];
  advisorTask: GlobalAdvisorTask | null;
  targetedReviewTask: GlobalTargetedReviewTask | null;
  reviewLectureJumpSeq: number;
  onStartAnalyzeProblem: (payload: AdvisorAnalyzePayload) => Promise<void>;
  onCancelAnalyzeProblem: () => void;
  onRetryAnalyzeProblem: () => void;
  onDismissAdvisorTask: () => void;
  onStartTargetedReview: (payload: TargetedReviewPayload) => Promise<void>;
  onCancelTargetedReview: () => void;
  onRetryTargetedReview: () => void;
  onDismissTargetedReview: () => void;
  onRefreshWeakPoints: () => Promise<void>;
}

const ADVISOR_DRAFT_KEY = 'day_in_day_out_advisor_draft_v1';
const SUBJECTS: Subject[] = ['数学一', '英语一', '408'];
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

function readAdvisorDraft(): {
  subject?: Subject;
  problemText?: string;
  imagePreview?: string;
  imageBase64?: string;
  imageMime?: string;
  selectedWeakIds?: string[];
  updatedAt?: number;
} {
  try {
    const raw = sessionStorage.getItem(ADVISOR_DRAFT_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export const ReviewAdvisorTab: React.FC<ReviewAdvisorTabProps> = ({
  token,
  config,
  weakPoints,
  advisorTask,
  targetedReviewTask,
  reviewLectureJumpSeq,
  onStartAnalyzeProblem,
  onCancelAnalyzeProblem,
  onRetryAnalyzeProblem,
  onDismissAdvisorTask,
  onStartTargetedReview,
  onCancelTargetedReview,
  onRetryTargetedReview,
  onDismissTargetedReview,
  onRefreshWeakPoints,
}) => {
  const initialDraft = useRef(readAdvisorDraft());
  const [subject, setSubject] = useState<Subject>(initialDraft.current.subject || '数学一');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  // Left: External problem, image cropper & draft states
  const [problemText, setProblemText] = useState(initialDraft.current.problemText || '');
  const [imagePreview, setImagePreview] = useState(initialDraft.current.imagePreview || '');
  const [imageBase64, setImageBase64] = useState(initialDraft.current.imageBase64 || '');
  const [imageMime, setImageMime] = useState(initialDraft.current.imageMime || 'image/jpeg');
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [lastRawImageFile, setLastRawImageFile] = useState<File | null>(null);
  const [compressingImage, setCompressingImage] = useState(false);
  const [localFormError, setLocalFormError] = useState('');
  const [highlightResult, setHighlightResult] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(
    initialDraft.current.updatedAt || null
  );

  const analysisResultRef = useRef<HTMLDivElement>(null);
  const lectureResultRef = useRef<HTMLDivElement>(null);
  const lastCompletedAtRef = useRef<number | undefined>(undefined);
  const lastLectureCompletedAtRef = useRef<number | undefined>(undefined);

  // Right: Weak points & background targeted review states
  const [selectedWeakIds, setSelectedWeakIds] = useState<string[]>(
    Array.isArray(initialDraft.current.selectedWeakIds)
      ? initialDraft.current.selectedWeakIds
      : []
  );
  const [localReviewError, setLocalReviewError] = useState('');
  const [selectedQuizOptions, setSelectedQuizOptions] = useState<Record<number, number>>({});
  const [showQuizAnswers, setShowQuizAnswers] = useState(false);
  const [passingQuiz, setPassingQuiz] = useState(false);
  const [passNotice, setPassNotice] = useState('');
  const [highlightLecture, setHighlightLecture] = useState(false);

  const analyzing = advisorTask?.status === 'running';
  const analysisResult =
    advisorTask?.status === 'done' && advisorTask.result ? advisorTask.result : null;
  const reviewing = targetedReviewTask?.status === 'running';
  const reviewResult =
    targetedReviewTask?.status === 'done' && targetedReviewTask.result
      ? targetedReviewTask.result
      : null;
  const reviewError =
    localReviewError ||
    (targetedReviewTask?.status === 'error'
      ? targetedReviewTask.error || '生成串讲与微测验失败'
      : '');
  const subjectWeakPoints = weakPoints.filter((w) => w.subject === subject);
  const hasAnyDraft = Boolean(problemText.trim() || imageBase64);

  // Auto-persist text, image, subject, and selectedWeakIds draft to sessionStorage
  useEffect(() => {
    const now = Date.now();
    try {
      sessionStorage.setItem(
        ADVISOR_DRAFT_KEY,
        JSON.stringify({
          subject,
          problemText,
          imagePreview,
          imageBase64,
          imageMime,
          selectedWeakIds,
          updatedAt: now,
        })
      );
      if (problemText.trim() || imageBase64 || selectedWeakIds.length > 0) {
        setDraftSavedAt(now);
      }
    } catch {
      try {
        sessionStorage.setItem(
          ADVISOR_DRAFT_KEY,
          JSON.stringify({ subject, problemText, selectedWeakIds, updatedAt: now })
        );
        if (problemText.trim() || selectedWeakIds.length > 0) {
          setDraftSavedAt(now);
        }
      } catch {
        // Ignore quota error
      }
    }
  }, [subject, problemText, imagePreview, imageBase64, imageMime, selectedWeakIds]);

  // Clear submitted problem draft once external problem analysis succeeds
  useEffect(() => {
    if (
      advisorTask?.status === 'done' &&
      advisorTask.completedAt &&
      advisorTask.completedAt !== lastCompletedAtRef.current
    ) {
      lastCompletedAtRef.current = advisorTask.completedAt;
      setProblemText('');
      setImagePreview('');
      setImageBase64('');
      setLastRawImageFile(null);
      setDraftSavedAt(null);
      setHighlightResult(true);
      requestAnimationFrame(() => {
        analysisResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      const timer = setTimeout(() => setHighlightResult(false), 3200);
      return () => clearTimeout(timer);
    }
  }, [advisorTask?.status, advisorTask?.completedAt]);

  // Scroll & highlight targeted review lecture when background job finishes or user clicks toast CTA
  useEffect(() => {
    if (!reviewResult) return;
    const completedAt = targetedReviewTask?.completedAt;
    const isFreshCompletion =
      completedAt && completedAt !== lastLectureCompletedAtRef.current;
    if (isFreshCompletion) {
      lastLectureCompletedAtRef.current = completedAt;
    }
    if (isFreshCompletion || reviewLectureJumpSeq > 0) {
      setHighlightLecture(true);
      requestAnimationFrame(() => {
        lectureResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      const timer = setTimeout(() => setHighlightLecture(false), 3200);
      return () => clearTimeout(timer);
    }
  }, [reviewResult, targetedReviewTask?.completedAt, reviewLectureJumpSeq]);

  const handleAppendTranscript = (spokenText: string) => {
    const cleaned = spokenText.trim();
    if (!cleaned) return;
    setProblemText((prev) => {
      if (!prev.trim()) return cleaned;
      const sep = /[\s，。！？；：、\n]$/.test(prev) ? '' : ' ';
      return `${prev}${sep}${cleaned}`;
    });
  };

  const handleClearDraft = () => {
    setProblemText('');
    setImagePreview('');
    setImageBase64('');
    setLastRawImageFile(null);
    setLocalFormError('');
    setDraftSavedAt(null);
    try {
      sessionStorage.setItem(
        ADVISOR_DRAFT_KEY,
        JSON.stringify({ subject, selectedWeakIds })
      );
    } catch {
      // Ignore storage error
    }
  };

  const processImageFile = async (targetFile: File) => {
    setPendingCropFile(null);
    setLocalFormError('');
    setCompressingImage(true);
    try {
      const compressed = await compressImageToBase64(targetFile);
      setImagePreview(compressed.dataUrl);
      setImageBase64(compressed.base64);
      setImageMime(compressed.mimeType);
    } catch (err) {
      setLocalFormError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setCompressingImage(false);
    }
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalFormError('');
    setLastRawImageFile(file);
    setPendingCropFile(file);
  };

  const handleAnalyzeProblem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!problemText.trim() && !imageBase64) {
      setLocalFormError('请输入难题题干或上传习题截图。');
      return;
    }
    setLocalFormError('');
    await onStartAnalyzeProblem({
      subject,
      problemText: problemText.trim() || undefined,
      imageBase64: imageBase64 || undefined,
      mimeType: imageBase64 ? imageMime : undefined,
      providerChoice,
    });
  };

  const toggleWeakId = (id: string) => {
    setSelectedWeakIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleQuizOption = (qNum: number, idx: number) => {
    setSelectedQuizOptions((prev) => {
      if (prev[qNum] === idx) {
        const next = { ...prev };
        delete next[qNum];
        return next;
      }
      return { ...prev, [qNum]: idx };
    });
  };

  const handleGenerateTargetedReview = async () => {
    if (selectedWeakIds.length === 0) return;
    setLocalReviewError('');
    setSelectedQuizOptions({});
    setShowQuizAnswers(false);
    setPassNotice('');

    await onStartTargetedReview({
      subject,
      weakPointIds: selectedWeakIds,
      providerChoice,
    });
  };

  const handlePassVerification = async () => {
    if (selectedWeakIds.length === 0) return;
    setPassingQuiz(true);
    setLocalReviewError('');
    try {
      await apiFetch('/api/weak-points/pass-verification', token, {
        method: 'POST',
        body: JSON.stringify({ weakPointIds: selectedWeakIds }),
      });
      setPassNotice('已验收过关！对应薄弱点掌握度评分已上调 +25 分。');
      setSelectedWeakIds([]);
      await onRefreshWeakPoints();
    } catch (err) {
      setLocalReviewError(err instanceof Error ? err.message : '更新掌握度失败');
    } finally {
      setPassingQuiz(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Subject Top Switcher */}
      <div className="academic-card rounded-2xl p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
          {SUBJECTS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setSubject(s);
                setSelectedWeakIds([]);
                setSelectedQuizOptions({});
              }}
              className={`px-4 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                subject === s
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
          <span>
            「{subject}」已记录{' '}
            <strong className="font-mono tabular-nums text-[var(--text-primary)]">
              {subjectWeakPoints.length}
            </strong>{' '}
            个核心薄弱点
          </span>
          {config.llm.customReady && (
            <select
              value={providerChoice}
              onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
              className="px-3 py-1.5 text-xs academic-input rounded-xl"
            >
              <option value="auto">默认推理引擎</option>
              <option value="openai_compatible">{config.llm.customTextModel}</option>
              {config.llm.geminiReady && <option value="gemini">Gemini</option>}
            </select>
          )}
        </div>
      </div>

      {/* Two-column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: External Problem Dissection */}
        <section className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              01. 外部难题联合剖析（本地教辅 + 联网）
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              遇到 1000 题 / 王道习题 / 真题疑难点随时粘贴或拍照，AI 自动翻书联网讲解并记住弱点
            </p>
          </div>

          <form onSubmit={handleAnalyzeProblem} className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  难题题干 / 思路描述（支持打字、语音听写/云转写或下方裁切拍图）
                </label>
                {hasAnyDraft && (
                  <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    {draftSavedAt && <span>草稿已自动暂存</span>}
                    <button
                      type="button"
                      onClick={handleClearDraft}
                      disabled={analyzing}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 dark:hover:text-red-400 font-medium"
                    >
                      <Trash2 className="w-3 h-3" />
                      清空草稿
                    </button>
                  </div>
                )}
              </div>

              <VoiceInputControl
                token={token}
                subjectHint={subject}
                disabled={analyzing}
                onTranscript={handleAppendTranscript}
              />

              <textarea
                rows={4}
                value={problemText}
                onChange={(e) => setProblemText(e.target.value)}
                placeholder={`在此粘贴或口述【${subject}】外部难题题干与卡壳思路（也可直接下方拍照/上传习题截图）...`}
                className="w-full px-3.5 py-3 text-sm academic-input rounded-xl leading-[1.7]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                {compressingImage ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)]" />
                ) : (
                  <Camera className="w-4 h-4 text-[var(--accent-text)]" />
                )}
                {compressingImage ? '压缩处理中...' : '拍题并裁切'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={compressingImage || analyzing}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
              <label className="relative flex items-center justify-center gap-2 min-h-[44px] py-2.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                <Upload className="w-4 h-4 text-[var(--accent-text)]" />
                相册选图裁切
                <input
                  type="file"
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  disabled={compressingImage || analyzing}
                  onChange={handleImagePick}
                  className="sr-only"
                />
              </label>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              选图后可交互式框选单道题干再识图（也可跳过裁切直接使用原图）；当前识图引擎：
              <span className="font-medium text-[var(--text-secondary)]">
                {providerChoice === 'gemini'
                  ? 'Gemini Vision'
                  : providerChoice === 'openai_compatible'
                  ? config.llm.customVisionModel || config.llm.customTextModel
                  : config.llm.defaultProvider === 'openai_compatible'
                  ? `${config.llm.customVisionModel || config.llm.customTextModel}（不支持视觉时自动回退 Gemini）`
                  : 'Gemini Vision'}
              </span>
            </p>

            {imagePreview && (
              <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-subtle)]">
                <img
                  src={imagePreview}
                  alt="外部难题截图"
                  className="w-full max-h-52 object-contain mx-auto"
                />
                <div className="absolute top-2 right-2 flex items-center gap-1.5">
                  {lastRawImageFile && (
                    <button
                      type="button"
                      onClick={() => setPendingCropFile(lastRawImageFile)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Crop className="w-3 h-3" />
                      重新裁切
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setImagePreview('');
                      setImageBase64('');
                      setLastRawImageFile(null);
                    }}
                    className="px-2.5 py-1 text-xs bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    清除截图
                  </button>
                </div>
              </div>
            )}

            {localFormError && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                {localFormError}
              </div>
            )}

            {/* Step-by-Step Progress Stepper during Waiting */}
            {advisorTask && advisorTask.status === 'running' && (
              <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--accent-text)] flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    {advisorTask.stageLabel}
                  </span>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                      {advisorTask.pct}%
                    </span>
                    <button
                      type="button"
                      onClick={onCancelAnalyzeProblem}
                      className="text-red-600 dark:text-red-400 hover:underline font-medium"
                    >
                      取消剖析
                    </button>
                  </div>
                </div>

                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                    style={{ width: `${Math.max(8, advisorTask.pct)}%` }}
                  />
                </div>

                <div className="grid grid-cols-4 gap-1.5 text-[10px] text-center">
                  {[
                    '上传中',
                    advisorTask.hasImage ? '识别题干' : '解析题干',
                    '检索联网分析',
                    '写入薄弱点',
                  ].map((stepLabel, idx) => (
                    <div
                      key={stepLabel}
                      className={`py-1 px-1 rounded-md transition-colors ${
                        advisorTask.stepIndex === idx
                          ? 'bg-[var(--accent)] text-white font-semibold'
                          : advisorTask.stepIndex > idx
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      }`}
                    >
                      {idx + 1}. {stepLabel}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Cancelled or Failed Banner with Clear Cause & One-Click Retry */}
            {advisorTask && (advisorTask.status === 'error' || advisorTask.status === 'cancelled') && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span className="leading-relaxed">
                    {advisorTask.status === 'cancelled'
                      ? '已取消本次题目剖析。题目与截图已保留，可随时重试。'
                      : `分析失败：${advisorTask.error || '服务响应异常，请重试。'}`}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {advisorTask.lastPayload && (
                    <button
                      type="button"
                      onClick={onRetryAnalyzeProblem}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/30 font-medium hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="w-3 h-3" />
                      一键重试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissAdvisorTask}
                    aria-label="关闭错误提示"
                    className="p-1 hover:opacity-75"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={analyzing}
              className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
            >
              {analyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {advisorTask?.stageLabel || '正在检索讲义与联网深度剖析...'}（{advisorTask?.pct ?? 15}%）
                  </span>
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
            <div
              ref={analysisResultRef}
              className={`pt-5 border-t border-[var(--border-subtle)] space-y-4 max-w-3xl rounded-2xl transition-all duration-500 ${
                highlightResult
                  ? 'ring-2 ring-[var(--accent)] bg-[var(--accent-soft)]/30 p-4'
                  : ''
              }`}
            >
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  剖析已完成并写入「{analysisResult.analysis.sub_module}」薄弱点记忆！
                </span>
                <button
                  type="button"
                  onClick={onDismissAdvisorTask}
                  aria-label="关闭完成条"
                  className="hover:opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  {analysisResult.analysis.sub_module}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--accent-text)] font-medium">
                  考点：{analysisResult.analysis.knowledge_point}
                </span>
                <span aria-hidden="true">·</span>
                <span>匹配本地讲义 {analysisResult.localRefsCount} 段</span>
              </div>

              <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">题目还原</div>
                <MathText
                  content={analysisResult.analysis.transcribed_problem}
                  className="text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  分步拆解与思路切入
                </div>
                <MathText
                  content={analysisResult.analysis.solution_steps}
                  className="text-sm"
                />
              </div>

              <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-1.5">
                <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                  已记忆避坑笔记
                </div>
                <MathText
                  content={analysisResult.analysis.pitfall_note}
                  className="text-xs text-amber-900 dark:text-amber-200"
                />
              </div>

              {analysisResult.webSources.length > 0 && (
                <div className="space-y-1.5 text-xs text-[var(--text-muted)]">
                  <div className="font-semibold text-[var(--text-secondary)]">联网参考来源</div>
                  <ul className="space-y-1 text-[var(--accent-text)]">
                    {analysisResult.webSources
                      .filter((s) => /^https?:\/\//i.test(s.url || ''))
                      .map((s, idx) => (
                        <li key={idx} className="truncate">
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                          >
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
        <section className="lg:col-span-6 academic-card rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                02. 分科薄弱点画像与验收闭环
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                按掌握度由低到高排序；勾选薄弱点一键生成“专题串讲 + 验收微测验”
              </p>
            </div>
            <button
              type="button"
              disabled={selectedWeakIds.length === 0 || reviewing}
              onClick={handleGenerateTargetedReview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0 shadow-xs"
            >
              {reviewing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  后台生成中（{targetedReviewTask?.pct ?? 12}%）...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  生成串讲 + 验收（{selectedWeakIds.length}）
                </>
              )}
            </button>
          </div>

          {targetedReviewTask && targetedReviewTask.status === 'running' && (
            <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--accent-text)] flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  {targetedReviewTask.stageLabel}
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                    {targetedReviewTask.pct}%
                  </span>
                  <button
                    type="button"
                    onClick={onCancelTargetedReview}
                    className="text-red-600 dark:text-red-400 hover:underline font-medium"
                  >
                    取消生成
                  </button>
                </div>
              </div>

              <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(8, targetedReviewTask.pct)}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-[10px] text-center">
                {['梳理薄弱点', '检索真题考点', '编排串讲与测验'].map((stepLabel, idx) => (
                  <div
                    key={stepLabel}
                    className={`py-1 px-1 rounded-md transition-colors ${
                      targetedReviewTask.stepIndex === idx
                        ? 'bg-[var(--accent)] text-white font-semibold'
                        : targetedReviewTask.stepIndex > idx
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium'
                        : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    }`}
                  >
                    {idx + 1}. {stepLabel}
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                支持后台运行：切往其他页面不会中断，完成后右下角浮窗将通知你一键跳转。
              </p>
            </div>
          )}

          {targetedReviewTask &&
            (targetedReviewTask.status === 'error' ||
              targetedReviewTask.status === 'cancelled') && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    {targetedReviewTask.status === 'cancelled'
                      ? '已取消本次串讲生成，勾选记录已保留，可随时重新生成。'
                      : reviewError}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {targetedReviewTask.lastPayload && (
                    <button
                      type="button"
                      onClick={onRetryTargetedReview}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/30 font-medium hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="w-3 h-3" />
                      一键重试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissTargetedReview}
                    aria-label="关闭串讲失败提示"
                    className="p-1 hover:opacity-75"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

          {localReviewError && targetedReviewTask?.status !== 'error' && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
              {localReviewError}
            </div>
          )}
          {passNotice && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {passNotice}
            </div>
          )}

          {subjectWeakPoints.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <BrainCircuit className="w-6 h-6" />
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  「{subject}」暂无记录的薄弱点
                </p>
                <p className="text-xs text-[var(--text-muted)] leading-[1.75]">
                  在左侧粘贴或拍题剖析一道难题，或在「作答批改」归档失分题后，系统会自动汇总高频漏洞并按掌握度排序。
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
              {subjectWeakPoints.map((wp) => {
                const checked = selectedWeakIds.includes(wp.id);
                const masteryColor =
                  wp.mastery_score >= 75
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : wp.mastery_score >= 45
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-red-600 dark:text-red-400';
                const masteryBarColor =
                  wp.mastery_score >= 75
                    ? 'bg-emerald-500'
                    : wp.mastery_score >= 45
                    ? 'bg-amber-500'
                    : 'bg-red-500';
                return (
                  <label
                    key={wp.id}
                    className={`block p-4 rounded-xl border cursor-pointer transition-all ${
                      checked
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/25'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleWeakId(wp.id)}
                        className="mt-1 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {wp.knowledge_point}
                          </span>
                          <span
                            className={`text-xs font-mono tabular-nums font-semibold shrink-0 ${masteryColor}`}
                          >
                            掌握度 {wp.mastery_score}/100
                          </span>
                        </div>
                        <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${masteryBarColor}`}
                            style={{ width: `${Math.max(6, Math.min(100, wp.mastery_score))}%` }}
                          />
                        </div>
                        <div className="text-xs text-[var(--text-muted)] flex items-center gap-2">
                          <span>{wp.sub_module}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            暴露 {wp.hit_count} 次
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line leading-[1.7]">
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
            <div
              id="targeted-review-section"
              ref={lectureResultRef}
              className={`pt-5 border-t border-[var(--border-subtle)] space-y-5 max-w-3xl rounded-2xl transition-all duration-500 ${
                highlightLecture
                  ? 'ring-2 ring-[var(--accent)] bg-[var(--accent-soft)]/30 p-4'
                  : ''
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {reviewResult.review.review_title}
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    专属漏洞串讲笔记与定点验收微测验（{reviewResult.usedProvider}）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissTargetedReview}
                  aria-label="收起串讲内容"
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 rounded-xl academic-subtle">
                <MathText
                  content={reviewResult.review.lecture_markdown}
                  className="text-sm"
                />
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                    验收微测验（{reviewResult.review.verification_quiz.length} 题）
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowQuizAnswers((v) => !v)}
                    className="text-xs font-medium text-[var(--accent-text)] hover:underline"
                  >
                    {showQuizAnswers ? '收起答案与解析' : '核对答案与解析'}
                  </button>
                </div>

                {reviewResult.review.verification_quiz.map((q) => {
                  const selectedIdx = selectedQuizOptions[q.q_num];
                  return (
                    <div
                      key={q.q_num}
                      className="p-4 sm:p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3"
                    >
                      <div className="text-xs text-[var(--text-muted)]">
                        验收第 {q.q_num} 题 · {q.knowledge_point}
                      </div>
                      <MathText content={q.stem} className="text-[15px]" />
                      {Array.isArray(q.options) && q.options.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                          {q.options.map((o, idx) => {
                            const isSelected = selectedIdx === idx;
                            const letter = OPTION_LETTERS[idx] || String(idx + 1);
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => toggleQuizOption(q.q_num, idx)}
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
                                  <MathText content={o} className="text-xs" />
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {showQuizAnswers && (
                        <div className="mt-2 pt-3 border-t border-[var(--border-subtle)] space-y-1.5 text-xs">
                          <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                            答案：<MathText content={q.answer} className="inline text-xs" />
                          </div>
                          <MathText
                            content={q.analysis}
                            className="text-xs text-[var(--text-secondary)]"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  disabled={passingQuiz}
                  onClick={handlePassVerification}
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
                >
                  {passingQuiz ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      更新掌握度中...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      确认已完成验收并上调掌握度
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      <ImageCropperModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        outputMime="image/jpeg"
        title="裁切难题截图区域"
        subtitle="框选单道难题与选项区域再送入识图，可提高识别准确率并节省处理耗时"
        onConfirmCropped={(croppedFile) => {
          void processImageFile(croppedFile);
        }}
        onUseOriginal={(originalFile) => {
          void processImageFile(originalFile);
        }}
        onCancel={() => setPendingCropFile(null)}
      />
    </div>
  );
};
