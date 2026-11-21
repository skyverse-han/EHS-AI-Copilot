import ExcelJS from 'exceljs';
import crypto from 'crypto';
import { getDB } from '../db/database';
import { insertRegulationFile, updateRegulationStats } from '../db/regulationFiles';
import { insertArticle } from '../db/articles';
import { RegulationFile, RegulationArticle } from '../types';

// ===== 反向映射（与 excelExporter.ts 的 STATUS_MAP / METHOD_MAP 对应） =====
const STATUS_REVERSE: Record<string, boolean | null | 'not_applicable'> = {
  '合规': true,
  '不合规': false,
  '不涉及': 'not_applicable',
  '待确认': null,
  '未评价': null,
  '': null,
};

const METHOD_REVERSE: Record<string, 'manual' | 'auto' | 'pending_review'> = {
  '人工判定': 'manual',
  '自动判定': 'auto',
  '待审核': 'pending_review',
};

// ===== 必填列标题 =====
const REQUIRED_HEADERS = ['法规名称', '条款编号', '条款内容'];
const ALL_HEADERS = [
  '法规名称', '发布机构', '发布时间', '生效时间',
  '条款编号', '条款内容', '合规状态', '判定方式',
  '备注', '不合规描述', '整改方案',
];

// ===== 行数据接口 =====
interface ParsedRow {
  rowNum: number;
  regulationName: string;
  publishOrg: string;
  publishDate: string;
  effectiveDate: string;
  articleNumber: string;
  content: string;
  statusText: string;
  methodText: string;
  notes: string;
  ncDescription: string;
  ncRemediation: string;
}

export interface ImportError {
  row: number;
  field: string;
  message: string;
}

export interface ImportRegulationResult {
  regulationName: string;
  articleCount: number;
  skipped: boolean;
  reason?: string;
}

export interface ImportResult {
  totalRows: number;
  successCount: number;
  skipCount: number;
  failCount: number;
  errors: ImportError[];
  regulations: ImportRegulationResult[];
}

// ===== 工具函数 =====
function cellStr(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object' && val.text) return String(val.text).trim();
  return String(val).trim();
}

// ===== 解析 Excel 文件 =====
async function parseExcelFile(filePath: string): Promise<ParsedRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const ws = workbook.worksheets[0];
  if (!ws || ws.rowCount < 2) return [];

  // 扫描前 10 行找到表头行（包含"法规名称"的行）
  let headerRowNum = 0;
  const maxScan = Math.min(10, ws.rowCount);
  for (let i = 1; i <= maxScan; i++) {
    const row = ws.getRow(i);
    const firstCell = cellStr(row.getCell(1).value);
    if (firstCell === '法规名称') {
      headerRowNum = i;
      break;
    }
  }
  if (headerRowNum === 0) return [];

  // 建立列映射
  const headerRow = ws.getRow(headerRowNum);
  const colMap: Record<string, number> = {};
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const h = cellStr(cell.value);
    if (ALL_HEADERS.includes(h)) colMap[h] = colNumber;
  });

  // 解析数据行
  const rows: ParsedRow[] = [];
  for (let i = headerRowNum + 1; i <= ws.rowCount; i++) {
    const row = ws.getRow(i);
    if (!row || row.cellCount === 0) continue;
    const regName = cellStr(row.getCell(colMap['法规名称'] || 1).value);
    const artNum = cellStr(row.getCell(colMap['条款编号'] || 5).value);
    const content = cellStr(row.getCell(colMap['条款内容'] || 6).value);
    // 跳过完全空行
    if (!regName && !artNum && !content) continue;

    rows.push({
      rowNum: i,
      regulationName: regName,
      publishOrg: cellStr(row.getCell(colMap['发布机构'] || 2).value),
      publishDate: cellStr(row.getCell(colMap['发布时间'] || 3).value),
      effectiveDate: cellStr(row.getCell(colMap['生效时间'] || 4).value),
      articleNumber: artNum,
      content,
      statusText: cellStr(row.getCell(colMap['合规状态'] || 7).value),
      methodText: cellStr(row.getCell(colMap['判定方式'] || 8).value),
      notes: cellStr(row.getCell(colMap['备注'] || 9).value),
      ncDescription: cellStr(row.getCell(colMap['不合规描述'] || 10).value),
      ncRemediation: cellStr(row.getCell(colMap['整改方案'] || 11).value),
    });
  }
  return rows;
}

