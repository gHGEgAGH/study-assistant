export interface GeneratedIconBundle {
  icon180Base64: string;
  icon192Base64: string;
  icon512Base64: string;
  maskable512Base64: string;
  previewDataUrl: string;
}

export interface PwaIconState {
  hasCustomIcon: boolean;
  manifestUrl: string;
  icons: {
    icon180: string;
    icon192: string;
    icon512: string;
    maskable512: string;
  };
}

const LOCAL_CACHE_KEY = 'day_in_and_day_out_pwa_icon_cache_v1';

function renderSquarePng(
  img: HTMLImageElement,
  size: number,
  options?: { paddingRatio?: number; backgroundColor?: string; rounded?: boolean }
): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器 Canvas 不可用，无法生成应用图标。');
  }

  const paddingRatio = options?.paddingRatio ?? 0;
  const srcW = img.naturalWidth || img.width || size;
  const srcH = img.naturalHeight || img.height || size;
  const minSide = Math.min(srcW, srcH);
  const sx = (srcW - minSide) / 2;
  const sy = (srcH - minSide) / 2;

  if (options?.backgroundColor) {
    ctx.fillStyle = options.backgroundColor;
    ctx.fillRect(0, 0, size, size);
  }

  const inset = Math.round(size * paddingRatio);
  const drawSize = size - inset * 2;

  if (options?.rounded) {
    const r = Math.round(drawSize * 0.18);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(inset + r, inset);
    ctx.arcTo(inset + drawSize, inset, inset + drawSize, inset + drawSize, r);
    ctx.arcTo(inset + drawSize, inset + drawSize, inset, inset + drawSize, r);
    ctx.arcTo(inset, inset + drawSize, inset, inset, r);
    ctx.arcTo(inset, inset, inset + drawSize, inset, r);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img, sx, sy, minSide, minSide, inset, inset, drawSize, drawSize);
    ctx.restore();
  } else {
    ctx.drawImage(img, sx, sy, minSide, minSide, inset, inset, drawSize, drawSize);
  }

  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

export async function generateIconBundleFromFile(file: File): Promise<GeneratedIconBundle> {
  if (!/image\/(png|jpeg|jpg|svg\+xml|webp)/i.test(file.type) && !/\.(png|jpe?g|svg|webp)$/i.test(file.name)) {
    throw new Error('请上传 PNG、SVG、JPG 或 WebP 格式的应用图标图片。');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取该图标图片，请换一张清晰的 PNG/SVG/JPG 文件。'));
      el.src = objectUrl;
    });

    const d180 = renderSquarePng(img, 180);
    const d192 = renderSquarePng(img, 192);
    const d512 = renderSquarePng(img, 512);
    const dMask = renderSquarePng(img, 512, {
      paddingRatio: 0.12,
      backgroundColor: '#FAF9F6',
      rounded: true,
    });

    return {
      icon180Base64: d180.split(',')[1] || '',
      icon192Base64: d192.split(',')[1] || '',
      icon512Base64: d512.split(',')[1] || '',
      maskable512Base64: dMask.split(',')[1] || '',
      previewDataUrl: d192,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function applyPwaIconToDocument(state: PwaIconState): void {
  if (typeof document === 'undefined') return;

  const appleLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (appleLink) {
    appleLink.href = state.icons.icon180;
  }

  const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (iconLink) {
    if (state.hasCustomIcon) {
      iconLink.type = 'image/png';
      iconLink.href = state.icons.icon192;
    } else {
      iconLink.type = 'image/svg+xml';
      iconLink.href = '/icon.svg';
    }
  }

  let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!manifestLink) {
    manifestLink = document.createElement('link');
    manifestLink.rel = 'manifest';
    document.head.appendChild(manifestLink);
  }
  manifestLink.href = state.manifestUrl;
}

export function saveCachedPwaIconState(state: PwaIconState): void {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadCachedPwaIconState(): PwaIconState | null {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PwaIconState;
    if (parsed && parsed.icons && parsed.manifestUrl) {
      return parsed;
    }
  } catch {
    // Ignore malformed cache
  }
  return null;
}
