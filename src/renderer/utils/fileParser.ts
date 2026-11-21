/**
 * fileParser.ts — 向后兼容的重导出入口
 *
 * 本文件已重构为模块化结构，所有实现已迁移至 ./parsers/ 目录。
 * 此文件仅保留向后兼容的导出，不影响现有引用。
 *
 * 新代码请直接从 ./parsers 导入：
 *   import { PDFParser, TextProcessor } from './parsers';
 *
 * 模块结构参见 ./parsers/index.ts
 */

export { parsePDF, parseWord, extractMetadata, identifyArticles, identifyArticlesWithSpans } from './parsers';
export type { ExtractedMetadata, ParseResult, ParseProgress, SourceTextBlock, ArticleInfoWithSpan } from './parsers';
