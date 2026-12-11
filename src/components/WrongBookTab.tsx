import React, { useState } from 'react';
import {
  BookMarked,
  Camera,
  Eye,
  FileText,
  Loader2,
  PenLine,
  Plus,
  RefreshCw,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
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
import { compressImageToBase64 } from '../lib/imageUtils';
import { extractDocumentInBrowser } from '../lib/docParser';
import { MathText } from './MathText';

interface WrongBookTabProps {
  token: string;
  config: PublicConfig;
  wrongQuestions: WrongQuestionRecord[];
  onRefreshWrongBook: () => Promise<void>;
  onRefreshWeakPoints?: () => Promise<void>;
  onVariantExamGenerated: (exam: ExamRecord, questions: QuestionRecord[]) => void;
  onGoToGradeTab?: () => void;
}

const SUBJECTS: Subject[] = ['数学一', '英语一', '408'];
const SUBJECT_FILTERS: Array<'全部' | Subject> = ['全部', '数学一', '英语一', '408'];
const STATUS_FILTERS: Array<'全部' | MasteryStatus> = ['全部', '待巩固', '已重练', '已掌握'];
const ERROR_REASONS = [
  '概念混淆',
  '计算失误',
  '审题偏差',
  '代码边界遗漏',
  '步骤缺失',
  '手动录入重点复盘',
];
const QUESTION_TYPES = ['综合题', '选择题', '填空题', '计算解答题', '证明题', '算法代码题', '英语阅读/写作'];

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
  onRefreshWeakPoints,
  onVariantExamGenerated,
  onGoToGradeTab,
}) => {
  const [subjectFilter, setSubjectFilter] = useState<'全部' | Subject>('全部');
  const [statusFilter, setStatusFilter] = useState<'全部' | MasteryStatus>('全部');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  // Manual Wrong Entry Modal States
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualSubject, setManualSubject] = useState<Subject>('数学一');
  const [manualUnitTag, setManualUnitTag] = useState('');
  const [manualKnowledgePoint, setManualKnowledgePoint] = useState('');
  const [manualQType, setManualQType] = useState('综合题');
  const [manualErrorReason, setManualErrorReason] = useState('手动录入重点复盘');
  const [manualStem, setManualStem] = useState('');
  const [manualAnswer, setManualAnswer] = useState('');
  const [manualAnalysis, setManualAnalysis] = useState('');
  const [manualPreviewLatex, setManualPreviewLatex] = useState(false);
  const [manualImagePreview, setManualImagePreview] = useState('');
  const [manualImageBase64, setManualImageBase64] = useState('');
  const [manualImageMime, setManualImageMime] = useState('image/jpeg');
  const [extractingPhoto, setExtractingPhoto] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualHint, setManualHint] = useState('');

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

  const openManualModal = () => {
    setManualError('');
    setManualHint('');
    if (subjectFilter !== '全部') {
      setManualSubject(subjectFilter);
    }
    setShowManualModal(true);
  };

  const handleManualPhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setManualError('');
    setManualHint('');
    setExtractingPhoto(true);
    try {
      const compressed = await compressImageToBase64(file);
      setManualImagePreview(compressed.dataUrl);
      setManualImageBase64(compressed.base64);
      setManualImageMime(compressed.mimeType);

      const extracted = await apiFetch<{
        stem?: string;
        knowledgePoint?: string;
        answer?: string;
        analysis?: string;
        usedProvider?: string;
      }>('/api/wrong-questions/extract-image', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: manualSubject,
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
          providerChoice,
        }),
      });

      if (extracted.stem) {
        setManualStem((prev) => (prev.trim() ? `${prev}\n\n${extracted.stem}` : extracted.stem || ''));
      }
      if (extracted.knowledgePoint && !manualKnowledgePoint.trim()) {
        setManualKnowledgePoint(extracted.knowledgePoint);
      }
      if (extracted.answer && !manualAnswer.trim()) {
        setManualAnswer(extracted.answer);
      }
      if (extracted.analysis && !manualAnalysis.trim()) {
        setManualAnalysis(extracted.analysis);
      }
      setManualHint(`已完成识图提取（${extracted.usedProvider || 'Vision'}），你可以核对编辑下方公式与题干后保存。`);
    } catch (err) {
      setManualError(
        err instanceof Error
          ? err.message
          : '图片提取失败，已保留原图，你也可以直接手动补充题干后保存。'
      );
    } finally {
      setExtractingPhoto(false);
    }
  };

  const handleManualDocPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setManualError('');
    setManualHint('');
    setParsingFile(true);
    try {
      const parsed = await extractDocumentInBrowser(file, {
        token,
        bookName: file.name,
        defaultChapter: '手动录入',
        pageRange: '1-5',
        providerChoice,
        onProgress: (msg) => setManualHint(msg),
      });

      const mergedText = parsed.chapters.map((c) => c.text).join('\n\n').slice(0, 4500);
      if (!mergedText.trim()) {
        throw new Error('未能从该文件中提取到文本内容。');
      }
      setManualStem((prev) => (prev.trim() ? `${prev}\n\n${mergedText}` : mergedText));
      if (!manualUnitTag.trim()) {
        setManualUnitTag(file.name.replace(/\.[^.]+$/, '').slice(0, 40));
      }
      setManualHint(`已从《${file.name}》提取前 5 页文本（共 ${mergedText.length} 字），请按需删改后保存。`);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '文档提取失败');
    } finally {
      setParsingFile(false);
    }
  };

  const handleSaveManualWrong = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualStem.trim()) {
      setManualError('请填写或通过拍照/文件提取错题题干内容。');
      return;
    }

    setSavingManual(true);
    setManualError('');
    try {
      await apiFetch('/api/wrong-questions/manual', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: manualSubject,
          unitTag: manualUnitTag.trim(),
          knowledgePoint: manualKnowledgePoint.trim(),
          qType: manualQType,
          errorReason: manualErrorReason,
          stem: manualStem.trim(),
          answer: manualAnswer.trim(),
          analysis: manualAnalysis.trim(),
          imageBase64: manualImageBase64 || undefined,
          mimeType: manualImageBase64 ? manualImageMime : undefined,
        }),
      });

      setShowManualModal(false);
      setManualStem('');
      setManualAnswer('');
      setManualAnalysis('');
      setManualKnowledgePoint('');
      setManualUnitTag('');
      setManualImagePreview('');
      setManualImageBase64('');
      setNotice('已成功手动录入错题并同步至薄弱点记忆！');
      await Promise.all([
        onRefreshWrongBook(),
        onRefreshWeakPoints ? onRefreshWeakPoints() : Promise.resolve(),
      ]);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '保存手动录入错题失败');
    } finally {
      setSavingManual(false);
    }
  };

  const hasActiveFilter = subjectFilter !== '全部' || statusFilter !== '全部';

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="academic-card rounded-2xl p-4 sm:px-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-w-full">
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

          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-w-full">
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

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={openManualModal}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            手动录入错题
          </button>

          {config.llm.customReady && (
            <select
              value={providerChoice}
              onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
              className="min-h-[40px] px-3 py-2 text-xs academic-input rounded-xl"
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
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white transition-colors whitespace-nowrap shadow-xs"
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

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice('')}
            aria-label="关闭提示"
            className="hover:opacity-75"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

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
                ? '你可以切换科目或掌握状态筛选条件，或点击右上角「手动录入错题」补充纸质教辅里的错题。'
                : '除了在「作答批改」自动归档与试卷中批量标记外，你也可以直接点击下方按钮手动录入文本/LaTeX、拍照识图或解析文档来收录错题。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={openManualModal}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              手动录入错题
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSubjectFilter('全部');
                  setStatusFilter('全部');
                }}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                重置筛选查看全部
              </button>
            )}
            {onGoToGradeTab && (
              <button
                type="button"
                onClick={onGoToGradeTab}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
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
                        诊断与标记记录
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
                      留档附图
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
                          alt="错题附图"
                          className="w-full max-h-60 object-contain mx-auto"
                        />
                      </a>
                    ) : (
                      <div className="h-36 border border-dashed border-[var(--border-strong)] rounded-xl bg-[var(--bg-subtle)] flex items-center justify-center text-xs text-[var(--text-muted)]">
                        纯文本归档（无图片附件）
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Manual Wrong Question Entry Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="手动录入错题"
        >
          <div className="academic-card rounded-2xl max-w-2xl w-full p-6 space-y-5 my-auto max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  手动录入错题（文本 / LaTeX / 拍照识图 / 文件提取）
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  将纸质教辅、真题册或电子文档里的错题直接收入错题本，并自动关联薄弱点记忆
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                aria-label="关闭弹窗"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Extract Channels (Photo OCR & Document File Parse) */}
            <div className="p-3.5 rounded-xl academic-subtle space-y-2.5">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                快捷采集提取（可选，提取后自动填充到下方表单供修改）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  {extractingPhoto ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                  ) : (
                    <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  )}
                  {extractingPhoto ? '识图提取中...' : '拍照识图录题'}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualPhotoPick}
                    className="sr-only"
                  />
                </label>

                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  相册选图提取
                  <input
                    type="file"
                    accept="image/*,.png,.jpg,.jpeg,.webp"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualPhotoPick}
                    className="sr-only"
                  />
                </label>

                <label className="relative flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                  {parsingFile ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  )}
                  {parsingFile ? '解析文件中...' : '上传文件提取'}
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                    disabled={extractingPhoto || parsingFile || savingManual}
                    onChange={handleManualDocPick}
                    className="sr-only"
                  />
                </label>
              </div>
              {manualImagePreview && (
                <div className="relative border border-[var(--border-subtle)] rounded-xl overflow-hidden bg-[var(--bg-surface)]">
                  <img
                    src={manualImagePreview}
                    alt="错题识图预览"
                    className="w-full max-h-40 object-contain mx-auto"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setManualImagePreview('');
                      setManualImageBase64('');
                    }}
                    className="absolute top-2 right-2 px-2 py-1 text-[11px] rounded-lg bg-[var(--bg-surface)]/95 border border-[var(--border-subtle)]"
                  >
                    移除附图
                  </button>
                </div>
              )}
              {manualHint && (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{manualHint}</p>
              )}
            </div>

            <form onSubmit={handleSaveManualWrong} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">科目</label>
                  <select
                    value={manualSubject}
                    onChange={(e) => setManualSubject(e.target.value as Subject)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {SUBJECTS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">题型</label>
                  <select
                    value={manualQType}
                    onChange={(e) => setManualQType(e.target.value)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {QUESTION_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">错因标签</label>
                  <select
                    value={manualErrorReason}
                    onChange={(e) => setManualErrorReason(e.target.value)}
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  >
                    {ERROR_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    核心考点（用于薄弱点记忆与变式出题）
                  </label>
                  <input
                    type="text"
                    value={manualKnowledgePoint}
                    onChange={(e) => setManualKnowledgePoint(e.target.value)}
                    placeholder="如：泰勒公式求极限 / 二叉树线索化"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    所属章节 / 来源标签（选填）
                  </label>
                  <input
                    type="text"
                    value={manualUnitTag}
                    onChange={(e) => setManualUnitTag(e.target.value)}
                    placeholder="如：张宇1000题 第2章 / 王道OS"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    {'错题题干（支持 Markdown 与 LaTeX 公式如 $f(x)=\\int_0^x e^{-t^2}dt$）'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setManualPreviewLatex((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    <Eye className="w-3 h-3" />
                    {manualPreviewLatex ? '返回编辑' : '实时公式预览'}
                  </button>
                </div>
                {manualPreviewLatex ? (
                  <div className="min-h-[110px] p-3.5 rounded-xl academic-subtle">
                    <MathText
                      content={manualStem || '（尚未输入题干内容）'}
                      className="text-sm"
                    />
                  </div>
                ) : (
                  <textarea
                    rows={4}
                    required
                    value={manualStem}
                    onChange={(e) => setManualStem(e.target.value)}
                    placeholder="输入题干文本或 $LaTeX$ 公式，也可以点击上方「拍照识图录题」或「上传文件提取」自动填入..."
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl leading-[1.7]"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    参考答案（选填）
                  </label>
                  <textarea
                    rows={2}
                    value={manualAnswer}
                    onChange={(e) => setManualAnswer(e.target.value)}
                    placeholder="选填：如 $e^{-1}$ 或选项 B"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    解析与复盘笔记（选填）
                  </label>
                  <textarea
                    rows={2}
                    value={manualAnalysis}
                    onChange={(e) => setManualAnalysis(e.target.value)}
                    placeholder="选填：记下易错关键步骤或卡壳原因"
                    className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                  />
                </div>
              </div>

              {manualError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {manualError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingManual || !manualStem.trim()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white shadow-xs"
                >
                  {savingManual ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在保存入库...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      保存到错题本
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
