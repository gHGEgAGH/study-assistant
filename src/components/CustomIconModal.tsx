import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ImagePlus,
  Loader2,
  RotateCcw,
  Share,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  applyPwaIconToDocument,
  GeneratedIconBundle,
  generateIconBundleFromFile,
  PwaIconState,
  saveCachedPwaIconState,
} from '../lib/pwaIconManager';
import { ImageCropperModal } from './ImageCropperModal';

interface CustomIconModalProps {
  open: boolean;
  token: string;
  iconState: PwaIconState;
  onIconStateChange: (next: PwaIconState) => void;
  onClose: () => void;
}

export const CustomIconModal: React.FC<CustomIconModalProps> = ({
  open,
  token,
  iconState,
  onIconStateChange,
  onClose,
}) => {
  const [bundle, setBundle] = useState<GeneratedIconBundle | null>(null);
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingIconFile, setPendingIconFile] = useState<File | null>(null);

  if (!open) return null;

  const fullManifestUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${iconState.manifestUrl}`
      : iconState.manifestUrl;

  const processIconFile = async (targetFile: File) => {
    setPendingIconFile(null);
    setProcessing(true);
    setError('');
    setNotice('');
    try {
      const generated = await generateIconBundleFromFile(targetFile);
      setBundle(generated);
      setNotice('已根据所选区域生成 180×180 / 192×192 / 512×512 及自适应安全区图标，点击下方「保存并应用」即可同步生效。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '图标处理失败，请重试。');
    } finally {
      setProcessing(false);
    }
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setNotice('');
    setPendingIconFile(file);
  };

  const handleSave = async () => {
    if (!bundle) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const next = await apiFetch<PwaIconState>('/api/pwa/icon', token, {
        method: 'POST',
        body: JSON.stringify({
          icon180Base64: bundle.icon180Base64,
          icon192Base64: bundle.icon192Base64,
          icon512Base64: bundle.icon512Base64,
          maskable512Base64: bundle.maskable512Base64,
        }),
      });
      applyPwaIconToDocument(next);
      saveCachedPwaIconState(next);
      onIconStateChange(next);
      setBundle(null);
      setNotice('自定义应用图标已保存至云端并实时更新到当前 Manifest，现在可重新添加到手机桌面或通过 PWABuilder 打包！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存自定义图标失败');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefault = async () => {
    setResetting(true);
    setError('');
    setNotice('');
    try {
      const next = await apiFetch<PwaIconState>('/api/pwa/icon', token, {
        method: 'DELETE',
      });
      applyPwaIconToDocument(next);
      saveCachedPwaIconState(next);
      onIconStateChange(next);
      setBundle(null);
      setNotice('已恢复 day in and day out 默认学术图标。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复默认图标失败');
    } finally {
      setResetting(false);
    }
  };

  const handleDownloadPack = () => {
    const targets: Array<{ name: string; href: string }> = bundle
      ? [
          { name: 'apple-touch-icon-180.png', href: `data:image/png;base64,${bundle.icon180Base64}` },
          { name: 'pwa-192x192.png', href: `data:image/png;base64,${bundle.icon192Base64}` },
          { name: 'pwa-512x512.png', href: `data:image/png;base64,${bundle.icon512Base64}` },
          { name: 'pwa-maskable-512x512.png', href: `data:image/png;base64,${bundle.maskable512Base64}` },
        ]
      : [
          { name: 'apple-touch-icon-180.png', href: iconState.icons.icon180 },
          { name: 'pwa-192x192.png', href: iconState.icons.icon192 },
          { name: 'pwa-512x512.png', href: iconState.icons.icon512 },
          { name: 'pwa-maskable-512x512.png', href: iconState.icons.maskable512 },
        ];

    targets.forEach((item, idx) => {
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = item.href;
        a.download = item.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, idx * 140);
    });
  };

  const handleCopyManifest = async () => {
    await navigator.clipboard.writeText(fullManifestUrl);
    setCopiedManifest(true);
    setTimeout(() => setCopiedManifest(false), 2000);
  };

  const previewUrl = bundle?.previewDataUrl || iconState.icons.icon192;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="自定义应用图标与桌面 App 配置"
    >
      <div className="academic-card rounded-2xl max-w-lg w-full p-6 space-y-5 my-auto">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              自定义应用图标（day in and day out）
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              支持 PNG / SVG / JPG，自动生成多尺寸桌面图标与 PWABuilder 安装包清单
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Preview + Upload Trigger */}
        <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-xl academic-subtle">
          <div className="shrink-0 flex flex-col items-center gap-2">
            <div className="w-20 h-20 rounded-[22px] overflow-hidden border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-sm">
              <img
                src={previewUrl}
                alt="day in and day out 应用图标预览"
                className="w-full h-full object-cover"
              />
            </div>
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              {bundle ? '待保存预览' : iconState.hasCustomIcon ? '当前自定义图标' : '默认图标'}
            </span>
          </div>

          <div className="flex-1 space-y-3 text-center sm:text-left">
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              上传你的个性方形图片后，前端会自动裁切并生成 <span className="font-mono">180 / 192 / 512 / Maskable</span> 全套图标，并持久保存至云端。
            </p>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
              <label className="relative inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white cursor-pointer transition-colors">
                {processing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在裁切生成...
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-3.5 h-3.5" />
                    选择 PNG / SVG / JPG
                  </>
                )}
                <input
                  type="file"
                  accept="image/png,image/svg+xml,image/jpeg,image/webp,.png,.svg,.jpg,.jpeg"
                  onChange={handleFilePick}
                  disabled={processing || saving}
                  className="sr-only"
                />
              </label>

              {iconState.hasCustomIcon && (
                <button
                  type="button"
                  onClick={handleResetDefault}
                  disabled={resetting || saving}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors"
                >
                  {resetting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  恢复默认
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        {notice && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 leading-relaxed">
            {notice}
          </div>
        )}

        {bundle && (
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 shadow-xs"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                正在上传同步至云端与 Manifest...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                保存并应用自定义图标
              </>
            )}
          </button>
        )}

        {/* Manifest & Packaging Guide */}
        <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
              <Smartphone className="w-4 h-4 text-[var(--accent-text)]" />
              重新生成桌面图标与 Android APK 打包引导
            </span>
            <button
              type="button"
              onClick={handleDownloadPack}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              下载多尺寸 PNG
            </button>
          </div>

          <div className="space-y-1.5 text-xs text-[var(--text-secondary)] leading-[1.7]">
            <p>
              <strong>1. iOS / Android 桌面更新图标：</strong>保存图标后刷新一次页面，然后从系统桌面删除旧快捷方式，再通过浏览器{' '}
              <span className="inline-flex items-center gap-0.5 font-medium text-[var(--text-primary)]">
                <Share className="w-3 h-3" /> 添加到主屏幕 / 安装应用
              </span>{' '}
              即可展示新图标与全屏独立窗口。
            </p>
            <p>
              <strong>2. Android PWABuilder 打包 APK：</strong>访问 PWABuilder 时可输入站点地址或复制下方专属 Manifest 链接：
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={fullManifestUrl}
              className="flex-1 min-w-0 px-3 py-2 text-[11px] font-mono academic-input rounded-lg"
            />
            <button
              type="button"
              onClick={handleCopyManifest}
              className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] shrink-0"
            >
              {copiedManifest ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedManifest ? '已复制' : '复制'}
            </button>
          </div>
        </div>
      </div>

      <ImageCropperModal
        open={Boolean(pendingIconFile)}
        file={pendingIconFile}
        lockAspectRatio={1}
        outputMime="image/png"
        title="裁切应用图标（1:1 正方形）"
        subtitle="拖动或缩放调整图标居中区域，支持 90° 旋转与原图跳过"
        onConfirmCropped={(croppedFile) => {
          void processIconFile(croppedFile);
        }}
        onUseOriginal={(originalFile) => {
          void processIconFile(originalFile);
        }}
        onCancel={() => setPendingIconFile(null)}
      />
    </div>
  );
};
