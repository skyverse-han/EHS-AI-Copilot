/**
 * 文件解析器共享类型定义
 */

/** 提取的法规元数据 */
export interface ExtractedMetadata {
  regulationName: string;
  publishOrg: string;
  publishDate: string;
  effectiveDate: string;
}

/** 解析结果 */
export interface ParseResult {
  text: string;
  metadata: ExtractedMetadata;
  isScanned?: boolean;
  /** Source blocks use half-open offsets into text and 1-based page/paragraph numbers. */
  sourceBlocks?: SourceTextBlock[];
  warnings?: string[];
}

export type SourceTextBlock =
  | { kind: 'pdf'; page: number; textStart: number; textEnd: number }
  | { kind: 'docx'; paragraph: number; textStart: number; textEnd: number };

/** 解析进度回调参数 */
export interface ParseProgress {
  stage: string;
  progress: number;
}
