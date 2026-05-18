// 懒加载重型依赖（pdfjs-dist ~400KB, mammoth ~200KB, tesseract.js ~2MB）
let pdfjsLib: any = null;
let mammoth: any = null;
let tesseractLib: any = null;

// 文件大小限制：100MB
const MAX_FILE_SIZE = 100 * 1024 * 1024;

// Worker URL - 通过 Vite 的 ?url 导入获取本地 worker 路径
// 避免从 CDN 加载（供应链攻击风险）
let pdfWorkerUrl: string | null = null;

async function loadPdfJs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('pdfjs-dist');
    if (!pdfWorkerUrl) {
      try {
        // Vite 会将此作为资源处理并返回正确的本地 URL
        // @ts-ignore - Vite asset import
        pdfWorkerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      } catch {
        // 降级：直接引用 node_modules 中的 worker 文件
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

// 提取元数据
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

// 验证文件大小和类型
function validateFile(file: File): void {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`文件大小超过限制（最大 ${MAX_FILE_SIZE / 1024 / 1024}MB）`);
  }
}

// 判断文本内容是否足够（用于区分扫描型PDF和文本型PDF）
function hasSubstantialText(text: string): boolean {
  // 去除空白后，至少需要 100 个中文字符或 200 个字母才算有效文本
  const cleaned = text.replace(/\s+/g, '');
  const chineseChars = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  const totalChars = cleaned.length;
  return chineseChars >= 50 || totalChars >= 150;
}

// 通过 canvas 渲染 PDF 页面为图片数据（用于 OCR）
async function renderPageToCanvas(pdf: any, pageNum: number, scale: number = 2.0): Promise<string> {
  const page = await pdf.getPage(pageNum);
  const viewport = page.getViewport({ scale });

  // 在 Electron renderer 中可以直接使用 canvas
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d')!;

  await page.render({ canvasContext: ctx, viewport }).promise;

  return canvas.toDataURL('image/png');
}

// 使用 Tesseract.js 对图片进行 OCR 识别
async function ocrImageData(imageDataUrl: string, lang: string = 'chi_sim+eng'): Promise<string> {
  const Tesseract = await loadTesseract();
  const { data } = await Tesseract.recognize(imageDataUrl, lang, {
    // logger: (m: any) => console.log(`OCR [${Math.round((m.progress || 0) * 100)}%]`, m.status),
  });
  return data.text || '';
}

