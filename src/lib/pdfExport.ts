const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const PAGE_SIDE_MARGIN_MM = 14;
const PAGE_TOP_MARGIN_MM = 15;
const PAGE_BOTTOM_MARGIN_MM = 15;
const PRINTABLE_WIDTH_MM = A4_WIDTH_MM - PAGE_SIDE_MARGIN_MM * 2; // 182mm
const PRINTABLE_HEIGHT_MM = A4_HEIGHT_MM - PAGE_TOP_MARGIN_MM - PAGE_BOTTOM_MARGIN_MM; // 267mm

// Offscreen CSS width matching 182mm printable width (~99dpi) for crisp exam density
const CONTENT_WIDTH_PX = 710;
const PX_TO_MM = PRINTABLE_WIDTH_MM / CONTENT_WIDTH_PX;
const PAGE_CONTENT_HEIGHT_PX = Math.floor(PRINTABLE_HEIGHT_MM / PX_TO_MM); // ~1045px
const PRINT_STYLE_TAG_ID = 'stepwise-exam-print-page-style';

export interface PdfExportProgress {
  stage: 'preparing' | 'layout' | 'rendering' | 'saving';
  message: string;
  pct: number;
}

export interface PdfExportResult {
  filename: string;
  blob: Blob;
  blobUrl: string;
  pageCount: number;
}

export interface PdfExportOptions {
  filename: string;
  headerText?: string;
  onProgress?: (message: string) => void;
  onProgressDetail?: (detail: PdfExportProgress) => void;
}

export interface ExamPrintOptions {
  title: string;
  runningHeader?: string;
}

interface AtomicUnit {
  top: number;
  bottom: number;
  height: number;
  forceBreakBefore: boolean;
  keepWithNext: boolean;
  keepWithPrev?: boolean;
}

interface PageSlice {
  startY: number;
  endY: number;
}

export function isCapacitorNativeWebView(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    NativePdfBridge?: { savePdfBase64?: (fileName: string, base64: string) => void };
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  return Boolean(win.NativePdfBridge || win.Capacitor?.isNativePlatform?.());
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 16);
    }
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    }),
  ]);
}

function hasPendingMermaidFrames(container: HTMLElement): boolean {
  const frames = container.querySelectorAll<HTMLElement>('.mermaid-diagram-frame');
  for (const frame of frames) {
    const svg = frame.querySelector('.mermaid-diagram-svg svg');
    if (!svg) {
      return true;
    }
  }
  return false;
}

async function waitForMermaidReady(container: HTMLElement, timeoutMs: number): Promise<void> {
  if (!hasPendingMermaidFrames(container)) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let observer: MutationObserver | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      if (pollTimer !== null) clearInterval(pollTimer);
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      resolve();
    };

    const check = () => {
      if (!hasPendingMermaidFrames(container)) {
        finish();
      }
    };

    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(check);
      observer.observe(container, { childList: true, subtree: true });
    }
    pollTimer = setInterval(check, 120);
    timeoutTimer = setTimeout(finish, timeoutMs);
    check();
  });
}

async function waitForImagesReady(container: HTMLElement, timeoutMs: number): Promise<void> {
  const imgs = Array.from(container.querySelectorAll<HTMLImageElement>('img'));
  if (imgs.length === 0) return;

  const waitEach = imgs.map(async (img) => {
    // Force lazy images below the fold to start loading before print/PDF capture
    if (img.loading === 'lazy') {
      img.loading = 'eager';
    }
    if (!img.complete) {
      await new Promise<void>((resolve) => {
        const done = () => {
          img.removeEventListener('load', done);
          img.removeEventListener('error', done);
          resolve();
        };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      });
    }
    if (typeof img.decode === 'function') {
      await withTimeout(img.decode().catch(() => {}), 1500);
    }
  });

  await withTimeout(Promise.all(waitEach), timeoutMs);
}

/**
 * Waits for web fonts (KaTeX), images (including lazy images), and lazy-loaded Mermaid SVGs
 * inside the target container to finish rendering before vector printing or jsPDF capture.
 */
export async function waitForRenderReady(
  container: HTMLElement,
  options?: { timeoutMs?: number }
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? 6500;

  const fontsPromise =
    typeof document !== 'undefined' && document.fonts?.ready
      ? withTimeout(document.fonts.ready.catch(() => {}), Math.min(3000, timeoutMs))
      : Promise.resolve();

  await Promise.all([
    fontsPromise,
    waitForImagesReady(container, Math.min(5000, timeoutMs)),
    waitForMermaidReady(container, timeoutMs),
  ]);

  await nextAnimationFrame();
  await nextAnimationFrame();
}

function escapeCssString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, ' ')
    .trim();
}

/**
 * Attaches scoped exam print styling (`body.printing-exam`) and dynamic `@page` header/footer
 * margin boxes, returning an idempotent cleanup function.
 */
