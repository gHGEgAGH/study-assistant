import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookmarkPlus,
  BookOpenCheck,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Crop,
  FileText,
  FileUp,
  History,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {
  EnglishVariant,
  EssayGradingRecord,
  EssayType,
  ProviderChoice,
  PublicConfig,
  SubjectConfig,
} from '../types';
import { apiFetch } from '../lib/api';
import { createSrsCard, type CreateSrsCardPayload } from '../lib/srsApi';
import {
  buildClicheCorpusCardPayload,
  buildGrammarCorpusCardPayload,
  buildRewriteCorpusCardPayload,
  computeEssayTrendStats,
  type EssayTrendPoint,
} from '../lib/essayAnalytics';
import { extractDocumentInBrowser } from '../lib/docParser';
import { compressImageToBase64 } from '../lib/imageUtils';
import { ImageCropperModal } from './ImageCropperModal';

interface EssayGraderTabProps {
  token: string;
  config: PublicConfig;
  subjects: SubjectConfig[];
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

const EssayScoreSparkChart: React.FC<{
  title: string;
  points: EssayTrendPoint[];
  accentColor: string;
}> = ({ title, points, accentColor }) => {
  const width = 320;
  const height = 112;
  const padL = 28;
  const padR = 14;
  const padT = 14;
  const padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const latest = points[points.length - 1];
  const first = points[0];
  const delta = latest && first && points.length >= 2 ? Math.round((latest.score - first.score) * 10) / 10 : null;

  const coords = points.map((pt, idx) => {
    const x =
      points.length <= 1
        ? padL + innerW / 2
        : padL + (idx / (points.length - 1)) * innerW;
    const ratio = pt.maxScore > 0 ? Math.min(1, Math.max(0, pt.score / pt.maxScore)) : 0;
    const y = padT + innerH * (1 - ratio);
    return { x, y, pt };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

  return (
    <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[var(--text-primary)]">{title}</span>
        {latest ? (
          <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
            最近 {latest.score}/{latest.maxScore}
            {delta !== null && (
              <span
                className={`ml-1.5 font-semibold ${
                  delta > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : delta < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                ({delta > 0 ? `+${delta}` : delta})
              </span>
            )}
          </span>
        ) : (
          <span className="text-[11px] text-[var(--text-muted)]">暂无样本</span>
        )}
      </div>

      {points.length === 0 ? (
        <div className="h-[112px] flex items-center justify-center text-[11px] text-[var(--text-muted)]">
          完成该题型批改后将自动绘制提分折线
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-[112px] overflow-visible"
          role="img"
          aria-label={`${title}得分折线图`}
        >
          {[0, 0.5, 1].map((tick) => {
            const y = padT + innerH * (1 - tick);
            const label = `${Math.round(tick * 100)}%`;
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity={0.12}
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={padL - 4}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="currentColor"
                  opacity={0.55}
                >
                  {label}
                </text>
              </g>
            );
          })}

          {coords.length >= 2 && (
            <polyline
              fill="none"
              stroke={accentColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polylinePoints}
            />
          )}

          {coords.map((c, idx) => (
            <g key={c.pt.id}>
              <circle
                cx={c.x}
                cy={c.y}
                r="3.5"
                fill={accentColor}
                stroke="var(--bg-surface)"
                strokeWidth="1.5"
              >
                <title>
                  {`${c.pt.dateLabel} · ${c.pt.score}/${c.pt.maxScore}分 (${c.pt.pct}%) · ${c.pt.title}`}
                </title>
              </circle>
              <text
                x={c.x}
                y={Math.max(9, c.y - 6)}
                textAnchor="middle"
                fontSize="9"
                fontWeight="600"
                fill={accentColor}
              >
                {c.pt.score}
              </text>
              {(idx === 0 || idx === coords.length - 1 || coords.length <= 6) && (
                <text
                  x={c.x}
                  y={height - 4}
                  textAnchor="middle"
                  fontSize="9"
                  fill="currentColor"
                  opacity={0.6}
                >
                  {c.pt.dateLabel}
                </text>
              )}
            </g>
          ))}
        </svg>
      )}
    </div>
  );
};

const SUB_SCORE_LABELS: Array<{
  key: 'content' | 'language' | 'coherence' | 'format_and_prompt';
  label: string;
}> = [
  { key: 'content', label: '内容要点与立意' },
  { key: 'language', label: '语言准确与丰富度' },
  { key: 'coherence', label: '段落结构与衔接' },
  { key: 'format_and_prompt', label: '格式与审题契合度' },
];

function countEnglishWords(text: string): number {
  const matches = text.trim().match(/[A-Za-z0-9'-]+/g);
  return matches ? matches.length : 0;
}

export const EssayGraderTab: React.FC<EssayGraderTabProps> = ({
  token,
  config,
  subjects,
  onNotify,
}) => {
  const preferredVariant: EnglishVariant = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    const hasEng2 = active.some((s) => s.category === 'english2');
    const hasEng1 = active.some((s) => s.category === 'english1');
    if (hasEng2 && !hasEng1) return '英语二';
    return '英语一';
  }, [subjects]);

  const [englishVariant, setEnglishVariant] = useState<EnglishVariant>(preferredVariant);
  const [essayType, setEssayType] = useState<EssayType>('large');
  const [promptTitle, setPromptTitle] = useState('');
  const [essayText, setEssayText] = useState('');
  const [providerChoice, setProviderChoice] = useState<ProviderChoice>('auto');

  useEffect(() => {
    setEnglishVariant(preferredVariant);
  }, [preferredVariant]);

  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [cropTarget, setCropTarget] = useState<'essay' | 'prompt'>('essay');
  const [lastRawImageFile, setLastRawImageFile] = useState<File | null>(null);
  const [lastRawPromptImageFile, setLastRawPromptImageFile] = useState<File | null>(null);
  const [promptImage, setPromptImage] = useState<{
    dataUrl: string;
    base64: string;
    mimeType: string;
    sizeKb: number;
  } | null>(null);
  const [compressingPromptImage, setCompressingPromptImage] = useState(false);

  const [ocrLoading, setOcrLoading] = useState(false);
  const [fileParsing, setFileParsing] = useState(false);
  const [fileProgress, setFileProgress] = useState('');
  const [grading, setGrading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [visionDegradedNotice, setVisionDegradedNotice] = useState('');

  const [history, setHistory] = useState<EssayGradingRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [tableMissing, setTableMissing] = useState(false);
  const [activeRecord, setActiveRecord] = useState<EssayGradingRecord | null>(null);
  const activeRecordIdRef = useRef<string | null>(null);
  const [copiedRewrite, setCopiedRewrite] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // GAP-13：语料收藏至 SRS 记忆卡状态（按条目键记录加载/已收入）
  const [savingCorpusKey, setSavingCorpusKey] = useState<string | null>(null);
  const [savedCorpusKeys, setSavedCorpusKeys] = useState<Record<string, 'created' | 'duplicate'>>(
    {}
  );
  const [corpusFeedback, setCorpusFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const trendStats = useMemo(() => computeEssayTrendStats(history), [history]);

  const handleSaveCorpusToSrs = async (corpusKey: string, payload: CreateSrsCardPayload) => {
    if (!token) return;
    setSavingCorpusKey(corpusKey);
    setCorpusFeedback(null);
    try {
      const res = await createSrsCard(token, payload);
      const isDup = res.created === 0 && res.skipped > 0;
      setSavedCorpusKeys((prev) => ({
        ...prev,
        [corpusKey]: isDup ? 'duplicate' : 'created',
      }));
      const msg = isDup
        ? '该写作语料已在记忆卡库中（已自动去重），无需重复收入。'
        : `已收入「${payload.subject} · ${payload.sub_module || '考研写作'}」记忆卡，可在学习中心翻卡背诵！`;
      setCorpusFeedback({ type: 'success', message: msg });
      onNotify?.('success', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '收入记忆卡失败，请稍后重试';
      setCorpusFeedback({ type: 'error', message: msg });
      onNotify?.('error', msg);
    } finally {
      setSavingCorpusKey(null);
    }
  };

  useEffect(() => {
    activeRecordIdRef.current = activeRecord?.id ?? null;
  }, [activeRecord]);

  const wordCount = useMemo(() => countEnglishWords(essayText), [essayText]);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ essays?: EssayGradingRecord[]; tableMissing?: boolean }>(
        '/api/essays',
        token
      );
      setTableMissing(Boolean(res?.tableMissing));
      const list = Array.isArray(res?.essays) ? res.essays : [];
      setHistory(list);
      if (list.length > 0 && !activeRecordIdRef.current) {
        setActiveRecord(list[0]);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingHistory(false);
    }
  }, [token]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    setCropTarget('essay');
    setLastRawImageFile(file);
    setPendingCropFile(file);
  };

  const handlePromptImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    setVisionDegradedNotice('');
    setCropTarget('prompt');
    setLastRawPromptImageFile(file);
    setPendingCropFile(file);
  };

  const handleCroppedPromptImage = async (croppedFile: File) => {
    setPendingCropFile(null);
    setCompressingPromptImage(true);
    setErrorMsg('');
    setNoticeMsg('');
    setVisionDegradedNotice('');
    try {
      // Compress prompt chart/cartoon to <= 1024px JPEG so request stays lightweight and DB stays 0-bloat
      const compressed = await compressImageToBase64(croppedFile, 1024, 0.72);
      const sizeKb = Math.max(1, Math.round((compressed.base64.length * 3) / 4 / 1024));
      setPromptImage({
        dataUrl: compressed.dataUrl,
        base64: compressed.base64,
        mimeType: compressed.mimeType,
        sizeKb,
      });
      setNoticeMsg(
        `已载入并压缩大作文题图（约 ${sizeKb} KB），仅用于本次 AI 审题识别，不写入数据库占配额。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '题图裁切压缩失败');
    } finally {
      setCompressingPromptImage(false);
    }
  };

  const handleCroppedImageOcr = async (croppedFile: File) => {
    setPendingCropFile(null);
    setOcrLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const compressed = await compressImageToBase64(croppedFile);
      const res = await apiFetch<{ text: string; usedProvider: string }>(
        '/api/essays/ocr-image',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            imageBase64: compressed.dataUrl,
            mimeType: compressed.mimeType,
            essayType,
            englishVariant,
            providerChoice,
          }),
        }
      );
      const extracted = (res.text || '').trim();
      if (!extracted) {
        throw new Error('未能从图片中识别出英文作文文本，请调整裁切框或保持光线充足后重试。');
      }
      setEssayText((prev) => (prev.trim() ? `${prev.trim()}\n\n${extracted}` : extracted));
      setNoticeMsg(`已完成作文拍照转录（${res.usedProvider}，保留原始拼写与表达以便精准扣分）。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '作文拍照识别失败');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleDocumentPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFileParsing(true);
    setFileProgress('正在读取作文文档...');
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const parsed = await extractDocumentInBrowser(file, {
        token,
        bookName: file.name,
        defaultChapter: '作文正文',
        providerChoice,
        onProgress: (msg) => setFileProgress(msg),
      });
      const combined = parsed.chapters.map((c) => c.text).join('\n\n').trim();
      if (!combined) {
        throw new Error('文档中未提取到有效文本内容。');
      }
      setEssayText(combined.slice(0, 18000));
      setNoticeMsg(`已从《${file.name}》导入正文内容，请核对后点击开始批改。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入作文文件失败');
    } finally {
      setFileParsing(false);
      setFileProgress('');
    }
  };

  const handleGradeEssay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (essayText.trim().length < 15) {
      setErrorMsg('请先输入、拍照识别或导入至少 15 个字符的英文作文。');
      return;
    }

    setGrading(true);
    setErrorMsg('');
    setNoticeMsg('');
    setVisionDegradedNotice('');
    try {
      const attachPromptImg = essayType === 'large' && promptImage;
      const res = await apiFetch<{
        essay: EssayGradingRecord;
        visionUsed?: boolean;
        visionDegraded?: boolean;
        visionNotice?: string;
      }>('/api/essays/grade', token, {
        method: 'POST',
        body: JSON.stringify({
          englishVariant,
          essayType,
          promptTitle: promptTitle.trim(),
          ...(attachPromptImg
            ? {
                promptImageBase64: attachPromptImg.base64,
                promptImageMimeType: attachPromptImg.mimeType,
              }
            : {}),
          essayText: essayText.trim(),
          providerChoice,
        }),
      });
      if (res?.essay) {
        setActiveRecord(res.essay);
        setHistory((prev) => [res.essay, ...prev.filter((item) => item.id !== res.essay.id)]);
        setTableMissing(false);
        if (res.visionDegraded && res.visionNotice) {
          setVisionDegradedNotice(res.visionNotice);
        }
        setNoticeMsg(
          `批改完成！预估得分 ${res.essay.score}/${res.essay.max_score} 分（${res.essay.tier_label}）${
            res.visionUsed ? ' · 已结合所附题图核查审题' : ''
          }`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '作文批改失败，请稍后重试');
    } finally {
      setGrading(false);
    }
  };

  const handleDeleteRecord = async (id: string) => {
    setDeletingId(id);
    try {
      await apiFetch(`/api/essays/${id}`, token, { method: 'DELETE' });
      const next = history.filter((item) => item.id !== id);
      setHistory(next);
      if (activeRecord?.id === id) {
        setActiveRecord(next[0] || null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除批改记录失败');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopyRewrite = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRewrite(true);
      setTimeout(() => setCopiedRewrite(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-6">
      {(tableMissing || config.essayGradingsReady === false) && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1 leading-relaxed">
            <div className="font-semibold">
              检测到 Supabase 尚未创建「essay_gradings」作文批改表
            </div>
            <div>
              请在 Supabase Dashboard → SQL Editor 中执行最新的{' '}
              <code className="px-1.5 py-0.5 rounded bg-amber-500/15 font-mono">
                supabase_schema.sql
              </code>{' '}
              （增量运行安全无副作用），完成后即可正常保存作文批改历史。
            </div>
          </div>
        </div>
      )}

      {/* GAP-13：纯前端历史作文提分趋势、四维均分与高频病灶 Top 5 */}
      {trendStats.totalCount > 0 && (
        <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3.5">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                英语作文提分趋势与高频病灶诊断
              </h3>
            </div>
            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
              已统计 {trendStats.totalCount} 篇历史精批（小作文 {trendStats.smallSeries.length} 篇 · 大作文{' '}
              {trendStats.largeSeries.length} 篇）
            </span>
          </div>

          {/* 大小作文得分折线图 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <EssayScoreSparkChart
              title="小作文（应用文 · 10分制）提分曲线"
              points={trendStats.smallSeries}
              accentColor="#10b981"
            />
            <EssayScoreSparkChart
              title="大作文（图画/图表）提分曲线"
              points={trendStats.largeSeries}
              accentColor="#6366f1"
            />
          </div>

          {/* 四维均分 */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {trendStats.dimensionAverages.map((dim) => (
              <div
                key={dim.key}
                className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-1 text-[11px]">
                  <span className="font-medium text-[var(--text-secondary)] truncate">
                    {dim.label}
                  </span>
                  <span className="font-mono tabular-nums font-bold text-[var(--accent-text)] shrink-0">
                    {dim.sampleCount > 0 ? `${dim.avgPct}%` : '--'}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, dim.avgPct))}%` }}
                  />
                </div>
                <div className="text-[10px] text-[var(--text-muted)] font-mono tabular-nums">
                  {dim.sampleCount > 0
                    ? `均分 ${dim.avgScore}/${dim.avgMax}（${dim.sampleCount} 篇）`
                    : '暂无维度分'}
                </div>
              </div>
            ))}
          </div>

          {/* 高频套话 Top 5 + 高频语法病灶 Top 5 */}
          {(trendStats.topCliches.length > 0 || trendStats.topGrammarIssues.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                  <span>高频滥用套话 Top 5</span>
                  <span className="text-[10px] font-normal text-[var(--text-muted)]">
                    按累计命中频次排序
                  </span>
                </div>
                {trendStats.topCliches.length === 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    历史作文暂未检出重复套话，继续保持自然表达！
                  </p>
                ) : (
                  <div className="space-y-2">
                    {trendStats.topCliches.map((item, idx) => (
                      <div
                        key={item.phrase}
                        className="flex items-start justify-between gap-2 text-xs p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-mono font-medium text-[var(--text-primary)] truncate">
                            {idx + 1}. “{item.phrase}”
                          </div>
                          {item.latestUpgrade && (
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-300 truncate">
                              升格：{item.latestUpgrade}
                            </div>
                          )}
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] font-semibold tabular-nums shrink-0">
                          {item.count} 次
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                  <span>高频语法与扣分病灶 Top 5</span>
                  <span className="text-[10px] font-normal text-[var(--text-muted)]">
                    来自语法纠错与逐句扣分
                  </span>
                </div>
                {trendStats.topGrammarIssues.length === 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    暂未聚合出重复语法病灶。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {trendStats.topGrammarIssues.map((item, idx) => (
                      <div
                        key={item.label}
                        className="flex items-start justify-between gap-2 text-xs p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-[var(--text-primary)] truncate">
                            {idx + 1}. {item.label}
                          </div>
                          {item.sampleCorrected && (
                            <div className="text-[11px] text-[var(--text-muted)] truncate">
                              示例修正：{item.sampleCorrected}
                            </div>
                          )}
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-semibold tabular-nums shrink-0">
                          {item.count} 次
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: Essay Input & Controls */}
        <div className="lg:col-span-5 space-y-5">
          <section className="academic-card rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="border-b border-[var(--border-subtle)] pb-4">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                考研{englishVariant}作文精批（大作文 + 小作文）
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
                支持英语一（图画 20 分）与英语二（图表 15 分）双档位标准；自动检测套话模板并逐句扣分
              </p>
            </div>

            <form onSubmit={handleGradeEssay} className="space-y-4">
              {/* Exam Track Variant Switcher (English 1 vs English 2) */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  考卷科目档位（自动随账号科目切换，也可手动切换）
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                  {(['英语一', '英语二'] as EnglishVariant[]).map((variant) => (
                    <button
                      key={variant}
                      type="button"
                      onClick={() => setEnglishVariant(variant)}
                      className={`py-1.5 px-2.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                        englishVariant === variant
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {variant === '英语一' ? '英语一（图画 20 分）' : '英语二（图表 15 分）'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Type Switcher */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  选择作文题型与满分标准
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
                  <button
                    type="button"
                    onClick={() => setEssayType('small')}
                    className={`py-2 px-3 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                      essayType === 'small'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    小作文 · 应用文（10分）
                  </button>
                  <button
                    type="button"
                    onClick={() => setEssayType('large')}
                    className={`py-2 px-3 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                      essayType === 'large'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {englishVariant === '英语二'
                      ? '大作文 · 图表作文（15分）'
                      : '大作文 · 图画作文（20分）'}
                  </button>
                </div>
              </div>

              {/* Prompt Requirements (+ Picture/Chart Image Upload for Large Essay) */}
              <div className="space-y-2.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  {essayType === 'large'
                    ? englishVariant === '英语二'
                      ? '题目要求 / 柱状图·折线图·饼图数据说明（选填，支持文字 + 附带题图）'
                      : '题目要求 / 图画或寓意说明（选填，支持文字 + 附带题图）'
                    : '题目要求 / 书信情境说明（选填）'}
                </label>
                {essayType === 'large' ? (
                  <textarea
                    rows={2}
                    value={promptTitle}
                    onChange={(e) => setPromptTitle(e.target.value)}
                    placeholder={
                      englishVariant === '英语二'
                        ? '如：柱状图展示2015-2025某校大学生毕业去向百分比变化、调查居民阅读方式饼图等（可同时在下方附带题图）...'
                        : '如：图画内容为青年登山合作或“选择与坚持”漫画，寓意面对困难保持探索精神（可同时在下方附带题图）...'
                    }
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl leading-relaxed"
                  />
                ) : (
                  <input
                    type="text"
                    value={promptTitle}
                    onChange={(e) => setPromptTitle(e.target.value)}
                    placeholder="如：Write a letter of recommendation / 写一封邀请信或建议信..."
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                  />
                )}

                {essayType === 'large' && (
                  <div className="p-3 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        图画 / 图表原题截图（接入裁切器并压缩，仅用于本次 AI 审题）
                      </span>
                      <div className="flex items-center gap-1.5">
                        <label className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                          {compressingPromptImage ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                          ) : (
                            <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                          )}
                          <span>拍照题图</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            disabled={compressingPromptImage || grading}
                            onChange={handlePromptImagePick}
                            className="sr-only"
                          />
                        </label>
                        <label className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors">
                          <ImageIcon className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                          <span>上传题图</span>
                          <input
                            type="file"
                            accept="image/*,.png,.jpg,.jpeg,.webp"
                            disabled={compressingPromptImage || grading}
                            onChange={handlePromptImagePick}
                            className="sr-only"
                          />
                        </label>
                      </div>
                    </div>

                    {promptImage && (
                      <div className="flex items-center gap-3 p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <img
                          src={promptImage.dataUrl}
                          alt="大作文题目图画或图表预览"
                          className="w-16 h-16 object-cover rounded-lg border border-[var(--border-subtle)] shrink-0 bg-white"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                            已附带题目原图（压缩后 ~{promptImage.sizeKb} KB）
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] leading-snug">
                            批改时直接送入视觉引擎核对审题，不保存大图至云端数据库。
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {lastRawPromptImageFile && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCropTarget('prompt');
                                  setPendingCropFile(lastRawPromptImageFile);
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline"
                              >
                                <Crop className="w-3 h-3" />
                                重新裁切题图
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setPromptImage(null);
                                setLastRawPromptImageFile(null);
                                setVisionDegradedNotice('');
                              }}
                              className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                            >
                              <X className="w-3 h-3" />
                              移除题图
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Camera / Album / File Upload Actions */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  快速导入作文（拍照接入裁切器 / 上传文档）
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <label className="relative flex flex-col sm:flex-row items-center justify-center gap-1.5 min-h-[44px] py-2 px-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors text-center">
                    {ocrLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)] shrink-0" />
                    ) : (
                      <Camera className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    )}
                    <span className="truncate">拍照裁切</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      disabled={ocrLoading || grading}
                      onChange={handleImagePick}
                      className="sr-only"
                    />
                  </label>

                  <label className="relative flex flex-col sm:flex-row items-center justify-center gap-1.5 min-h-[44px] py-2 px-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors text-center">
                    <Upload className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    <span className="truncate">相册选图</span>
                    <input
                      type="file"
                      accept="image/*,.png,.jpg,.jpeg,.webp"
                      disabled={ocrLoading || grading}
                      onChange={handleImagePick}
                      className="sr-only"
                    />
                  </label>

                  <label className="relative flex flex-col sm:flex-row items-center justify-center gap-1.5 min-h-[44px] py-2 px-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors text-center">
                    {fileParsing ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)] shrink-0" />
                    ) : (
                      <FileUp className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    )}
                    <span className="truncate">导入文档</span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                      disabled={fileParsing || grading}
                      onChange={handleDocumentPick}
                      className="sr-only"
                    />
                  </label>
                </div>

                {lastRawImageFile && !ocrLoading && (
                  <button
                    type="button"
                    onClick={() => {
                      setCropTarget('essay');
                      setPendingCropFile(lastRawImageFile);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline"
                  >
                    <Crop className="w-3 h-3" />
                    重新裁切上次上传的作文照片
                  </button>
                )}

                {fileParsing && fileProgress && (
                  <p className="text-[11px] text-[var(--accent-text)]">{fileProgress}</p>
                )}
              </div>

              {/* Essay Textarea */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-[var(--text-secondary)]">
                    英语作文正文
                  </label>
                  <span className="font-mono tabular-nums text-[var(--text-muted)]">
                    约 {wordCount} 词 · 建议
                    {essayType === 'small'
                      ? '100 词左右'
                      : englishVariant === '英语二'
                      ? '150 词左右'
                      : '160–200 词'}
                  </span>
                </div>
                <textarea
                  rows={10}
                  value={essayText}
                  onChange={(e) => setEssayText(e.target.value)}
                  placeholder={
                    essayType === 'small'
                      ? 'Dear Sir or Madam,\n\nI am writing to...\n\nYours sincerely,\nLi Ming'
                      : `在此输入或粘贴${englishVariant}大作文全文（也可上方拍照裁切或上传 PDF/Word 导入）...`
                  }
                  className="w-full px-3.5 py-3 text-sm academic-input rounded-xl leading-[1.7] font-sans"
                />
              </div>

              {config.llm.customReady && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    阅卷模型引擎
                  </label>
                  <select
                    value={providerChoice}
                    onChange={(e) => setProviderChoice(e.target.value as ProviderChoice)}
                    className="w-full px-3.5 py-2.5 text-sm academic-input rounded-xl"
                  >
                    <option value="auto">
                      自动优选（当前：
                      {config.llm.defaultProvider === 'openai_compatible'
                        ? config.llm.customTextModel
                        : 'Gemini'}
                      ）
                    </option>
                    <option value="openai_compatible">{config.llm.customTextModel}</option>
                    {config.llm.geminiReady && <option value="gemini">Gemini</option>}
                  </select>
                </div>
              )}

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {noticeMsg && (
                <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{noticeMsg}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={grading || ocrLoading || fileParsing || compressingPromptImage}
                className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
              >
                {grading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {essayType === 'large' && promptImage
                      ? '正在识图审题并逐句精批大作文...'
                      : '正在逐句精批与检测套话模板...'}
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    开始{englishVariant}阅卷级批改
                  </>
                )}
              </button>
            </form>
          </section>

          {/* Saved History List */}
          <section className="academic-card rounded-2xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <History className="w-4 h-4 text-[var(--accent-text)]" />
                <span>批改历史档案（{history.length}）</span>
              </div>
              {loadingHistory && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--text-muted)]" />}
            </div>

            {history.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-3 text-center">
                暂无历史批改记录，完成上方批改后将自动归档至此。
              </p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {history.map((item) => {
                  const isActive = activeRecord?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border transition-colors flex items-start justify-between gap-2 ${
                        isActive
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveRecord(item)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            {item.english_variant ||
                              (item.essay_type === 'large' && item.max_score === 15
                                ? '英语二'
                                : '英语一')}
                            {' · '}
                            {item.essay_type === 'small' ? '小作文' : '大作文'}
                          </span>
                          <span className="text-xs font-mono font-bold text-[var(--accent-text)]">
                            {item.score}/{item.max_score} 分
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)] truncate">
                            {item.tier_label}
                          </span>
                        </div>
                        <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {item.prompt_title || item.essay_text.slice(0, 60)}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {new Date(item.created_at).toLocaleString()}
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={deletingId === item.id}
                        onClick={() => handleDeleteRecord(item.id)}
                        title="删除批改记录"
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 hover:bg-red-500/10 transition-colors shrink-0"
                      >
                        {deletingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right: Structured Grading Report */}
        <div className="lg:col-span-7 space-y-5">
          {visionDegradedNotice && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <div className="space-y-1 leading-relaxed">
                <div className="font-semibold">题图识图已自动降级为纯文本批改</div>
                <div>{visionDegradedNotice}</div>
              </div>
            </div>
          )}

          {corpusFeedback && (
            <div
              className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-2 ${
                corpusFeedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-600 dark:text-red-400'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {corpusFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{corpusFeedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setCorpusFeedback(null)}
                aria-label="关闭语料收藏提示"
                className="p-1 opacity-70 hover:opacity-100 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!activeRecord ? (
            <div className="academic-card rounded-2xl p-10 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <BookOpenCheck className="w-6 h-6" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  提交一篇{englishVariant}作文获取精细诊断报告
                </h3>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  系统将严格按考研{englishVariant}大纲档位（{englishVariant === '英语二' ? '小作文10分 / 图表大作文15分' : '小作文10分 / 图画大作文20分'}）打分，逐条识别高频滥用模板套话、标出逐句扣分点，并生成升格范文。
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Score Overview + Sub-Scores */}
              <section className="academic-card rounded-2xl p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                      <span className="font-semibold text-[var(--accent-text)]">
                        {activeRecord.english_variant ||
                          (activeRecord.essay_type === 'large' && activeRecord.max_score === 15
                            ? '英语二'
                            : '英语一')}
                        {' · '}
                        {activeRecord.essay_type === 'small'
                          ? 'Part A 小作文（应用文）'
                          : activeRecord.max_score === 15 ||
                            activeRecord.english_variant === '英语二'
                          ? 'Part B 大作文（图表作文）'
                          : 'Part B 大作文（图画作文）'}
                      </span>
                      <span>·</span>
                      <span>{activeRecord.used_provider}</span>
                      <span>·</span>
                      <span>{new Date(activeRecord.created_at).toLocaleString()}</span>
                    </div>
                    <h3 className="text-base font-bold text-[var(--text-primary)]">
                      {activeRecord.prompt_title ||
                        `考研${
                          activeRecord.english_variant ||
                          (activeRecord.essay_type === 'large' && activeRecord.max_score === 15
                            ? '英语二'
                            : '英语一')
                        }作文精批诊断报告`}
                    </h3>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-3xl font-mono font-bold tabular-nums text-[var(--accent-text)]">
                      {activeRecord.score}
                      <span className="text-sm font-normal text-[var(--text-muted)]">
                        {' '}
                        / {activeRecord.max_score} 分
                      </span>
                    </div>
                    <div className="text-xs font-medium text-[var(--text-secondary)] mt-0.5">
                      {activeRecord.tier_label}
                    </div>
                  </div>
                </div>

                {/* 4 Sub-scores */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {SUB_SCORE_LABELS.map(({ key, label }) => {
                    const item = activeRecord.sub_scores_json?.[key];
                    if (!item) return null;
                    const pct = item.max > 0 ? Math.round((item.score / item.max) * 100) : 0;
                    return (
                      <div
                        key={key}
                        className="p-3.5 rounded-xl academic-subtle space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[var(--text-primary)]">{label}</span>
                          <span className="font-mono tabular-nums font-bold text-[var(--accent-text)]">
                            {item.score}/{item.max}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[var(--accent)]"
                            style={{ width: `${Math.min(100, Math.max(6, pct))}%` }}
                          />
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                          {item.comment}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {activeRecord.overall_feedback && (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      阅卷总评与优先提分方向
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-[1.75] whitespace-pre-line">
                      {activeRecord.overall_feedback}
                    </p>
                  </div>
                )}
              </section>

              {/* Cliche / Template Risk Detector */}
              <section className="academic-card rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                      热门模板 / 套话检测与降档风险提示（
                      {activeRecord.cliche_warnings_json?.length || 0}）
                    </h4>
                  </div>
                </div>

                {!activeRecord.cliche_warnings_json ||
                activeRecord.cliche_warnings_json.length === 0 ? (
                  <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
                    未检测到明显的烂大街模板句或空洞套话，语言自然度表现良好！
                  </div>
                ) : (
                  <div className="space-y-3">
                    {activeRecord.cliche_warnings_json.map((cw, idx) => (
                      <div
                        key={idx}
                        className={`p-4 rounded-xl border space-y-2 text-xs ${
                          cw.risk_level === 'high'
                            ? 'bg-red-500/8 border-red-500/25'
                            : 'bg-amber-500/8 border-amber-500/25'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-[var(--text-primary)]">
                            “{cw.phrase}”
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                              cw.risk_level === 'high'
                                ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {cw.risk_level === 'high' ? '高套话降档风险' : '轻度套话提醒'}
                          </span>
                        </div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          风险原因：{cw.reason}
                        </p>
                        <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-emerald-700 dark:text-emerald-300 flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold">地道替换建议：</span>
                            {cw.upgrade_suggestion}
                          </div>
                          {(() => {
                            const cKey = `cliche_${activeRecord.id}_${idx}`;
                            const status = savedCorpusKeys[cKey];
                            const busy = savingCorpusKey === cKey;
                            const recordSubject =
                              activeRecord.english_variant ||
                              (activeRecord.essay_type === 'large' && activeRecord.max_score === 15
                                ? '英语二'
                                : '英语一');
                            return (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void handleSaveCorpusToSrs(
                                    cKey,
                                    buildClicheCorpusCardPayload(cw, recordSubject)
                                  )
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium shrink-0 transition-colors ${
                                  status
                                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                                }`}
                              >
                                {busy ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : status ? (
                                  <Check className="w-3 h-3" />
                                ) : (
                                  <BookmarkPlus className="w-3 h-3 text-[var(--accent-text)]" />
                                )}
                                <span>
                                  {status === 'duplicate'
                                    ? '已在卡库'
                                    : status === 'created'
                                    ? '已收入卡库'
                                    : '收入记忆卡'}
                                </span>
                              </button>
                            );
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Sentence-by-Sentence Deduction Annotations */}
              <section className="academic-card rounded-2xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-rose-500 shrink-0" />
                  <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                    逐句扣分标注与改写纠偏（
                    {activeRecord.sentence_deductions_json?.length || 0}）
                  </h4>
                </div>

                {!activeRecord.sentence_deductions_json ||
                activeRecord.sentence_deductions_json.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    全文句式严谨，暂未标注明显逐句扣分项。
                  </p>
                ) : (
                  <div className="space-y-3">
                    {activeRecord.sentence_deductions_json.map((sd, idx) => (
                      <div
                        key={idx}
                        className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            {sd.issue_type} · {sd.deduction}
                          </span>
                        </div>
                        <div className="p-2.5 rounded-lg bg-rose-500/8 border border-rose-500/20 text-[var(--text-primary)]">
                          <span className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold mr-1.5">
                            原句:
                          </span>
                          {sd.sentence}
                        </div>
                        {sd.correction && (
                          <div className="p-2.5 rounded-lg bg-emerald-500/8 border border-emerald-500/20 text-[var(--text-primary)]">
                            <span className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold mr-1.5">
                              修正:
                            </span>
                            {sd.correction}
                          </div>
                        )}
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {sd.explanation}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Grammar & Vocabulary Upgrades */}
              {activeRecord.grammar_fixes_json &&
                activeRecord.grammar_fixes_json.length > 0 && (
                  <section className="academic-card rounded-2xl p-6 space-y-4">
                    <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                      语法纠错与高分词汇替换清单（{activeRecord.grammar_fixes_json.length}）
                    </h4>
                    <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                      {activeRecord.grammar_fixes_json.map((gf, idx) => {
                        const gKey = `grammar_${activeRecord.id}_${idx}`;
                        const gStatus = savedCorpusKeys[gKey];
                        const gBusy = savingCorpusKey === gKey;
                        const recordSubject =
                          activeRecord.english_variant ||
                          (activeRecord.essay_type === 'large' && activeRecord.max_score === 15
                            ? '英语二'
                            : '英语一');
                        return (
                          <div key={idx} className="p-3.5 bg-[var(--bg-surface)] space-y-1 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                                  {gf.category}
                                </span>
                                <span className="line-through text-rose-600 dark:text-rose-400">
                                  {gf.original}
                                </span>
                                <span aria-hidden="true">→</span>
                                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                  {gf.corrected}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={gBusy}
                                onClick={() =>
                                  void handleSaveCorpusToSrs(
                                    gKey,
                                    buildGrammarCorpusCardPayload(gf, recordSubject)
                                  )
                                }
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-medium shrink-0 transition-colors ${
                                  gStatus
                                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]'
                                }`}
                              >
                                {gBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : gStatus ? (
                                  <Check className="w-3 h-3" />
                                ) : (
                                  <BookmarkPlus className="w-3 h-3 text-[var(--accent-text)]" />
                                )}
                                <span>
                                  {gStatus === 'duplicate'
                                    ? '已在卡库'
                                    : gStatus === 'created'
                                    ? '已收入'
                                    : '收入记忆卡'}
                                </span>
                              </button>
                            </div>
                            {gf.note && (
                              <p className="text-[11px] text-[var(--text-muted)]">{gf.note}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

              {/* Polished High-Score Rewrite */}
              {activeRecord.polished_rewrite && (
                <section className="academic-card rounded-2xl p-6 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                      第一档高分升格改写范文
                    </h4>
                    <div className="flex items-center gap-2">
                      {(() => {
                        const rKey = `rewrite_${activeRecord.id}`;
                        const rStatus = savedCorpusKeys[rKey];
                        const rBusy = savingCorpusKey === rKey;
                        return (
                          <button
                            type="button"
                            disabled={rBusy}
                            onClick={() =>
                              void handleSaveCorpusToSrs(
                                rKey,
                                buildRewriteCorpusCardPayload(activeRecord)
                              )
                            }
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                              rStatus
                                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                            }`}
                          >
                            {rBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : rStatus ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                            )}
                            <span>
                              {rStatus === 'duplicate'
                                ? '已在卡库'
                                : rStatus === 'created'
                                ? '已收入记忆卡'
                                : '收入记忆卡'}
                            </span>
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => handleCopyRewrite(activeRecord.polished_rewrite)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)]"
                      >
                        {copiedRewrite ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            复制范文
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="p-4 rounded-xl academic-subtle text-sm text-[var(--text-primary)] whitespace-pre-line leading-[1.8]">
                    {activeRecord.polished_rewrite}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      <ImageCropperModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        outputMime="image/jpeg"
        title={cropTarget === 'prompt' ? '裁切大作文图画 / 图表题图' : '裁切英语作文区域'}
        subtitle={
          cropTarget === 'prompt'
            ? '框选题目中的图画、图表及图注区域，将压缩后送入 AI 核查审题'
            : '框选需要识别的英文作文手写或印刷正文，也可直接使用原图识图'
        }
        onConfirmCropped={(croppedFile) => {
          if (cropTarget === 'prompt') {
            void handleCroppedPromptImage(croppedFile);
          } else {
            void handleCroppedImageOcr(croppedFile);
          }
        }}
        onUseOriginal={(originalFile) => {
          if (cropTarget === 'prompt') {
            void handleCroppedPromptImage(originalFile);
          } else {
            void handleCroppedImageOcr(originalFile);
          }
        }}
        onCancel={() => setPendingCropFile(null)}
      />
    </div>
  );
};
