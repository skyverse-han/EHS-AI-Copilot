/**
 * PDF 解析器
 * 使用 pdfjs-dist 解析 PDF 文件，包含文本提取、列检测、文本合并和 OCR 降级
 */
import { StaleCompanySessionError } from '../../api/companySession';
import { BaseParser, normalizeExtractedTextBlock, normalizeOcrPageText, throwIfAborted } from './base-parser';
import { LibLoader } from './lib-loader';
import { OCRProcessor } from './ocr-processor';
import { TextProcessor } from './text-processor';
import { MetadataExtractor } from './metadata-extractor';
import { PARSER_CONSTANTS } from './constants';
import type { ParseResult, ParseProgress, SourceTextBlock } from './types';

function formatPageList(pages: number[]): string {
  const shown = pages.slice(0, 50).join('、');
  return pages.length > 50 ? `第 ${shown} 页等（共 ${pages.length} 页）` : `第 ${shown} 页`;
}

function firstPageTitle(text: string): string | undefined {
  const lineBreak = text.indexOf('\n');
  if (lineBreak < 0) return undefined;
  const title = normalizeOcrPageText(text.slice(0, lineBreak));
  if (title.length < 4 || title.length > 80 || /^第[一二三四五六七八九十百千零〇\d]+[条章节]/u.test(title)) return undefined;
  // 仅识别独立的法规名称。普通正文、编号和带标点的语句保留给人工核对。
  return /^[\p{Script=Han}a-zA-Z0-9（）()·《》 ]+(?:规程|规定|办法|条例|细则|规范|标准|规则|制度)》?$/u.test(title)
    ? title : undefined;
}

export class PDFParser extends BaseParser {
  supportedExtensions = ['.pdf'];
  maxFileSize = PARSER_CONSTANTS.MAX_FILE_SIZE;

