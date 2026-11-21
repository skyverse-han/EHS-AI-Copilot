/**
 * 条款识别器
 * 从法规文本中识别条款结构（章、节、条等），进行去重、构建和后处理
 */
import { PARSER_CONSTANTS } from './constants';
import { TextProcessor } from './text-processor';

export interface ArticleInfo {
  articleNumber: string;
  content: string;
  format: string;
}

export interface ArticleInfoWithSpan extends ArticleInfo {
  /** Half-open offsets into the exact normalized source text passed to identifyWithSpans. */
  textStart: number;
  textEnd: number;
}

interface ArticleMatch {
  index: number;
  header: string;
  length: number;
  format: string;
}

export interface ArticleIdentificationOptions {
  /** 仅对新 PDF 尝试确认连续的法定条序列，无法确认时沿用通用识别。 */
  legalPdfStructure?: boolean;
}

export class ArticleIdentifier {
  private textProcessor: TextProcessor;

  constructor() {
    this.textProcessor = new TextProcessor();
  }

  /**
   * 从文本中识别法规条款
   * @param text 法规全文
   * @returns 识别出的条款数组
   */
  identify(text: string): ArticleInfo[] {
    const cleaned = this.preprocessText(text);
    const matches = this.findArticleMatches(cleaned);
    const articles = this.buildArticles(matches, cleaned);
    return this.postProcessArticles(articles);
  }

  /**
   * Identify articles in already-normalized source text and retain exact half-open spans.
   * Callers must persist and display this same text; this method intentionally does not
   * clean it again because a second normalization would invalidate source offsets.
   */
  identifyWithSpans(normalizedText: string, options: ArticleIdentificationOptions = {}): ArticleInfoWithSpan[] {
    if (options.legalPdfStructure) {
      const legalMatches = findLegalArticleSequence(normalizedText);
      if (legalMatches) return buildLegalArticles(normalizedText, legalMatches);
    }
    const matches = this.deduplicateMatches(this.findArticleMatches(normalizedText));
    if (matches.length === 0) return [];

    const articles: ArticleInfoWithSpan[] = [];
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      const contentStart = match.index + match.length;
      const contentEnd = i + 1 < matches.length ? matches[i + 1].index : normalizedText.length;
      const content = cleanedSubstring(normalizedText, contentStart, contentEnd);
      if (content.length >= 2) {
        articles.push({
          articleNumber: match.header,
          content,
          format: match.format,
          textStart: match.index,
          textEnd: contentEnd,
        });
      }
    }

