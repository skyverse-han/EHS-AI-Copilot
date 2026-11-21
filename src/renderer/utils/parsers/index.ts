/**
 * 文件解析器模块统一导出
 *
 * 提供向后兼容的函数式 API 和面向对象的类 API。
 *
 * 模块结构：
 * - constants.ts      常量配置
 * - types.ts          共享类型
 * - lib-loader.ts     第三方库加载器
 * - base-parser.ts    基础解析器抽象
 * - text-processor.ts 文本处理器
 * - metadata-extractor.ts 元数据提取器
 * - ocr-processor.ts OCR 处理器
 * - article-identifier.ts 条款识别器
 * - pdf-parser.ts     PDF 解析器
 * - word-parser.ts    Word 解析器
 */

// 类导出
export { PDFParser } from './pdf-parser';
export { WordParser } from './word-parser';
export { OCRProcessor } from './ocr-processor';
export { TextProcessor } from './text-processor';
export { MetadataExtractor } from './metadata-extractor';
export { ArticleIdentifier } from './article-identifier';
export { LibLoader } from './lib-loader';
export { BaseParser } from './base-parser';

// 类型导出
export type { ArticleInfo, ArticleInfoWithSpan, ArticleIdentificationOptions } from './article-identifier';
export type { ExtractedMetadata, ParseResult, ParseProgress, SourceTextBlock } from './types';

// 常量导出
export { PARSER_CONSTANTS } from './constants';

// ===== 向后兼容的函数式 API =====

import { PDFParser } from './pdf-parser';
import { WordParser } from './word-parser';
import { ArticleIdentifier } from './article-identifier';
import { MetadataExtractor } from './metadata-extractor';
import type { ExtractedMetadata, ParseResult } from './types';

// 单例实例（避免每次调用都创建新对象）
const pdfParser = new PDFParser();
const wordParser = new WordParser();
const articleIdentifier = new ArticleIdentifier();

/**
 * 解析 PDF 文件，提取文本和元数据
 * @param file PDF 文件
 * @param onProgress 进度回调 (stage, progress)
 */
export async function parsePDF(
  file: File,
  onProgress?: (stage: string, progress: number) => void,
  signal?: AbortSignal,
): Promise<ParseResult> {
  return pdfParser.parse(file, (p) => {
    onProgress?.(p.stage, p.progress);
  }, signal);
}

/**
 * 解析 Word (DOCX) 文件，提取文本和元数据
 * @param file DOCX 文件
 */
export async function parseWord(
  file: File,
  onProgress?: (stage: string, progress: number) => void,
  signal?: AbortSignal,
): Promise<ParseResult> {
  return wordParser.parse(file, p => onProgress?.(p.stage, p.progress), signal);
}

/**
 * 从文本中提取法规元数据
 * @param fullText 法规全文
 * @param fileName 文件名（作为法规名称的 fallback）
 */
export function extractMetadata(
  fullText: string,
  fileName: string,
): ExtractedMetadata {
  return MetadataExtractor.extract(fullText, fileName);
}

/**
 * 从文本中识别法规条款结构
 * @param text 法规全文
 */
export function identifyArticles(
  text: string,
): Array<{ articleNumber: string; content: string; format: string }> {
  return articleIdentifier.identify(text);
}

/** Span-aware API for the persisted document-import checkpoint. */
export function identifyArticlesWithSpans(
  normalizedText: string,
  options?: import('./article-identifier').ArticleIdentificationOptions,
): import('./article-identifier').ArticleInfoWithSpan[] {
  return articleIdentifier.identifyWithSpans(normalizedText, options);
}
