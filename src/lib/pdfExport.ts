import html2canvas from 'html2canvas-pro';
import { jsPDF } from 'jspdf';

const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = Math.floor((A4_WIDTH_PX * 297) / 210); // 1123px at 96dpi
const PAGE_TOP_SAFE = 34;
const PAGE_BOTTOM_SAFE = 36;

export interface PdfExportOptions {
  filename: string;
  onProgress?: (message: string) => void;
}

export async function exportExamElementToPdf(
  sourceElement: HTMLElement,
  options: PdfExportOptions
): Promise<void> {
  options.onProgress?.('正在准备排版并渲染公式字体...');

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  // Build clean offscreen light-paper clone so Dark/Sepia themes always export crisp white A4 pages
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'fixed';
  host.style.left = '-100000px';
  host.style.top = '0';
  host.style.width = `${A4_WIDTH_PX}px`;
  host.style.zIndex = '-9999';
  host.style.background = '#ffffff';
  host.style.color = '#111827';
  host.style.setProperty('--bg-canvas', '#ffffff');
  host.style.setProperty('--bg-surface', '#ffffff');
  host.style.setProperty('--bg-subtle', '#f8fafc');
  host.style.setProperty('--bg-hover', '#f8fafc');
  host.style.setProperty('--text-primary', '#111827');
  host.style.setProperty('--text-secondary', '#374151');
  host.style.setProperty('--text-muted', '#4b5563');
  host.style.setProperty('--border-subtle', '#d1d5db');
  host.style.setProperty('--border-strong', '#9ca3af');
  host.style.setProperty('--accent', '#2563eb');
  host.style.setProperty('--accent-soft', '#f1f5f9');
  host.style.setProperty('--accent-text', '#111827');

  const clone = sourceElement.cloneNode(true) as HTMLElement;
  clone.style.width = `${A4_WIDTH_PX}px`;
  clone.style.maxWidth = `${A4_WIDTH_PX}px`;
  clone.style.background = '#ffffff';
  clone.style.color = '#111827';
  clone.style.border = 'none';
  clone.style.boxShadow = 'none';
  clone.style.borderRadius = '0';
  clone.style.padding = `${PAGE_TOP_SAFE}px 42px ${PAGE_BOTTOM_SAFE}px 42px`;
  clone.style.margin = '0';

  // Strip UI-only controls, checkboxes, and screen placeholder labels from the exported PDF
  clone.querySelectorAll('.no-print, .pdf-exclude').forEach((el) => {
    el.remove();
  });

  // Make print-only markers (e.g. (A), (B) option prefixes, fill-blank answer lines) visible in PDF
  clone.querySelectorAll<HTMLElement>('.pdf-only').forEach((el) => {
    el.classList.remove('hidden');
    el.style.display = el.tagName === 'SPAN' ? 'inline' : 'block';
  });

  // Flatten interactive option cards into clean exam choices in PDF
  clone.querySelectorAll<HTMLElement>('.pdf-clean-option').forEach((el) => {
    el.style.border = 'none';
    el.style.background = 'transparent';
    el.style.boxShadow = 'none';
    el.style.padding = '2px 0';
  });

  // Clean workbook spacing blocks (keep blank writing area, remove dashed screen borders)
  clone.querySelectorAll<HTMLElement>('.pdf-workbook-box').forEach((el) => {
    el.style.border = 'none';
    el.style.background = 'transparent';
    el.style.padding = '0';
  });

  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    // Allow layout & KaTeX DOM measurements to settle
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

    // Push explicit page-break anchors and avoid-break blocks cleanly across A4 page boundaries
    const cloneRectTop = clone.getBoundingClientRect().top;
    const blocks = Array.from(
      clone.querySelectorAll<HTMLElement>('.print-page-break, .print-avoid-break')
    );

    for (const block of blocks) {
      const rect = block.getBoundingClientRect();
      const top = rect.top - cloneRectTop;
      const height = rect.height;
      const pageIndex = Math.floor(top / A4_HEIGHT_PX);
      const offsetInPage = top - pageIndex * A4_HEIGHT_PX;

      if (block.classList.contains('print-page-break') && offsetInPage > PAGE_TOP_SAFE + 12) {
        const nextPageTop = (pageIndex + 1) * A4_HEIGHT_PX + PAGE_TOP_SAFE;
        const delta = Math.max(0, Math.ceil(nextPageTop - top));
        const curMargin = parseFloat(window.getComputedStyle(block).marginTop || '0') || 0;
        block.style.marginTop = `${curMargin + delta}px`;
        continue;
      }

      const maxAllowedBottom = (pageIndex + 1) * A4_HEIGHT_PX - PAGE_BOTTOM_SAFE;
      if (
        block.classList.contains('print-avoid-break') &&
        height < A4_HEIGHT_PX - (PAGE_TOP_SAFE + PAGE_BOTTOM_SAFE + 24) &&
        top + height > maxAllowedBottom &&
        offsetInPage > PAGE_TOP_SAFE + 10
      ) {
        const nextPageTop = (pageIndex + 1) * A4_HEIGHT_PX + PAGE_TOP_SAFE;
        const delta = Math.max(0, Math.ceil(nextPageTop - top));
        const curMargin = parseFloat(window.getComputedStyle(block).marginTop || '0') || 0;
        block.style.marginTop = `${curMargin + delta}px`;
      }
    }

    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

    const totalHeight = Math.max(A4_HEIGHT_PX, Math.ceil(clone.scrollHeight));
    const pageCount = Math.ceil(totalHeight / A4_HEIGHT_PX);
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageWmm = pdf.internal.pageSize.getWidth();
    const pageHmm = pdf.internal.pageSize.getHeight();
    const scale = 2;

    for (let pageIdx = 0; pageIdx < pageCount; pageIdx++) {
      options.onProgress?.(`正在生成 A4 分页 PDF（第 ${pageIdx + 1} / ${pageCount} 页）...`);
      const sliceY = pageIdx * A4_HEIGHT_PX;
      const sliceH = Math.min(A4_HEIGHT_PX, totalHeight - sliceY);

      const canvas = await html2canvas(clone, {
        scale,
        useCORS: true,
        backgroundColor: '#ffffff',
        width: A4_WIDTH_PX,
        height: sliceH,
        x: 0,
        y: sliceY,
        windowWidth: A4_WIDTH_PX,
        scrollX: 0,
        scrollY: 0,
        logging: false,
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      const renderedHmm = (sliceH / A4_HEIGHT_PX) * pageHmm;

      if (pageIdx > 0) {
        pdf.addPage();
      }
      pdf.addImage(imgData, 'JPEG', 0, 0, pageWmm, renderedHmm, undefined, 'FAST');

      canvas.width = 0;
      canvas.height = 0;
    }

    const safeName = (options.filename || 'day_in_and_day_out_exam')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim()
      .slice(0, 80);

    options.onProgress?.('正在保存 PDF 文件...');
    pdf.save(`${safeName || 'exam'}.pdf`);
  } finally {
    host.remove();
  }
}
