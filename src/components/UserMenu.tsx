import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Camera,
  ChevronDown,
  Loader2,
  LogOut,
  Pencil,
  RotateCcw,
  Sliders,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  AVATAR_OUTPUT_SIZE,
  countDisplayNameChars,
  getEmailPrefix,
  MAX_AVATAR_COMPRESSED_BYTES,
  MAX_AVATAR_RAW_BYTES,
  MAX_DISPLAY_NAME_LENGTH,
  resolveAvatarUrl,
  resolveDisplayName,
  type UserProfile,
} from '../lib/userProfile';
import { UserAvatar } from './UserAvatar';

export interface UserMenuProps {
  userId: string;
  userEmail: string;
  token: string;
  profile: UserProfile | null;
  tableMissing?: boolean;
  editModalOpen: boolean;
  onEditModalOpenChange: (open: boolean) => void;
  onProfileChange: (next: UserProfile) => void;
  onOpenSettings: () => void;
  onSignOut: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

const CROP_VIEWPORT_SIZE = 224;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

interface Offset {
  x: number;
  y: number;
}

function clampOffset(
  img: HTMLImageElement,
  zoom: number,
  offset: Offset,
  viewportSize: number
): Offset {
  const nw = img.naturalWidth || img.width || 1;
  const nh = img.naturalHeight || img.height || 1;
  const baseScale = Math.max(viewportSize / nw, viewportSize / nh);
  const scale = baseScale * zoom;
  const maxX = Math.max(0, (nw * scale - viewportSize) / 2);
  const maxY = Math.max(0, (nh * scale - viewportSize) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, offset.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.y)),
  };
}

function drawCroppedToCanvas(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  zoom: number,
  offset: Offset,
  viewportSize: number,
  outputSize: number,
  fillWhite: boolean
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const nw = img.naturalWidth || img.width || 1;
  const nh = img.naturalHeight || img.height || 1;
  const baseScale = Math.max(viewportSize / nw, viewportSize / nh);
  const scale = baseScale * zoom;
  const ratio = outputSize / viewportSize;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (fillWhite) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outputSize, outputSize);
  } else {
    ctx.clearRect(0, 0, outputSize, outputSize);
  }

  ctx.save();
  ctx.translate(outputSize / 2 + offset.x * ratio, outputSize / 2 + offset.y * ratio);
  ctx.scale(scale * ratio, scale * ratio);
  ctx.drawImage(img, -nw / 2, -nh / 2, nw, nh);
  ctx.restore();
}