export function attachExamPrintContext(options: ExamPrintOptions): () => void {
  if (typeof document === 'undefined') return () => {};

  const prevTitle = document.title;
  const safeDocTitle = (options.title || 'Stepwise_模拟试卷')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 90);
  const runningHeader = escapeCssString(options.runningHeader || options.title || '');

  document.title = safeDocTitle || prevTitle;
  document.body.classList.add('printing-exam');

  const existing = document.getElementById(PRINT_STYLE_TAG_ID);
  existing?.remove();

  const styleEl = document.createElement('style');
  styleEl.id = PRINT_STYLE_TAG_ID;
  styleEl.setAttribute('data-exam-print-page', 'true');
  styleEl.textContent = `
@media print {
  @page {
    size: A4 portrait;
    margin: 17mm 15mm 16mm 15mm;
    @top-center {
      content: "${runningHeader}";
      font-size: 8.5pt;
      color: #6b7280;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
      vertical-align: middle;
      padding-top: 3mm;
      padding-bottom: 3mm;
    }
    @bottom-center {
      content: "第 " counter(page) " 页 / 共 " counter(pages) " 页";
      font-size: 8.5pt;
      color: #6b7280;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
      vertical-align: middle;
      padding-top: 3mm;
      padding-bottom: 2mm;
    }
  }
  @page :first {
    @top-center {
      content: none;
    }
  }
}
`;
  document.head.appendChild(styleEl);

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    document.title = prevTitle;
    document.body.classList.remove('printing-exam');
    styleEl.remove();
  };
}

/**
 * Primary Web vector PDF export path: waits for KaTeX/Mermaid/images, scopes print CSS to the
 * exam paper, injects running header & page-number footer, and opens the native browser print dialog.
 */
export async function printExamPaper(
  container: HTMLElement,
  options: ExamPrintOptions
): Promise<void> {
  await waitForRenderReady(container);

  const cleanup = attachExamPrintContext(options);
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const onAfterPrint = () => {
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    window.removeEventListener('afterprint', onAfterPrint);
    cleanup();
  };

  window.addEventListener('afterprint', onAfterPrint, { once: true });

  await nextAnimationFrame();
  try {
    window.print();
  } finally {
    // Some WebViews/browsers don't reliably fire afterprint; clean up after dialog closes
    fallbackTimer = setTimeout(onAfterPrint, 1200);
  }
}

function isAtomicElement(el: HTMLElement): boolean {
  const cls = el.classList;
  // Allow long subjective answer items to flow cleanly by child blocks so headings never orphan
  if (cls.contains('exam-answer-item--subjective')) {
    return false;
  }
  if (
    cls.contains('exam-masthead') ||
    cls.contains('section-header') ||
    cls.contains('question-item') ||
    cls.contains('exam-end-marker') ||
    cls.contains('exam-answers-header') ||
    cls.contains('exam-scope-box') ||
    cls.contains('exam-answer-item') ||
    cls.contains('exam-answer-head') ||
    cls.contains('exam-answer-subheading') ||
    cls.contains('print-avoid-break') ||
    cls.contains('code-block') ||
    cls.contains('katex-display') ||
    cls.contains('math-table-wrap') ||
    cls.contains('table-wrap') ||
    cls.contains('mermaid-diagram-frame') ||
    cls.contains('diagram-wrap')
  ) {
    return true;
  }
  const tag = el.tagName;
  return (
    tag === 'FIGURE' ||
    tag === 'PRE' ||
    tag === 'TABLE' ||
    tag === 'TR' ||
    tag === 'P' ||
    tag === 'LI'
  );
}

function isRubricSubheadingBlock(el: HTMLElement): boolean {
  if (!el.closest('.exam-answers-section')) return false;
  const text = (el.textContent || '').trim();
  if (!text || text.length > 42) return false;
  if (/^【[^】]{2,18}】/.test(text)) return true;
  if (
    el.tagName === 'P' &&
    el.children.length === 1 &&
    el.children[0].tagName === 'STRONG' &&
    (el.children[0].textContent || '').trim() === text
  ) {
    return true;
  }
  return false;
}

function isKeepWithNextElement(el: HTMLElement): boolean {
  if (
    el.classList.contains('section-header') ||
    el.classList.contains('exam-answers-header') ||
    el.classList.contains('exam-masthead') ||
    el.classList.contains('exam-answer-head') ||
    el.classList.contains('exam-answer-subheading')
  ) {
    return true;
  }
  const tag = el.tagName;
  if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') {
    return true;
  }
  return isRubricSubheadingBlock(el);
}

function getVisibleChildren(el: HTMLElement): HTMLElement[] {
  const children: HTMLElement[] = [];
  for (let i = 0; i < el.children.length; i += 1) {
    const child = el.children[i];
    if (!(child instanceof HTMLElement)) continue;
    const style = window.getComputedStyle(child);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    children.push(child);
  }
  return children;
}

