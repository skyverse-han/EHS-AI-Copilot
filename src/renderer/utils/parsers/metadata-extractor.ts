/**
 * 元数据提取器
 * 从法规文本中提取法规名称、发布机构、发布日期、生效日期等元数据
 */
import { PARSER_CONSTANTS } from './constants';
import type { ExtractedMetadata } from './types';

export class MetadataExtractor {
  /** 从全文和文件名中提取法规元数据 */
  static extract(fullText: string, fileName: string): ExtractedMetadata {
    return {
      regulationName: this.extractRegulationName(fullText, fileName),
      publishOrg: this.extractPublishOrg(fullText),
      publishDate: this.extractPublishDate(fullText),
      effectiveDate: this.extractEffectiveDate(fullText),
    };
  }

  /** 提取法规名称：取第一个非空行，去掉 Markdown 标题前缀，否则用文件名 */
  private static extractRegulationName(fullText: string, fileName: string): string {
    const firstLine = fullText.split('\n').find(l => l.trim().length > 0)?.trim() || '';
    return firstLine.replace(/^#+\s*/, '') || fileName.replace(/\.(pdf|docx)$/i, '');
  }

  /** 提取发布机构名称 */
  private static extractPublishOrg(fullText: string): string {
    for (const pattern of PARSER_CONSTANTS.ORG_PATTERNS) {
      const m = fullText.match(pattern);
      if (m) return m[1];
    }
    return '';
  }

  /** 提取发布日期 */
  private static extractPublishDate(fullText: string): string {
    for (const pattern of PARSER_CONSTANTS.PUBLISH_DATE_PATTERNS) {
      const m = fullText.match(pattern);
      if (m) {
        return m.length === 4
          ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
          : m[1];
      }
    }
    return '';
  }

  /** 提取生效日期 */
  private static extractEffectiveDate(fullText: string): string {
    for (const pattern of PARSER_CONSTANTS.EFFECTIVE_DATE_PATTERNS) {
      const m = fullText.match(pattern);
      if (m) {
        return m.length === 4
          ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
          : m[1];
      }
    }
    return '';
  }
}

export type { ExtractedMetadata };