    return this.postProcessArticlesWithSpans(articles);
  }

  /** 预处理文本：清洗、去除行首空格、修复"第 X 条"空格、修复 OCR 错误 */
  private preprocessText(text: string): string {
    let cleaned = this.textProcessor.cleanText(text);
    cleaned = cleaned
      .split('\n')
      .map(line => line.trimStart())
      .join('\n');
    cleaned = cleaned.replace(/(第[一二三四五六七八九十百千零\d]+)\s+(条|章|节)/g, '$1$2');
    cleaned = this.textProcessor.fixOCRErrors(cleaned);
    return cleaned;
  }

  /** 使用所有条款模式查找匹配项 */
  private findArticleMatches(text: string): ArticleMatch[] {
    const allMatches: ArticleMatch[] = [];

    for (const { format, pattern } of PARSER_CONSTANTS.ARTICLE_PATTERNS) {
      const regex = new RegExp(pattern.source, pattern.flags);
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        allMatches.push({
          index: m.index,
          header: m[0].trim(),
          length: m[0].trim().length,
          format,
        });
      }
    }

    allMatches.sort((a, b) => a.index - b.index);
    return allMatches;
  }

  /** 对匹配项去重：重叠时优先保留"条"级格式 */
  private deduplicateMatches(matches: ArticleMatch[]): ArticleMatch[] {
    const deduped: ArticleMatch[] = [];

    for (const match of matches) {
      if (deduped.length === 0) {
        deduped.push(match);
        continue;
      }

      const last = deduped[deduped.length - 1];
      if (match.index >= last.index + last.length) {
        deduped.push(match);
      } else if (match.format === 'article' && last.format !== 'article') {
        deduped[deduped.length - 1] = match;
      }
    }

    return deduped;
  }

  /** 从去重后的匹配项构建条款内容 */
  private buildArticles(matches: ArticleMatch[], text: string): ArticleInfo[] {
    const deduped = this.deduplicateMatches(matches);
    if (deduped.length === 0) return [];

    const articles: ArticleInfo[] = [];

    for (let i = 0; i < deduped.length; i++) {
      const start = deduped[i].index + deduped[i].length;
      const end = i + 1 < deduped.length ? deduped[i + 1].index : text.length;
      const content = cleanedSubstring(text, start, end);

      if (content.length >= 2) {
        articles.push({
          articleNumber: deduped[i].header,
          content,
          format: deduped[i].format,
        });
      }
    }

    return articles;
  }

  /** 后处理：跳过纯数字内容、合并短内容与下一条款 */
  private postProcessArticles(articles: ArticleInfo[]): ArticleInfo[] {
    if (articles.length === 0) return articles;

    const result: ArticleInfo[] = [];
    let i = 0;

    while (i < articles.length) {
      const art = articles[i];

      // 跳过纯数字内容（如页码残留）
      if (/^\d+$/.test(art.content.trim()) && art.content.trim().length <= 4) {
        i++;
        continue;
      }

      // 短内容与下一条款合并（如"第一章"后跟"第一条"）
      if (art.content.length < PARSER_CONSTANTS.SHORT_CONTENT_THRESHOLD && i + 1 < articles.length) {
        const next = articles[i + 1];
        const isHigherLevel = this.isHigherLevel(art.format, next.format);

        if (isHigherLevel) {
          result.push({
            articleNumber: art.articleNumber,
            content: art.content + '\n' + next.articleNumber + ' ' + next.content,
            format: art.format,
          });
          i += 2;
          continue;
        }
      }

      result.push(art);
      i++;
    }

    return result;
  }

  private postProcessArticlesWithSpans(articles: ArticleInfoWithSpan[]): ArticleInfoWithSpan[] {
    if (articles.length === 0) return articles;

    const result: ArticleInfoWithSpan[] = [];
    let i = 0;
    while (i < articles.length) {
      const article = articles[i];
      if (/^\d+$/.test(article.content.trim()) && article.content.trim().length <= 4) {
        i++;
        continue;
      }
      if (article.content.length < PARSER_CONSTANTS.SHORT_CONTENT_THRESHOLD && i + 1 < articles.length) {
        const next = articles[i + 1];
        if (this.isHigherLevel(article.format, next.format)) {
          result.push({
            ...article,
            content: article.content + '\n' + next.articleNumber + ' ' + next.content,
            textEnd: next.textEnd,
          });
          i += 2;
          continue;
        }
      }
      result.push(article);
      i++;
    }
    return result;
  }

  /** 判断当前格式是否为高级别（章/节/条），下一格式是否为低级别（编号列表） */
  private isHigherLevel(currentFormat: string, nextFormat: string): boolean {
    return (
      PARSER_CONSTANTS.HIGH_LEVEL_FORMATS.includes(currentFormat as any) &&
      PARSER_CONSTANTS.LOW_LEVEL_FORMATS.includes(nextFormat as any)
    );
  }
}

/** 提取子串并去除前导标点空白 */
function cleanedSubstring(text: string, start: number, end: number): string {
  return text
    .substring(start, end)
    .trim()
    .replace(/^[\s：:。、，,]+/, '')
    .trim();
}

const LEGAL_NUMBER = '[一二三四五六七八九十百千零〇两\\d]+';
const CHAPTER_TITLE = `第${LEGAL_NUMBER}[章节][ \\t　]+[^。；;！？!?：:\\n\\r]{1,40}`;

function legalOrdinal(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0;
  let digit = 0;
  for (const char of value) {
    if (units[char]) {
      total += (digit || 1) * units[char];
      digit = 0;
    } else digit = digits[char] ?? 0;
  }
  return total + digit;
}

