/**
 * 文本处理器
 * 封装文本验证、清洗、页眉页脚过滤和 OCR 错误修复等文本处理逻辑
 */
import { PARSER_CONSTANTS } from './constants';

export class TextProcessor {
  /** 判断页面文本是否足够充分（有实际内容） */
  hasSubstantialText(text: string): boolean {
    const cleaned = text.replace(/\s+/g, '');
    const chineseChars = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
    const totalChars = cleaned.length;
    return (
      chineseChars >= PARSER_CONSTANTS.MIN_CHINESE_CHARS ||
      totalChars >= PARSER_CONSTANTS.MIN_TOTAL_CHARS
    );
  }

  /** 过滤页眉页脚（页码、分隔线等） */
  filterHeadersFooters(pageText: string): string {
    const lines = pageText.split('\n');
    return lines
      .filter(line => {
        const trimmed = line.trim();
        if (!trimmed) return true;
        // 纯数字页码
        if (/^\d+$/.test(trimmed) && trimmed.length <= 4) return false;
        // 两侧带横线的明确页码（含 PDF 常用的全角横线）。
        if (/^[-－—–]\s*\d{1,4}\s*[-－—–]$/.test(trimmed)) return false;
        // "第X页" 格式
        if (/^第\s*\d+\s*页/.test(trimmed)) return false;
        // 纯分隔线
        if (/^[-—\s]+$/.test(trimmed)) return false;
        return true;
      })
      .join('\n');
  }

  /** 清洗文本：统一换行、压缩空格和空行 */
  cleanText(text: string): string {
    return text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n');
  }

  /** 修复 OCR 常见识别错误 */
  fixOCRErrors(text: string): string {
    let fixed = text;
    for (const [pattern, replacement] of PARSER_CONSTANTS.OCR_FIXES) {
      fixed = fixed.replace(pattern, replacement);
    }
    return fixed;
  }
}