function collectAtomicUnits(
  root: HTMLElement,
  cloneTop: number,
  maxPageHeightPx: number
): AtomicUnit[] {
  const units: AtomicUnit[] = [];

  const walk = (el: HTMLElement, inheritedForceBreak: boolean) => {
    const rect = el.getBoundingClientRect();
    const top = Math.max(0, rect.top - cloneTop);
    const bottom = Math.max(top, rect.bottom - cloneTop);
    const height = bottom - top;
    if (height < 1) return;

    const forceBreak = inheritedForceBreak || el.classList.contains('print-page-break');
    const atomic = isAtomicElement(el);

    // If this is an atomic unit that fits on a single page, keep it whole (never split mid-question/table/diagram)
    if (atomic && height <= maxPageHeightPx) {
      units.push({
        top,
        bottom,
        height,
        forceBreakBefore: forceBreak,
        keepWithNext: isKeepWithNextElement(el),
        keepWithPrev: el.classList.contains('exam-end-marker'),
      });
      return;
    }

    // Special case for oversized tables: recurse into thead/tbody rows so rows aren't sliced mid-text
    if (el.tagName === 'TABLE' && height > maxPageHeightPx) {
      const rows = Array.from(el.querySelectorAll<HTMLElement>('thead tr, tbody tr'));
      if (rows.length > 0) {
        let pendingBreak = forceBreak;
        for (const row of rows) {
          const rRect = row.getBoundingClientRect();
          const rTop = Math.max(0, rRect.top - cloneTop);
          const rBottom = Math.max(rTop, rRect.bottom - cloneTop);
          const rHeight = rBottom - rTop;
          if (rHeight >= 1) {
            units.push({
              top: rTop,
              bottom: rBottom,
              height: rHeight,
              forceBreakBefore: pendingBreak,
              keepWithNext: row.parentElement?.tagName === 'THEAD',
            });
            pendingBreak = false;
          }
        }
        return;
      }
    }

    const children = getVisibleChildren(el);
    if (children.length === 0) {
      units.push({
        top,
        bottom,
        height,
        forceBreakBefore: forceBreak,
        keepWithNext: isKeepWithNextElement(el),
      });
      return;
    }

    // Check if an element has direct non-empty text alongside children (e.g., <p> with inline <span>/<code>)
    const hasDirectText = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && Boolean(n.textContent?.trim())
    );
    if (hasDirectText && height <= maxPageHeightPx) {
      units.push({
        top,
        bottom,
        height,
        forceBreakBefore: forceBreak,
        keepWithNext: isKeepWithNextElement(el),
      });
      return;
    }

    let pendingBreak = forceBreak;
    const beforeCount = units.length;
    for (const child of children) {
      const childBefore = units.length;
      walk(child, pendingBreak);
      if (units.length > childBefore) {
        pendingBreak = false;
      }
    }

    // Fallback if children produced no units (e.g. decorative/empty height block)
    if (units.length === beforeCount && height >= 4) {
      units.push({
        top,
        bottom,
        height,
        forceBreakBefore: forceBreak,
        keepWithNext: false,
      });
    }
  };

  // Start walking from root's visible children so root padding doesn't collapse everything into 1 unit
  const topChildren = getVisibleChildren(root);
  if (topChildren.length === 0) {
    walk(root, false);
  } else {
    for (const child of topChildren) {
      walk(child, false);
    }
  }

  // Sort top-to-bottom and merge strictly nested duplicates
  units.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.bottom - b.bottom));
  const normalized: AtomicUnit[] = [];
  for (const u of units) {
    const prev = normalized[normalized.length - 1];
    if (prev && u.top >= prev.top && u.bottom <= prev.bottom + 0.5) {
      if (u.forceBreakBefore) prev.forceBreakBefore = true;
      continue;
    }
    normalized.push(u);
  }

  return normalized;
}

