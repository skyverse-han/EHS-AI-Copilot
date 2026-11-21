import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibLoader } from './lib-loader';
import { PDFParser } from './pdf-parser';
import { WordParser } from './word-parser';
import { ArticleIdentifier } from './article-identifier';
import { OCRProcessor } from './ocr-processor';
import { createDocumentImportParseResult } from '../documentImportParser';

afterEach(() => vi.restoreAllMocks());

function makePdfPage(text: string) {
  return {
    getTextContent: async () => ({ items: [{
      str: text,
      transform: [1, 0, 0, 1, 0, 700],
      width: text.length * 10,
      height: 10,
      hasEOL: false,
    }] }),
    getViewport: () => ({ width: 600 }),
  };
}

function makePdfDocument(pages: string[]) {
  const getPage = vi.fn(async (page: number) => makePdfPage(pages[page - 1]));
  const pdf = { numPages: pages.length, getPage, destroy: vi.fn(async () => undefined) };
  const loadingTask = { promise: Promise.resolve(pdf), destroy: vi.fn(async () => undefined) };
  return { pdf, loadingTask, lib: { getDocument: vi.fn(() => loadingTask) } };
}

describe('PDF/DOCX parser source spans', () => {
  it('removes matching OCR titles only at page starts and keeps cross-page continuation', async () => {
    const fixture = makePdfDocument(['', '', '']);
    vi.spyOn(LibLoader, 'loadPdfJs').mockResolvedValue(fixture.lib);
    vi.spyOn(OCRProcessor.prototype, 'processPage')
      .mockResolvedValueOnce('设备安全检修规程\n第一条 制定检修计划。')
      .mockResolvedValueOnce('设 备 安 全 检 修 规 程\n第二条 留存记录，并遵守\n设备安全检修规程')
      .mockResolvedValueOnce('设备安全检修规程\n中规定的复查程序。\n第三条 发现异常及时报告。');

    const parsed = await new PDFParser().parse(new File(['%PDF-test'], 'scan.pdf'));
    const { checkpoint, draft } = createDocumentImportParseResult('scan.pdf', parsed);
    expect(draft.metadata.regulationName).toBe('设备安全检修规程');
    expect(draft.clauses.map(clause => clause.sourceAnchor)).toMatchObject([
      { pageStart: 1, pageEnd: 1 }, { pageStart: 2, pageEnd: 3 }, { pageStart: 3, pageEnd: 3 },
    ]);
    expect(draft.clauses[0].content).toBe('制定检修计划。');
    expect(draft.clauses[1].content).toBe('留存记录，并遵守\n设备安全检修规程\n\n中规定的复查程序。');
    const pageTwo = checkpoint.blocks[1];
    expect(checkpoint.normalizedText.slice(pageTwo.textStart, pageTwo.textEnd)).toMatch(/^第二条/);
    expect(draft.warnings).toContain('第 2、3 页已略去与首页相同的重复标题，可打开原页核对。');
  });

  it('keeps identical OCR leading lines that are article headings', async () => {
    const fixture = makePdfDocument(['', '']);
    vi.spyOn(LibLoader, 'loadPdfJs').mockResolvedValue(fixture.lib);
    vi.spyOn(OCRProcessor.prototype, 'processPage')
      .mockResolvedValueOnce('第一条 安全检修规程\n必须先断电。')
      .mockResolvedValueOnce('第一条 安全检修规程\n必须留存记录。');

    const parsed = await new PDFParser().parse(new File(['%PDF-test'], 'scan.pdf'));
    expect(parsed.text.match(/第一条安全检修规程/g)).toHaveLength(2);
    expect(parsed.warnings?.some(warning => warning.includes('重复标题'))).toBe(false);
  });

  it('maps duplicate clause text to the actual cross-page PDF range', async () => {
    const pageOne = `第一条 共同要求${'正文内容。'.repeat(20)}`;
    const pageTwo = `续页共同要求${'正文内容。'.repeat(5)}\n第二条 ${'另一条要求。'.repeat(12)}`;
    const fixture = makePdfDocument([pageOne, pageTwo]);
    vi.spyOn(LibLoader, 'loadPdfJs').mockResolvedValue(fixture.lib);
    const file = new File(['%PDF-test'], 'source.PDF');

    const parsed = await new PDFParser().parse(file);
    const articles = new ArticleIdentifier().identifyWithSpans(parsed.text);

    expect(parsed.sourceBlocks).toHaveLength(2);
    expect(parsed.sourceBlocks?.[0]).toMatchObject({ kind: 'pdf', page: 1, textStart: 0 });
    expect(parsed.sourceBlocks?.[1].textStart).toBeGreaterThan(parsed.sourceBlocks?.[0].textEnd || 0);
    expect(articles).toHaveLength(2);
    expect(articles[0].textStart).toBe(0);
    const firstArticleBlocks = parsed.sourceBlocks?.filter(block => block.textStart < articles[0].textEnd && block.textEnd > articles[0].textStart);
    expect(firstArticleBlocks?.map(block => block.kind === 'pdf' && block.page)).toEqual([1, 2]);
    expect(parsed.text.slice(articles[0].textStart, articles[0].textEnd)).toContain('续页共同要求');
    expect(fixture.pdf.destroy).toHaveBeenCalledOnce();
  });

  it('uses Mammoth extracted paragraph boundaries and preserves 1-based paragraph numbers', async () => {
    const mammoth = { extractRawText: vi.fn(async () => ({ value: `第一条 ${'首段内容。'.repeat(8)}\n\n第二条 ${'次段内容。'.repeat(8)}` })) };
    vi.spyOn(LibLoader, 'loadMammoth').mockResolvedValue(mammoth);
    const parsed = await new WordParser().parse(new File(['PK-test'], 'law.DOCX'));

    expect(parsed.sourceBlocks?.map(block => block.kind === 'docx' && block.paragraph)).toEqual([1, 3]);
    const articles = new ArticleIdentifier().identifyWithSpans(parsed.text);
    expect(articles).toHaveLength(2);
    const secondBlock = parsed.sourceBlocks?.[1];
    expect(secondBlock?.kind).toBe('docx');
    expect(parsed.text.slice(secondBlock?.textStart, secondBlock?.textEnd)).toContain('第二条');
  });

  it('stops before loading another PDF page after cancellation', async () => {
    const fixture = makePdfDocument([
      `第一条 ${'足够提取的法规文字。'.repeat(12)}`,
      `第二条 ${'第二页文字。'.repeat(12)}`,
    ]);
    vi.spyOn(LibLoader, 'loadPdfJs').mockResolvedValue(fixture.lib);
    const controller = new AbortController();
    const file = new File(['%PDF-test'], 'cancel.pdf');

    await expect(new PDFParser().parse(file, progress => {
      if (progress.progress >= 0.5) controller.abort();
    }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fixture.pdf.getPage).toHaveBeenCalledOnce();
  });
});