function estimateBase64Bytes(b64: string): number {
  if (!b64) return 0;
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

function exportAvatarPayload(
  img: HTMLImageElement,
  zoom: number,
  offset: Offset,
  viewportSize: number
): { base64: string; mimeType: string } {
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_OUTPUT_SIZE;
  canvas.height = AVATAR_OUTPUT_SIZE;

  const encode = (mime: 'image/webp' | 'image/jpeg', quality: number): {
    base64: string;
    mimeType: string;
    bytes: number;
    supported: boolean;
  } => {
    drawCroppedToCanvas(
      canvas,
      img,
      zoom,
      offset,
      viewportSize,
      AVATAR_OUTPUT_SIZE,
      mime === 'image/jpeg'
    );
    const dataUrl = canvas.toDataURL(mime, quality);
    const prefix = `data:${mime};base64,`;
    const supported = dataUrl.startsWith(prefix);
    const base64 = dataUrl.split(',')[1] || '';
    return {
      base64,
      mimeType: mime,
      bytes: estimateBase64Bytes(base64),
      supported,
    };
  };

  try {
    // 优先导出 256×256 WebP q0.85；不支持 WebP 时回退 JPEG q0.88
    const webpFirst = encode('image/webp', 0.85);
    if (webpFirst.supported && webpFirst.base64) {
      if (webpFirst.bytes <= MAX_AVATAR_COMPRESSED_BYTES) {
        return { base64: webpFirst.base64, mimeType: 'image/webp' };
      }
      for (const q of [0.72, 0.6]) {
        const retry = encode('image/webp', q);
        if (retry.supported && retry.bytes <= MAX_AVATAR_COMPRESSED_BYTES) {
          return { base64: retry.base64, mimeType: 'image/webp' };
        }
      }
    }

    for (const q of [0.88, 0.76, 0.64]) {
      const jpegAttempt = encode('image/jpeg', q);
      if (jpegAttempt.base64 && jpegAttempt.bytes <= MAX_AVATAR_COMPRESSED_BYTES) {
        return { base64: jpegAttempt.base64, mimeType: 'image/jpeg' };
      }
    }

    throw new Error('压缩后头像体积仍超过 512KB，请换一张更简洁的图片重试。');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export const UserMenu: React.FC<UserMenuProps> = ({
  userId,
  userEmail,
  token,
  profile,
  tableMissing = false,
  editModalOpen,
  onEditModalOpenChange,
  onProfileChange,
  onOpenSettings,
  onSignOut,
  onNotify,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Edit profile modal states
  const [draftName, setDraftName] = useState('');
  const [pendingRemoveAvatar, setPendingRemoveAvatar] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // 5B interactive square cropper states
  const [cropImg, setCropImg] = useState<HTMLImageElement | null>(null);
  const cropObjectUrlRef = useRef<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffset: Offset;
  } | null>(null);

  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewLgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewSmCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const displayName = useMemo(
    () => resolveDisplayName(profile, userEmail),
    [profile, userEmail]
  );
  const avatarUrl = useMemo(
    () => resolveAvatarUrl(userId, profile),
    [userId, profile]
  );
  const emailPrefix = useMemo(() => getEmailPrefix(userEmail) || '学习者', [userEmail]);

  const cleanupCropObjectUrl = useCallback(() => {
    if (cropObjectUrlRef.current) {
      URL.revokeObjectURL(cropObjectUrlRef.current);
      cropObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => cleanupCropObjectUrl, [cleanupCropObjectUrl]);

  // Reset modal form only on the closed -> open transition.
  // Do NOT depend on profile.display_name: a profile refresh while the modal
  // is open (e.g. avatar upload completing) would wipe the typed nickname,
  // making nameChanged false so the nickname PATCH never fires.
  const wasEditModalOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = editModalOpen && !wasEditModalOpenRef.current;
    wasEditModalOpenRef.current = editModalOpen;
    if (!justOpened) return;
    setDraftName(profile?.display_name || '');
    setPendingRemoveAvatar(false);
    setErrorMsg('');
    cleanupCropObjectUrl();
    setCropImg(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editModalOpen, cleanupCropObjectUrl]);

  // Popover click-outside & Esc
  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  // Modal Esc key handler
  useEffect(() => {
    if (!editModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onEditModalOpenChange(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [editModalOpen, saving, onEditModalOpenChange]);

  // Render square cropper canvas + live circular preview canvases
  useEffect(() => {
    if (!editModalOpen || !cropImg) return;

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);

    const cropCanvas = cropCanvasRef.current;
    if (cropCanvas) {
      const px = Math.round(CROP_VIEWPORT_SIZE * dpr);
      cropCanvas.width = px;
      cropCanvas.height = px;
      drawCroppedToCanvas(cropCanvas, cropImg, zoom, offset, CROP_VIEWPORT_SIZE, px, false);
    }

    const lgCanvas = previewLgCanvasRef.current;
    if (lgCanvas) {
      const px = Math.round(64 * dpr);
      lgCanvas.width = px;
      lgCanvas.height = px;
      drawCroppedToCanvas(lgCanvas, cropImg, zoom, offset, CROP_VIEWPORT_SIZE, px, false);
    }

    const smCanvas = previewSmCanvasRef.current;
    if (smCanvas) {
      const px = Math.round(32 * dpr);
      smCanvas.width = px;
      smCanvas.height = px;
      drawCroppedToCanvas(smCanvas, cropImg, zoom, offset, CROP_VIEWPORT_SIZE, px, false);
    }
  }, [editModalOpen, cropImg, zoom, offset]);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg('');
    if (
      !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type) &&
      !/\.(png|jpe?g|webp)$/i.test(file.name)
    ) {
      setErrorMsg('仅支持 PNG、JPG 或 WebP 格式图片作为头像。');
      return;
    }

    if (file.size > MAX_AVATAR_RAW_BYTES) {
      setErrorMsg('原图大小不能超过 5MB，请选择更小的图片。');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      cleanupCropObjectUrl();
      cropObjectUrlRef.current = objectUrl;
      setCropImg(img);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setPendingRemoveAvatar(false);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setErrorMsg('无法读取该图片文件，请换一张清晰的 JPG/PNG/WebP 图片。');
    };
    img.src = objectUrl;
  };

  const updateZoom = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(2))));
      setZoom(nextZoom);
      if (cropImg) {
        setOffset((prev) => clampOffset(cropImg, nextZoom, prev, CROP_VIEWPORT_SIZE));
      }
    },
    [cropImg]
  );

  const handleCropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropImg) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOffset: offset,
    };
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !cropImg) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setOffset(
      clampOffset(
        cropImg,
        zoom,
        { x: drag.startOffset.x + dx, y: drag.startOffset.y + dy },
        CROP_VIEWPORT_SIZE
      )
    );
  };

  const handleCropPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  };

  const handleCropWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!cropImg) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    updateZoom(zoom + delta);
  };

  const handleClearCrop = () => {
    cleanupCropObjectUrl();
    setCropImg(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };

  const handleRestoreDefaultAvatar = () => {
    handleClearCrop();
    setPendingRemoveAvatar(true);
    setErrorMsg('');
  };

  const draftNameCharCount = countDisplayNameChars(draftName);
  const draftNameOverLimit = draftNameCharCount > MAX_DISPLAY_NAME_LENGTH;
  const previewDisplayName = resolveDisplayName({ display_name: draftName }, userEmail);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const trimmedName = draftName.trim();
    if (countDisplayNameChars(trimmedName) > MAX_DISPLAY_NAME_LENGTH) {
      setErrorMsg(`昵称长度不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符。`);
      return;
    }

    const prevName = (profile?.display_name || '').trim();
    const nameChanged = trimmedName !== prevName;
    const avatarUploading = Boolean(cropImg);
    const avatarDeleting = !avatarUploading && pendingRemoveAvatar && Boolean(profile?.avatar_path);

    if (!nameChanged && !avatarUploading && !avatarDeleting) {
      onEditModalOpenChange(false);
      return;
    }

    if (!token) {
      setErrorMsg('当前处于离线状态，联网后再保存个人资料。');
      return;
    }

    setSaving(true);
    setErrorMsg('');

    let latestProfile: UserProfile = {
      display_name: profile?.display_name || '',
      avatar_path: profile?.avatar_path ?? null,
      avatar_version: profile?.avatar_version ?? 0,
      updated_at: profile?.updated_at,
    };

    try {
      if (avatarUploading && cropImg) {
        const { base64, mimeType } = exportAvatarPayload(
          cropImg,
          zoom,
          offset,
          CROP_VIEWPORT_SIZE
        );
        const res = await apiFetch<{
          avatar_version: number;
          avatar_path: string;
          profile?: UserProfile;
        }>('/api/profile/avatar', token, {
          method: 'POST',
          body: JSON.stringify({ imageBase64: base64, mimeType }),
        });
        latestProfile = res.profile || {
          ...latestProfile,
          avatar_path: res.avatar_path,
          avatar_version: res.avatar_version,
        };
        onProfileChange(latestProfile);
      } else if (avatarDeleting) {
        const res = await apiFetch<{
          avatar_version: number;
          avatar_path: null;
          profile?: UserProfile;
        }>('/api/profile/avatar', token, {
          method: 'DELETE',
        });
        latestProfile = res.profile || {
          ...latestProfile,
          avatar_path: null,
          avatar_version: res.avatar_version,
        };
        onProfileChange(latestProfile);
      }

      if (nameChanged) {
        const res = await apiFetch<{ profile: UserProfile }>('/api/profile', token, {
          method: 'PATCH',
          body: JSON.stringify({ display_name: trimmedName }),
        });
        latestProfile = res.profile || {
          ...latestProfile,
          display_name: trimmedName,
        };
        onProfileChange(latestProfile);
      }

      handleClearCrop();
      setPendingRemoveAvatar(false);
      onEditModalOpenChange(false);
      onNotify?.('success', '个人资料已保存');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存个人资料失败，请稍后重试。');
    } finally {
      setSaving(false);
    }
  };

  const modalNode =
    editModalOpen && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[70] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.75rem+env(safe-area-inset-bottom))] no-print"
            role="dialog"
            aria-modal="true"
            aria-label="编辑个人资料"
            onClick={(e) => {
              if (e.target === e.currentTarget && !saving) {
                onEditModalOpenChange(false);
              }
            }}
          >
            <form
              onSubmit={handleSave}
              className="w-full max-w-md max-h-[90vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Modal Header */}
              <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  编辑个人资料
                </h2>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onEditModalOpenChange(false)}
                  aria-label="关闭编辑个人资料弹窗"
                  className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                {tableMissing && (
                  <div className="p-3 rounded-xl border border-amber-500/35 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2 leading-relaxed">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <span>
                      尚未在 Supabase 中初始化 <code className="font-mono">user_profiles</code>{' '}
                      数据表，请先执行 <code className="font-mono">20261231_user_profiles.sql</code>{' '}
                      迁移脚本后再保存修改。
                    </span>
                  </div>
                )}

                {/* Avatar Section */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-secondary)]">
                      个人头像
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      支持 JPG / PNG / WebP，原图 ≤ 5MB
                    </span>
                  </div>

                  {cropImg ? (
                    /* 5B Interactive Pure Canvas Square Cropper + Live Circular Preview */
                    <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-3.5">
                      <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
                        <div
                          onPointerDown={handleCropPointerDown}
                          onPointerMove={handleCropPointerMove}
                          onPointerUp={handleCropPointerUp}
                          onPointerCancel={handleCropPointerUp}
                          onWheel={handleCropWheel}
                          style={{
                            width: `${CROP_VIEWPORT_SIZE}px`,
                            height: `${CROP_VIEWPORT_SIZE}px`,
                          }}
                          className="relative rounded-xl overflow-hidden border border-[var(--border-strong)] bg-slate-900 select-none touch-none cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <canvas
                            ref={cropCanvasRef}
                            className="block w-full h-full pointer-events-none"
                          />
                          {/* Circular framing mask inside the 1:1 square crop box */}
                          <div
                            aria-hidden="true"
                            className="absolute inset-0 pointer-events-none"
                          >
                            <div className="w-full h-full rounded-full border-2 border-white/90 shadow-[0_0_0_9999px_rgba(15,23,42,0.52)]" />
                            <div className="absolute inset-y-0 left-1/3 w-px bg-white/15" />
                            <div className="absolute inset-y-0 left-2/3 w-px bg-white/15" />
                            <div className="absolute inset-x-0 top-1/3 h-px bg-white/15" />
                            <div className="absolute inset-x-0 top-2/3 h-px bg-white/15" />
                          </div>
                        </div>

                        {/* Live Circular Preview */}
                        <div className="flex sm:flex-col items-center gap-3 shrink-0">
                          <div className="flex flex-col items-center gap-1">
                            <canvas
                              ref={previewLgCanvasRef}
                              className="w-16 h-16 rounded-full border border-[var(--border-strong)] bg-slate-900/10 block"
                            />
                            <span className="text-[10px] text-[var(--text-muted)]">圆形预览</span>
                          </div>
                          <div className="flex flex-col items-center gap-1">
                            <canvas
                              ref={previewSmCanvasRef}
                              className="w-8 h-8 rounded-full border border-[var(--border-strong)] bg-slate-900/10 block"
                            />
                            <span className="text-[10px] text-[var(--text-muted)]">顶栏效果</span>
                          </div>
                        </div>
                      </div>

                      {/* Zoom & Reset Controls */}
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => updateZoom(zoom - 0.15)}
                            aria-label="缩小"
                            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <ZoomOut className="w-4 h-4" />
                          </button>
                          <input
                            type="range"
                            min={MIN_ZOOM}
                            max={MAX_ZOOM}
                            step={0.02}
                            value={zoom}
                            onChange={(e) => updateZoom(Number(e.target.value))}
                            aria-label="头像缩放倍率"
                            className="flex-1 accent-[var(--accent)] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => updateZoom(zoom + 0.15)}
                            aria-label="放大"
                            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <ZoomIn className="w-4 h-4" />
                          </button>
                          <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] w-9 text-right">
                            {zoom.toFixed(1)}x
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-[var(--text-muted)]">
                            拖拽调整位置，滚轮或滑块缩放
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setZoom(1);
                                setOffset({ x: 0, y: 0 });
                              }}
                              className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              <RotateCcw className="w-3 h-3" />
                              重置
                            </button>
                            <button
                              type="button"
                              onClick={handleClearCrop}
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              取消选图
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* Current / Default Avatar Preview & Actions */
                    <div className="flex items-center gap-4 p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                      <UserAvatar
                        userId={userId}
                        displayName={previewDisplayName}
                        avatarUrl={pendingRemoveAvatar ? null : avatarUrl}
                        size={64}
                      />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition-colors disabled:opacity-50"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            上传新头像
                          </button>
                          {((Boolean(profile?.avatar_path) && !pendingRemoveAvatar) ||
                            Boolean(cropImg)) && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={handleRestoreDefaultAvatar}
                              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              恢复默认头像
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          {pendingRemoveAvatar
                            ? '已切换为首字默认头像，点击下方「保存」后生效。'
                            : '选图后支持拖拽缩放裁切，自动压缩为 256×256 高清圆头像。'}
                        </p>
                      </div>
                    </div>
                  )}

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                    onChange={handleFilePick}
                    className="sr-only"
                  />
                </div>

                {/* Nickname Section */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="stepwise-profile-display-name"
                      className="text-xs font-semibold text-[var(--text-secondary)]"
                    >
                      显示昵称
                    </label>
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        draftNameOverLimit
                          ? 'text-red-600 dark:text-red-400 font-semibold'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {draftNameCharCount} / {MAX_DISPLAY_NAME_LENGTH}
                    </span>
                  </div>
                  <input
                    id="stepwise-profile-display-name"
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder={`留空默认显示「${emailPrefix}」`}
                    disabled={saving}
                    className="w-full px-3 py-2 rounded-xl academic-input text-sm"
                  />
                  <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                    留空时将自动使用邮箱前缀（{emailPrefix}）；当前账号邮箱：{userEmail || '未绑定'}
                  </p>
                </div>

                {errorMsg && (
                  <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 leading-relaxed">
                    {errorMsg}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onEditModalOpenChange(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving || draftNameOverLimit}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {saving ? '保存中...' : '保存'}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={containerRef} className="relative min-w-0">
      {/* Header Trigger Button */}
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={`${displayName}${userEmail ? ` (${userEmail})` : ''}`}
        className="min-h-[38px] max-w-full inline-flex items-center gap-2 pl-1 pr-2 py-1 rounded-xl border border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] transition-colors text-left"
      >
        <UserAvatar
          userId={userId}
          displayName={displayName}
          avatarUrl={avatarUrl}
          size={32}
        />
        <span className="truncate max-w-[120px] lg:max-w-[168px] text-sm font-semibold text-[var(--text-primary)]">
          {displayName}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 transition-transform duration-150 ${
            menuOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Lightweight Account Popover Menu (1A) */}
      {menuOpen && (
        <div
          role="menu"
          aria-label="账号菜单"
          className="absolute left-0 top-full mt-2 w-64 sm:w-72 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl z-50 overflow-hidden"
        >
          {/* Popover Header: 40px Avatar + Nickname + Email */}
          <div className="px-4 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 flex items-center gap-3">
            <UserAvatar
              userId={userId}
              displayName={displayName}
              avatarUrl={avatarUrl}
              size={40}
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                {displayName}
              </div>
              <div className="text-xs text-[var(--text-muted)] truncate">
                {userEmail || '已登录账号'}
              </div>
            </div>
          </div>

          {/* Menu Items */}
          <div className="p-1.5 space-y-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onEditModalOpenChange(true);
              }}
              className="w-full min-h-[38px] px-3 py-2 rounded-xl text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-2.5 transition-colors"
            >
              <Pencil className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              <span>编辑个人资料</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings();
              }}
              className="w-full min-h-[38px] px-3 py-2 rounded-xl text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-2.5 transition-colors"
            >
              <Sliders className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              <span>应用设置</span>
            </button>

            <div className="my-1 border-t border-[var(--border-subtle)]" />

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                void onSignOut();
              }}
              className="w-full min-h-[38px] px-3 py-2 rounded-xl text-left text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 inline-flex items-center gap-2.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>退出登录</span>
            </button>
          </div>
        </div>
      )}

      {modalNode}
    </div>
  );
};