function packUnitsIntoPageSlices(
  units: AtomicUnit[],
  maxPageHeightPx: number,
  totalDocHeightPx: number
): PageSlice[] {
  if (units.length === 0) {
    const safeH = Math.max(100, Math.min(totalDocHeightPx, maxPageHeightPx));
    return [{ startY: 0, endY: safeH }];
  }

  const rawSlices: PageSlice[] = [];
  let pageStartY: number | null = null;
  let pageEndY = 0;

  const flushPage = () => {
    if (pageStartY !== null && pageEndY - pageStartY > 2) {
      rawSlices.push({ startY: pageStartY, endY: pageEndY });
    }
    pageStartY = null;
    pageEndY = 0;
  };

  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];

    // 1. Explicit page break (e.g. Answers section) — never emit leading empty page
    if (unit.forceBreakBefore && pageStartY !== null) {
      flushPage();
    }

    // 2. Chained keep-with-next protection (prevents orphan section headers & answer/rubric titles)
    if (unit.keepWithNext && pageStartY !== null && i + 1 < units.length) {
      let anchorIdx = i + 1;
      while (anchorIdx < units.length - 1 && units[anchorIdx].keepWithNext) {
        anchorIdx += 1;
      }
      const anchorUnit = units[anchorIdx];
      const chainBaseBottom = units[anchorIdx - 1].bottom;
      const lookaheadBottom =
        anchorUnit.height <= maxPageHeightPx
          ? anchorUnit.bottom
          : Math.min(anchorUnit.bottom, chainBaseBottom + Math.min(140, Math.max(40, maxPageHeightPx - (chainBaseBottom - unit.top))));
      if (lookaheadBottom - pageStartY > maxPageHeightPx) {
        flushPage();
      }
    }

    // 2b. Keep end-marker attached to the final question so "试题部分到此结束" never strands alone on a page
    if (
      !unit.keepWithNext &&
      pageStartY !== null &&
      i + 1 < units.length &&
      units[i + 1].keepWithPrev
    ) {
      const endMarker = units[i + 1];
      const pairFitsFreshPage = endMarker.bottom - unit.top <= maxPageHeightPx;
      if (pairFitsFreshPage && endMarker.bottom - pageStartY > maxPageHeightPx) {
        flushPage();
      }
    }

    // 3. Fit onto current page if space allows
    if (pageStartY !== null && unit.bottom - pageStartY <= maxPageHeightPx) {
      pageEndY = Math.max(pageEndY, unit.bottom);
      continue;
    }

    // 4. Doesn't fit on current page -> finish current page first
    if (pageStartY !== null) {
      flushPage();
    }

    // 5. Place on fresh page (with deterministic multi-slice fallback if a single leaf exceeds page height)
    if (unit.height <= maxPageHeightPx) {
      pageStartY = unit.top;
      pageEndY = unit.bottom;
    } else {
      let cursor = unit.top;
      let guard = 0;
      const MAX_SLICES_PER_OVERSIZED_BLOCK = 25;
      while (cursor < unit.bottom - 1 && guard < MAX_SLICES_PER_OVERSIZED_BLOCK) {
        const nextCursor = Math.min(unit.bottom, cursor + maxPageHeightPx);
        if (nextCursor - cursor < 1) break;
        rawSlices.push({ startY: cursor, endY: nextCursor });
        cursor = nextCursor;
        guard += 1;
      }
      pageStartY = null;
      pageEndY = 0;
    }
  }

  flushPage();

  if (rawSlices.length === 0) {
    return [{ startY: 0, endY: Math.max(100, Math.min(totalDocHeightPx, maxPageHeightPx)) }];
  }

  // Add subtle non-overlapping vertical breathing room (1-2px) from inter-block gaps so borders/descenders aren't clipped
  return rawSlices.map((slice, idx) => {
    const prevEnd = idx > 0 ? rawSlices[idx - 1].endY : 0;
    const nextStart = idx + 1 < rawSlices.length ? rawSlices[idx + 1].startY : totalDocHeightPx;

    const topPad = Math.min(2, Math.max(0, (slice.startY - prevEnd) / 2));
    const bottomPad = Math.min(2, Math.max(0, (nextStart - slice.endY) / 2));

    const startY = Math.max(0, Math.floor(slice.startY - topPad));
    const endY = Math.min(
      totalDocHeightPx,
      Math.max(startY + 2, Math.ceil(slice.endY + bottomPad))
    );
    return { startY, endY };
  });
}

