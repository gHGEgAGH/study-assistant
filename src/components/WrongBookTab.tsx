import React, { useState } from 'react';
import { BookMarked, Loader2, RefreshCw } from 'lucide-react';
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
}

const SUBJECT_FILTERS: Array<'全部' | Subject> = ['全部', '数学一', '英语一', '408'];
const STATUS_FILTERS: Array<'全部' | MasteryStatus> = ['全部', '待巩固', '已重练', '已掌握'];

export const WrongBookTab: React.FC<WrongBookTabProps> = ({
  token,
  config,
  wrongQuestions,
  onRefreshWrongBook,
  onVariantExamGenerated,
}) => {
  const [subjectFilter, setSubjectFilter] = useState<'全部' | Subject>('全部');
  const [statusFilter, setStatusFilter] = useState<'全部' | MasteryStatus>('全部');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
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
    try {
      await apiFetch(`/api/wrong-questions/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ mastery_status: status }),
      });
      await onRefreshWrongBook();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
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

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {SUBJECT_FILTERS.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => setSubjectFilter(subj)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  subjectFilter === subj
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {STATUS_FILTERS.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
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
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none"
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
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap"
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
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-2">
          <BookMarked className="w-8 h-8 text-slate-300 mx-auto" />
          <h3 className="text-base font-semibold text-slate-900">暂无匹配的错题记录</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            在「拍照批改」中上传手写答卷，未满分的题目会自动归档到这里，支持随时勾选生成同源变式巩固卷。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((item) => {
            const checked = selectedIds.includes(item.id);
            const q = item.questions;
            return (
              <div
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(item.id)}
                      className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{item.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span>{q?.knowledge_point || item.unit_tag}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-700 font-medium">归因：{item.error_reason}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        得分 {item.score} / {item.max_score}
                      </span>
                    </div>
                  </label>

                  <select
                    value={item.mastery_status}
                    onChange={(e) =>
                      handleStatusChange(item.id, e.target.value as MasteryStatus)
                    }
                    className="px-2.5 py-1 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none"
                  >
                    <option value="待巩固">状态：待巩固</option>
                    <option value="已重练">状态：已重练</option>
                    <option value="已掌握">状态：已掌握</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-7 space-y-3">
                    {q && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-slate-600">原题题干</div>
                        <MathText content={q.stem} className="text-sm" />
                      </div>
                    )}

                    <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                      <div className="text-xs font-semibold text-slate-700">AI 逐步骤诊断</div>
                      <MathText content={item.ai_feedback} className="text-xs text-slate-700" />
                    </div>

                    {q && (
                      <details className="pt-1">
                        <summary className="text-xs font-medium text-blue-700 cursor-pointer hover:underline">
                          展开参考答案与原题解析
                        </summary>
                        <div className="mt-2 p-3 rounded-lg border border-slate-200 space-y-2 text-xs">
                          <MathText content={q.answer} className="text-xs font-medium" />
                          <MathText content={q.analysis} className="text-xs text-slate-600" />
                        </div>
                      </details>
                    )}
                  </div>

                  <div className="lg:col-span-5">
                    <div className="text-xs font-semibold text-slate-600 mb-1.5">
                      当时手写答卷留档
                    </div>
                    {item.signed_image_url ? (
                      <a
                        href={item.signed_image_url}
                        target="_blank"
                        rel="noreferrer"
                        className="block border border-slate-200 rounded-lg overflow-hidden bg-slate-50 hover:opacity-95 transition-opacity"
                      >
                        <img
                          src={item.signed_image_url}
                          alt="手写答卷照片"
                          className="w-full max-h-60 object-contain mx-auto"
                        />
                      </a>
                    ) : (
                      <div className="h-32 border border-dashed border-slate-200 rounded-lg flex items-center justify-center text-xs text-slate-400">
                        未保存图片附件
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
