import React from 'react';
import {
  AlertCircle,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  GlobalAdvisorTask,
  GlobalExamGenTask,
  GlobalPdfExportTask,
  GlobalTargetedReviewTask,
} from '../types';

export interface StudyToastMessage {
  id: string;
  type: 'success' | 'error';
  message: string;
}

interface GlobalAsyncToastProps {
  examGenTask: GlobalExamGenTask | null;
  pdfExportTask: GlobalPdfExportTask | null;
  advisorTask: GlobalAdvisorTask | null;
  targetedReviewTask: GlobalTargetedReviewTask | null;
  studyToast?: StudyToastMessage | null;
  onDismissStudyToast?: () => void;
  onCancelExamGen: () => void;
  onRetryExamGen: () => void;
  onDismissExamGen: () => void;
  onOpenGeneratedExam: (examId: string) => Promise<void>;
  onDismissPdfExport: () => void;
  onOpenExamById: (examId: string) => Promise<void>;
  onCancelAdvisor: () => void;
  onRetryAdvisor: () => void;
  onDismissAdvisor: () => void;
  onOpenAdvisorResult: () => void;
  onCancelTargetedReview: () => void;
  onRetryTargetedReview: () => void;
  onDismissTargetedReview: () => void;
  onOpenTargetedReview: () => void;
}

