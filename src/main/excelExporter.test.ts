import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { generateExcelBuffer } from './excelExporter';
import type { RegulationArticle, RegulationFile } from '../types';
import type { ExcelGroundingContext } from './excelExporter';

describe('compliance Excel export', () => {
  it('writes four-state counts, labels, source traceability, and candidate suggestions to a real workbook', async () => {
    const file: RegulationFile = {
      id: 'excel-file', fileName: '消防规定.pdf', fileType: 'pdf', uploadTime: 1, vaultFilePath: '消防规定.md',
      regulationName: '消防规定', publishOrg: '测试机构', publishDate: '', effectiveDate: '', articleCount: 4,
      categoryId: null, categoryName: null, categoryConfidence: null, categoryManuallySet: false,
      complianceRate: 0, compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0,
      unjudgedCount: 0, autoJudgedCount: 0, manualJudgedCount: 0,
    };
    const articles: RegulationArticle[] = [
      { id: 'excel-compliant', regulationFileId: file.id, articleNumber: '第一条', title: '检查', content: '检查设施。', contentHash: '', isCompliant: true, judgmentMethod: 'manual', judgmentTime: 10, judgmentConfidence: null, sourceAnchor: { kind: 'pdf', pageStart: 1, pageEnd: 1, textStart: 0, textEnd: 20 } },
      { id: 'excel-noncompliant', regulationFileId: file.id, articleNumber: '第二条', title: '记录', content: '留存记录。', contentHash: '', isCompliant: false, judgmentMethod: 'auto', judgmentTime: 11, judgmentConfidence: 81 },
      { id: 'excel-na', regulationFileId: file.id, articleNumber: '第三条', title: '适用范围', content: '适用规定。', contentHash: '', isCompliant: 'not_applicable', judgmentMethod: 'manual', judgmentTime: 12, judgmentConfidence: null },
      { id: 'excel-unassessed', regulationFileId: file.id, articleNumber: '第四条', title: '整改', content: '完成整改。', contentHash: '', isCompliant: null, judgmentMethod: 'manual', judgmentTime: null, judgmentConfidence: null, sourceAnchor: { kind: 'docx', paragraphStart: 3, paragraphEnd: 4, textStart: 40, textEnd: 55 } },
    ];
    const context: ExcelGroundingContext = {
      articles,
      evidence: [{
        id: 'excel-evidence', articleId: 'excel-unassessed', regulationFileId: file.id, regulationName: file.regulationName,
        articleNumber: '第四条', fileName: '验收记录.pdf', sha256: 'a'.repeat(64), byteSize: 1024,
        note: '待现场复核', createdAt: 100,
      }],
      suggestions: [{
        logId: 'excel-log', targetArticleId: 'excel-unassessed', targetRegulationName: file.regulationName,
        targetArticleNumber: '第四条', conclusion: false,
        citations: [{ articleId: 'excel-compliant', contentHash: 'b'.repeat(64), regulationName: file.regulationName, articleNumber: '第一条', sourceAnchor: articles[0].sourceAnchor }],
        evidenceIds: ['excel-evidence'], missingInformation: ['缺少整改照片'], recommendedActions: ['补充现场复核'],
        modelId: 'mock-api', modelUsed: 'api', generatedAt: 101, userAction: null,
      }],
    };

    const buffer = await generateExcelBuffer(file, articles, context);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);

    const clauses = workbook.getWorksheet('消防规定')!;
    expect([9, 10, 11, 12].map(row => clauses.getCell(row, 3).value)).toEqual(['合规', '不合规', '不涉及', '未判定']);
    expect([9, 10, 11, 12].map(row => clauses.getCell(row, 4).value)).toEqual(['人工判定', '自动判定', '不涉及', '未判定']);
    expect(clauses.getCell(9, 12).value).toBe('excel-compliant');
    expect(clauses.getCell(9, 13).value).toContain('PDF 第 1 页');

    const stats = workbook.getWorksheet('判定统计')!;
    const readStats = new Map<string, unknown>();
    stats.eachRow((row, rowNumber) => { if (rowNumber > 1) readStats.set(String(row.getCell(1).value), row.getCell(2).value); });
    expect(Object.fromEntries(readStats)).toMatchObject({
      '条款总数': 4, '合规': 1, '不合规': 1, '不涉及': 1, '未判定': 1,
      '自动判定': 1, '人工判定': 2, '综合合规率': '33.3%',
    });

    const trace = workbook.getWorksheet('来源与AI建议')!;
    const rows = JSON.stringify(trace.getSheetValues());
    expect(rows).toContain('验收记录.pdf');
    expect(rows).toContain('a'.repeat(64));
    expect(rows).toContain('待现场复核');
    expect(rows).toContain('b'.repeat(64));
    expect(rows).toContain('AI候选建议');
    expect(rows).toContain('建议不等于最终评价');
    expect(rows).toContain('excel-compliant');
  });
});
