import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PERSONNEL_HEADERS, workbook, table, buffer, validateXlsxArchive } from './excelTools';
import { importPersonnelExcel, generatePersonnelExcel } from './personnelExcel';

const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), write: vi.fn(), session: { companyId: 'A', revision: 1 } }));
const JSZip = createRequire(require.resolve('exceljs'))('jszip');
vi.mock('../db/workPermits', () => ({
  getPersonnelExcelSnapshot: mocks.snapshot,
  importPersonnelRows: mocks.write,
}));
vi.mock('./sessionGate', () => ({ companySessionGate: { getSession: () => ({ ...mocks.session }) } }));

async function fixture(rows: ExcelJS.CellValue[][], run: (filePath: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'c2a-xlsx-'));
  try {
    const output = workbook();
    table(output, '人员与资质', PERSONNEL_HEADERS, rows);
    const filePath = path.join(dir, 'test.xlsx');
    await fs.writeFile(filePath, await buffer(output));
    await run(filePath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function open(data: Buffer) {
  const result = new ExcelJS.Workbook();
  await result.xlsx.load(data as unknown as Parameters<typeof result.xlsx.load>[0]);
  return result;
}

async function sheetArchive(markup: string, entryPath = 'xl/worksheets/sheet1.xml') {
  const zip = new JSZip();
  zip.file(entryPath, `<worksheet>${markup}</worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function workbookWithName(name: string, range: string) {
  const output = workbook();
  table(output, '人员与资质', PERSONNEL_HEADERS, [['员工', '001', '', '负责人']]);
  const zip = await JSZip.loadAsync(await buffer(output));
  const xml = await zip.file('xl/workbook.xml').async('string');
  zip.file('xl/workbook.xml', xml.replace('</workbook>', `<definedNames><definedName name="${name}" hidden="1" localSheetId="0">${range}</definedName></definedNames></workbook>`));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.companyId = 'A';
  mocks.session.revision = 1;
  mocks.snapshot.mockReturnValue({ status: 'draft', revision: 3, personnel: [] });
  mocks.write.mockReturnValue({ addedPersonnel: 1, addedCertificates: 1, skippedDuplicates: 0 });
});

describe('人员真实XLSX', () => {
  it('读取前导零和真实日期，按本地午夜与实际行号整批提交', async () => {
    await fixture([[], [
      '张三', '001', '0133', '作业人员', '动火', '0007', new Date('2024-02-29T00:00:00Z'), '2028-02-29', '机关',
    ]], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).resolves.toMatchObject({ addedPersonnel: 1 });
      expect(mocks.write).toHaveBeenCalledWith('A', 'p', 3, [{
        name: '张三', employeeId: '001', phone: '0133', role: '作业人员', rowNumber: 3,
        certificates: [{
          certificateType: '动火', certificateNumber: '0007', issuingAuthority: '机关',
          issueDate: new Date(2024, 1, 29).getTime(), expiryDate: new Date(2028, 1, 29).getTime(),
        }],
      }]);
    });
  });

  it.each(['2025-02-29', '2024-04-31', '2024-13-01', '2024-00-01', '2024-2-01'])('非法日历%s不写库', async date => {
    await fixture([
      ['正常', '001', '', '负责人'],
      ['坏日期', '002', '', '作业人员', '动火', '007', date, '2028-01-01'],
    ], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow(/第3行 发证日期/);
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });

  it.each([{ formula: '1+1', result: 2 }, { richText: [{ text: '姓名' }] }])('拒绝公式或富文本', async value => {
    await fixture([[value, '001', '', '作业人员']], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow(/第2行 姓名/);
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });

  it('拒绝外部链接和无效角色', async () => {
    await fixture([[{ text: '员工', hyperlink: 'https://example.com' }, '', '', '负责人']], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow('不支持外部引用');
    });
    await fixture([['员工', '001', '', 'worker']], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow(/第2行 角色/);
    });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('拒绝空表、冻结状态和5000行之外的数据', async () => {
    await fixture([], async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow('没有有效');
      mocks.snapshot.mockReturnValue({ status: 'submitted' });
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow('仅草稿');
    });
    mocks.snapshot.mockReturnValue({ status: 'draft' });
    const rows = Array.from({ length: 5001 }, (_, index) => index === 5000 ? ['员工', '', '', '监护人'] : []);
    await fixture(rows, async filePath => {
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow('5000数据行');
    });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('拒绝文件读取期间同一企业的会话版本变更', async () => {
    await fixture([['员工', '001', '', '监护人']], async filePath => {
      const pending = importPersonnelExcel('A', 'p', filePath);
      mocks.session.revision += 1;
      await expect(pending).rejects.toThrow('企业会话已改变');
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });

  it('企业切换已撤销请求时拒绝写入，即使会话版本尚未更新', async () => {
    await fixture([['员工', '001', '', '监护人']], async filePath => {
      const assertCurrentRequest = vi.fn(() => { throw new Error('请求已撤销'); });
      await expect(importPersonnelExcel('A', 'p', filePath, assertCurrentRequest)).rejects.toThrow('请求已撤销');
      expect(assertCurrentRequest).toHaveBeenCalledOnce();
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });

  it('导出重开全部9列、前导零、多证、无证和空表表头', async () => {
    mocks.snapshot.mockReturnValue({
      revision: 8, personnel: [{
        name: '甲', employeeId: '001', phone: '0123', role: '负责人', certificates: [{
          certificateType: '动火', certificateNumber: '0001', issueDate: new Date(2024, 1, 29).getTime(),
          expiryDate: new Date(2028, 1, 29).getTime(), issuingAuthority: '机关',
        }, { certificateType: '高处', certificateNumber: '0002' }],
      }, { name: '乙', role: '监护人' }],
    });
    const data = await generatePersonnelExcel('A', 'p');
    expect(() => validateXlsxArchive(data)).not.toThrow();
    const output = await open(data);
    const sheet = output.getWorksheet('人员与资质')!;
    expect(sheet.getRow(1).values).toEqual([undefined, ...PERSONNEL_HEADERS]);
    expect(sheet.getRow(2).values).toEqual([
      undefined, '甲', '001', '0123', '负责人', '动火', '0001', '2024-02-29', '2028-02-29', '机关',
    ]);
    expect(sheet.getRow(3).getCell(6).value).toBe('0002');
    expect(sheet.getRow(4).values).toEqual([undefined, '乙', '', '', '监护人', '', '', '', '', '']);
    expect(output.getWorksheet('来源')!.getRow(4).getCell(2).value).toBe(8);
    mocks.snapshot.mockReturnValue({ revision: 1, personnel: [] });
    const empty = await open(await generatePersonnelExcel('A', 'p'));
    expect(empty.getWorksheet('人员与资质')!.rowCount).toBe(1);
  });

  it('保护公司读取', async () => {
    await expect(generatePersonnelExcel('B', 'p')).rejects.toThrow('企业会话');
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it('拒绝大于20MB的文件', async () => {
    await fixture([], async filePath => {
      await fs.truncate(filePath, 20 * 1024 * 1024 + 1);
      await expect(importPersonnelExcel('A', 'p', filePath)).rejects.toThrow('超过20MB');
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });

  it('在ExcelJS解析前拒绝超解压规模的ZIP', async () => {
    const output = workbook();
    table(output, '人员与资质', PERSONNEL_HEADERS, []);
    const data = await buffer(output);
    const centralDirectory = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    data.writeUInt32LE(101 * 1024 * 1024, centralDirectory + 24);
    expect(() => validateXlsxArchive(data)).toThrow('资源上限');
  });
});

describe('人员工作表ZIP预检', () => {
  it('允许第9列与第5001行的边界', async () => {
    const data = await sheetArchive('<dimension ref="A1:I5001"/><cols><col min="1" max="9"/></cols>'
      + '<sheetData><row r="1"><c r="A1"/></row><row r="5001" spans="9:9"><c r="I5001"/></row></sheetData>');
    expect(() => validateXlsxArchive(data)).not.toThrow();
  });

  it.each([
    ['单元格', '<sheetData><row r="1"><c r="J1"/></row></sheetData>'],
    ['行', '<sheetData><row r="5002"/></sheetData>'],
    ['列定义', '<cols><col min="1" max="10"/></cols><sheetData/>'],
    ['行跨列', '<sheetData><row r="1" spans="1:10"/></sheetData>'],
    ['范围', '<dimension ref="A1:I5002"/><sheetData/>'],
    ['数据验证范围', '<sheetData/><dataValidations><dataValidation sqref="J1:J2"/></dataValidations>'],
  ])('拒绝越界%s', async (_label, markup) => {
    const data = await sheetArchive(markup);
    expect(() => validateXlsxArchive(data)).toThrow('仅支持9列、5000数据行');
  });

  it('预检每张工作表并拒绝普通的两单元格合并', async () => {
    const output = workbook();
    table(output, '人员与资质', PERSONNEL_HEADERS, []);
    const extra = output.addWorksheet('来源');
    extra.mergeCells('A1:B1');
    const data = await buffer(output);
    expect(() => validateXlsxArchive(data)).toThrow('不支持合并单元格');
  });

  it('预检 ExcelJS 非锚定规则识别的工作表路径', async () => {
    const data = await sheetArchive('<sheetData><row r="1"><c r="J1"/></row></sheetData>', 'custom/xl/worksheets/sheet2.xml.extra');
    expect(() => validateXlsxArchive(data)).toThrow('仅支持9列');
  });

  it('允许 Excel 自动筛选内置名称的有效范围，并能重开工作簿', async () => {
    const data = await workbookWithName('_xlnm._FilterDatabase', "'人员与资质'!$A$1:$I$2");
    expect(() => validateXlsxArchive(data)).not.toThrow();
    const input = await open(data);
    expect(input.getWorksheet('人员与资质')!.getCell('A2').value).toBe('员工');
  });

  it('拒绝自定义名称与内置名称的越界范围', async () => {
    const custom = await workbookWithName('Personnel', "'人员与资质'!$A$1:$B$2");
    const outOfBounds = await workbookWithName('_xlnm._FilterDatabase', "'人员与资质'!$A$1:$J$2");
    expect(() => validateXlsxArchive(custom)).toThrow('不支持自定义名称');
    expect(() => validateXlsxArchive(outOfBounds)).toThrow('仅支持9列');
  });

  it.each([
    ['单元格行号不匹配', '<sheetData><row r="1"><c r="A2"/></row></sheetData>'],
    ['单元格重复', '<sheetData><row r="1"><c r="A1"/><c r="A1"/></row></sheetData>'],
    ['XML标签未关闭', '<sheetData><row r="1"></sheetData>'],
  ])('拒绝非法结构，%s', async (_label, markup) => {
    const data = await sheetArchive(markup);
    expect(() => validateXlsxArchive(data)).toThrow('无效的XLSX工作表结构');
  });
});
