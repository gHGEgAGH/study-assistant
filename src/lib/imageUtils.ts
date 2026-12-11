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
