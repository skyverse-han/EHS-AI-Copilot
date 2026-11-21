import {
  DOCUMENT_ORIGINAL_MAX_BYTES,
  PARSED_DOCUMENT_CHECKPOINT_STAGE,
  parsedDocumentCheckpointSchema,
  type DocumentDraft,
  type ParsedDocumentCheckpoint,
  type ParsedDocumentTextBlock,
  type SourceAnchor,
} from '../../contracts/documents';
import { identifyArticlesWithSpans, parsePDF, parseWord } from './fileParser';
import type { ParseProgress, ParseResult, SourceTextBlock } from './parsers/types';

export const DOCUMENT_IMPORT_PARSER_VERSION = 'renderer-import-v4';

export interface DocumentImportParseResult {
  checkpoint: ParsedDocumentCheckpoint;
  draft: DocumentDraft;
}

function normalizeMetadataValue(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function checkpointBlocks(sourceBlocks: SourceTextBlock[] | undefined): ParsedDocumentTextBlock[] {
  return (sourceBlocks || []).map(block => ({ ...block }));
}

function sourceAnchorForSpan(
  article: { textStart: number; textEnd: number },
  blocks: ParsedDocumentTextBlock[],
): SourceAnchor | undefined {
  const intersecting = blocks.filter(block => block.textStart < article.textEnd && block.textEnd > article.textStart);
  if (!intersecting.length || intersecting.some(block => block.kind !== intersecting[0].kind)) return undefined;

  const first = intersecting[0];
  const last = intersecting[intersecting.length - 1];
  if (first.kind === 'pdf' && last.kind === 'pdf') {
    return {
      kind: 'pdf',
      pageStart: first.page,
      pageEnd: last.page,
      textStart: article.textStart,
      textEnd: article.textEnd,
    };
  }
  if (first.kind === 'docx' && last.kind === 'docx') {
    return {
      kind: 'docx',
      paragraphStart: first.paragraph,
      paragraphEnd: last.paragraph,
      textStart: article.textStart,
      textEnd: article.textEnd,
    };
  }
  return undefined;
}

export function createDocumentImportParseResult(
  fileName: string,
  parsed: ParseResult,
  parserVersion = DOCUMENT_IMPORT_PARSER_VERSION,
): DocumentImportParseResult {
  const normalizedText = parsed.text;
  const blocks = checkpointBlocks(parsed.sourceBlocks);
  const warnings = [...(parsed.warnings || [])];
  const checkpoint = parsedDocumentCheckpointSchema.parse({
    version: 1,
    parserVersion,
    normalizedText,
    blocks,
    ...(warnings.length ? { warnings } : {}),
  });
  const identified = identifyArticlesWithSpans(normalizedText, {
    legalPdfStructure: parserVersion === DOCUMENT_IMPORT_PARSER_VERSION && /\.pdf$/i.test(fileName),
  });

  if (!blocks.length) {
    warnings.push('解析器未提供可验证的页/段索引，条款来源定位不可用。');
  }
  const clauses = identified.map(article => {
    const sourceAnchor = sourceAnchorForSpan(article, blocks);
    if (!sourceAnchor) warnings.push(`${article.articleNumber} 未找到可验证的原文页/段位置。`);
    return {
      id: crypto.randomUUID(),
      articleNumber: article.articleNumber,
      content: article.content,
      ...(sourceAnchor ? { sourceAnchor } : {}),
    };
  });
  if (!clauses.length) warnings.push('未识别到可供人工核对的条款；原文仍已保存。');

  return {
    checkpoint,
    draft: {
      metadata: {
        regulationName: parsed.metadata.regulationName?.trim() || fileName.replace(/\.(pdf|docx)$/i, ''),
        publishOrg: normalizeMetadataValue(parsed.metadata.publishOrg),
        publishDate: normalizeMetadataValue(parsed.metadata.publishDate),
        effectiveDate: normalizeMetadataValue(parsed.metadata.effectiveDate),
      },
      clauses,
      parserVersion,
      ...(warnings.length ? { warnings: Array.from(new Set(warnings)) } : {}),
    },
  };
}

export async function parseDocumentImportFile(
  file: File,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: ParseProgress) => void;
  } = {},
): Promise<DocumentImportParseResult> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw new DOMException('解析已取消', 'AbortError');
  if (!/\.(pdf|docx)$/i.test(file.name)) throw new Error('仅支持 PDF 和 DOCX 文件');
  if (file.size <= 0) throw new Error('文件内容为空');
  if (file.size > DOCUMENT_ORIGINAL_MAX_BYTES) throw new Error('文件超过 100 MB 限制');

  const parsed = /\.pdf$/i.test(file.name)
    ? await parsePDF(file, (stage, progress) => onProgress?.({ stage, progress }), signal)
    : await parseWord(file, (stage, progress) => onProgress?.({ stage, progress }), signal);
  if (signal?.aborted) throw new DOMException('解析已取消', 'AbortError');
  return createDocumentImportParseResult(file.name, parsed);
}

export { PARSED_DOCUMENT_CHECKPOINT_STAGE };
