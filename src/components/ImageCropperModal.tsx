import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Maximize2,
  RotateCcw,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface ImageCropperModalProps {
  open: boolean;
  file: File | null;
  lockAspectRatio?: number;
  defaultAspectRatio?: number | null;
  outputMime?: 'image/jpeg' | 'image/png';
  title?: string;
  subtitle?: string;
  onConfirmCropped: (croppedFile: File) => void;
  onUseOriginal: (originalFile: File) => void;
  onCancel: () => void;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragHandle = 'move' | 'pan' | 'nw' | 'ne' | 'sw' | 'se';

interface DragState {
  handle: DragHandle;
  startX: number;
  startY: number;
  startRect: CropRect;
  startPanX: number;
  startPanY: number;
}

const ASPECT_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: '自由裁切', value: null },
  { label: '1:1 正方', value: 1 },
  { label: '4:3 横图', value: 4 / 3 },
  { label: '16:9 宽屏', value: 16 / 9 },
];

const MIN_CROP_SIZE = 44;

export const ImageCropperModal: React.FC<ImageCropperModalProps> = ({
  open,
  file,
  lockAspectRatio,
  defaultAspectRatio = null,
  outputMime = 'image/jpeg',
  title = '裁切图片区域',
  subtitle = '框选需要识别或上传的有效区域，支持缩放与 90° 旋转',
  onConfirmCropped,
  onUseOriginal,
  onCancel,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [imgSize, setImgSize] = useState<{ nw: number; nh: number } | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 520, h: 340 });
  const [rotation, setRotation] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [aspectRatio, setAspectRatio] = useState<number | null>(
    lockAspectRatio ?? defaultAspectRatio
  );
  const [cropRect, setCropRect] = useState<CropRect>({ x: 80, y: 40, w: 260, h: 220 });
  const [exporting, setExporting] = useState(false);
  const [loadError, setLoadError] = useState('');

  const dragRef = useRef<DragState | null>(null);
  const activeRatio = lockAspectRatio ?? aspectRatio;

  const getGeometry = useCallback(
    (rot = rotation, z = zoom, sSize = stageSize, iSize = imgSize) => {
      if (!iSize) return null;
      const isSwapped = rot % 180 !== 0;
      const rw = isSwapped ? iSize.nh : iSize.nw;
      const rh = isSwapped ? iSize.nw : iSize.nh;
      const fitScale = Math.min((sSize.w - 28) / rw, (sSize.h - 28) / rh);
      const scaleTotal = fitScale * z;
      return { rw, rh, fitScale, scaleTotal };
    },
    [imgSize, rotation, stageSize, zoom]
  );

  const computeInitialCropRect = useCallback(
    (sW: number, sH: number, rw: number, rh: number, ratio: number | null): CropRect => {
      const fitScale = Math.min((sW - 28) / rw, (sH - 28) / rh);
      const dispW = rw * fitScale;
      const dispH = rh * fitScale;
      const pad = 0.88;
      let w = dispW * pad;
      let h = dispH * pad;

      if (ratio) {
        if (w / h > ratio) {
          w = h * ratio;
        } else {
          h = w / ratio;
        }
      }

      w = Math.max(MIN_CROP_SIZE, Math.min(sW - 24, w));
      h = Math.max(MIN_CROP_SIZE, Math.min(sH - 24, h));

      return {
        x: Math.round((sW - w) / 2),
        y: Math.round((sH - h) / 2),
        w: Math.round(w),
        h: Math.round(h),
      };
    },
    []
  );

  // Measure stage dimensions responsively
  useEffect(() => {
    if (!open || !stageRef.current) return;
    const el = stageRef.current;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // Load selected file into HTMLImageElement
  useEffect(() => {
    if (!open || !file) {
      imgRef.current = null;
      setImgSize(null);
      setLoadError('');
      return;
    }

    let cancelled = false;
    setLoadError('');
    setRotation(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setAspectRatio(lockAspectRatio ?? defaultAspectRatio);

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      const nw = img.naturalWidth || 800;
      const nh = img.naturalHeight || 600;
      setImgSize({ nw, nh });
      const el = stageRef.current;
      const sW = el ? Math.round(el.getBoundingClientRect().width) || stageSize.w : stageSize.w;
      const sH = el ? Math.round(el.getBoundingClientRect().height) || stageSize.h : stageSize.h;
      setStageSize({ w: sW, h: sH });
      setCropRect(
        computeInitialCropRect(sW, sH, nw, nh, lockAspectRatio ?? defaultAspectRatio)
      );
    };
    img.onerror = () => {
      if (cancelled) return;
      setLoadError('无法预览该图片格式，可尝试直接原图上传。');
    };
    img.src = objectUrl;

    return () => {
      cancelled = true;
      URL.revokeObjectURL(objectUrl);
    };
  }, [open, file, lockAspectRatio, defaultAspectRatio, computeInitialCropRect]);

  // Draw rotated + zoomed preview on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!open || !canvas || !img || !imgSize) return;

    const geom = getGeometry();
    if (!geom) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(stageSize.w * dpr);
    canvas.height = Math.round(stageSize.h * dpr);
    canvas.style.width = `${stageSize.w}px`;
    canvas.style.height = `${stageSize.h}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, stageSize.w, stageSize.h);

    ctx.save();
    ctx.translate(stageSize.w / 2 + pan.x, stageSize.h / 2 + pan.y);
    ctx.scale(geom.scaleTotal, geom.scaleTotal);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(img, -imgSize.nw / 2, -imgSize.nh / 2, imgSize.nw, imgSize.nh);
    ctx.restore();
  }, [open, imgSize, stageSize, rotation, zoom, pan, getGeometry]);

  const handleAspectSelect = (nextRatio: number | null) => {
    setAspectRatio(nextRatio);
    if (!nextRatio) return;
    setCropRect((prev) => {
      const cx = prev.x + prev.w / 2;
      const cy = prev.y + prev.h / 2;
      let w = prev.w;
      let h = w / nextRatio;
      const maxW = stageSize.w - 20;
      const maxH = stageSize.h - 20;
      if (h > maxH) {
        h = maxH;
        w = h * nextRatio;
      }
      if (w > maxW) {
        w = maxW;
        h = w / nextRatio;
      }
      const x = Math.max(10, Math.min(stageSize.w - w - 10, cx - w / 2));
      const y = Math.max(10, Math.min(stageSize.h - h - 10, cy - h / 2));
      return {
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(w),
        h: Math.round(h),
      };
    });
  };

  const handleRotate = (delta: number) => {
    const nextRot = (rotation + delta + 360) % 360;
    setRotation(nextRot);
    setPan({ x: 0, y: 0 });
    if (imgSize) {
      const swapped = nextRot % 180 !== 0;
      const rw = swapped ? imgSize.nh : imgSize.nw;
      const rh = swapped ? imgSize.nw : imgSize.nh;
      setCropRect(computeInitialCropRect(stageSize.w, stageSize.h, rw, rh, activeRatio));
    }
  };

  const handleReset = () => {
    setRotation(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    if (imgSize) {
      setCropRect(
        computeInitialCropRect(stageSize.w, stageSize.h, imgSize.nw, imgSize.nh, activeRatio)
      );
    }
  };

  const startDrag = (handle: DragHandle, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startRect: { ...cropRect },
      startPanX: pan.x,
      startPanY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.handle === 'pan') {
      const limitX = Math.max(120, stageSize.w * 0.65);
      const limitY = Math.max(120, stageSize.h * 0.65);
      setPan({
        x: Math.max(-limitX, Math.min(limitX, drag.startPanX + dx)),
        y: Math.max(-limitY, Math.min(limitY, drag.startPanY + dy)),
      });
      return;
    }

    if (drag.handle === 'move') {
      const nextX = Math.max(6, Math.min(stageSize.w - drag.startRect.w - 6, drag.startRect.x + dx));
      const nextY = Math.max(6, Math.min(stageSize.h - drag.startRect.h - 6, drag.startRect.y + dy));
      setCropRect({
        ...drag.startRect,
        x: Math.round(nextX),
        y: Math.round(nextY),
      });
      return;
    }

    // Corner resize
    const r = drag.startRect;
    let left = r.x;
    let top = r.y;
    let right = r.x + r.w;
    let bottom = r.y + r.h;

    if (drag.handle === 'nw') {
      left = Math.max(6, Math.min(right - MIN_CROP_SIZE, r.x + dx));
      top = Math.max(6, Math.min(bottom - MIN_CROP_SIZE, r.y + dy));
    } else if (drag.handle === 'ne') {
      right = Math.min(stageSize.w - 6, Math.max(left + MIN_CROP_SIZE, right + dx));
      top = Math.max(6, Math.min(bottom - MIN_CROP_SIZE, r.y + dy));
    } else if (drag.handle === 'sw') {
      left = Math.max(6, Math.min(right - MIN_CROP_SIZE, r.x + dx));
      bottom = Math.min(stageSize.h - 6, Math.max(top + MIN_CROP_SIZE, bottom + dy));
    } else if (drag.handle === 'se') {
      right = Math.min(stageSize.w - 6, Math.max(left + MIN_CROP_SIZE, right + dx));
      bottom = Math.min(stageSize.h - 6, Math.max(top + MIN_CROP_SIZE, bottom + dy));
    }

    let w = right - left;
    let h = bottom - top;

    if (activeRatio) {
      if (w / h > activeRatio) {
        w = h * activeRatio;
      } else {
        h = w / activeRatio;
      }
      if (drag.handle === 'nw' || drag.handle === 'sw') {
        left = right - w;
      }
      if (drag.handle === 'nw' || drag.handle === 'ne') {
        top = bottom - h;
      }
      // Keep inside stage bounds
      if (left < 6) {
        w -= 6 - left;
        h = w / activeRatio;
        left = 6;
      }
      if (top < 6) {
        h -= 6 - top;
        w = h * activeRatio;
        top = 6;
      }
      if (left + w > stageSize.w - 6) {
        w = stageSize.w - 6 - left;
        h = w / activeRatio;
      }
      if (top + h > stageSize.h - 6) {
        h = stageSize.h - 6 - top;
        w = h * activeRatio;
      }
    }

    setCropRect({
      x: Math.round(left),
      y: Math.round(top),
      w: Math.max(MIN_CROP_SIZE, Math.round(w)),
      h: Math.max(MIN_CROP_SIZE, Math.round(h)),
    });
  };

  const stopDrag = () => {
    dragRef.current = null;
  };

  const handleConfirm = async () => {
    const img = imgRef.current;
    const geom = getGeometry();
    if (!file || !img || !imgSize || !geom) return;

    setExporting(true);
    try {
      const centerStageX = stageSize.w / 2 + pan.x;
      const centerStageY = stageSize.h / 2 + pan.y;

      const rx0 = geom.rw / 2 + (cropRect.x - centerStageX) / geom.scaleTotal;
      const ry0 = geom.rh / 2 + (cropRect.y - centerStageY) / geom.scaleTotal;
      const rwCrop = Math.max(8, cropRect.w / geom.scaleTotal);
      const rhCrop = Math.max(8, cropRect.h / geom.scaleTotal);

      const maxOutputSide = outputMime === 'image/png' ? 1024 : 1800;
      const minIconSide = lockAspectRatio === 1 && outputMime === 'image/png' ? 512 : 0;
      const maxCropSide = Math.max(rwCrop, rhCrop);
      const scaleFactor =
        maxCropSide > maxOutputSide
          ? maxOutputSide / maxCropSide
          : minIconSide && maxCropSide < minIconSide
          ? minIconSide / maxCropSide
          : 1;

      const outW = Math.max(32, Math.round(rwCrop * scaleFactor));
      const outH = Math.max(32, Math.round(rhCrop * scaleFactor));

      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = outH;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) throw new Error('无法初始化裁切画布');

      if (outputMime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
      } else {
        ctx.clearRect(0, 0, outW, outH);
      }

      ctx.save();
      ctx.scale(outW / rwCrop, outH / rhCrop);
      ctx.translate(-rx0 + geom.rw / 2, -ry0 + geom.rh / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.drawImage(img, -imgSize.nw / 2, -imgSize.nh / 2, imgSize.nw, imgSize.nh);
      ctx.restore();

      const blob = await new Promise<Blob>((resolve, reject) => {
        outCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('图片导出失败'))),
          outputMime,
          outputMime === 'image/jpeg' ? 0.92 : undefined
        );
      });

      const baseName = file.name.replace(/\.[^.]+$/, '') || 'cropped';
      const ext = outputMime === 'image/png' ? 'png' : 'jpg';
      const croppedFile = new File([blob], `${baseName}-cropped.${ext}`, {
        type: outputMime,
        lastModified: Date.now(),
      });
      onConfirmCropped(croppedFile);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '裁切导出失败，请尝试直接使用原图。');
    } finally {
      setExporting(false);
    }
  };

  if (!open || !file) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 backdrop-blur-sm px-3 sm:px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-full">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Crop className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="truncate">{title}</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            title="取消"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Cropper Stage */}
        <div className="p-3 sm:p-4 bg-slate-950/95 select-none">
          {loadError ? (
            <div className="h-64 flex flex-col items-center justify-center text-center px-4 text-rose-300 text-sm">
              <p>{loadError}</p>
            </div>
          ) : (
            <div
              ref={stageRef}
              onPointerDown={(e) => startDrag('pan', e)}
              onPointerMove={handlePointerMove}
              onPointerUp={stopDrag}
              onPointerCancel={stopDrag}
              className="relative w-full h-[300px] sm:h-[360px] rounded-xl overflow-hidden border border-slate-800 bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:16px_16px] touch-none cursor-grab active:cursor-grabbing"
            >
              <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />

              {/* Darkened mask outside cropRect (4 non-blocking overlays) */}
              <div
                className="absolute inset-x-0 top-0 bg-slate-950/60 pointer-events-none"
                style={{ height: `${cropRect.y}px` }}
              />
              <div
                className="absolute inset-x-0 bottom-0 bg-slate-950/60 pointer-events-none"
                style={{ top: `${cropRect.y + cropRect.h}px` }}
              />
              <div
                className="absolute left-0 bg-slate-950/60 pointer-events-none"
                style={{
                  top: `${cropRect.y}px`,
                  height: `${cropRect.h}px`,
                  width: `${cropRect.x}px`,
                }}
              />
              <div
                className="absolute right-0 bg-slate-950/60 pointer-events-none"
                style={{
                  top: `${cropRect.y}px`,
                  height: `${cropRect.h}px`,
                  left: `${cropRect.x + cropRect.w}px`,
                }}
              />

              {/* Active Crop Box */}
              <div
                onPointerDown={(e) => startDrag('move', e)}
                style={{
                  left: `${cropRect.x}px`,
                  top: `${cropRect.y}px`,
                  width: `${cropRect.w}px`,
                  height: `${cropRect.h}px`,
                }}
                className="absolute border-2 border-emerald-400 shadow-[0_0_0_1px_rgba(15,23,42,0.5)] cursor-move touch-none"
              >
                {/* Rule of thirds guide lines */}
                <div className="absolute inset-y-0 left-1/3 w-px bg-white/25 pointer-events-none" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-white/25 pointer-events-none" />
                <div className="absolute inset-x-0 top-1/3 h-px bg-white/25 pointer-events-none" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-white/25 pointer-events-none" />

                {/* 4 Corner Handles (generous 28px touch area) */}
                <div
                  onPointerDown={(e) => startDrag('nw', e)}
                  className="absolute -left-3 -top-3 w-7 h-7 flex items-center justify-center cursor-nwse-resize touch-none"
                >
                  <span className="w-3.5 h-3.5 rounded-sm bg-emerald-400 border-2 border-white shadow" />
                </div>
                <div
                  onPointerDown={(e) => startDrag('ne', e)}
                  className="absolute -right-3 -top-3 w-7 h-7 flex items-center justify-center cursor-nesw-resize touch-none"
                >
                  <span className="w-3.5 h-3.5 rounded-sm bg-emerald-400 border-2 border-white shadow" />
                </div>
                <div
                  onPointerDown={(e) => startDrag('sw', e)}
                  className="absolute -left-3 -bottom-3 w-7 h-7 flex items-center justify-center cursor-nesw-resize touch-none"
                >
                  <span className="w-3.5 h-3.5 rounded-sm bg-emerald-400 border-2 border-white shadow" />
                </div>
                <div
                  onPointerDown={(e) => startDrag('se', e)}
                  className="absolute -right-3 -bottom-3 w-7 h-7 flex items-center justify-center cursor-nwse-resize touch-none"
                >
                  <span className="w-3.5 h-3.5 rounded-sm bg-emerald-400 border-2 border-white shadow" />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="p-3.5 sm:p-4 space-y-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Aspect Ratio Selector */}
            {lockAspectRatio ? (
              <div className="text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 px-2.5 py-1 rounded-lg">
                已锁定 1:1 图标正方形比例
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {ASPECT_OPTIONS.map((opt) => {
                  const selected =
                    opt.value === null
                      ? aspectRatio === null
                      : aspectRatio !== null && Math.abs(aspectRatio - opt.value) < 0.01;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => handleAspectSelect(opt.value)}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Rotate & Reset */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleRotate(-90)}
                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                左转90°
              </button>
              <button
                type="button"
                onClick={() => handleRotate(90)}
                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCw className="w-3.5 h-3.5" />
                右转90°
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                重置
              </button>
            </div>
          </div>

          {/* Zoom slider */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.2).toFixed(2))))}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="缩小"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="flex-1 accent-emerald-600 cursor-pointer"
            />
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.2).toFixed(2))))}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="放大"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <span className="text-xs font-mono text-slate-500 w-11 text-right">
              {zoom.toFixed(1)}x
            </span>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => onUseOriginal(file)}
              disabled={exporting}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              跳过裁切，直接用原图
            </button>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onCancel}
                disabled={exporting}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                disabled={exporting || Boolean(loadError)}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                <Check className="w-4 h-4" />
                {exporting ? '正在裁切...' : '使用裁切区域'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
