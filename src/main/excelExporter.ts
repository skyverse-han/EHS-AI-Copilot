import ExcelJS from 'exceljs';
import { RegulationFile, RegulationArticle } from '../types';

const BRAND_COLOR = 'FF4F46E5';
const HEADER_BG = 'FF334155';
const ALT_ROW_BG = 'FFF8FAFC';

const STATUS_MAP: Record<string, { text: string; fill: string }> = {
  true: { text: '合规', fill: 'FFDCFCE7' },
  false: { text: '不合规', fill: 'FFFEE2E2' },
  not_applicable: { text: '不涉及', fill: 'FFDBEAFE' },
  null: { text: '待确认', fill: 'FFFEF9C3' },
};

const METHOD_MAP: Record<string, string> = {
  manual: '人工判定',
  auto: '自动判定',
  pending_review: '待审核',
};

const thinBorder: ExcelJS.Borders = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  diagonal: { style: undefined },
};

export async function generateExcelBuffer(
  regulationFile: RegulationFile,
  articles: RegulationArticle[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();

  const sheetName = (regulationFile.regulationName || '条款导出').slice(0, 31);
  const ws = workbook.addWorksheet(sheetName);

  // Column definitions
  ws.columns = [
    { header: '条款编号', key: 'articleNumber', width: 15 },
    { header: '条款内容', key: 'content', width: 60 },
    { header: '合规状态', key: 'status', width: 12 },
    { header: '判定方式', key: 'method', width: 12 },
    { header: '判定时间', key: 'judgmentTime', width: 22 },
    { header: '置信度', key: 'confidence', width: 10 },
    { header: '备注', key: 'notes', width: 30 },
    { header: '不合规描述', key: 'ncDescription', width: 40 },
    { header: '整改方案', key: 'ncRemediation', width: 40 },
    { header: '责任人', key: 'ncPerson', width: 15 },
    { header: '整改期限', key: 'ncDeadline', width: 15 },
  ];

  // -- Metadata header rows (insert before data) --
  ws.spliceRows(1, 0, ['法规合规条款导出']);
  ws.spliceRows(2, 0, [`法规名称: ${regulationFile.regulationName || '未知'}`]);
  ws.spliceRows(3, 0, [`发布机构: ${regulationFile.publishOrg || '未知'}    发布日期: ${regulationFile.publishDate || '未知'}    生效日期: ${regulationFile.effectiveDate || '未知'}`]);
  ws.spliceRows(4, 0, [`导出时间: ${new Date().toLocaleString('zh-CN')}`]);
  ws.spliceRows(5, 0, []);
  ws.spliceRows(6, 0, []);
  // Row 7 is now the column headers (auto-inserted by ExcelJS at row 7 after splice)

  // Merge metadata rows
  ws.mergeCells('A1:K1');
  ws.mergeCells('A2:K2');
  ws.mergeCells('A3:K3');
  ws.mergeCells('A4:K4');

  // Style row 1 - title
  const titleCell = ws.getCell('A1');
  titleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_COLOR } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  // Style row 2 - regulation name
  const nameCell = ws.getCell('A2');
  nameCell.font = { bold: true, size: 12 };
  nameCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(2).height = 24;

  // Style row 3 - metadata
  const metaCell = ws.getCell('A3');
  metaCell.font = { size: 11, color: { argb: 'FF64748B' } };
  metaCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(3).height = 22;

  // Style row 4 - export time
  const timeCell = ws.getCell('A4');
  timeCell.font = { size: 10, color: { argb: 'FF64748B' } };
  timeCell.alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(4).height = 22;

  // Separator rows
  ws.getRow(5).height = 8;
  ws.getRow(6).height = 8;

  // -- Column header row (row 7) --
  const headerRow = ws.getRow(7);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_BG } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });

  // -- Data rows --
  articles.forEach((article, idx) => {
    const statusKey = article.isCompliant === 'not_applicable'
      ? 'not_applicable'
      : String(article.isCompliant);
    const statusInfo = STATUS_MAP[statusKey] || STATUS_MAP['null'];

    const rowData = {
      articleNumber: article.articleNumber,
      content: article.content,
      status: statusInfo.text,
      method: METHOD_MAP[article.judgmentMethod] || article.judgmentMethod,
      judgmentTime: article.judgmentTime
        ? new Date(article.judgmentTime).toLocaleString('zh-CN')
        : '',
      confidence: article.judgmentConfidence != null
        ? `${article.judgmentConfidence}%`
        : '',
      notes: article.notes || '',
      ncDescription: article.nonComplianceDetail?.description || '',
      ncRemediation: article.nonComplianceDetail?.remediationPlan || '',
      ncPerson: article.nonComplianceDetail?.responsiblePerson || '',
      ncDeadline: article.nonComplianceDetail?.deadline || '',
    };

    const row = ws.addRow(rowData);
    row.height = 20;

    const isAlt = idx % 2 === 1;

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { size: 10 };
      cell.border = thinBorder;
      cell.alignment = { vertical: 'top' };

      // Wrap text for content, notes, description, remediation columns
      if (colNumber === 2 || colNumber === 7 || colNumber === 8 || colNumber === 9) {
        cell.alignment = { ...cell.alignment, wrapText: true, horizontal: 'left' };
      } else {
        cell.alignment = { ...cell.alignment, horizontal: 'center' };
      }

      // Alternating row background
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
      }
    });

    // Status column conditional fill (col C = 3)
    const statusCell = row.getCell(3);
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };
  });

  // Freeze panes below row 7
  ws.views = [{ state: 'frozen', ySplit: 7 }];

  // Auto filter on header row
  ws.autoFilter = { from: 'A7', to: 'K7' };

  // Default row height
  ws.properties.defaultRowHeight = 20;

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// 法规清单导出（仅基本信息）
export async function generateInventoryExcel(files: RegulationFile[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();

  const ws = workbook.addWorksheet('法规清单');

  ws.columns = [
    { header: '序号', key: 'index', width: 8 },
    { header: '法规名称', key: 'regulationName', width: 45 },
    { header: '发布机构', key: 'publishOrg', width: 20 },
    { header: '发布时间', key: 'publishDate', width: 15 },
    { header: '生效时间', key: 'effectiveDate', width: 15 },
    { header: '分类类别', key: 'categoryName', width: 15 },
    { header: '条款数', key: 'articleCount', width: 10 },
    { header: '合规率', key: 'complianceRate', width: 10 },
  ];

  // Title row
  ws.spliceRows(1, 0, ['法规文件清单']);
  ws.spliceRows(2, 0, [`导出时间: ${new Date().toLocaleString('zh-CN')}    共 ${files.length} 项`]);
  ws.spliceRows(3, 0, []);

  ws.mergeCells('A1:H1');
  ws.mergeCells('A2:H2');

  const titleCell = ws.getCell('A1');
  titleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_COLOR } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  const infoCell = ws.getCell('A2');
  infoCell.font = { size: 10, color: { argb: 'FF64748B' } };
  infoCell.alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 8;

  // Header row (row 4)
  const headerRow = ws.getRow(4);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_BG } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });

  // Data rows
  files.forEach((file, idx) => {
    const row = ws.addRow({
      index: idx + 1,
      regulationName: file.regulationName || '未知',
      publishOrg: file.publishOrg || '-',
      publishDate: file.publishDate || '-',
      effectiveDate: file.effectiveDate || '-',
      categoryName: file.categoryName || '未分类',
      articleCount: file.articleCount,
      complianceRate: file.complianceRate != null ? `${file.complianceRate.toFixed(1)}%` : '-',
    });
    row.height = 20;

    const isAlt = idx % 2 === 1;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { size: 10 };
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle' };
      if (colNumber === 2) {
        cell.alignment = { ...cell.alignment, wrapText: true, horizontal: 'left' };
      } else {
        cell.alignment = { ...cell.alignment, horizontal: 'center' };
      }
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
      }
    });
  });

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  ws.autoFilter = { from: 'A4', to: 'H4' };
  ws.properties.defaultRowHeight = 20;

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// 法规条款合并导出（基本信息 + 条款内容，单表）
export async function generateFileWithClausesExcel(
  regulationFile: RegulationFile,
  articles: RegulationArticle[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();

  const sheetName = (regulationFile.regulationName || '法规条款').slice(0, 31);
  const ws = workbook.addWorksheet(sheetName);

  // Layout: left block (A-D) = basic info, right block (E-K) = clause content
  ws.columns = [
    { header: '法规名称', key: 'regName', width: 25 },
    { header: '发布机构', key: 'pubOrg', width: 18 },
    { header: '发布时间', key: 'pubDate', width: 14 },
    { header: '生效时间', key: 'effDate', width: 14 },
    { header: '条款编号', key: 'articleNumber', width: 14 },
    { header: '条款内容', key: 'content', width: 55 },
    { header: '合规状态', key: 'status', width: 12 },
    { header: '判定方式', key: 'method', width: 12 },
    { header: '备注', key: 'notes', width: 25 },
    { header: '不合规描述', key: 'ncDescription', width: 30 },
    { header: '整改方案', key: 'ncRemediation', width: 30 },
  ];

  // Title row
  ws.spliceRows(1, 0, ['法规文件与条款详情']);
  ws.spliceRows(2, 0, [`导出时间: ${new Date().toLocaleString('zh-CN')}`]);
  ws.spliceRows(3, 0, []);

  ws.mergeCells('A1:K1');
  ws.mergeCells('A2:K2');

  const titleCell = ws.getCell('A1');
  titleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_COLOR } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  const infoCell = ws.getCell('A2');
  infoCell.font = { size: 10, color: { argb: 'FF64748B' } };
  infoCell.alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 8;

  // Header row (row 4)
  const headerRow = ws.getRow(4);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_BG } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });

  // Data rows: each article gets its own row, basic info repeated
  articles.forEach((article, idx) => {
    const statusKey = article.isCompliant === 'not_applicable'
      ? 'not_applicable'
      : String(article.isCompliant);
    const statusInfo = STATUS_MAP[statusKey] || STATUS_MAP['null'];

    const row = ws.addRow({
      regName: regulationFile.regulationName || '未知',
      pubOrg: regulationFile.publishOrg || '-',
      pubDate: regulationFile.publishDate || '-',
      effDate: regulationFile.effectiveDate || '-',
      articleNumber: article.articleNumber,
      content: article.content,
      status: statusInfo.text,
      method: METHOD_MAP[article.judgmentMethod] || article.judgmentMethod,
      notes: article.notes || '',
      ncDescription: article.nonComplianceDetail?.description || '',
      ncRemediation: article.nonComplianceDetail?.remediationPlan || '',
    });
    row.height = 20;

    const isAlt = idx % 2 === 1;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { size: 10 };
      cell.border = thinBorder;
      cell.alignment = { vertical: 'top' };
      // Content, notes, description, remediation columns wrap text
      if (colNumber === 6 || colNumber === 9 || colNumber === 10 || colNumber === 11) {
        cell.alignment = { ...cell.alignment, wrapText: true, horizontal: 'left' };
      } else {
        cell.alignment = { ...cell.alignment, horizontal: 'center' };
      }
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
      }
    });

    // Status column conditional fill
    const statusCell = row.getCell(7);
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };
  });

  // Merge basic info cells (A-D) for all data rows if there are articles
  if (articles.length > 1) {
    const firstDataRow = 5;
    const lastDataRow = 4 + articles.length;
    ws.mergeCells(`A${firstDataRow}:A${lastDataRow}`);
    ws.mergeCells(`B${firstDataRow}:B${lastDataRow}`);
    ws.mergeCells(`C${firstDataRow}:C${lastDataRow}`);
    ws.mergeCells(`D${firstDataRow}:D${lastDataRow}`);

    // Style merged cells
    for (const col of ['A', 'B', 'C', 'D']) {
      const cell = ws.getCell(`${col}${firstDataRow}`);
      cell.font = { bold: true, size: 11 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
  }

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  ws.autoFilter = { from: 'A4', to: 'K4' };
  ws.properties.defaultRowHeight = 20;

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/**
 * 导出所有法规文件及其条款到单个工作表。
 * 左侧 A-D 为法规基础信息（合并），右侧 E-K 为条款详情。
 */
export async function generateAllFilesWithClausesExcel(
  files: { file: RegulationFile; articles: RegulationArticle[] }[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();

  const ws = workbook.addWorksheet('全部法规条款');

  ws.columns = [
    { header: '法规名称', key: 'regName', width: 25 },
    { header: '发布机构', key: 'pubOrg', width: 18 },
    { header: '发布时间', key: 'pubDate', width: 14 },
    { header: '生效时间', key: 'effDate', width: 14 },
    { header: '条款编号', key: 'articleNumber', width: 14 },
    { header: '条款内容', key: 'content', width: 55 },
    { header: '合规状态', key: 'status', width: 12 },
    { header: '判定方式', key: 'method', width: 12 },
    { header: '备注', key: 'notes', width: 25 },
    { header: '不合规描述', key: 'ncDescription', width: 30 },
    { header: '整改方案', key: 'ncRemediation', width: 30 },
  ];

  // Title row
  ws.spliceRows(1, 0, ['全部法规文件与条款导出']);
  ws.spliceRows(2, 0, [`导出时间: ${new Date().toLocaleString('zh-CN')}　　共 ${files.length} 部法规`]);
  ws.spliceRows(3, 0, []);

  ws.mergeCells('A1:K1');
  ws.mergeCells('A2:K2');

  const titleCell = ws.getCell('A1');
  titleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_COLOR } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  const infoCell = ws.getCell('A2');
  infoCell.font = { size: 10, color: { argb: 'FF64748B' } };
  infoCell.alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 8;

  // Header row (row 4)
  const headerRow = ws.getRow(4);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_BG } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });

  // Data rows
  let currentRow = 5;
  let globalIdx = 0;

  for (const { file, articles } of files) {
    if (articles.length === 0) continue;

    const firstRowOfFile = currentRow;

    for (const article of articles) {
      const statusKey = article.isCompliant === 'not_applicable'
        ? 'not_applicable'
        : String(article.isCompliant);
      const statusInfo = STATUS_MAP[statusKey] || STATUS_MAP['null'];

      const row = ws.addRow({
        regName: file.regulationName || '未知',
        pubOrg: file.publishOrg || '-',
        pubDate: file.publishDate || '-',
        effDate: file.effectiveDate || '-',
        articleNumber: article.articleNumber,
        content: article.content,
        status: statusInfo.text,
        method: METHOD_MAP[article.judgmentMethod] || article.judgmentMethod,
        notes: article.notes || '',
        ncDescription: article.nonComplianceDetail?.description || '',
        ncRemediation: article.nonComplianceDetail?.remediationPlan || '',
      });
      row.height = 20;

      const isAlt = globalIdx % 2 === 1;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.font = { size: 10 };
        cell.border = thinBorder;
        cell.alignment = { vertical: 'top' };
        if (colNumber === 6 || colNumber === 9 || colNumber === 10 || colNumber === 11) {
          cell.alignment = { ...cell.alignment, wrapText: true, horizontal: 'left' };
        } else {
          cell.alignment = { ...cell.alignment, horizontal: 'center' };
        }
        if (isAlt) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
        }
      });

      const statusCell = row.getCell(7);
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };

      currentRow++;
      globalIdx++;
    }

    // Merge basic info cells (A-D) for this file's rows
    const lastRowOfFile = currentRow - 1;
    if (lastRowOfFile > firstRowOfFile) {
      ws.mergeCells(`A${firstRowOfFile}:A${lastRowOfFile}`);
      ws.mergeCells(`B${firstRowOfFile}:B${lastRowOfFile}`);
      ws.mergeCells(`C${firstRowOfFile}:C${lastRowOfFile}`);
      ws.mergeCells(`D${firstRowOfFile}:D${lastRowOfFile}`);
    }
    for (const col of ['A', 'B', 'C', 'D']) {
      const cell = ws.getCell(`${col}${firstRowOfFile}`);
      cell.font = { bold: true, size: 11 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
  }

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  ws.autoFilter = { from: 'A4', to: 'K4' };
  ws.properties.defaultRowHeight = 20;

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
