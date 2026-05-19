let pdfjsLib: any = null;
let mammoth: any = null;
let tesseractLib: any = null;

const MAX_FILE_SIZE = 100 * 1024 * 1024;

let pdfWorkerUrl: string | null = null;

async function loadPdfJs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('pdfjs-dist');
    if (!pdfWorkerUrl) {
      try {
        // @ts-ignore
        pdfWorkerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      } catch {
        pdfWorkerUrl = new URL('../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
      }
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
  return pdfjsLib;
}

async function loadMammoth() {
  if (!mammoth) {
    mammoth = await import('mammoth');
  }
  return mammoth;
}

async function loadTesseract() {
  if (!tesseractLib) {
    tesseractLib = await import('tesseract.js');
  }
  return tesseractLib;
}

interface ExtractedMetadata {
  regulationName: string;
  publishOrg: string;
  publishDate: string;
  effectiveDate: string;
}

export function extractMetadata(fullText: string, fileName: string): ExtractedMetadata {
  const firstLine = fullText.split('\n').find(l => l.trim().length > 0)?.trim() || '';
  const regulationName = firstLine.replace(/^#+\s*/, '') || fileName.replace(/\.(pdf|docx)$/i, '');

  const orgPatterns = [
    /（([^）]*人民代表大会常务委员会[^）]*)）/,
    /（([^）]*国务院[^）]*)）/,
    /（([^）]*部[^）]*令[^）]*)）/,
    /（([^）]*部[^）]*)）/,
  ];
  let publishOrg = '';
  for (const p of orgPatterns) {
    const m = fullText.match(p);
    if (m) { publishOrg = m[1]; break; }
  }

  const datePatterns = [
    /(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /通过日期[：:]\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let publishDate = '';
  for (const p of datePatterns) {
    const m = fullText.match(p);
    if (m) {
      publishDate = m.length === 4 ? `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}` : m[1];
      break;
    }
  }

  const effectivePatterns = [
    /(?:施行|生效)[日期：]*[自从]*\s*(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /(?:施行|生效)[日期：]*\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let effectiveDate = '';
  for (const p of effectivePatterns) {
    const m = fullText.match(p);
    if (m) {
      effectiveDate = m.length === 4 ? `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}` : m[1];
      break;
    }
  }

  return { regulationName, publishOrg, publishDate, effectiveDate };
}

function validateFile(file: File): void {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`文件大小超过限制（最大 ${MAX_FILE_SIZE / 1024 / 1024}MB）`);
  }
}

function hasSubstantialPageText(text: string): boolean {
  const cleaned = text.replace(/\s+/g, '');
  const chineseChars = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  const totalChars = cleaned.length;
  return chineseChars >= 30 || totalChars >= 80;
}

function preprocessImageForOCR(sourceCanvas: HTMLCanvasElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = sourceCanvas.width;
  canvas.height = sourceCanvas.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(sourceCanvas, 0, 0);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;

  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const enhanced = gray < 128
      ? Math.max(0, gray * 0.6)
      : Math.min(255, 128 + (gray - 128) * 1.8);
    data[i] = data[i + 1] = data[i + 2] = enhanced;
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

async function renderPageToCanvasRaw(pdf: any, pageNum: number, scale: number = 3.0): Promise<HTMLCanvasElement> {
  const page = await pdf.getPage(pageNum);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d')!;

  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

async function ocrImageData(imageDataUrl: string, lang: string = 'chi_sim+eng'): Promise<string> {
  const Tesseract = await loadTesseract();
  const { data } = await Tesseract.recognize(imageDataUrl, lang, {
    tessedit_pageseg_mode: '6',
  });
  return data.text || '';
}

function detectColumns(items: any[], pageWidth: number): any[][] {
  const validItems = items.filter(item => item.str && item.str.trim());
  if (validItems.length < 6 || pageWidth <= 0) return [items];

  const xPositions = validItems
    .map(item => item.transform ? item.transform[4] : 0)
    .filter(x => x > 0);

  if (xPositions.length < 6) return [items];

  const sorted = [...xPositions].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const range = max - min;

  if (range < pageWidth * 0.3) return [items];

  const buckets: { count: number; sum: number }[] = [];
  const bucketSize = range / 10;
  for (let i = 0; i < 10; i++) buckets.push({ count: 0, sum: 0 });

  for (const x of xPositions) {
    const idx = Math.min(9, Math.floor((x - min) / bucketSize));
    buckets[idx].count++;
    buckets[idx].sum += x;
  }

  let maxGap = 0;
  let gapStart = 0;
  let lastNonEmpty = -1;
  for (let i = 0; i < 10; i++) {
    if (buckets[i].count > 0) {
      if (lastNonEmpty >= 0 && i - lastNonEmpty > 1) {
        const gap = i - lastNonEmpty - 1;
        if (gap > maxGap) {
          maxGap = gap;
          gapStart = lastNonEmpty;
        }
      }
      lastNonEmpty = i;
    }
  }

  if (maxGap >= 1) {
    const splitX = min + (gapStart + 1) * bucketSize;
    const leftItems = items.filter(item => {
      const x = item.transform ? item.transform[4] : 0;
      return x < splitX;
    });
    const rightItems = items.filter(item => {
      const x = item.transform ? item.transform[4] : 0;
      return x >= splitX;
    });
    if (leftItems.length >= 3 && rightItems.length >= 3) {
      return [leftItems, rightItems];
    }
  }

  return [items];
}

function mergeSingleColumnItems(items: any[]): string {
  const sorted = [...items].filter(item => item.str).sort((a, b) => {
    const ay = a.transform ? a.transform[5] : 0;
    const by = b.transform ? b.transform[5] : 0;
    if (Math.abs(ay - by) > 2) return by - ay;
    const ax = a.transform ? a.transform[4] : 0;
    const bx = b.transform ? b.transform[4] : 0;
    return ax - bx;
  });

  let pageText = '';
  let prevEndX = 0;
  let prevY = 0;
  let prevHeight = 0;
  let lineStartX = 0;
  let isFirstItem = true;

  for (let j = 0; j < sorted.length; j++) {
    const item = sorted[j];
    const str = item.str || '';
    if (!str.trim() && !str) continue;

    const [x, y] = item.transform ? [item.transform[4], item.transform[5]] : [0, 0];
    const width = item.width || 0;
    const height = item.height || (item.transform ? Math.abs(item.transform[3]) : 0) || 10;
    const hasEOL = item.hasEOL;

    if (isFirstItem) {
      pageText += str;
      prevEndX = x + width;
      prevY = y;
      prevHeight = height;
      lineStartX = x;
      isFirstItem = false;
      if (hasEOL) { pageText += '\n'; prevEndX = 0; }
      continue;
    }

    const lineHeight = Math.max(height, prevHeight);
    const yDiff = Math.abs(y - prevY);

    if (yDiff > lineHeight * 0.5) {
      const lastChar = pageText.trimEnd().slice(-1);
      const endsWithPunctuation = /[。；：！？、，）》」』\])\s]/.test(lastChar);
      const sameColumn = Math.abs(x - lineStartX) < lineHeight * 2;

      if (!endsWithPunctuation && sameColumn && !hasEOL) {
        pageText += str;
      } else {
        if (!pageText.endsWith('\n')) pageText += '\n';
        pageText += str;
        lineStartX = x;
      }
    } else {
      const gap = x - prevEndX;
      const avgCharWidth = width > 0 && str.length > 0 ? width / str.length : height * 0.5;
      const threshold = avgCharWidth * 0.3;

      if (gap > threshold) {
        pageText += ' ' + str;
      } else {
        pageText += str;
      }
    }

    if (hasEOL && !pageText.endsWith('\n')) {
      pageText += '\n';
    }

    prevEndX = x + width;
    prevY = y;
    prevHeight = height;
  }

  return pageText;
}

function extractPageText(items: any[], pageWidth: number): string {
  const columns = detectColumns(items, pageWidth);
  if (columns.length <= 1) {
    return mergeSingleColumnItems(items);
  }
  let result = '';
  for (const colItems of columns) {
    result += mergeSingleColumnItems(colItems) + '\n';
  }
  return result;
}

function filterPageHeadersFooters(pageText: string): string {
  const lines = pageText.split('\n');
  return lines.filter(line => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^\d+$/.test(trimmed) && trimmed.length <= 4) return false;
    if (/^第\s*\d+\s*页/.test(trimmed)) return false;
    if (/^[-—\s]+$/.test(trimmed)) return false;
    return true;
  }).join('\n');
}

export async function parsePDF(
  file: File,
  onProgress?: (stage: string, progress: number) => void
): Promise<{ text: string; metadata: ExtractedMetadata; isScanned?: boolean }> {
  validateFile(file);
  const lib = await loadPdfJs();
  const arrayBuffer = await file.arrayBuffer();

  const header = new Uint8Array(arrayBuffer.slice(0, 5));
  const pdfMagic = String.fromCharCode(...header);
  if (!pdfMagic.startsWith('%PDF-')) {
    throw new Error('文件不是有效的 PDF 格式');
  }
  const pdf = await lib.getDocument({ data: arrayBuffer }).promise;
  const pageTexts: string[] = [];
  let anyPageOCR = false;

  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.(`正在提取第 ${i}/${pdf.numPages} 页文本...`, (i - 1) / pdf.numPages);

    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const items = content.items as any[];
    const viewport = page.getViewport({ scale: 1.0 });

    let pageText = extractPageText(items, viewport.width);

    if (!hasSubstantialPageText(pageText)) {
      try {
        onProgress?.(`正在预处理第 ${i}/${pdf.numPages} 页...`, (i - 0.7) / pdf.numPages);
        const rawCanvas = await renderPageToCanvasRaw(pdf, i, 3.0);
        const preprocessedDataUrl = preprocessImageForOCR(rawCanvas);

        onProgress?.(`正在OCR识别第 ${i}/${pdf.numPages} 页...`, (i - 0.3) / pdf.numPages);
        const ocrText = await ocrImageData(preprocessedDataUrl);

        if (hasSubstantialPageText(ocrText)) {
          pageText = ocrText;
          anyPageOCR = true;
        }
      } catch (ocrError) {
        console.warn(`第 ${i} 页OCR识别失败:`, ocrError);
        onProgress?.(`第 ${i} 页OCR识别失败`, i / pdf.numPages);
      }
    }

    pageText = filterPageHeadersFooters(pageText);
    pageTexts.push(pageText);
    onProgress?.(`正在提取第 ${i}/${pdf.numPages} 页文本...`, i / pdf.numPages);
  }

  const text = pageTexts.join('\n');
  const metadata = extractMetadata(text, file.name);
  return { text, metadata, isScanned: anyPageOCR || undefined };
}

export async function parseWord(file: File): Promise<{ text: string; metadata: ExtractedMetadata }> {
  validateFile(file);
  const lib = await loadMammoth();
  const arrayBuffer = await file.arrayBuffer();

  const header = new Uint8Array(arrayBuffer.slice(0, 2));
  if (header[0] !== 0x50 || header[1] !== 0x4B) {
    throw new Error('文件不是有效的 DOCX 格式');
  }
  const result = await lib.extractRawText({ arrayBuffer });
  const text = result.value;
  const metadata = extractMetadata(text, file.name);
  return { text, metadata };
}

function fixOCRErrors(text: string): string {
  let fixed = text;
  fixed = fixed.replace(/(第[一二三四五六七八九十百千零\d]+)茶/g, '$1条');
  fixed = fixed.replace(/筹([一二三四五六七八九十百千零\d]+条)/g, '第$1');
  fixed = fixed.replace(/筹([一二三四五六七八九十百千零\d]+)茶/g, '第$1条');
  fixed = fixed.replace(/(第[一二三四五六七八九十百千零\d]+)拿/g, '$1章');
  fixed = fixed.replace(/(第[一二三四五六七八九十百千零\d]+)芳/g, '$1节');
  return fixed;
}

interface ArticleMatch {
  index: number;
  header: string;
  length: number;
  format: string;
}

const ARTICLE_PATTERNS = [
  { format: 'chapter', pattern: /第([一二三四五六七八九十百千零\d]+)章/g },
  { format: 'section', pattern: /第([一二三四五六七八九十百千零\d]+)节/g },
  { format: 'article', pattern: /第([一二三四五六七八九十百千零\d]+)条/g },
  { format: 'bracket_num', pattern: /（([一二三四五六七八九十百零]+)）/g },
  { format: 'chinese_num', pattern: /^([一二三四五六七八九十百零]+)、/gm },
  { format: 'arabic_num', pattern: /^(\d{1,2})[.、．]/gm },
];

export function identifyArticles(text: string): Array<{ articleNumber: string; content: string; format: string }> {
  let cleaned = text
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  cleaned = cleaned.split('\n').map(line => line.trimStart()).join('\n');

  cleaned = cleaned.replace(/(第[一二三四五六七八九十百千零\d]+)\s+(条|章|节)/g, '$1$2');

  cleaned = fixOCRErrors(cleaned);

  const allMatches: ArticleMatch[] = [];

  for (const { format, pattern } of ARTICLE_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(cleaned)) !== null) {
      allMatches.push({
        index: m.index,
        header: m[0].trim(),
        length: m[0].trim().length,
        format,
      });
    }
  }

  allMatches.sort((a, b) => a.index - b.index);

  const deduped: ArticleMatch[] = [];
  for (const match of allMatches) {
    if (deduped.length === 0) {
      deduped.push(match);
      continue;
    }
    const last = deduped[deduped.length - 1];
    if (match.index >= last.index + last.length) {
      deduped.push(match);
    } else if (match.format === 'article' && last.format !== 'article') {
      deduped[deduped.length - 1] = match;
    }
  }

  if (deduped.length === 0) return [];

  const articles: Array<{ articleNumber: string; content: string; format: string }> = [];

  for (let i = 0; i < deduped.length; i++) {
    const start = deduped[i].index + deduped[i].length;
    const end = i + 1 < deduped.length ? deduped[i + 1].index : cleaned.length;
    let content = cleaned.substring(start, end).trim().replace(/^[\s：:。、，,]+/, '').trim();

    if (content.length < 2) continue;

    articles.push({
      articleNumber: deduped[i].header,
      content,
      format: deduped[i].format,
    });
  }

  return postProcessArticles(articles);
}

function postProcessArticles(
  articles: Array<{ articleNumber: string; content: string; format: string }>
): Array<{ articleNumber: string; content: string; format: string }> {
  if (articles.length === 0) return articles;

  const result: Array<{ articleNumber: string; content: string; format: string }> = [];
  let i = 0;

  while (i < articles.length) {
    const art = articles[i];

    if (/^\d+$/.test(art.content.trim()) && art.content.trim().length <= 4) {
      i++;
      continue;
    }

    if (art.content.length < 10 && i + 1 < articles.length) {
      const next = articles[i + 1];
      const isHigherLevel = ['chapter', 'section', 'article'].includes(art.format)
        && ['bracket_num', 'chinese_num', 'arabic_num'].includes(next.format);

      if (isHigherLevel) {
        result.push({
          articleNumber: art.articleNumber,
          content: art.content + '\n' + next.articleNumber + ' ' + next.content,
          format: art.format,
        });
        i += 2;
        continue;
      }
    }

    result.push(art);
    i++;
  }

  return result;
}