// 解析PDF文件（懒加载 pdfjs-dist）
// 支持文本型PDF（直接提取）和扫描型PDF（OCR识别）
export async function parsePDF(
  file: File,
  onProgress?: (stage: string, progress: number) => void
): Promise<{ text: string; metadata: ExtractedMetadata; isScanned?: boolean }> {
  validateFile(file);
  const lib = await loadPdfJs();
  const arrayBuffer = await file.arrayBuffer();

  // 验证 PDF magic bytes
  const header = new Uint8Array(arrayBuffer.slice(0, 5));
  const pdfMagic = String.fromCharCode(...header);
  if (!pdfMagic.startsWith('%PDF-')) {
    throw new Error('文件不是有效的 PDF 格式');
  }
  const pdf = await lib.getDocument({ data: arrayBuffer }).promise;
  let text = '';

  // ===== 阶段1：尝试直接文本提取 =====
  onProgress?.('正在提取文本内容...', 0);

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const items = content.items as any[];

    // 基于位置信息的智能文本合并
    // 解决两个核心问题：
    // 1. 同一行的词之间缺少空格（PDF中词通过位置间距区分，而非空格字符）
    // 2. hasEOL 不可靠时，通过垂直位置变化检测换行
    let pageText = '';
    let prevEndX = 0;
    let prevY = 0;
    let prevWidth = 0;
    let prevHeight = 0;

    for (let j = 0; j < items.length; j++) {
      const item = items[j];
      const str = item.str || '';
      if (!str) continue;

      const [x, y] = item.transform ? [item.transform[4], item.transform[5]] : [0, 0];
      const width = item.width || 0;
      const height = item.height || (item.transform ? Math.abs(item.transform[3]) : 0) || 10;
      const hasEOL = item.hasEOL;

      if (j === 0) {
        pageText += str;
        prevEndX = x + width;
        prevY = y;
        prevWidth = width;
        prevHeight = height;
        if (hasEOL) { pageText += '\n'; prevEndX = 0; }
        continue;
      }

      // 检测换行：垂直位置显著变化（超过行高的一半）
      const lineHeight = Math.max(height, prevHeight);
      const yDiff = Math.abs(y - prevY);

      if (yDiff > lineHeight * 0.5) {
        // 垂直位置变化大 → 新行
        if (!pageText.endsWith('\n')) pageText += '\n';
        pageText += str;
      } else {
        // 同一行：检测是否需要插入空格
        // 通过水平间距判断：间距 > 字符宽度的 0.3 倍时插入空格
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
      prevWidth = width;
      prevHeight = height;
    }

    text += pageText + '\n';
    onProgress?.('正在提取文本内容...', i / pdf.numPages);
  }

  // ===== 阶段2：如果文本内容不足，尝试 OCR 识别（扫描型PDF） =====
  if (!hasSubstantialText(text)) {
    onProgress?.('检测到扫描型文档，正在启动OCR识别...', 0);

    try {
      const ocrTexts: string[] = [];

      for (let i = 1; i <= pdf.numPages; i++) {
        onProgress?.(`正在OCR识别第 ${i}/${pdf.numPages} 页...`, i / pdf.numPages);
        const imageDataUrl = await renderPageToCanvas(pdf, i, 2.0);
        const pageText = await ocrImageData(imageDataUrl);
        ocrTexts.push(pageText);
      }

      const ocrText = ocrTexts.join('\n\n');
      // 如果 OCR 结果比原始提取结果好，使用 OCR 结果
      if (hasSubstantialText(ocrText)) {
        text = ocrText;
        onProgress?.('OCR识别完成', 1);
        const metadata = extractMetadata(text, file.name);
        return { text, metadata, isScanned: true };
      }
    } catch (ocrError) {
      console.warn('OCR识别失败，将使用原始文本提取结果:', ocrError);
      onProgress?.('OCR识别失败，使用原始文本', 1);
    }
  }

  const metadata = extractMetadata(text, file.name);
  return { text, metadata };
}

// 解析Word文件（懒加载 mammoth）
export async function parseWord(file: File): Promise<{ text: string; metadata: ExtractedMetadata }> {
  validateFile(file);
  const lib = await loadMammoth();
  const arrayBuffer = await file.arrayBuffer();

  // 验证 DOCX/ZIP magic bytes (PK)
  const header = new Uint8Array(arrayBuffer.slice(0, 2));
  if (header[0] !== 0x50 || header[1] !== 0x4B) {
    throw new Error('文件不是有效的 DOCX 格式');
  }
  const result = await lib.extractRawText({ arrayBuffer });
  const text = result.value;
  const metadata = extractMetadata(text, file.name);
  return { text, metadata };
}

// 识别条款
export function identifyArticles(text: string): Array<{ articleNumber: string; content: string }> {
  const articles: Array<{ articleNumber: string; content: string }> = [];

  // 清理文本：统一分行、合并空白
  let cleaned = text
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  // 修复 PDF 文本提取中被拆分的条款标题
  // 例："第一百\n二十条" → "第一百二十条"
  // 匹配"第"后跟中文数字/阿拉伯数字，中间可能有空白，再跟"条"
  cleaned = cleaned.replace(/(第[一二三四五六七八九十百千零\d]+)\s+(条)/g, '$1$2');

  // 匹配条款标题：第X条，后面可能跟冒号、顿号、空格等
  const articleHeaderPattern = /第([一二三四五六七八九十百千零\d]+)条/g;
  const matches: Array<{ index: number; header: string; length: number }> = [];
  let m: RegExpExecArray | null;

  while ((m = articleHeaderPattern.exec(cleaned)) !== null) {
    matches.push({ index: m.index, header: m[0], length: m[0].length });
  }

  // 只有1条也保留，不强制要求2条以上
  if (matches.length === 0) return [];

  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
    let content = cleaned.substring(start, end).trim().replace(/^[\s：:。、，,]+/, '').trim();

    if (content.length < 2) continue;

    articles.push({ articleNumber: matches[i].header, content });
  }

  return articles;
}
