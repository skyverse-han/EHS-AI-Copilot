import { describe, expect, it } from 'vitest';
import type { ParseResult } from './parsers/types';
import { createDocumentImportParseResult, parseDocumentImportFile } from './documentImportParser';

const metadata = {
  regulationName: '测试法规',
  publishOrg: '测试机构',
  publishDate: '2026-01-01',
  effectiveDate: '2026-02-01',
};

describe('document import source ranges', () => {
  it('uses a confirmed PDF article sequence and keeps lists, references and natural lines inside articles', () => {
    const text = '目录\n第一章 总则\n第一条 …… 1\n第二条 …… 2\n第三条 …… 3\n第一章 总则\n第一条 为了加强管理。\n（一）第一项；\n（二）第二项。\n参照第九十条规定办理。\n1. 保留列举\n第二条 生产经营单位\n应当履行职责。\n本条规定适用于第二章规定的情形。\n第二章\n生产经营单位的安全生产保障\n第三条 继续履行义务。\n第四条 最后一项内容。  \n';
    const { draft, checkpoint } = createDocumentImportParseResult('structured.pdf', { text, metadata });
    expect(draft.parserVersion).toBe('renderer-import-v4');
    expect(checkpoint.normalizedText).toBe(text);
    expect(draft.clauses.map(clause => clause.articleNumber)).toEqual(['第一条', '第二条', '第三条', '第四条']);
    expect(draft.clauses[0].content).toBe('为了加强管理。\n（一）第一项；\n（二）第二项。\n参照第九十条规定办理。\n1. 保留列举');
    expect(draft.clauses[1].content).toBe('生产经营单位\n应当履行职责。\n本条规定适用于第二章规定的情形。');
    expect(draft.clauses[3].content).toBe('最后一项内容。');
  });

  it('ends the source span before a following page chapter title and trailing whitespace', () => {
    const text = '第一条 第一条正文。\n第二条 第二条正文。\n\n第二章 管理保障\n第三条 第三条正文。\n第四条 最后正文。';
    const secondEnd = text.indexOf('\n\n');
    const chapterStart = text.indexOf('第二章');
    const { draft, checkpoint } = createDocumentImportParseResult('chapter.pdf', {
      text, metadata,
      sourceBlocks: [
        { kind: 'pdf', page: 1, textStart: 0, textEnd: chapterStart },
        { kind: 'pdf', page: 2, textStart: chapterStart, textEnd: text.length },
      ],
    });
    expect(draft.clauses[1].sourceAnchor).toEqual({ kind: 'pdf', pageStart: 1, pageEnd: 1, textStart: text.indexOf('第二条'), textEnd: secondEnd });
    expect(checkpoint.normalizedText.slice(draft.clauses[1].sourceAnchor!.textStart, draft.clauses[1].sourceAnchor!.textEnd)).toBe('第二条 第二条正文。');
    expect(draft.clauses[2].sourceAnchor).toMatchObject({ kind: 'pdf', pageStart: 2, pageEnd: 2 });
  });

  it('handles a chapter heading on the article line or after the preceding sentence', () => {
    const text = '第一条 第一条正文。 第二章 安全管理\n第二条 第二条正文。\n第三章 法律责任 第三条 第三条正文。';
    const { draft } = createDocumentImportParseResult('inline-chapter.pdf', { text, metadata });
    expect(draft.clauses.map(clause => clause.content)).toEqual(['第一条正文。', '第二条正文。', '第三条正文。']);
  });

  it('supports excerpts and preserves genuine headings after a missing article number', () => {
    const text = '第十条 第十条正文。\n第十一条 第十一条正文。\n第十二条 第十二条正文。\n第十五条 节选省略两条后的正文。';
    const { draft } = createDocumentImportParseResult('excerpt.pdf', { text, metadata });
    expect(draft.clauses.map(clause => clause.articleNumber)).toEqual(['第十条', '第十一条', '第十二条', '第十五条']);
  });

  it('prefers actual body over a plain article contents list and accepts a title on its own line', () => {
    const text = '目录\n第一条 立法目的\n第二条 适用范围\n第三条 安全责任\n第一章 总则\n第一条\n为了加强安全管理，制定本法。\n第二条 本法适用于生产经营单位。\n第三条 单位应当承担责任。';
    const { draft } = createDocumentImportParseResult('plain-contents.pdf', { text, metadata });
    expect(draft.clauses.map(clause => clause.content)).toEqual(['为了加强安全管理，制定本法。', '本法适用于生产经营单位。', '单位应当承担责任。']);
  });

  it('retains legacy behavior for persisted versions, DOCX and unconfirmed single articles', () => {
    const text = '第一条 主要内容。\n（一）第一项内容。\n第二条 次要内容。\n第三条 最后内容。';
    const current = createDocumentImportParseResult('new.pdf', { text, metadata });
    const legacy = createDocumentImportParseResult('old.pdf', { text, metadata }, 'renderer-import-v3');
    const docx = createDocumentImportParseResult('new.docx', { text, metadata });
    expect(current.draft.clauses).toHaveLength(3);
    expect(legacy.draft.clauses.map(clause => [clause.articleNumber, clause.content])).toEqual(docx.draft.clauses.map(clause => [clause.articleNumber, clause.content]));
    expect(legacy.checkpoint.parserVersion).toBe('renderer-import-v3');
    const single = createDocumentImportParseResult('single.pdf', { text: '第一条 主要内容。（一）第一项内容。', metadata });
    const singleLegacy = createDocumentImportParseResult('single.pdf', { text: '第一条 主要内容。（一）第一项内容。', metadata }, 'renderer-import-v3');
    expect(single.draft.clauses.map(clause => [clause.articleNumber, clause.content])).toEqual(singleLegacy.draft.clauses.map(clause => [clause.articleNumber, clause.content]));
  });

  it('keeps repeated text tied to its original PDF page instead of searching by content', () => {
    const text = '第一条 重复文本内容。\n\n第二条 重复文本内容。';
    const pageBreak = text.indexOf('\n\n');
    const secondStart = text.indexOf('第二条');
    const parsed: ParseResult = {
      text,
      metadata,
      sourceBlocks: [
        { kind: 'pdf', page: 1, textStart: 0, textEnd: pageBreak },
        { kind: 'pdf', page: 2, textStart: pageBreak + 2, textEnd: text.length },
      ],
    };

    const { draft, checkpoint } = createDocumentImportParseResult('test.pdf', parsed);
    expect(draft.clauses).toHaveLength(2);
    expect(draft.clauses[0].sourceAnchor).toMatchObject({ kind: 'pdf', pageStart: 1, pageEnd: 1 });
    expect(draft.clauses[1].sourceAnchor).toMatchObject({ kind: 'pdf', pageStart: 2, pageEnd: 2 });
    const firstRange = draft.clauses[0].sourceAnchor;
    const secondRange = draft.clauses[1].sourceAnchor;
    expect(checkpoint.normalizedText.slice(firstRange?.textStart, firstRange?.textEnd)).toContain('第一条');
    expect(checkpoint.normalizedText.slice(secondRange?.textStart, secondRange?.textEnd)).toContain('第二条');
  });

  it('maps a clause continuing across PDF pages to both pages', () => {
    const text = '第一条 这一条跨页继续\n\n续页内容结束。\n\n第二条 下一项内容。';
    const split = text.indexOf('\n\n');
    const secondSplit = text.indexOf('\n\n', split + 2);
    const parsed: ParseResult = {
      text,
      metadata,
      sourceBlocks: [
        { kind: 'pdf', page: 1, textStart: 0, textEnd: split },
        { kind: 'pdf', page: 2, textStart: split + 2, textEnd: secondSplit },
        { kind: 'pdf', page: 3, textStart: secondSplit + 2, textEnd: text.length },
      ],
    };

    const { draft } = createDocumentImportParseResult('cross.pdf', parsed);
    expect(draft.clauses[0].sourceAnchor).toMatchObject({ kind: 'pdf', pageStart: 1, pageEnd: 2 });
  });

  it('preserves 1-based DOCX paragraph numbers across empty paragraphs', () => {
    const text = '第一条 DOCX 条款内容\n\n第二条 下一段内容';
    const secondStart = text.indexOf('第二条');
    const parsed: ParseResult = {
      text,
      metadata,
      sourceBlocks: [
        { kind: 'docx', paragraph: 1, textStart: 0, textEnd: '第一条 DOCX 条款内容'.length },
        { kind: 'docx', paragraph: 3, textStart: secondStart, textEnd: text.length },
      ],
    };

    const { draft } = createDocumentImportParseResult('test.docx', parsed);
    expect(draft.clauses[0].sourceAnchor).toMatchObject({ kind: 'docx', paragraphStart: 1, paragraphEnd: 1 });
    expect(draft.clauses[1].sourceAnchor).toMatchObject({ kind: 'docx', paragraphStart: 3, paragraphEnd: 3 });
  });

  it('does not invent anchors when no parser source map exists', () => {
    const { draft } = createDocumentImportParseResult('manual.docx', {
      text: '第一条 只有文本，没有来源映射。',
      metadata,
    });
    expect(draft.clauses[0].sourceAnchor).toBeUndefined();
    expect(draft.warnings?.some(warning => warning.includes('定位不可用'))).toBe(true);
  });

  it('stops before parsing when its AbortSignal is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File(['content'], 'manual.docx');

    await expect(parseDocumentImportFile(file, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
