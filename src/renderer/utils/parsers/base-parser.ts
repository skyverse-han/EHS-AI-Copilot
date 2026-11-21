/**
 * 基础解析器抽象类
 * 为所有文件解析器提供统一的接口和公共验证逻辑
 */
import type { ParseResult, ParseProgress } from './types';

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('解析已取消', 'AbortError');
}

export function normalizeExtractedTextBlock(text: string, fixOCR = true): string {
  let normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  normalized = normalized.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  if (fixOCR) {
    normalized = normalized
      .replace(/(第[一二三四五六七八九十百千零\d]+)\s+(条|章|节)/g, '$1$2')
      .replace(/(第[一二三四五六七八九十百千零\d]+)茶/g, '$1条')
      .replace(/筹([一二三四五六七八九十百零]+条)/g, '第$1')
      .replace(/筹([一二三四五六七八九十百零]+)茶/g, '第$1条')
      .replace(/(第[一二三四五六七八九十百千零\d]+)拿/g, '$1章')
      .replace(/(第[一二三四五六七八九十百千零\d]+)芳/g, '$1节');
  }
  return normalized.trim();
}

export function normalizeOcrPageText(text: string): string {
  const joinedHan = text.replace(/(?<=\p{Script=Han})[ \t\u00a0\u3000]+(?=\p{Script=Han})/gu, '');
  // 数字编号也可能被分隔，例如“第 1 2 条”。
  const joinedNumber = joinedHan.replace(
    /第[ \t\u00a0\u3000]*(\d(?:[ \t\u00a0\u3000]*\d)*)[ \t\u00a0\u3000]*(?=[条章节])/g,
    (_heading, number: string) => '第' + number.replace(/\s/g, ''),
  );
  return normalizeExtractedTextBlock(joinedNumber, false);
}

export abstract class BaseParser {
  abstract supportedExtensions: string[];
  abstract maxFileSize: number;

  /**
   * 解析文件，返回文本和元数据
   * @param file 待解析的文件
   * @param onProgress 进度回调
   */
  abstract parse(
    file: File,
    onProgress?: (progress: ParseProgress) => void,
    signal?: AbortSignal,
  ): Promise<ParseResult>;

  /**
   * 验证文件大小和扩展名
   * @throws 文件过大或格式不支持时抛出错误
   */
  protected validateFile(file: File): void {
    if (file.size > this.maxFileSize) {
      throw new Error(`文件大小超过限制（最大 ${this.maxFileSize / 1024 / 1024}MB）`);
    }

    if (!this.supportedExtensions.some(ext => file.name.toLowerCase().endsWith(ext))) {
      throw new Error(`不支持的文件格式，支持格式：${this.supportedExtensions.join(', ')}`);
    }
  }
}

export type { ParseResult, ParseProgress };