function renderChromeTextStrip(
  text: string,
  options: { widthPx: number; heightPx: number; scale: number; fontSizePx: number }
): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(options.widthPx * options.scale);
  canvas.height = Math.round(options.heightPx * options.scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.scale(options.scale, options.scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, options.widthPx, options.heightPx);
  ctx.fillStyle = '#6b7280';
  ctx.font = `${options.fontSizePx}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Truncate cleanly if running header is unusually long
  let display = text.trim();
  const maxTextWidth = options.widthPx - 24;
  if (ctx.measureText(display).width > maxTextWidth) {
    while (display.length > 4 && ctx.measureText(`${display}…`).width > maxTextWidth) {
      display = display.slice(0, -1);
    }
    display = `${display}…`;
  }

  ctx.fillText(display, options.widthPx / 2, options.heightPx / 2);
  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

function applyExamPdfCloneStyles(clone: HTMLElement): void {
  const isExamPaper = clone.classList.contains('exam-print-paper');
  if (!isExamPaper) return;

  const spacingMode = clone.getAttribute('data-exam-spacing') || 'standard';
  const serifStack =
    'SimSun, "Noto Serif SC", "Songti SC", "STSong", "Times New Roman", "Cambria Math", "Segoe UI Symbol", serif';
  const monoStack = 'Consolas, "Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';

  clone.style.fontFamily = serifStack;
  clone.style.fontSize = '13px';
  clone.style.lineHeight = '1.48';

  const body = clone.querySelector<HTMLElement>('.exam-print-body');
  if (body) {
    body.style.maxWidth = 'none';
    body.style.margin = '0';
    body.style.padding = '0';
  }

  clone.querySelectorAll<HTMLElement>('.exam-masthead').forEach((el) => {
    el.style.marginBottom = '14px';
    el.style.paddingBottom = '10px';
    el.style.borderBottomColor = '#111827';
  });

  clone.querySelectorAll<HTMLElement>('.exam-candidate-strip').forEach((el) => {
    el.style.display = 'grid';
    el.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
    el.style.alignItems = 'baseline';
    el.style.gap = '20px';
    el.style.color = '#111827';
  });

  clone.querySelectorAll<HTMLElement>('.exam-candidate-field').forEach((el) => {
    el.style.display = 'flex';
    el.style.alignItems = 'baseline';
    el.style.gap = '5px';
    el.style.whiteSpace = 'nowrap';
  });

  clone.querySelectorAll<HTMLElement>('.exam-fill-line').forEach((el) => {
    el.style.flex = '1 1 auto';
    el.style.display = 'inline-block';
    el.style.height = '12px';
    el.style.borderBottom = '1px solid #374151';
  });

  clone.querySelectorAll<HTMLElement>('.exam-instructions-box').forEach((el) => {
    el.style.border = '1px solid #9ca3af';
    el.style.borderRadius = '3px';
    el.style.backgroundColor = '#fafafa';
    el.style.padding = '6px 10px';
    el.style.fontSize = '11.5px';
    el.style.lineHeight = '1.42';
    el.style.color = '#1f2937';
  });

  clone.querySelectorAll<HTMLElement>('.exam-section-block').forEach((el) => {
    el.style.marginTop = '0';
    el.style.marginBottom = '14px';
  });

  clone.querySelectorAll<HTMLElement>('.section-header').forEach((el) => {
    el.style.marginTop = '8px';
    el.style.marginBottom = '10px';
    el.style.paddingBottom = '5px';
    el.style.borderBottom = '1px solid #374151';
  });

  clone.querySelectorAll<HTMLElement>('.question-item').forEach((el, idx, all) => {
    const isSubjective = el.classList.contains('question-item--subjective');
    el.style.display = 'block';
    el.style.borderBottom = 'none';
    el.style.paddingBottom = '2px';
    el.style.marginTop = '0';

    if (spacingMode === 'compact' && isSubjective) {
      el.style.marginBottom = '20px';
      el.style.paddingBottom = '12px';
      const next = all[idx + 1];
      if (next && next.classList.contains('question-item--subjective')) {
        el.style.borderBottom = '1px solid #e5e7eb';
      }
    } else if (spacingMode === 'standard' && !isSubjective) {
      el.style.marginBottom = '17px';
    } else if (spacingMode === 'standard' && isSubjective) {
      el.style.marginBottom = '12px';
    } else {
      el.style.marginBottom = isSubjective ? '16px' : '12px';
    }
  });

  // Block-level stem with floated inline number so number stays on line 1 while tables/SVGs never drift
  clone.querySelectorAll<HTMLElement>('.question-stem').forEach((el) => {
    el.style.display = 'block';
    el.style.overflow = 'visible';
  });

  clone.querySelectorAll<HTMLElement>('.question-num').forEach((el) => {
    el.style.cssFloat = 'left';
    el.style.display = 'inline-flex';
    el.style.alignItems = 'baseline';
    el.style.gap = '3px';
    el.style.marginRight = '6px';
    el.style.paddingTop = '0';
    el.style.fontSize = '13px';
    el.style.lineHeight = '1.48';
    el.querySelectorAll<HTMLElement>('span').forEach((sp) => {
      sp.style.fontSize = sp.classList.contains('question-score') ? '11.5px' : '13px';
      sp.style.lineHeight = '1.48';
    });
  });

  clone.querySelectorAll<HTMLElement>('.question-stem-body').forEach((el) => {
    el.style.display = 'block';
    el.style.overflow = 'visible';
    el.querySelectorAll<HTMLElement>('.math-text-root, .math-text-section').forEach((mt) => {
      mt.style.fontSize = '13px';
      mt.style.lineHeight = '1.48';
    });
    el.querySelectorAll<HTMLElement>(
      '.code-block, .table-wrap, .math-table-wrap, .mermaid-diagram-frame, .diagram-wrap, figure'
    ).forEach((blk) => {
      blk.style.clear = 'both';
      blk.style.display = 'block';
    });
  });

  // Row-major adaptive CSS Grid options matching data-cols (4 / 2 / 1)
  clone.querySelectorAll<HTMLElement>('.question-options').forEach((el) => {
    const cols = el.getAttribute('data-cols') || '2';
    el.style.clear = 'both';
    el.style.display = 'grid';
    el.style.gridAutoFlow = 'row';
    el.style.columnCount = 'auto';
    el.style.gridTemplateColumns =
      cols === '4'
        ? 'repeat(4, minmax(0, 1fr))'
        : cols === '1'
        ? 'minmax(0, 1fr)'
        : 'repeat(2, minmax(0, 1fr))';
    el.style.gap = '4px 18px';
    el.style.paddingLeft = '18px';
    el.style.marginTop = '6px';
    el.querySelectorAll<HTMLElement>('.math-text-root, .math-text-section').forEach((mt) => {
      mt.style.fontSize = '12.5px';
      mt.style.lineHeight = '1.42';
    });
  });

  // Hide bare language tags (`cpp`) in exam PDF export only
  clone.querySelectorAll<HTMLElement>('.code-block-lang').forEach((el) => {
    el.style.display = 'none';
  });

  clone.querySelectorAll<HTMLElement>('.code-block').forEach((el) => {
    el.style.backgroundColor = '#f8fafc';
    el.style.border = '1px solid #9ca3af';
    el.style.borderRadius = '4px';
    el.style.margin = '7px 0';
    el.style.color = '#111827';
    el.style.overflow = 'visible';
    el.querySelectorAll<HTMLElement>('pre, code').forEach((node) => {
      node.style.fontFamily = monoStack;
      node.style.fontSize = '11.5px';
      node.style.lineHeight = '1.42';
      node.style.color = '#111827';
      node.style.whiteSpace = 'pre-wrap';
      node.style.wordBreak = 'break-word';
      node.style.overflow = 'visible';
      if (node.tagName === 'PRE') {
        node.style.padding = '8px 10px';
      }
    });
  });

  // Clean centered display math (strip web card border/bg/padding bloat so math solutions stay compact)
  clone.querySelectorAll<HTMLElement>('.katex-display').forEach((el) => {
    const inAnswers = Boolean(el.closest('.exam-answers-section'));
    el.style.margin = inAnswers ? '4.5px 0' : '6px 0';
    el.style.padding = '0';
    el.style.border = 'none';
    el.style.borderRadius = '0';
    el.style.backgroundColor = 'transparent';
    el.style.boxShadow = 'none';
    el.style.textAlign = 'center';
    el.style.overflow = 'visible';
  });

  // Compact authentic GFM tables
  clone.querySelectorAll<HTMLElement>('.math-table-wrap, .table-wrap').forEach((el) => {
    el.style.overflow = 'visible';
    el.style.border = 'none';
    el.style.borderRadius = '0';
    el.style.margin = '7px 0';
    el.style.backgroundColor = '#ffffff';
  });

  clone.querySelectorAll<HTMLElement>('table').forEach((tbl) => {
    tbl.style.width = '100%';
    tbl.style.borderCollapse = 'collapse';
    tbl.style.fontSize = '11.5px';
    tbl.style.lineHeight = '1.35';
    tbl.querySelectorAll<HTMLElement>('th, td').forEach((cell) => {
      cell.style.border = '1px solid #333333';
      cell.style.padding = '3.5px 7px';
      cell.style.color = '#111827';
      cell.style.verticalAlign = 'middle';
      if (cell.tagName === 'TH') {
        cell.style.fontWeight = '700';
        cell.style.textAlign = 'center';
        cell.style.backgroundColor = '#f3f4f6';
      } else {
        cell.style.backgroundColor = '#ffffff';
      }
    });
  });

  // High-contrast B&W Mermaid wireframe (centered, max-height 55mm ≈ 215px, no web card shell)
  const MAX_MERMAID_HEIGHT_PX = Math.round(55 / PX_TO_MM);
  clone.querySelectorAll<HTMLElement>('.mermaid-diagram-frame').forEach((el) => {
    el.style.overflow = 'visible';
    el.style.border = 'none';
    el.style.borderRadius = '0';
    el.style.backgroundColor = '#ffffff';
    el.style.padding = '6px 0';
    el.style.margin = '6px 0';
    el.style.textAlign = 'center';
    const svg = el.querySelector<SVGSVGElement>('svg');
    if (svg) {
      svg.style.display = 'block';
      svg.style.margin = '0 auto';
      svg.style.maxWidth = '100%';
      svg.style.maxHeight = `${MAX_MERMAID_HEIGHT_PX}px`;
      svg.style.width = 'auto';
      svg.style.height = 'auto';
      svg
        .querySelectorAll<SVGElement>(
          '.node rect, .node circle, .node ellipse, .node polygon, .node path'
        )
        .forEach((shape) => {
          shape.style.fill = '#ffffff';
          shape.style.stroke = '#111827';
          shape.style.strokeWidth = '1px';
        });
      svg.querySelectorAll<SVGElement>('.edgePath path, .flowchart-link').forEach((edge) => {
        edge.style.stroke = '#111827';
        edge.style.strokeWidth = '1px';
      });
      svg.querySelectorAll<SVGElement>('.edgeLabel rect, .labelBkg').forEach((bg) => {
        bg.style.fill = '#ffffff';
        bg.style.stroke = 'none';
      });
      svg.querySelectorAll<SVGElement>('text, tspan').forEach((txt) => {
        txt.style.fill = '#111827';
      });
    }
  });

  // Print-friendly lined dashed scratch / answer boxes matching exact data-scratch-mm tier height
  clone.querySelectorAll<HTMLElement>('.exam-scratch-box').forEach((el) => {
    const attrMm = Number(el.getAttribute('data-scratch-mm'));
    const heightMm =
      Number.isFinite(attrMm) && attrMm > 0
        ? attrMm
        : spacingMode === 'spacious'
        ? 120
        : 56;
    const heightPx = Math.round(heightMm / PX_TO_MM);
    el.style.clear = 'both';
    el.style.marginLeft = '0';
    el.style.marginTop = '7px';
    el.style.minHeight = `${heightPx}px`;
    el.style.height = `${heightPx}px`;
    el.style.border = '1px dashed #bbbbbb';
    el.style.borderRadius = '4px';
    el.style.padding = '4px 9px';
    el.style.backgroundColor = '#ffffff';
    el.style.backgroundImage =
      'repeating-linear-gradient(to bottom, transparent 0, transparent 26px, rgba(156, 163, 175, 0.28) 26px, rgba(156, 163, 175, 0.28) 27px)';
    el.style.backgroundPosition = '0 21px';
    const label = el.querySelector<HTMLElement>('.exam-scratch-label');
    if (label) {
      label.style.fontSize = '10px';
      label.style.color = '#9ca3af';
      label.style.backgroundColor = '#ffffff';
      label.style.padding = '0 4px';
    }
  });

  // Formal paper end marker strictly below Q47 scratch box
  clone.querySelectorAll<HTMLElement>('.exam-end-marker').forEach((el) => {
    el.style.clear = 'both';
    el.style.display = 'block';
    el.style.width = '100%';
    el.style.textAlign = 'center';
    el.style.marginTop = '10px';
    el.style.marginBottom = '0';
    el.style.paddingTop = '3px';
    el.style.fontSize = '12px';
  });

  // Compact Answer & Rubric Section (9pt ≈ 12px, line-height 1.4, dense spacing)
  clone.querySelectorAll<HTMLElement>('.exam-answers-section').forEach((sec) => {
    sec.style.paddingTop = '0';
    sec.style.marginTop = '0';
    sec.style.borderTop = 'none';
    sec.style.fontSize = '12px';
    sec.style.lineHeight = '1.4';
  });

  clone.querySelectorAll<HTMLElement>('.exam-answers-header').forEach((el) => {
    el.style.marginTop = '0';
    el.style.marginBottom = '8px';
    el.style.paddingBottom = '4px';
    el.style.borderBottom = '1px solid #374151';
    const h2 = el.querySelector<HTMLElement>('h2');
    if (h2) {
      h2.style.fontSize = '14.5px';
      h2.style.lineHeight = '1.35';
    }
    const sub = el.querySelector<HTMLElement>('.exam-answers-subtitle');
    if (sub) {
      sub.style.fontSize = '11px';
      sub.style.lineHeight = '1.35';
    }
  });

  clone.querySelectorAll<HTMLElement>('.exam-scope-box').forEach((el) => {
    el.style.padding = '7px 10px';
    el.style.marginTop = '0';
    el.style.marginBottom = '9px';
    el.style.borderRadius = '4px';
    el.style.fontSize = '11.5px';
    el.style.lineHeight = '1.38';
  });

  clone.querySelectorAll<HTMLElement>('.exam-answers-list').forEach((el) => {
    el.style.display = 'block';
    el.style.marginTop = '0';
  });

  clone.querySelectorAll<HTMLElement>('.exam-answer-item').forEach((el, idx, all) => {
    el.style.display = 'block';
    el.style.marginTop = '0';
    el.style.marginBottom = idx === all.length - 1 ? '0' : '8px';
    el.style.paddingBottom = idx === all.length - 1 ? '0' : '7px';
    el.style.borderBottom = idx === all.length - 1 ? 'none' : '1px solid #d1d5db';
    el.style.fontSize = '12px';
    el.style.lineHeight = '1.4';
  });

  clone.querySelectorAll<HTMLElement>('.exam-answer-head').forEach((el) => {
    el.style.marginBottom = '4px';
    el.style.fontSize = '12px';
    el.style.lineHeight = '1.35';
    el.querySelectorAll<HTMLElement>('.exam-answer-kp-badge').forEach((badge) => {
      badge.style.padding = '1px 5px';
      badge.style.fontSize = '10.5px';
      badge.style.borderRadius = '3px';
    });
  });

  clone.querySelectorAll<HTMLElement>('.exam-answer-box').forEach((el) => {
    el.style.marginTop = '0';
    el.style.marginBottom = '5px';
    el.style.padding = '5px 9px';
    el.style.borderRadius = '4px';
    el.style.backgroundColor = '#f8fafc';
    el.style.border = '1px solid #d1d5db';
  });

  clone.querySelectorAll<HTMLElement>('.exam-analysis-box').forEach((el) => {
    el.style.marginTop = '0';
    el.style.paddingLeft = '0';
  });

  clone.querySelectorAll<HTMLElement>('.exam-answer-subheading').forEach((el) => {
    el.style.marginBottom = '2px';
    el.style.fontSize = '11.5px';
    el.style.lineHeight = '1.35';
  });

  clone
    .querySelectorAll<HTMLElement>(
      '.exam-answers-section .math-text-root, .exam-answers-section .math-text-section'
    )
    .forEach((mt) => {
      mt.style.fontSize = '12px';
      mt.style.lineHeight = '1.4';
    });
}

export async function exportExamElementToPdf(
  sourceElement: HTMLElement,
  options: PdfExportOptions
): Promise<PdfExportResult> {
  const report = (
    stage: PdfExportProgress['stage'],
    pct: number,
    message: string
  ) => {
    options.onProgress?.(message);
    options.onProgressDetail?.({ stage, pct, message });
  };

  report('preparing', 8, '正在按需加载 PDF 排版引擎与字体...');

  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
    import('html2canvas-pro'),
    import('jspdf'),
  ]);

  report('preparing', 14, '正在等待公式字体、图片与结构图渲染完成...');
  await waitForRenderReady(sourceElement);

  // Build clean offscreen light-paper clone so Dark/Sepia themes always export crisp white A4 pages
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'fixed';
  host.style.left = '-100000px';
  host.style.top = '0';
  host.style.width = `${CONTENT_WIDTH_PX}px`;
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
  clone.style.position = 'static';
  clone.style.left = 'auto';
  clone.style.top = 'auto';
  clone.style.width = `${CONTENT_WIDTH_PX}px`;
  clone.style.maxWidth = `${CONTENT_WIDTH_PX}px`;
  clone.style.background = '#ffffff';
  clone.style.color = '#111827';
  clone.style.border = 'none';
  clone.style.boxShadow = 'none';
  clone.style.borderRadius = '0';
  clone.style.padding = '0';
  clone.style.margin = '0';

  // Strip UI-only controls, checkboxes, and screen placeholder labels from the exported PDF
  clone.querySelectorAll('.no-print, .pdf-exclude, .print\\:hidden').forEach((el) => {
    el.remove();
  });

  // Make print-only markers (e.g. (A), (B) option prefixes) visible in PDF
  clone.querySelectorAll<HTMLElement>('.pdf-only').forEach((el) => {
    el.classList.remove('hidden');
    el.style.display = el.tagName === 'SPAN' ? 'inline' : 'block';
  });

  // Flatten interactive option cards into clean exam choices in PDF
  clone.querySelectorAll<HTMLElement>('.pdf-clean-option').forEach((el) => {
    el.style.border = 'none';
    el.style.background = 'transparent';
    el.style.boxShadow = 'none';
    el.style.padding = '1px 0';
  });

  applyExamPdfCloneStyles(clone);

  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    report('layout', 20, '正在按题块精确测量高度与 A4 分页...');
    await nextAnimationFrame();
    await nextAnimationFrame();

    const cloneRect = clone.getBoundingClientRect();
    const totalDocHeightPx = Math.max(100, Math.ceil(clone.scrollHeight));
    const atomicUnits = collectAtomicUnits(clone, cloneRect.top, PAGE_CONTENT_HEIGHT_PX);
    const pageSlices = packUnitsIntoPageSlices(
      atomicUnits,
      PAGE_CONTENT_HEIGHT_PX,
      totalDocHeightPx
    );

    const pageCount = pageSlices.length;
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    // Moderate scale on Capacitor WebView to reduce peak canvas RAM while remaining crisp
    const scale = isCapacitorNativeWebView() ? 1.75 : 2;
    const runningHeader = (options.headerText || '').trim();
    const headerStripData = runningHeader
      ? renderChromeTextStrip(runningHeader, {
          widthPx: CONTENT_WIDTH_PX,
          heightPx: 26,
          scale,
          fontSizePx: 10.5,
        })
      : '';

    for (let pageIdx = 0; pageIdx < pageCount; pageIdx += 1) {
      const renderPct = Math.min(92, Math.round(24 + ((pageIdx + 1) / pageCount) * 68));
      report(
        'rendering',
        renderPct,
        `正在排版导出 A4 分页（第 ${pageIdx + 1} / ${pageCount} 页）...`
      );

      const slice = pageSlices[pageIdx];
      const sliceH = Math.max(2, slice.endY - slice.startY);

      const canvas = await html2canvas(clone, {
        scale,
        useCORS: true,
        backgroundColor: '#ffffff',
        width: CONTENT_WIDTH_PX,
        height: sliceH,
        x: 0,
        y: slice.startY,
        windowWidth: CONTENT_WIDTH_PX,
        scrollX: 0,
        scrollY: 0,
        logging: false,
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      const renderedHmm = Math.min(PRINTABLE_HEIGHT_MM, sliceH * PX_TO_MM);

      if (pageIdx > 0) {
        pdf.addPage();
      }

      // Draw subtle running header on pages 2..N with safe top clearance (never clipped at top edge)
      if (pageIdx > 0 && headerStripData) {
        pdf.addImage(
          headerStripData,
          'PNG',
          PAGE_SIDE_MARGIN_MM,
          6.5,
          PRINTABLE_WIDTH_MM,
          6.2,
          undefined,
          'FAST'
        );
      }

      pdf.addImage(
        imgData,
        'JPEG',
        PAGE_SIDE_MARGIN_MM,
        PAGE_TOP_MARGIN_MM,
        PRINTABLE_WIDTH_MM,
        renderedHmm,
        undefined,
        'FAST'
      );

      // Draw page-number footer in true bottom margin on every page
      const footerStripData = renderChromeTextStrip(`第 ${pageIdx + 1} 页 / 共 ${pageCount} 页`, {
        widthPx: CONTENT_WIDTH_PX,
        heightPx: 22,
        scale,
        fontSizePx: 11,
      });
      if (footerStripData) {
        pdf.addImage(
          footerStripData,
          'PNG',
          PAGE_SIDE_MARGIN_MM,
          A4_HEIGHT_MM - 10.5,
          PRINTABLE_WIDTH_MM,
          5.6,
          undefined,
          'FAST'
        );
      }

      // Release per-page canvas backing store immediately
      canvas.width = 0;
      canvas.height = 0;
    }

    const safeName = (options.filename || 'stepwise_exam')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim()
      .slice(0, 80);
    const finalFilename = `${safeName || 'exam'}.pdf`;

    report('saving', 96, '正在生成文件并触发下载...');
    const blob = pdf.output('blob');
    const blobUrl = URL.createObjectURL(blob);

    // Keep <a href="blob:..." download> trigger intact for Capacitor Android/iOS NativePdfBridge
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = finalFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    return {
      filename: finalFilename,
      blob,
      blobUrl,
      pageCount,
    };
  } finally {
    host.remove();
  }
}
