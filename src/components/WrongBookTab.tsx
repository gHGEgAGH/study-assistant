import React, { useState } from 'react';
import { BookMarked, Loader2, PenLine, RefreshCw } from 'lucide-react';
import {
  ExamRecord,
  MasteryStatus,
  ProviderChoice,
  PublicConfig,
  QuestionRecord,
  Subject,
  WrongQuestionRecord,
} from '../types';
import { apiFetch } from '../lib/api';
import { MathText } from './MathText';

interface WrongBookTabProps {
  token: string;
  config: PublicConfig;
  wrongQuestions: WrongQuestionRecord[];
  onRefreshWrongBook: () => Promise<void>;
  onVariantExamGenerated: (exam: ExamRecord, questions: QuestionRecord[]) => void;
  onGoToGradeTab?: () => void;
}

const SUBJECT_FILTERS: Array<'全部' | Subject> = ['全部', '数学一', '英语一', '408'];
const STATUS_FILTERS: Array<'全部' | MasteryStatus> = ['全部', '待巩固', '已重练', '已掌握'];

const SUBJECT_BADGE: Record<Subject, string> = {
  '数学一': 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
  '英语一': 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  '408': 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
};

export const WrongBookTab: React.FC<WrongBookTabProps> = ({
  token,
  config,
  wrongQuestions,
  onRefreshWrongBook,
  onVariantExamGenerated,
  onGoToGradeTab,
}) => {
  const [subjectFilter, setSubjectFilter] = useState<'全部' | Subject>('全部');
  const [statusFilter, setStatusFilter] = useState<'全部' | MasteryStatus>('全部');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  const filtered = wrongQuestions.filter((item) => {
    if (subjectFilter !== '全部' && item.subject !== subjectFilter) return false;
    if (statusFilter !== '全部' && item.mastery_status !== statusFilter) return false;
    return true;
  });

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleStatusChange = async (id: string, status: MasteryStatus) => {
    setUpdatingStatusId(id);
    try {
      await apiFetch(`/api/wrong-questions/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ mastery_status: status }),
      });
      await onRefreshWrongBook();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleGenerateRepractice = async () => {
    if (selectedIds.length === 0) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiFetch<{ exam: ExamRecord; questions: QuestionRecord[] }>(
        '/api/wrong-questions/repractice',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            wrongQuestionIds: selectedIds,
            providerChoice,
          }),
        }
      );
      setSelectedIds([]);
      await onRefreshWrongBook();
      onVariantExamGenerated(res.exam, res.questions);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成变式重练卷失败');
    } finally {
      setGenerating(false);
    }
  };

  const hasActiveFilter = subjectFilter !== '全部' || statusFilter !== '全部';

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="academic-card rounded-2xl p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
            {SUBJECT_FILTERS.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => setSubjectFilter(subj)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                  subjectFilter === subj
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
            {STATUS_FILTERS.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {config.llm.customReady && (
            <select
              value={providerChoice}
              onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
              className="px-3 py-2 text-xs academic-input rounded-xl"
            >
              <option value="auto">默认引擎</option>
              <option value="openai_compatible">{config.llm.customTextModel}</option>
              {config.llm.geminiReady && <option value="gemini">Gemini</option>}
            </select>
          )}
          <button
            type="button"
            disabled={selectedIds.length === 0 || generating}
            onClick={handleGenerateRepractice}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors whitespace-nowrap shadow-xs"
          >
            {generating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在命制同源变式卷...
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                生成变式重练卷（已选 {selectedIds.length} 题）
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
            <BookMarked className="w-6 h-6" />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {hasActiveFilter ? '当前筛选条件下暂无错题' : '错题本暂无失分记录'}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] leading-[1.75]">
              {hasActiveFilter
                ? '你可以切换科目或掌握状态筛选条件，查看其他历史错题并生成针对性同源变式卷。'
                : '在「作答批改」提交文本答案或手写答卷照片后，所有未满分的题目都会自动归档至此，方便随时勾选生成同源变式重练卷。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSubjectFilter('全部');
                  setStatusFilter('全部');
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                重置筛选查看全部
              </button>
            )}
            {onGoToGradeTab && (
              <button
                type="button"
                onClick={onGoToGradeTab}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
              >
                <PenLine className="w-3.5 h-3.5" />
                前往作答批改
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {filtered.map((item) => {
            const checked = selectedIds.includes(item.id);
            const q = item.questions;
            const isUpdating = updatingStatusId === item.id;

            return (
              <div
                key={item.id}
                className={`academic-card rounded-2xl p-6 space-y-5 transition-all ${
                  checked ? 'ring-1 ring-[var(--accent)]/40 border-[var(--accent)]' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <label className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(item.id)}
                      className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                    />
                    <div className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                          SUBJECT_BADGE[item.subject]
                        }`}
                      >
                        {item.subject}
                      </span>
                      <span className="font-medium text-[var(--text-primary)]">
                        {q?.knowledge_point || item.unit_tag}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-700 dark:text-amber-300 font-medium">
                        归因：{item.error_reason}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                        得分 {item.score} / {item.max_score}
                      </span>
                    </div>
                  </label>

                  <div className="flex items-center gap-2 shrink-0">
                    {isUpdating && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                    )}
                    <select
                      value={item.mastery_status}
                      disabled={isUpdating}
                      onChange={(e) =>
                        handleStatusChange(item.id, e.target.value as MasteryStatus)
                      }
                      className="px-3 py-1.5 text-xs font-medium academic-input rounded-xl"
                    >
                      <option value="待巩固">状态：待巩固</option>
                      <option value="已重练">状态：已重练</option>
                      <option value="已掌握">状态：已掌握</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 space-y-4 max-w-3xl">
                    {q && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-[var(--text-secondary)]">
                          原题题干
                        </div>
                        <MathText content={q.stem} className="text-[15px]" />
                      </div>
                    )}

                    <div className="p-4 rounded-xl academic-subtle space-y-1.5">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        AI 逐步骤诊断
                      </div>
                      <MathText
                        content={item.ai_feedback}
                        className="text-xs text-[var(--text-secondary)]"
                      />
                    </div>

                    {q && (
                      <details className="pt-1">
                        <summary className="text-xs font-medium text-[var(--accent-text)] cursor-pointer hover:underline select-none">
                          展开参考答案与原题解析
                        </summary>
                        <div className="mt-2.5 p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2.5 text-xs">
                          <MathText content={q.answer} className="text-xs font-medium" />
                          <MathText
                            content={q.analysis}
                            className="text-xs text-[var(--text-secondary)]"
                          />
                        </div>
                      </details>
                    )}
                  </div>

                  <div className="lg:col-span-5">
                    <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">
                      当时作答留档
                    </div>
                    {item.signed_image_url ? (
                      <a
                        href={item.signed_image_url}
                        target="_blank"
                        rel="noreferrer"
                        className="block border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-subtle)] hover:opacity-95 transition-opacity"
                      >
                        <img
                          src={item.signed_image_url}
                          alt="手写答卷照片"
                          className="w-full max-h-60 object-contain mx-auto"
                        />
                      </a>
                    ) : (
                      <div className="h-36 border border-dashed border-[var(--border-strong)] rounded-xl bg-[var(--bg-subtle)] flex items-center justify-center text-xs text-[var(--text-muted)]">
                        纯文本作答归档（无图片附件）
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
