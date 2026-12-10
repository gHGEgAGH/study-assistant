export async function compressImageToBase64(
  file: File,
  maxWidth = 1440,
  quality = 0.8
): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
  const drawAndCompress = (img: HTMLImageElement): { base64: string; mimeType: string; dataUrl: string } => {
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
  };

  // Prefer createObjectURL for mobile camera 12MP-48MP photos (avoids allocating massive base64 FileReader buffer)
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () =>
          reject(
            new Error(
              '当前浏览器无法解码该图片格式（若为 iPhone HEIC 原图，请在手机相机设置中选择“兼容性最佳”或截屏后上传）。'
            )
          );
        el.src = objectUrl;
      });
      return drawAndCompress(img);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('无效的图片文件'));
      img.onload = () => {
        try {
          resolve(drawAndCompress(img));
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
