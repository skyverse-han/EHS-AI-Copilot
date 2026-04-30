import * as pdfjsLib from 'pdfjs-dist';
import mammoth from 'mammoth';

// 配置PDF.js
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.js';

// 提取元数据
interface ExtractedMetadata {
  regulationName: string;
  publishOrg: string;
  publishDate: string;
  effectiveDate: string;
}

export function extractMetadata(fullText: string, fileName: string): ExtractedMetadata {
  // 法规名称：取第一行非空文本，或文件名
  const firstLine = fullText.split('\n').find(l => l.trim().length > 0)?.trim() || '';
  const regulationName = firstLine.replace(/^#+\s*/, '') || fileName.replace(/\.(pdf|docx)$/i, '');

  // 发布机构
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

  // 发布日期
  const datePatterns = [
    /(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /通过日期[：:]\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let publishDate = '';
  for (const p of datePatterns) {
    const m = fullText.match(p);
    if (m) { 
      if (m.length === 4) {
        publishDate = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
      } else {
        publishDate = m[1];
      }
      break;
    }
  }

  // 生效日期
  const effectivePatterns = [
    /(?:施行|生效)[日期：]*[自从]*\s*(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /(?:施行|生效)[日期：]*\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let effectiveDate = '';
  for (const p of effectivePatterns) {
    const m = fullText.match(p);
    if (m) { 
      if (m.length === 4) {
        effectiveDate = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
      } else {
        effectiveDate = m[1];
      }
      break;
    }
  }

  return { regulationName, publishOrg, publishDate, effectiveDate };
}

// 解析PDF文件
export async function parsePDF(file: File): Promise<{ text: string; metadata: ExtractedMetadata }> {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    let text = '';

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items.map((item: any) => item.str).join('\n');
      text += pageText + '\n';
    }

    const metadata = extractMetadata(text, file.name);
    return { text, metadata };
  } catch (error) {
    console.error('PDF解析失败:', error);
    throw error;
  }
}

// 解析Word文件
export async function parseWord(file: File): Promise<{ text: string; metadata: ExtractedMetadata }> {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer });
    const text = result.value;
    const metadata = extractMetadata(text, file.name);
    return { text, metadata };
  } catch (error) {
    console.error('Word解析失败:', error);
    throw error;
  }
}

// 识别条款
export function identifyArticles(text: string): Array<{ articleNumber: string; content: string }> {
  const articles: Array<{ articleNumber: string; content: string }> = [];
  
  // 正则匹配条款，支持多种格式
  const articlePatterns = [
    /第[一二三四五六七八九十百千]+条[\s\S]*?(?=第[一二三四五六七八九十百千]+条|$)/g,
    /第\d+条[\s\S]*?(?=第\d+条|$)/g,
  ];

  for (const pattern of articlePatterns) {
    const matches = text.match(pattern);
    if (matches) {
      matches.forEach(match => {
        // 提取条款编号
        const numberMatch = match.match(/第[一二三四五六七八九十百千\d]+条/);
        if (numberMatch) {
          const articleNumber = numberMatch[0];
          const content = match.replace(articleNumber, '').trim();
          articles.push({ articleNumber, content });
        }
      });
      break;
    }
  }

  return articles;
}