// ===== 校验 =====
function validateRows(rows: ParsedRow[]): { valid: ParsedRow[]; errors: ImportError[] } {
  const valid: ParsedRow[] = [];
  const errors: ImportError[] = [];

  for (const row of rows) {
    let hasError = false;
    // 必填字段
    if (!row.regulationName) {
      errors.push({ row: row.rowNum, field: '法规名称', message: '不能为空' });
      hasError = true;
    }
    if (!row.articleNumber) {
      errors.push({ row: row.rowNum, field: '条款编号', message: '不能为空' });
      hasError = true;
    }
    if (!row.content) {
      errors.push({ row: row.rowNum, field: '条款内容', message: '不能为空' });
      hasError = true;
    }
    // 枚举校验
    if (row.statusText && !(row.statusText in STATUS_REVERSE)) {
      errors.push({ row: row.rowNum, field: '合规状态', message: `无效值"${row.statusText}"，可选：合规/不合规/不涉及/待确认` });
      hasError = true;
    }
    if (row.methodText && !(row.methodText in METHOD_REVERSE)) {
      errors.push({ row: row.rowNum, field: '判定方式', message: `无效值"${row.methodText}"，可选：人工判定/自动判定/待审核` });
      hasError = true;
    }
    if (!hasError) valid.push(row);
  }
  return { valid, errors };
}

// ===== 按法规名称分组 =====
function groupByRegulation(rows: ParsedRow[]): Map<string, ParsedRow[]> {
  const map = new Map<string, ParsedRow[]>();
  for (const row of rows) {
    const key = row.regulationName.trim();
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(row);
  }
  return map;
}

// ===== 构建 RegulationFile 对象 =====
function buildRegulationFile(name: string, sampleRow: ParsedRow): RegulationFile {
  return {
    id: crypto.randomUUID(),
    fileName: `${name}.xlsx`,
    fileType: 'xlsx',
    uploadTime: Date.now(),
    vaultFilePath: `regulations/${name}.xlsx.md`,
    regulationName: name,
    publishOrg: sampleRow.publishOrg || '',
    publishDate: sampleRow.publishDate || '',
    effectiveDate: sampleRow.effectiveDate || '',
    articleCount: 0,
    categoryId: null,
    categoryName: null,
    categoryConfidence: null,
    categoryManuallySet: false,
    complianceRate: 0,
    compliantCount: 0,
    nonCompliantCount: 0,
    notApplicableCount: 0,
    unjudgedCount: 0,
    autoJudgedCount: 0,
    manualJudgedCount: 0,
  };
}

// ===== 构建 RegulationArticle 对象 =====
function buildArticle(fileId: string, row: ParsedRow, idx: number): RegulationArticle {
  const isCompliant = row.statusText ? (STATUS_REVERSE[row.statusText] ?? null) : null;
  let judgmentMethod: 'manual' | 'auto' | 'pending_review' = 'pending_review';
  if (row.methodText && row.methodText in METHOD_REVERSE) {
    judgmentMethod = METHOD_REVERSE[row.methodText];
  } else if (isCompliant !== null) {
    judgmentMethod = 'manual'; // 有状态但无方式，默认人工判定
  }

  const article: RegulationArticle = {
    id: `${fileId}-art-${idx}`,
    regulationFileId: fileId,
    articleNumber: row.articleNumber,
    title: row.articleNumber,
    content: row.content,
    contentHash: '',
    isCompliant,
    judgmentMethod,
    judgmentTime: isCompliant !== null ? Date.now() : null,
    judgmentConfidence: null,
  };

  if (row.notes) article.notes = row.notes;
  if (row.ncDescription) {
    article.nonComplianceDetail = {
      description: row.ncDescription,
      remediationPlan: row.ncRemediation || '',
      responsiblePerson: '',
      deadline: '',
    };
  }
  return article;
}

