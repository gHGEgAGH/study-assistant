function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(file);
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(el);
      };
      el.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(
          new Error(
            '当前浏览器无法解码该图片（若为 iPhone HEIC 原图，请在相机设置选择“兼容性最佳”或截屏后从相册上传）。'
          )
        );
      };
      el.src = objectUrl;
    });
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败，请检查文件读取权限或改从相册重新选择。'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('无效的图片文件格式。'));
      img.onload = () => resolve(img);
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export async function compressImageToBase64(
  file: File,
  maxWidth = 1440,
  quality = 0.8
): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error('未能读取图片尺寸，请换一张清晰照片重试。');
  }
  const scale = srcW > maxWidth ? maxWidth / srcW : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化图像压缩上下文');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, quality);
  canvas.width = 0;
  canvas.height = 0;
  const base64 = dataUrl.split(',')[1] || '';
  if (!base64) {
    throw new Error('图片编码失败，请重试。');
  }
  return { base64, mimeType, dataUrl };
}

export async function mergeImagesToBase64(
  files: File[],
  maxWidth = 1280,
  quality = 0.78
): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
  if (files.length === 0) {
    throw new Error('未选择任何图片。');
  }
  if (files.length === 1) {
    return compressImageToBase64(files[0], maxWidth, quality);
  }

  const limited = files.slice(0, 4);
  const imgs = await Promise.all(limited.map(loadImageFromFile));
  const dims = imgs.map((img) => {
    const srcW = img.naturalWidth || img.width || 100;
    const srcH = img.naturalHeight || img.height || 100;
    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    return {
      img,
      w: Math.max(1, Math.round(srcW * scale)),
      h: Math.max(1, Math.round(srcH * scale)),
    };
  });

  const gap = 16;
  const totalW = Math.max(...dims.map((d) => d.w));
  const totalH = dims.reduce((sum, d) => sum + d.h, 0) + gap * (dims.length - 1);

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = Math.min(8192, totalH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化多图拼接上下文');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let y = 0;
  for (const d of dims) {
    if (y >= canvas.height) break;
    ctx.drawImage(d.img, 0, y, d.w, d.h);
    y += d.h + gap;
  }

  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, quality);
  canvas.width = 0;
  canvas.height = 0;
  const base64 = dataUrl.split(',')[1] || '';
  if (!base64) {
    throw new Error('多图合成编码失败，请减少图片数量后重试。');
  }
  return { base64, mimeType, dataUrl };
}

/**
 * 整张 A4 答题卡单页高清压缩（严禁多页竖拼）：
 * 按长边限制到 maxLongEdge（默认 1800px），完整保留手写上下标、积分限与矩阵元素细节。
 */
export async function compressSheetPageToBase64(
  file: File,
  maxLongEdge = 1800,
  quality = 0.82
): Promise<{
  base64: string;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  sizeKb: number;
}> {
  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error('未能读取答题纸照片尺寸，请换一张清晰照片重试。');
  }
  const longEdge = Math.max(srcW, srcH);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化图像压缩上下文');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, quality);
  canvas.width = 0;
  canvas.height = 0;

  const base64 = dataUrl.split(',')[1] || '';
  if (!base64) {
    throw new Error('答题纸图片编码失败，请重试。');
  }
  const sizeKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
  return { base64, mimeType, dataUrl, width: targetW, height: targetH, sizeKb };
}

/**
 * 将已压缩的答题纸照片顺时针旋转 90°（用于纠正手机横拍/倒拍）
 */
export async function rotateImageDataUrl(
  dataUrl: string,
  quality = 0.84
): Promise<{
  base64: string;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  sizeKb: number;
}> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法旋转图片，请重新上传。'));
    el.src = dataUrl;
  });

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = srcH;
  canvas.height = srcW;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化旋转画布上下文');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -srcW / 2, -srcH / 2);

  const mimeType = 'image/jpeg';
  const nextDataUrl = canvas.toDataURL(mimeType, quality);
  const outW = canvas.width;
  const outH = canvas.height;
  canvas.width = 0;
  canvas.height = 0;

  const base64 = nextDataUrl.split(',')[1] || '';
  const sizeKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
  return {
    base64,
    mimeType,
    dataUrl: nextDataUrl,
    width: outW,
    height: outH,
    sizeKb,
  };
}

/**
 * 将 dataUrl 转为 File 对象，便于复用到现有 ImageCropperModal 进行单题局部框选重识
 */
export function dataUrlToFile(dataUrl: string, filename = 'sheet_page.jpg'): File {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0]?.match(/data:([^;]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const binary = atob(parts[1] || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mime });
}