/** 以连续条序列确认法条结构；不把目录、列举和行内引用作为边界。 */
function findLegalArticleSequence(text: string): ArticleMatch[] | undefined {
  const candidates: Array<ArticleMatch & { ordinal: number }> = [];
  const pattern = new RegExp(`^[ \\t　]*(?:${CHAPTER_TITLE}[ \\t　]+)?(第(${LEGAL_NUMBER})[ \\t　]*条)(?=[ \\t　\\n\\r])`, 'gm');
  const nextHeadingOrEnd = new RegExp(`\\s*(?:第${LEGAL_NUMBER}[条章节]|$)`, 'y');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const index = match.index + match[0].lastIndexOf(match[1]);
    const lineEnd = text.indexOf('\n', index);
    const rest = text.slice(index + match[1].length, lineEnd < 0 ? text.length : lineEnd).trim();
    // 目录的点线、页码不构成正文。只有标题的目录行也不参与确认。
    nextHeadingOrEnd.lastIndex = lineEnd < 0 ? text.length : lineEnd + 1;
    if ((!rest && nextHeadingOrEnd.test(text)) || /[.．·…]{2,}|\s\d+\s*$/.test(rest)
        || /^\d+$/.test(rest) || /^(?:规定|所称|的规定)/.test(rest)) continue;
    candidates.push({ index, header: match[1].replace(/[ \t　]/g, ''), length: match[1].length, format: 'article', ordinal: legalOrdinal(match[2]) });
  }

  // 同一条号可能在条内引用中再次出现。保留最长递增序列，允许缺号及
  // 非第一条开始的节选；至少三项连续 +1 才确认这确实是法定条结构。
  const lengths: number[] = [];
  const bodyScores: number[] = [];
  const previous: number[] = [];
  const consecutive: number[] = [];
  let best = -1;
  for (let i = 0; i < candidates.length; i++) {
    let predecessor = -1;
    consecutive[i] = 1;
    for (let j = 0; j < i; j++) {
      if (candidates[j].ordinal < candidates[i].ordinal && (predecessor < 0 || lengths[j] > lengths[predecessor] || (lengths[j] === lengths[predecessor] && bodyScores[j] > bodyScores[predecessor]))) predecessor = j;
      if (candidates[j].ordinal + 1 === candidates[i].ordinal) consecutive[i] = Math.max(consecutive[i], consecutive[j] + 1);
    }
    previous[i] = predecessor;
    lengths[i] = predecessor < 0 ? 1 : lengths[predecessor] + 1;
    // 无点线/页码的目录也可能列出条标题。同长度时，正文句子证据
    // 更充分的序列优先，避免将目录中的同号条目替代真正正文。
    const body = text.slice(candidates[i].index + candidates[i].length, candidates[i + 1]?.index ?? text.length);
    bodyScores[i] = (predecessor < 0 ? 0 : bodyScores[predecessor]) + (/[。；;！？!?]/.test(body) ? 1 : 0);
    if (best < 0 || lengths[i] > lengths[best] || (lengths[i] === lengths[best] && bodyScores[i] > bodyScores[best])) best = i;
  }
  if (best < 0 || !consecutive.some(length => length >= 3)) return undefined;
  const sequence: ArticleMatch[] = [];
  for (let i = best; i >= 0; i = previous[i]) sequence.push(candidates[i]);
  return sequence.reverse();
}

function buildLegalArticles(text: string, matches: ArticleMatch[]): ArticleInfoWithSpan[] {
  return matches.flatMap((match, i) => {
    const start = match.index + match.length;
    let end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    // 只移除明确位于条末的章/节标题。句中“第…章规定”等正文不会匹配。
    let tail = text.slice(start, end);
    const splitChapter = `第${LEGAL_NUMBER}[章节][ \\t　]*[\\n\\r]+[ \\t　]*[^。；;！？!?：:\\n\\r]{1,40}`;
    const chapterSuffix = new RegExp(`(?:^|[\\n\\r]|(?<=[。！？!?]))[ \\t　]*(?:${CHAPTER_TITLE}|${splitChapter})[\\s]*$`);
    let chapter = chapterSuffix.exec(tail);
    while (chapter) {
      end = start + chapter.index;
      tail = text.slice(start, end);
      chapter = chapterSuffix.exec(tail);
    }
    while (end > start && /\s/.test(text[end - 1])) end--;
    const content = cleanedSubstring(text, start, end);
    return content.length >= 2 ? [{ articleNumber: match.header, content, format: 'article', textStart: match.index, textEnd: end }] : [];
  });
}
