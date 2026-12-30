import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Eye,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  KnowledgeCard,
  KnowledgeCardType,
  MaterialChapterDetail,
  StudyMaterial,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  batchPublishSrsDrafts,
  fetchMaterialExtractJob,
  startMaterialCardExtract,
  type DraftCardEditItem,
  type SrsExtractJob,
} from '../lib/srsApi';
import { MathText } from './MathText';

export interface SrsExtractModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
  materials: StudyMaterial[];
  initialMaterialId?: string;
  initialChapters?: string[];
  onPublished?: (activatedCount: number) => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

const CARD_TYPE_OPTIONS: Array<{ value: KnowledgeCardType; label: string }> = [
  { value: 'qa', label: '问答' },
  { value: 'contrast', label: '对比辨析' },
  { value: 'formula', label: '公式定理' },
  { value: 'cloze', label: '高频挖空' },
];

interface DraftCardEditable {
  id: string;
  checked: boolean;
  card_type: KnowledgeCardType;
  chapter: string;
  front: string;
  back: string;
  hint: string;
  source_excerpt: string;
  preview: boolean;
}

export const SrsExtractModal: React.FC<SrsExtractModalProps> = ({
  open,
  onClose,
  token,
  materials,
  initialMaterialId,
  initialChapters,
  onPublished,
  onNotify,
}) => {
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('');
  const [chapters, setChapters] = useState<MaterialChapterDetail[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [selectedChapters, setSelectedChapters] = useState<string[]>([]);
  const [targetCards, setTargetCards] = useState<number>(16);
  const [selectedTypes, setSelectedTypes] = useState<KnowledgeCardType[]>([
    'qa',
    'contrast',
    'formula',
    'cloze',
  ]);

  const [extracting, setExtracting] = useState(false);
  const [job, setJob] = useState<SrsExtractJob | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  // Draft review stage
  const [draftItems, setDraftItems] = useState<DraftCardEditable[]>([]);
  const [publishing, setPublishing] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  // Initialize when modal opens
  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    const matId =
      initialMaterialId && materials.some((m) => m.id === initialMaterialId)
        ? initialMaterialId
        : materials[0]?.id || '';
    setSelectedMaterialId(matId);
    setSelectedChapters(
      Array.isArray(initialChapters) ? initialChapters.slice(0, 3) : []
    );
    setJob(null);
    setDraftItems([]);
    setErrorMsg('');
    setExtracting(false);
  }, [open, initialMaterialId, initialChapters, materials, stopPolling]);

  // Load chapters for selected material
  useEffect(() => {
    if (!open || !selectedMaterialId || !token) {
      setChapters([]);
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    setErrorMsg('');
    apiFetch<{ chapters?: MaterialChapterDetail[] }>(
      `/api/materials/${encodeURIComponent(selectedMaterialId)}/chapters`,
      token
    )
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.chapters) ? res.chapters : [];
        setChapters(list);
        setSelectedChapters((prev) => {
          const valid = prev.filter((ch) => list.some((c) => c.chapter === ch));
          if (valid.length > 0) return valid.slice(0, 3);
          return list[0] ? [list[0].chapter] : [];
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : '加载教辅章节列表失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, selectedMaterialId, token]);

  const selectedBudget = useMemo(() => {
    let chunks = 0;
    let chars = 0;
    for (const ch of chapters) {
      if (selectedChapters.includes(ch.chapter)) {
        chunks += ch.chunkCount;
        chars += ch.charCount;
      }
    }
    return { chunks, chars };
  }, [chapters, selectedChapters]);

  const toggleChapter = (chapterName: string) => {
    setSelectedChapters((prev) => {
      if (prev.includes(chapterName)) {
        return prev.filter((c) => c !== chapterName);
      }
      if (prev.length >= 3) {
        return prev;
      }
      return [...prev, chapterName];
    });
  };

  const toggleCardType = (ct: KnowledgeCardType) => {
    setSelectedTypes((prev) => {
      if (prev.includes(ct)) {
        return prev.length > 1 ? prev.filter((t) => t !== ct) : prev;
      }
      return [...prev, ct];
    });
  };

  const hydrateDraftCards = (cards: KnowledgeCard[]) => {
    setDraftItems(
      cards.map((c) => ({
        id: c.id,
        checked: true,
        card_type: c.card_type,
        chapter: c.chapter,
        front: c.front,
        back: c.back,
        hint: c.hint || '',
        source_excerpt: c.source_excerpt || '',
        preview: false,
      }))
    );
  };

  const handleStartExtract = async () => {
    if (!selectedMaterialId || selectedChapters.length === 0) {
      setErrorMsg('请先选择教辅与至少 1 个章节（单次最多 3 章）。');
      return;
    }
    stopPolling();
    setExtracting(true);
    setErrorMsg('');
    setDraftItems([]);

    try {
      const mat = materials.find((m) => m.id === selectedMaterialId);
      const res = await startMaterialCardExtract(token, {
        materialId: selectedMaterialId,
        chapters: selectedChapters,
        subModule: mat?.unit_tag || undefined,
        targetCards,
        cardTypes: selectedTypes,
      });
      setJob(res.job);

      const pollOnce = async () => {
        try {
          const poll = await fetchMaterialExtractJob(token, res.jobId);
          setJob(poll.job);
          if (poll.job.status === 'done') {
            stopPolling();
            setExtracting(false);
            hydrateDraftCards(poll.job.draftCards || []);
          } else if (poll.job.status === 'error') {
            stopPolling();
            setExtracting(false);
            setErrorMsg(poll.job.error || 'AI 提炼知识点卡失败，请重试。');
          }
        } catch (err) {
          stopPolling();
          setExtracting(false);
          setErrorMsg(err instanceof Error ? err.message : '轮询提炼进度失败');
        }
      };

      pollTimerRef.current = setInterval(() => {
        void pollOnce();
      }, 1800);
    } catch (err) {
      setExtracting(false);
      setErrorMsg(err instanceof Error ? err.message : '发起 AI 教辅提炼失败');
    }
  };

  const checkedDrafts = useMemo(
    () => draftItems.filter((d) => d.checked),
    [draftItems]
  );

  const handlePublishSelected = async () => {
    if (checkedDrafts.length === 0 || publishing) return;
    setPublishing(true);
    setErrorMsg('');
    try {
      const edits: DraftCardEditItem[] = checkedDrafts.map((d) => ({
        id: d.id,
        front: d.front,
        back: d.back,
        hint: d.hint,
        chapter: d.chapter,
        card_type: d.card_type,
      }));
      const res = await batchPublishSrsDrafts(token, {
        cardIds: checkedDrafts.map((d) => d.id),
        action: 'activate',
        edits,
      });

      // 自动清理未勾选的剩余草稿，避免堆积脏草稿
      const uncheckedIds = draftItems.filter((d) => !d.checked).map((d) => d.id);
      if (uncheckedIds.length > 0) {
        await batchPublishSrsDrafts(token, {
          cardIds: uncheckedIds,
          action: 'delete',
        }).catch(() => {});
      }

      onNotify?.(
        'success',
        `已激活入库 ${res.affected} 张知识点记忆卡${
          res.skipped > 0 ? `（跳过重复 ${res.skipped} 张）` : ''
        }`
      );
      onPublished?.(res.affected);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '发布草稿记忆卡失败');
    } finally {
      setPublishing(false);
    }
  };

  const handleDiscardAllDrafts = async () => {
    if (draftItems.length === 0 || publishing) {
      onClose();
      return;
    }
    setPublishing(true);
    try {
      await batchPublishSrsDrafts(token, {
        cardIds: draftItems.map((d) => d.id),
        action: 'delete',
      });
      onNotify?.('success', `已丢弃 ${draftItems.length} 张草稿记忆卡`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '丢弃草稿失败');
    } finally {
      setPublishing(false);
    }
  };

  if (!open) return null;

  const inReviewStage = job?.status === 'done';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center px-4 py-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="从教辅 AI 提炼知识点卡"
    >
      <div className="academic-card rounded-2xl max-w-3xl w-full p-5 sm:p-6 space-y-4 my-auto max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--border-subtle)] shrink-0">
          <div className="space-y-0.5">
            <h3 className="text-base font-semibold text-[var(--text-primary)] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent-text)]" />
              {inReviewStage ? '草稿卡审阅与批量发布' : '从教辅章节 AI 提炼知识点卡'}
            </h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {inReviewStage
                ? '提炼出的卡片默认为草稿态，可逐张编辑正反面并勾选发布入库（未勾选草稿将自动丢弃）'
                : '单次可选 1~3 个章节（服务端预算上限 25 个切片 / 约 3.5 万字），自动去重并先入草稿箱审阅'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 space-y-4 pr-1">
          {!inReviewStage ? (
            <>
              {materials.length === 0 ? (
                <div className="p-6 text-center rounded-xl academic-subtle space-y-2 text-xs text-[var(--text-secondary)]">
                  <BookOpen className="w-6 h-6 mx-auto text-[var(--text-muted)]" />
                  <div>当前教辅资料库为空，请先在「知识资料 → 教辅资料库」上传 PDF / DOCX / Markdown 教材。</div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-8 space-y-1">
                      <label className="text-xs font-medium text-[var(--text-secondary)]">
                        选择已入库教辅
                      </label>
                      <select
                        disabled={extracting}
                        value={selectedMaterialId}
                        onChange={(e) => {
                          setSelectedMaterialId(e.target.value);
                          setSelectedChapters([]);
                        }}
                        className="w-full px-3 py-2 text-xs academic-input rounded-xl"
                      >
                        {materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            [{m.subject}] {m.book_name || m.filename}（{m.chunk_count} 块）
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-4 space-y-1">
                      <label className="text-xs font-medium text-[var(--text-secondary)]">
                        目标提炼卡数（8~25）
                      </label>
                      <input
                        type="number"
                        min={8}
                        max={25}
                        disabled={extracting}
                        value={targetCards}
                        onChange={(e) =>
                          setTargetCards(Math.max(8, Math.min(25, Number(e.target.value) || 16)))
                        }
                        className="w-full px-3 py-2 text-xs font-mono academic-input rounded-xl"
                      />
                    </div>
                  </div>

                  {/* Chapter multi-select (1~3 chapters) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">
                        选择章节（已选 {selectedChapters.length}/3 章）
                      </span>
                      <span className="text-[11px] font-mono text-[var(--text-muted)]">
                        已选 {selectedBudget.chunks} 块 · 约 {selectedBudget.chars.toLocaleString()} 字
                      </span>
                    </div>
                    {loadingChapters ? (
                      <div className="p-4 text-center text-xs text-[var(--text-muted)] flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                        加载章节目录...
                      </div>
                    ) : (
                      <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2 space-y-1">
                        {chapters.map((ch) => {
                          const checked = selectedChapters.includes(ch.chapter);
                          const disabled = !checked && selectedChapters.length >= 3;
                          return (
                            <label
                              key={ch.chapter}
                              className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                                  : disabled
                                  ? 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'
                                  : 'hover:bg-[var(--bg-surface)] text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={disabled || extracting}
                                  onChange={() => toggleChapter(ch.chapter)}
                                  className="rounded accent-[var(--accent)]"
                                />
                                <span className="truncate">{ch.chapter}</span>
                              </span>
                              <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                                {ch.chunkCount} 块 · {ch.charCount.toLocaleString()} 字
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                    {(selectedBudget.chunks > 25 || selectedBudget.chars > 35000) && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        所选内容超出单次预算（25 切片 / 3.5 万字），服务端将自动取前段切片提炼。
                      </div>
                    )}
                  </div>

                  {/* Card types */}
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      期望卡片题型
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {CARD_TYPE_OPTIONS.map((opt) => {
                        const active = selectedTypes.includes(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={extracting}
                            onClick={() => toggleCardType(opt.value)}
                            className={`px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors ${
                              active
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {extracting && job && (
                <div className="p-4 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 space-y-2">
                  <div className="flex items-center justify-between text-xs text-[var(--accent-text)] font-medium">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      {job.stageLabel}
                    </span>
                    {job.totalChunks > 0 && (
                      <span className="font-mono tabular-nums">
                        {job.processedChunks}/{job.totalChunks} 切片
                      </span>
                    )}
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-surface)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] transition-all duration-300"
                      style={{
                        width: `${Math.max(
                          12,
                          job.totalChunks > 0
                            ? Math.round((job.processedChunks / job.totalChunks) * 100)
                            : 15
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Step 2: Draft Review List */
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  提炼完成：产出 {draftItems.length} 张草稿卡
                  {job.skippedCount > 0 ? `（自动跳过重复 ${job.skippedCount} 张）` : ''}
                  {job.usedProvider ? ` · ${job.usedProvider}` : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setDraftItems((prev) => prev.map((d) => ({ ...d, checked: true })))
                    }
                    className="underline font-medium"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftItems((prev) => prev.map((d) => ({ ...d, checked: false })))
                    }
                    className="underline text-[var(--text-muted)]"
                  >
                    全不选
                  </button>
                </div>
              </div>

              {draftItems.length === 0 ? (
                <div className="p-6 text-center rounded-xl academic-subtle text-xs text-[var(--text-secondary)]">
                  本次提炼未产出新的去重草稿卡（对应考点可能已在卡库中存在）。
                </div>
              ) : (
                <div className="space-y-3">
                  {draftItems.map((d, idx) => (
                    <div
                      key={d.id}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                        d.checked
                          ? 'border-[var(--accent)]/40 bg-[var(--bg-surface)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 opacity-65'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={d.checked}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((item) =>
                                  item.id === d.id ? { ...item, checked: e.target.checked } : item
                                )
                              )
                            }
                            className="rounded accent-[var(--accent)]"
                          />
                          <span>草稿 #{idx + 1}</span>
                          <span className="text-[11px] font-normal text-[var(--text-muted)]">
                            · {d.chapter}
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                          <select
                            value={d.card_type}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((item) =>
                                  item.id === d.id
                                    ? { ...item, card_type: e.target.value as KnowledgeCardType }
                                    : item
                                )
                              )
                            }
                            className="px-2 py-1 text-[11px] academic-input rounded-lg"
                          >
                            {CARD_TYPE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftItems((prev) =>
                                prev.map((item) =>
                                  item.id === d.id ? { ...item, preview: !item.preview } : item
                                )
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline"
                          >
                            <Eye className="w-3 h-3" />
                            {d.preview ? '编辑' : '公式预览'}
                          </button>
                        </div>
                      </div>

                      {d.preview ? (
                        <div className="space-y-2 text-xs">
                          <div className="p-2.5 rounded-lg academic-subtle">
                            <div className="text-[10px] text-[var(--text-muted)] mb-1">正面</div>
                            <MathText content={d.front} className="text-xs" />
                          </div>
                          <div className="p-2.5 rounded-lg academic-subtle">
                            <div className="text-[10px] text-[var(--text-muted)] mb-1">背面</div>
                            <MathText content={d.back} className="text-xs" />
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <label className="text-[11px] text-[var(--text-muted)]">正面问题</label>
                            <textarea
                              rows={3}
                              value={d.front}
                              onChange={(e) =>
                                setDraftItems((prev) =>
                                  prev.map((item) =>
                                    item.id === d.id ? { ...item, front: e.target.value } : item
                                  )
                                )
                              }
                              className="w-full px-2.5 py-1.5 text-xs academic-input rounded-lg leading-relaxed"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] text-[var(--text-muted)]">背面答案与要点</label>
                            <textarea
                              rows={3}
                              value={d.back}
                              onChange={(e) =>
                                setDraftItems((prev) =>
                                  prev.map((item) =>
                                    item.id === d.id ? { ...item, back: e.target.value } : item
                                  )
                                )
                              }
                              className="w-full px-2.5 py-1.5 text-xs academic-input rounded-lg leading-relaxed"
                            />
                          </div>
                        </div>
                      )}

                      {d.source_excerpt && (
                        <div className="text-[11px] text-[var(--text-muted)] line-clamp-2 border-t border-[var(--border-subtle)] pt-1.5">
                          原文摘录：{d.source_excerpt}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[var(--border-subtle)] shrink-0">
          {!inReviewStage ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={extracting || !selectedMaterialId || selectedChapters.length === 0}
                onClick={() => void handleStartExtract()}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {extracting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {extracting ? '后台提炼中...' : '开始 AI 提炼草稿卡'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={publishing}
                onClick={() => void handleDiscardAllDrafts()}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                全部丢弃
              </button>
              <button
                type="button"
                disabled={publishing || checkedDrafts.length === 0}
                onClick={() => void handlePublishSelected()}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {publishing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                发布选中卡片入库（{checkedDrafts.length} 张）
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