  async parse(
    file: File,
    onProgress?: (progress: ParseProgress) => void,
    signal?: AbortSignal,
  ): Promise<ParseResult> {
    this.validateFile(file);
    throwIfAborted(signal);

    const ocrProcessor = new OCRProcessor();
    const lib = await LibLoader.loadPdfJs();
    const arrayBuffer = await file.arrayBuffer();
    throwIfAborted(signal);

    // 验证 PDF 文件格式
    const header = new Uint8Array(arrayBuffer.slice(0, 5));
    const pdfMagic = String.fromCharCode(...header);
    if (!pdfMagic.startsWith('%PDF-')) {
      throw new Error('文件不是有效的 PDF 格式');
    }

    const loadingTask = lib.getDocument({ data: arrayBuffer });
    let pdf: any;
    let cleanup: Promise<void> | undefined;
    const destroy = () => cleanup ??= pdf ? pdf.destroy() : loadingTask.destroy();
    const cancelPdf = () => { void destroy().catch(() => undefined); };
    signal?.addEventListener('abort', cancelPdf, { once: true });
    try {
      pdf = await loadingTask.promise;
      throwIfAborted(signal);
    } catch (error) {
      signal?.removeEventListener('abort', cancelPdf);
      cancelPdf();
      throwIfAborted(signal);
      throw error;
    }

    const pageTexts: Array<{ page: number; text: string }> = [];
    const recognizedPages: number[] = [];
    const failedPages: number[] = [];
    const insufficientPages: number[] = [];
    const textProcessor = new TextProcessor();

    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        throwIfAborted(signal);
        onProgress?.({
          stage: `正在提取第 ${i}/${pdf.numPages} 页文本...`,
          progress: (i - 1) / pdf.numPages,
        });

        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        throwIfAborted(signal);
        const viewport = page.getViewport({ scale: 1 });
        const extractedText = this.extractPageText(content.items, viewport.width);
        let pageText = normalizeExtractedTextBlock(textProcessor.filterHeadersFooters(extractedText));

        if (!textProcessor.hasSubstantialText(pageText)) {
          let usedOcr = false;
          try {
            onProgress?.({
              stage: `正在离线 OCR 识别第 ${i}/${pdf.numPages} 页...`,
              progress: (i - 0.3) / pdf.numPages,
            });
            const recognized = await ocrProcessor.processPage(page, signal);
            throwIfAborted(signal);
            const ocrText = textProcessor.filterHeadersFooters(normalizeOcrPageText(recognized)).trim();
            const hanCount = ocrText.match(/\p{Script=Han}/gu)?.length ?? 0;
            const latinCount = ocrText.match(/\p{Script=Latin}/gu)?.length ?? 0;
            const existingLetterCount = pageText.match(/\p{Letter}/gu)?.length ?? 0;
            if (
              (hanCount >= PARSER_CONSTANTS.OCR_MIN_HAN_CHARS || latinCount >= PARSER_CONSTANTS.OCR_MIN_LATIN_LETTERS)
              && hanCount + latinCount > existingLetterCount
            ) {
              pageText = ocrText;
              recognizedPages.push(i);
              usedOcr = true;
            }
          } catch (error) {
            throwIfAborted(signal);
            if (error instanceof StaleCompanySessionError) throw error;
            console.warn(`第 ${i} 页离线 OCR 失败`, error);
            failedPages.push(i);
          }
          if (!usedOcr) insufficientPages.push(i);
        }
        pageTexts.push({ page: i, text: pageText });

        onProgress?.({
          stage: `正在提取第 ${i}/${pdf.numPages} 页文本...`,
          progress: i / pdf.numPages,
        });
      }
    } catch (error) {
      throwIfAborted(signal);
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancelPdf);
      await destroy();
    }

    throwIfAborted(signal);
    const repeatedTitle = firstPageTitle(pageTexts[0]?.text ?? '');
    const ocrPages = new Set(recognizedPages);
    const removedTitlePages: number[] = [];
    let text = '';
    const sourceBlocks: SourceTextBlock[] = [];
    for (const { page, text: extracted } of pageTexts) {
      let body = extracted;
      if (page > 1 && repeatedTitle && ocrPages.has(page)) {
        const lineBreak = extracted.indexOf('\n');
        if (lineBreak >= 0 && normalizeOcrPageText(extracted.slice(0, lineBreak)) === repeatedTitle) {
          const remaining = extracted.slice(lineBreak + 1).trimStart();
          if (remaining) {
            body = remaining;
            removedTitlePages.push(page);
          }
        }
      }
      if (!body) continue;
      if (text.length > 0) text += '\n\n';
      const textStart = text.length;
      text += body;
      sourceBlocks.push({ kind: 'pdf', page, textStart, textEnd: text.length });
    }
    const metadata = MetadataExtractor.extract(text, file.name);

    const warnings: string[] = [];
    if (recognizedPages.length) warnings.push(`${formatPageList(recognizedPages)}使用离线 OCR 提取，请对照原文核对识别结果。`);
    if (removedTitlePages.length) warnings.push(`${formatPageList(removedTitlePages)}已略去与首页相同的重复标题，可打开原页核对。`);
    if (failedPages.length) warnings.push(`${formatPageList(failedPages)}离线 OCR 未能完成，已保留可提取文本，请核对原文。`);
    if (insufficientPages.length) warnings.push(`${formatPageList(insufficientPages)}提取的文本较少，相关条款可能不完整。`);

    return { text, metadata, isScanned: recognizedPages.length ? true : undefined, sourceBlocks, warnings };
  }

  /** 先还原实际行，再确认是否存在贯穿正文的分栏空隙。 */
  private extractPageText(items: any[], pageWidth: number): string {
    const lines: Array<{ y: number; height: number; items: any[] }> = [];
    const positioned = items.filter(item => typeof item.str === 'string' && item.str.trim())
      .sort((a, b) => (b.transform?.[5] ?? 0) - (a.transform?.[5] ?? 0));

    for (const item of positioned) {
      const y = item.transform?.[5] ?? 0;
      const height = item.height || Math.abs(item.transform?.[3] ?? 0)
        || PARSER_CONSTANTS.DEFAULT_CHAR_HEIGHT;
      // 对固定基线分组，避免带容差的排序比较器破坏同行的先后关系。
      const line = lines.find(candidate => Math.abs(candidate.y - y)
        <= Math.min(candidate.height, height) * 0.35);
      if (line) line.items.push(item);
      else lines.push({ y, height, items: [item] });
    }
    for (const line of lines) {
      line.items.sort((a, b) => (a.transform?.[4] ?? 0) - (b.transform?.[4] ?? 0));
    }

    // 空白项不参与几何检测，但保留其空格语义（例如英文单词间的显式空格）。
    const spaces = items.filter(item => typeof item.str === 'string' && /^[ \t]+$/.test(item.str));
    const renderLine = (line: typeof lines[number], lineItems = line.items) => this.mergeLineItems(
      lineItems,
      spaces.filter(item => Math.abs((item.transform?.[5] ?? 0) - line.y) <= line.height * 0.35),
    );
    const splitX = this.findColumnGutter(lines, pageWidth);
    if (splitX !== undefined) {
      return [
        lines.map(line => renderLine(line, line.items.filter(item => (item.transform?.[4] ?? 0) < splitX))).filter(Boolean).join('\n'),
        lines.map(line => renderLine(line, line.items.filter(item => (item.transform?.[4] ?? 0) >= splitX))).filter(Boolean).join('\n'),
      ].join('\n');
    }
    // 换行属于结构识别的输入，不能在提取时把下一条的标题拼入上一条正文。
    return lines.map(line => renderLine(line)).join('\n');
  }

  /** 起点聚类无法区分缩进和分栏；只有多个实际行共同留出的空隙才可作为 gutter。 */
  private findColumnGutter(lines: Array<{ height: number; items: any[] }>, pageWidth: number): number | undefined {
    if (lines.length < 3 || pageWidth <= 0) return undefined;
    const candidates: number[] = [];
    for (const line of lines) {
      for (let index = 1; index < line.items.length; index++) {
        const previous = line.items[index - 1];
        const next = line.items[index];
        const end = (previous.transform?.[4] ?? 0) + (previous.width || 0);
        const start = next.transform?.[4] ?? 0;
        if (start - end >= Math.max(line.height * 2, pageWidth * 0.035)) {
          const midpoint = (end + start) / 2;
          if (midpoint > pageWidth * 0.25 && midpoint < pageWidth * 0.75) candidates.push(midpoint);
        }
      }
    }
    for (const candidate of candidates) {
      let pairedLines = 0;
      let crossed = false;
      for (const line of lines) {
        let leftEnd = -Infinity;
        let rightStart = Infinity;
        for (const item of line.items) {
          const start = item.transform?.[4] ?? 0;
          const end = start + (item.width || 0);
          if (start < candidate && end > candidate) { crossed = true; break; }
          if (end <= candidate) leftEnd = Math.max(leftEnd, end);
          else rightStart = Math.min(rightStart, start);
        }
        if (crossed) break;
        if (Number.isFinite(leftEnd) && Number.isFinite(rightStart)) {
          if (rightStart - leftEnd < Math.max(line.height * 2, pageWidth * 0.035)) { crossed = true; break; }
          pairedLines++;
        }
      }
      // 标题、零散字、页码不能凭少量起点把整页拆成两列。
      if (!crossed && pairedLines >= Math.max(3, Math.ceil(lines.length * 0.6))) return candidate;
    }
    return undefined;
  }

  /** 空白 item 的 width 可能异常，字形间距只使用相邻的非空文本边界。 */
  private mergeLineItems(items: any[], spaces: any[] = []): string {
    let text = '';
    let previous: any;
    for (const item of items) {
      if (previous) {
        const gap = (item.transform?.[4] ?? 0)
          - ((previous.transform?.[4] ?? 0) + (previous.width || 0));
        const height = item.height || Math.abs(item.transform?.[3] ?? 0)
          || PARSER_CONSTANTS.DEFAULT_CHAR_HEIGHT;
        const charWidth = item.width > 0 ? item.width / item.str.length : height * 0.5;
        const explicitSpace = spaces.some(space => (space.transform?.[4] ?? 0) >= (previous.transform?.[4] ?? 0)
          && (space.transform?.[4] ?? 0) <= (item.transform?.[4] ?? 0));
        if ((explicitSpace || gap > charWidth * PARSER_CONSTANTS.GAP_THRESHOLD_RATIO)
          && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
      }
      text += item.str;
      previous = item;
    }
    return text;
  }
}
