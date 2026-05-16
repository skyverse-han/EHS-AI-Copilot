// 懒加载重型依赖（pdfjs-dist ~400KB, mammoth ~200KB）
let pdfjsLib: any = null;
let mammoth: any = null;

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

// 解析PDF文件（懒加载 pdfjs-dist）
export async function parsePDF(file: File): Promise<{ text: string; metadata: ExtractedMetadata }> {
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

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += content.items.map((item: any) => item.str).join('\n') + '\n';
  }

  // 释放 ArrayBuffer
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

  let cleaned = text
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/(?<!\n)\n(?!\n)/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  const articleHeaderPattern = /第([一二三四五六七八九十百千零\d]+)条(?!\s*[：:])/g;
  const matches: Array<{ index: number; header: string; length: number }> = [];
  let m: RegExpExecArray | null;

  while ((m = articleHeaderPattern.exec(cleaned)) !== null) {
    matches.push({ index: m.index, header: m[0], length: m[0].length });
  }

  if (matches.length === 0) {
    const fallbackPattern = /第([一二三四五六七八九十百千零\d]+)条/g;
    while ((m = fallbackPattern.exec(cleaned)) !== null) {
      matches.push({ index: m.index, header: m[0], length: m[0].length });
    }
  }

  if (matches.length < 2) return [];

  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
    let content = cleaned.substring(start, end).trim().replace(/^[\s：:。、，,]+/, '').trim();

    if (content.length < 5) continue;
    if (/^[^一-龥]*$/.test(content.replace(/[\s\d.,;:、，。；：\-\(\)（）]/g, ''))) continue;

    articles.push({ articleNumber: matches[i].header, content });
  }

  return articles;
}
