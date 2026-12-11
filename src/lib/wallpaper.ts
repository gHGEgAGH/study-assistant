export interface WallpaperConfig {
  mode: 'none' | 'preset' | 'custom';
  presetId: string;
  customDataUrl: string;
  wallpaperOpacity: number;
  overlayOpacity: number;
  cardOpacity: number;
  blurPx: number;
  fitMode: 'cover' | 'contain';
  highContrastCards: boolean;
}

export interface WallpaperPreset {
  id: string;
  label: string;
  description: string;
  previewCss: string;
  backgroundCss: string;
}

const WALLPAPER_STORAGE_KEY = 'day_in_day_out_wallpaper_v1';

export const DEFAULT_WALLPAPER_CONFIG: WallpaperConfig = {
  mode: 'none',
  presetId: 'mist-blue',
  customDataUrl: '',
  wallpaperOpacity: 0.78,
  overlayOpacity: 0.22,
  cardOpacity: 0.78,
  blurPx: 2,
  fitMode: 'cover',
  highContrastCards: true,
};

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: 'mist-blue',
    label: '晨雾蓝调',
    description: '清透学院风柔光',
    previewCss: 'linear-gradient(135deg, #dbeafe 0%, #eff6ff 45%, #e0e7ff 100%)',
    backgroundCss:
      'radial-gradient(at 15% 15%, rgba(99, 102, 241, 0.28) 0px, transparent 55%), radial-gradient(at 85% 20%, rgba(59, 130, 246, 0.24) 0px, transparent 50%), radial-gradient(at 50% 85%, rgba(14, 165, 233, 0.22) 0px, transparent 55%), linear-gradient(135deg, #e0ecff 0%, #f1f5f9 55%, #e8eeff 100%)',
  },
  {
    id: 'warm-parchment',
    label: '暖阳羊皮纸',
    description: '长时间刷题护眼色调',
    previewCss: 'linear-gradient(135deg, #fef3c7 0%, #faf6ee 50%, #fde68a 100%)',
    backgroundCss:
      'radial-gradient(at 20% 25%, rgba(245, 158, 11, 0.2) 0px, transparent 52%), radial-gradient(at 80% 75%, rgba(217, 119, 6, 0.18) 0px, transparent 55%), linear-gradient(140deg, #fdf6e7 0%, #f5ebd6 50%, #f9f2e4 100%)',
  },
  {
    id: 'forest-sage',
    label: '松林鼠尾草',
    description: '沉静专注低饱和绿',
    previewCss: 'linear-gradient(135deg, #d1fae5 0%, #ecfdf5 50%, #ccfbf1 100%)',
    backgroundCss:
      'radial-gradient(at 18% 20%, rgba(16, 185, 129, 0.22) 0px, transparent 52%), radial-gradient(at 82% 80%, rgba(20, 184, 166, 0.2) 0px, transparent 55%), linear-gradient(135deg, #e2f6ef 0%, #edf6f3 55%, #dff3ef 100%)',
  },
  {
    id: 'midnight-aurora',
    label: '深空极光',
    description: '夜战自习室静谧渐变',
    previewCss: 'linear-gradient(135deg, #1e1b4b 0%, #0f172a 55%, #164e63 100%)',
    backgroundCss:
      'radial-gradient(at 20% 15%, rgba(99, 102, 241, 0.36) 0px, transparent 52%), radial-gradient(at 82% 25%, rgba(14, 165, 233, 0.28) 0px, transparent 52%), radial-gradient(at 50% 85%, rgba(16, 185, 129, 0.2) 0px, transparent 55%), linear-gradient(145deg, #0b1120 0%, #111827 55%, #0f172a 100%)',
  },
];

export function getStoredWallpaper(): WallpaperConfig {
  try {
    const raw = localStorage.getItem(WALLPAPER_STORAGE_KEY);
    if (!raw) return DEFAULT_WALLPAPER_CONFIG;
    const parsed = JSON.parse(raw) as Partial<WallpaperConfig>;
    return {
      mode: parsed.mode === 'preset' || parsed.mode === 'custom' ? parsed.mode : 'none',
      presetId: parsed.presetId || 'mist-blue',
      customDataUrl: typeof parsed.customDataUrl === 'string' ? parsed.customDataUrl : '',
      wallpaperOpacity:
        typeof parsed.wallpaperOpacity === 'number'
          ? Math.min(1, Math.max(0.2, parsed.wallpaperOpacity))
          : DEFAULT_WALLPAPER_CONFIG.wallpaperOpacity,
      overlayOpacity:
        typeof parsed.overlayOpacity === 'number'
          ? Math.min(0.85, Math.max(0, parsed.overlayOpacity))
          : DEFAULT_WALLPAPER_CONFIG.overlayOpacity,
      cardOpacity:
        typeof parsed.cardOpacity === 'number'
          ? Math.min(0.98, Math.max(0.45, parsed.cardOpacity))
          : DEFAULT_WALLPAPER_CONFIG.cardOpacity,
      blurPx:
        typeof parsed.blurPx === 'number'
          ? Math.min(16, Math.max(0, parsed.blurPx))
          : DEFAULT_WALLPAPER_CONFIG.blurPx,
      fitMode: parsed.fitMode === 'contain' ? 'contain' : 'cover',
      highContrastCards: parsed.highContrastCards !== false,
    };
  } catch {
    return DEFAULT_WALLPAPER_CONFIG;
  }
}

export function saveWallpaperConfig(config: WallpaperConfig): void {
  try {
    localStorage.setItem(WALLPAPER_STORAGE_KEY, JSON.stringify(config));
  } catch {
    throw new Error('自定义壁纸图片超出浏览器本地存储配额，请选择体积更小的图片或使用预设壁纸。');
  }
}

export function applyWallpaperStateToDocument(config: WallpaperConfig): void {
  if (typeof document === 'undefined') return;
  const active =
    config.mode === 'preset' || (config.mode === 'custom' && Boolean(config.customDataUrl));
  const root = document.documentElement;
  root.setAttribute('data-has-wallpaper', active ? 'true' : 'false');
  root.setAttribute('data-wallpaper-contrast', config.highContrastCards ? 'high' : 'normal');
  const cardAlpha = Math.min(0.98, Math.max(0.45, config.cardOpacity));
  const subtleAlpha = Math.min(0.96, Math.max(0.35, cardAlpha - 0.08));
  root.style.setProperty('--wallpaper-card-alpha', cardAlpha.toFixed(2));
  root.style.setProperty('--wallpaper-subtle-alpha', subtleAlpha.toFixed(2));
}

export function resolveWallpaperBackground(config: WallpaperConfig): string | null {
  if (config.mode === 'none') return null;
  if (config.mode === 'custom') {
    return config.customDataUrl ? `url("${config.customDataUrl}")` : null;
  }
  const preset = WALLPAPER_PRESETS.find((p) => p.id === config.presetId) || WALLPAPER_PRESETS[0];
  return preset.backgroundCss;
}

export async function compressWallpaperImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
    throw new Error('请选择 PNG、JPG 或 WebP 格式的壁纸图片。');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取该壁纸图片，请更换图片格式重试。'));
      el.src = objectUrl;
    });

    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('浏览器画布不可用，无法处理壁纸图片。');
    }

    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
