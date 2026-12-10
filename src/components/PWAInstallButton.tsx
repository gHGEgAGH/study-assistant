import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        title="安装为桌面 / 手机独立应用（伪 App）"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent)]/25 hover:bg-[var(--accent)] hover:text-white transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">安装应用</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="添加到 iPhone / iPad 主屏幕"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent)]/25 hover:bg-[var(--accent)] hover:text-white transition-colors whitespace-nowrap shrink-0"
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">桌面 App</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="academic-card rounded-2xl max-w-sm w-full p-6 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  在 iPhone / iPad 上安装为独立应用
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="text-xs text-[var(--text-secondary)] space-y-2.5 leading-[1.7] list-decimal list-inside">
                <li>
                  在 Safari 浏览器底部/顶部工具栏点击{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Share className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                    分享
                  </span>{' '}
                  按钮。
                </li>
                <li>
                  向下滑动菜单，点击{' '}
                  <strong className="text-[var(--text-primary)]">「添加到主屏幕」</strong>。
                </li>
                <li>
                  点击右上角 <strong className="text-[var(--text-primary)]">添加</strong>，之后从手机桌面打开即可全屏无地址栏运行。
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2 text-xs font-medium rounded-xl bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] transition-colors"
              >
                我知道了
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