export const GlobalAsyncToast: React.FC<GlobalAsyncToastProps> = ({
  examGenTask,
  pdfExportTask,
  advisorTask,
  targetedReviewTask,
  studyToast,
  onDismissStudyToast,
  onCancelExamGen,
  onRetryExamGen,
  onDismissExamGen,
  onOpenGeneratedExam,
  onDismissPdfExport,
  onOpenExamById,
  onCancelAdvisor,
  onRetryAdvisor,
  onDismissAdvisor,
  onOpenAdvisorResult,
  onCancelTargetedReview,
  onRetryTargetedReview,
  onDismissTargetedReview,
  onOpenTargetedReview,
}) => {
  if (!examGenTask && !pdfExportTask && !advisorTask && !targetedReviewTask && !studyToast) {
    return null;
  }

  return (
    <div
      className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 right-4 z-40 w-[calc(100vw-2rem)] max-w-sm space-y-2.5 no-print"
      aria-live="polite"
    >
      {studyToast && (
        <div
          className={`academic-card rounded-2xl p-3.5 shadow-lg flex items-start justify-between gap-2.5 ${
            studyToast.type === 'error'
              ? 'border-red-300 dark:border-red-800/70'
              : 'border-emerald-300 dark:border-emerald-800/70'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {studyToast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            )}
            <span className="text-xs font-medium text-[var(--text-primary)] leading-relaxed">
              {studyToast.message}
            </span>
          </div>
          {onDismissStudyToast && (
            <button
              type="button"
              onClick={onDismissStudyToast}
              aria-label="关闭学习中心提示"
              className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
      {/* 1. Exam Generation Floating Task Card */}
      {examGenTask && (
        <div className="academic-card rounded-2xl p-3.5 shadow-lg border border-[var(--border-strong)] space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {examGenTask.status === 'running' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
              ) : examGenTask.status === 'done' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {examGenTask.status === 'running'
                    ? `正在生成${examGenTask.subject}试卷`
                    : examGenTask.status === 'done'
                    ? `试卷已生成：${examGenTask.examTitle || examGenTask.title}`
                    : examGenTask.status === 'cancelled'
                    ? '已取消试卷生成'
                    : '试卷生成失败'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {examGenTask.status === 'error'
                    ? examGenTask.error || '请稍后重试'
                    : examGenTask.status === 'done'
                    ? `${examGenTask.usedProvider || 'AI 命题'} · 共 ${examGenTask.questionCount || '-'} 题`
                    : examGenTask.stageLabel}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {examGenTask.status === 'running' ? (
                <span className="text-[11px] font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                  {examGenTask.pct}%
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onDismissExamGen}
                  aria-label="关闭试卷生成提示"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {examGenTask.status === 'running' && (
            <>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(6, examGenTask.pct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>检索资料 → 生成题目 → 审题入库</span>
                <button
                  type="button"
                  onClick={onCancelExamGen}
                  className="text-red-600 dark:text-red-400 hover:underline font-medium shrink-0"
                >
                  取消
                </button>
              </div>
            </>
          )}

          {examGenTask.status === 'done' && examGenTask.examId && (
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={async () => {
                  await onOpenGeneratedExam(examGenTask.examId!);
                  onDismissExamGen();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                一键打开试卷
              </button>
            </div>
          )}

          {(examGenTask.status === 'error' || examGenTask.status === 'cancelled') &&
            examGenTask.lastPayload && (
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onRetryExamGen}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium hover:underline"
                >
                  <RotateCcw className="w-3 h-3" />
                  一键重试
                </button>
              </div>
            )}
        </div>
      )}

      {/* 2. PDF Export & Download Floating Task Card */}
      {pdfExportTask && (
        <div className="academic-card rounded-2xl p-3.5 shadow-lg border border-[var(--border-strong)] space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {pdfExportTask.status === 'running' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
              ) : pdfExportTask.status === 'done' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {pdfExportTask.status === 'running'
                    ? '正在导出试卷 PDF'
                    : pdfExportTask.status === 'done'
                    ? 'PDF 导出并下载完成'
                    : 'PDF 导出失败'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {pdfExportTask.status === 'error'
                    ? pdfExportTask.error || '请重试导出'
                    : pdfExportTask.status === 'done'
                    ? `${pdfExportTask.filename}${
                        pdfExportTask.pageCount ? ` · 共 ${pdfExportTask.pageCount} 页` : ''
                      }`
                    : pdfExportTask.stageLabel}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {pdfExportTask.status === 'running' ? (
                <span className="text-[11px] font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                  {pdfExportTask.pct}%
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onDismissPdfExport}
                  aria-label="关闭 PDF 导出提示"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {pdfExportTask.status === 'running' && (
            <>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${Math.max(8, pdfExportTask.pct)}%` }}
                />
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                排版导出 → 分页渲染 → 触发下载（切换页面不中断）
              </div>
            </>
          )}

          {pdfExportTask.status === 'done' && (
            <div className="flex items-center justify-end gap-2 pt-0.5">
              {pdfExportTask.blobUrl && (
                <a
                  href={pdfExportTask.blobUrl}
                  download={pdfExportTask.filename}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  重新下载
                </a>
              )}
              <button
                type="button"
                onClick={async () => {
                  await onOpenExamById(pdfExportTask.examId);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--bg-hover)]"
              >
                <FileText className="w-3.5 h-3.5" />
                打开试卷
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Review Advisor Problem Analysis Floating Task Card */}
      {advisorTask && (
        <div className="academic-card rounded-2xl p-3.5 shadow-lg border border-[var(--border-strong)] space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {advisorTask.status === 'running' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
              ) : advisorTask.status === 'done' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {advisorTask.status === 'running'
                    ? `查漏补缺 · 正在剖析${advisorTask.subject}难题`
                    : advisorTask.status === 'done'
                    ? `难题剖析完成：${advisorTask.result?.analysis.knowledge_point || advisorTask.subject}`
                    : advisorTask.status === 'cancelled'
                    ? '已取消难题剖析'
                    : '难题剖析失败'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {advisorTask.status === 'error'
                    ? advisorTask.error || '请检查网络或重试'
                    : advisorTask.status === 'done'
                    ? `已写入「${advisorTask.result?.analysis.sub_module || advisorTask.subject}」薄弱点记忆`
                    : advisorTask.stageLabel}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {advisorTask.status === 'running' ? (
                <span className="text-[11px] font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                  {advisorTask.pct}%
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onDismissAdvisor}
                  aria-label="关闭剖析提示"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {advisorTask.status === 'running' && (
            <>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(8, advisorTask.pct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>上传 → 识题 → 检索剖析 → 记入弱点</span>
                <button
                  type="button"
                  onClick={onCancelAdvisor}
                  className="text-red-600 dark:text-red-400 hover:underline font-medium shrink-0"
                >
                  取消
                </button>
              </div>
            </>
          )}

          {advisorTask.status === 'done' && (
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={onOpenAdvisorResult}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium transition-colors"
              >
                <BrainCircuit className="w-3.5 h-3.5" />
                查看剖析结果
              </button>
            </div>
          )}

          {(advisorTask.status === 'error' || advisorTask.status === 'cancelled') &&
            advisorTask.lastPayload && (
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onRetryAdvisor}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium hover:underline"
                >
                  <RotateCcw className="w-3 h-3" />
                  一键重试
                </button>
              </div>
            )}
        </div>
      )}

      {/* 4. Targeted Review Lecture Floating Task Card */}
      {targetedReviewTask && (
        <div className="academic-card rounded-2xl p-3.5 shadow-lg border border-[var(--border-strong)] space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {targetedReviewTask.status === 'running' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
              ) : targetedReviewTask.status === 'done' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {targetedReviewTask.status === 'running'
                    ? `正在生成${targetedReviewTask.subject}专题串讲`
                    : targetedReviewTask.status === 'done'
                    ? `串讲已生成：${targetedReviewTask.result?.review.review_title || targetedReviewTask.subject}`
                    : targetedReviewTask.status === 'cancelled'
                    ? '已取消串讲生成'
                    : '串讲生成失败'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {targetedReviewTask.status === 'error'
                    ? targetedReviewTask.error || '请检查网络或重试'
                    : targetedReviewTask.status === 'done'
                    ? `${targetedReviewTask.result?.usedProvider || 'AI 导师'} · 含 ${targetedReviewTask.result?.review.verification_quiz.length || 0} 道验收题`
                    : targetedReviewTask.stageLabel}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {targetedReviewTask.status === 'running' ? (
                <span className="text-[11px] font-mono tabular-nums font-semibold text-[var(--accent-text)]">
                  {targetedReviewTask.pct}%
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onDismissTargetedReview}
                  aria-label="关闭串讲任务提示"
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {targetedReviewTask.status === 'running' && (
            <>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(8, targetedReviewTask.pct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>梳理薄弱点 → 检索真题 → 编排串讲与测验</span>
                <button
                  type="button"
                  onClick={onCancelTargetedReview}
                  className="text-red-600 dark:text-red-400 hover:underline font-medium shrink-0"
                >
                  取消
                </button>
              </div>
            </>
          )}

          {targetedReviewTask.status === 'done' && (
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={onOpenTargetedReview}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" />
                查看串讲与微测验
              </button>
            </div>
          )}

          {(targetedReviewTask.status === 'error' || targetedReviewTask.status === 'cancelled') &&
            targetedReviewTask.lastPayload && (
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onRetryTargetedReview}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium hover:underline"
                >
                  <RotateCcw className="w-3 h-3" />
                  一键重试
                </button>
              </div>
            )}
        </div>
      )}
    </div>
  );
};