// ===== 主导入函数 =====
export async function importExcelTemplate(filePaths: string[]): Promise<ImportResult> {
  const result: ImportResult = {
    totalRows: 0, successCount: 0, skipCount: 0, failCount: 0,
    errors: [], regulations: [],
  };

  const db = getDB();

  for (const filePath of filePaths) {
    // 解析
    let rows: ParsedRow[];
    try {
      rows = await parseExcelFile(filePath);
    } catch (e: any) {
      result.errors.push({ row: 0, field: '文件', message: `解析失败: ${e.message}` });
      result.failCount++;
      continue;
    }
    if (rows.length === 0) {
      result.errors.push({ row: 0, field: '文件', message: '未找到有效数据行（需包含"法规名称"表头）' });
      result.failCount++;
      continue;
    }

    result.totalRows += rows.length;

    // 校验
    const { valid, errors } = validateRows(rows);
    result.errors.push(...errors);
    result.failCount += errors.length;

    // 分组
    const groups = groupByRegulation(valid);

    for (const [regName, groupRows] of groups) {
      // 查重
      const existing = db.prepare('SELECT id FROM regulation_files WHERE regulation_name = ?').get(regName);
      if (existing) {
        result.regulations.push({ regulationName: regName, articleCount: groupRows.length, skipped: true, reason: '法规名称已存在' });
        result.skipCount += groupRows.length;
        continue;
      }

      // 构建对象
      const file = buildRegulationFile(regName, groupRows[0]);
      const articles = groupRows.map((r, i) => buildArticle(file.id, r, i));
      file.articleCount = articles.length;

      // 事务入库
      const insertAll = db.transaction(() => {
        insertRegulationFile(file);
        for (const art of articles) insertArticle(art);
        updateRegulationStats(file.id);
      });
      insertAll();

      result.successCount += articles.length;
      result.regulations.push({ regulationName: regName, articleCount: articles.length, skipped: false });
    }
  }

  return result;
}

// ===== 生成导入模板 =====
export async function generateImportTemplateBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();

  // === Sheet 1: 模板 ===
  const ws = workbook.addWorksheet('法规数据导入模板');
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
    { header: '不合规描述', key: 'ncDesc', width: 30 },
    { header: '整改方案', key: 'ncFix', width: 30 },
  ];

  // 插入标题行
  ws.spliceRows(1, 0, ['法规数据导入模板']);
  ws.spliceRows(2, 0, ['请在下方填写数据，红色标题为必填项。法规名称相同的行将归入同一条法规记录。']);
  ws.spliceRows(3, 0, []);

  ws.mergeCells('A1:K1');
  ws.mergeCells('A2:K2');

  // 标题样式
  const titleCell = ws.getCell('A1');
  titleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  const infoCell = ws.getCell('A2');
  infoCell.font = { size: 11, color: { argb: 'FF64748B' } };
  infoCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(2).height = 24;
  ws.getRow(3).height = 8;

  // 表头样式（第4行）
  const headerRow = ws.getRow(4);
  headerRow.height = 28;
  const requiredCols = [1, 5, 6]; // A, E, F
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern', pattern: 'solid',
      fgColor: { argb: requiredCols.includes(colNumber) ? 'FFDC2626' : 'FF334155' },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      diagonal: { style: undefined },
    };
  });

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  ws.autoFilter = { from: 'A4', to: 'K4' };
  ws.properties.defaultRowHeight = 20;

  // === Sheet 2: 填写说明 ===
  const help = workbook.addWorksheet('填写说明');
  help.columns = [
    { header: '字段', key: 'field', width: 16 },
    { header: '说明', key: 'desc', width: 60 },
  ];
  help.addRows([
    { field: '法规名称*', desc: '必填。同一法规名称的行将归入同一条法规记录。' },
    { field: '发布机构', desc: '选填。发布该法规的机构名称。' },
    { field: '发布时间', desc: '选填。法规发布日期，如"2024-01-01"。' },
    { field: '生效时间', desc: '选填。法规生效/实施日期。' },
    { field: '条款编号*', desc: '必填。如"第一条"、"第十条"。' },
    { field: '条款内容*', desc: '必填。条款正文内容。' },
    { field: '合规状态', desc: '选填。可选值：合规、不合规、不涉及、待确认（留空视为待确认）。' },
    { field: '判定方式', desc: '选填。可选值：人工判定、自动判定、待审核（留空默认待审核）。' },
    { field: '备注', desc: '选填。补充说明。' },
    { field: '不合规描述', desc: '选填。不合规情况的描述（仅不合规时填写）。' },
    { field: '整改方案', desc: '选填。整改方法/措施（仅不合规时填写）。' },
  ]);
  help.getRow(1).font = { bold: true };
  help.getColumn(1).font = { bold: true };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
