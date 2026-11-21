/**
 * Word 解析器
 * 使用 mammoth 库解析 DOCX 文件，提取文本和元数据
 */
import { BaseParser, normalizeExtractedTextBlock, throwIfAborted } from './base-parser';
import { LibLoader } from './lib-loader';
import { MetadataExtractor } from './metadata-extractor';
import { PARSER_CONSTANTS } from './constants';
import type { ParseResult, ParseProgress, SourceTextBlock } from './types';

export class WordParser extends BaseParser {
  supportedExtensions = ['.docx'];
  maxFileSize = PARSER_CONSTANTS.MAX_FILE_SIZE;

  async parse(
    _file: File,
    onProgress?: (progress: ParseProgress) => void,
    signal?: AbortSignal,
  ): Promise<ParseResult> {
    this.validateFile(_file);
    throwIfAborted(signal);

    const lib = await LibLoader.loadMammoth();
    const arrayBuffer = await _file.arrayBuffer();
    throwIfAborted(signal);

    // 验证 DOCX 文件格式（PK zip 头）
    const header = new Uint8Array(arrayBuffer.slice(0, 2));
    if (header[0] !== 0x50 || header[1] !== 0x4b) {
      throw new Error('文件不是有效的 DOCX 格式');
    }

    onProgress?.({ stage: '正在提取 DOCX 文本段...', progress: 0.2 });
    const result = await lib.extractRawText({ arrayBuffer });
    throwIfAborted(signal);
    const rawParagraphs = String(result.value || '').split(/\r\n|\r|\n/);
    const paragraphs = rawParagraphs.map((paragraph: string) => normalizeExtractedTextBlock(paragraph));
    let text = '';
    const sourceBlocks: SourceTextBlock[] = [];
    for (let i = 0; i < paragraphs.length; i++) {
      const paragraph = paragraphs[i];
      if (!paragraph) continue;
      if (text.length > 0) text += '\n\n';
      const textStart = text.length;
      text += paragraph;
      sourceBlocks.push({ kind: 'docx', paragraph: i + 1, textStart, textEnd: text.length });
      onProgress?.({ stage: `正在处理第 ${i + 1}/${paragraphs.length} 段...`, progress: (i + 1) / paragraphs.length });
      throwIfAborted(signal);
    }
    const metadata = MetadataExtractor.extract(text, _file.name);

    return { text, metadata, sourceBlocks };
  }
}
