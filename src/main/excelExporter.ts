import ExcelJS from 'exceljs';
import { RegulationFile, RegulationArticle } from '../types';
import { calculateComplianceStats, getAssessmentStatus } from '../domain/compliance';
import type { GroundingReportContext } from '../contracts/grounding';

const BRAND_COLOR = 'FF4F46E5';
const HEADER_BG = 'FF334155';
const ALT_ROW_BG = 'FFF8FAFC';
const GRAY_TEXT = 'FF64748B';

const STATUS_MAP: Record<string, { text: string; fill: string }> = {
  compliant: { text: '合规', fill: 'FFDCFCE7' },
  non_compliant: { text: '不合规', fill: 'FFFEE2E2' },
  not_applicable: { text: '不涉及', fill: 'FFDBEAFE' },
  unassessed: { text: '未判定', fill: 'FFFEF9C3' },
};

const METHOD_MAP: Record<string, string> = {
  manual: '人工判定',
  auto: '自动判定',
  pending_review: '待复核',
};

export interface ExcelGroundingContext extends GroundingReportContext {
  /** Snapshot-wide article rows let every export recompute the same domain counters. */
  articles?: RegulationArticle[];
}

const thinBorder: ExcelJS.Borders = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  diagonal: { style: undefined },
};

// ===== 公共工具函数 =====

/** 创建并初始化工作簿 */
function createWorkbook(): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ComplianceVault';
  workbook.created = new Date();
  return workbook;
}

/** 将列序号转换为 Excel 列字母（1 → A, 11 → K, 27 → AA） */
function colLetter(n: number): string {
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

/** 工作簿转 Buffer */
async function finalizeWorkbook(workbook: ExcelJS.Workbook): Promise<Buffer> {
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

type MetaRowStyle = 'title' | 'meta-bold' | 'meta' | 'info' | 'separator';

interface MetaRow {
  text?: string;
  style: MetaRowStyle;
}

/** 插入并样式化元数据行，返回插入的行数（即表头所在行号 - 1） */
function applyMetaRows(ws: ExcelJS.Worksheet, rows: MetaRow[], columnCount: number): number {
  const endCol = colLetter(columnCount);
  rows.forEach((row, i) => {
    const rowNum = i + 1;
    ws.spliceRows(rowNum, 0, row.text != null ? [row.text] : []);

    if (row.style !== 'separator') {
      ws.mergeCells(`A${rowNum}:${endCol}${rowNum}`);
    }

    const cell = ws.getCell(`A${rowNum}`);
    switch (row.style) {
      case 'title':
        cell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_COLOR } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        ws.getRow(rowNum).height = 36;
        break;
      case 'meta-bold':
        cell.font = { bold: true, size: 12 };
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
        ws.getRow(rowNum).height = 24;
        break;
      case 'meta':
        cell.font = { size: 11, color: { argb: GRAY_TEXT } };
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
        ws.getRow(rowNum).height = 22;
        break;
      case 'info':
        cell.font = { size: 10, color: { argb: GRAY_TEXT } };
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
        ws.getRow(rowNum).height = 22;
        break;
      case 'separator':
        ws.getRow(rowNum).height = 8;
        break;
    }
  });
  return rows.length;
}

/** 应用表头行样式 */
function applyHeaderRow(ws: ExcelJS.Worksheet, rowNum: number): void {
  const headerRow = ws.getRow(rowNum);
  headerRow.height = 28;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_BG } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });
}

/** 应用数据行样式（字体、边框、对齐、隔行变色） */
function applyDataRow(
  row: ExcelJS.Row,
  idx: number,
  wrapColumns: number[],
  verticalAlign: 'top' | 'middle' = 'top'
): void {
  row.height = 20;
  const isAlt = idx % 2 === 1;

  row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    cell.font = { size: 10 };
    cell.border = thinBorder;
    cell.alignment = { vertical: verticalAlign };

    if (wrapColumns.includes(colNumber)) {
      cell.alignment = { ...cell.alignment, wrapText: true, horizontal: 'left' };
    } else {
      cell.alignment = { ...cell.alignment, horizontal: 'center' };
    }

    if (isAlt) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
    }
  });
}

/** 获取条款的合规状态信息 */
function getStatusInfo(article: RegulationArticle): { text: string; fill: string } {
  return STATUS_MAP[getAssessmentStatus(article)];
}

function getMethodText(article: RegulationArticle): string {
  const status = getAssessmentStatus(article);
  if (status === 'unassessed') return '未判定';
  if (status === 'not_applicable') return '不涉及';
  return METHOD_MAP[article.judgmentMethod] || '方式未记录';
}

function statsFor(articles: RegulationArticle[]) {
  return calculateComplianceStats(articles);
}

function fileStats(file: RegulationFile, context?: ExcelGroundingContext) {
  const rows = context?.articles?.filter(article => article.regulationFileId === file.id);
  if (rows) return statsFor(rows);
  return {
    total: file.articleCount,
    compliant: file.compliantCount,
    nonCompliant: file.nonCompliantCount,
    notApplicable: file.notApplicableCount,
    unjudged: file.unjudgedCount,
    manualJudged: file.manualJudgedCount,
    autoJudged: file.autoJudgedCount,
    complianceRate: file.complianceRate,
    applicable: file.compliantCount + file.nonCompliantCount + file.unjudgedCount,
  };
}

function addAssessmentSummary(workbook: ExcelJS.Workbook, articles: RegulationArticle[]): void {
  const stats = statsFor(articles);
  const ws = workbook.addWorksheet('判定统计');
  ws.columns = [
    { header: '统计项目', key: 'label', width: 26 },
    { header: '数量/比例', key: 'value', width: 18 },
    { header: '口径', key: 'definition', width: 68 },
  ];
  const headerRow = 1;
  applyHeaderRow(ws, headerRow);
  const values = [
    ['条款总数', stats.total, '当前导出范围内的法规条款数'],
    ['合规', stats.compliant, 'assessment status = compliant'],
    ['不合规', stats.nonCompliant, 'assessment status = non_compliant'],
    ['不涉及', stats.notApplicable, 'assessment status = not_applicable'],
    ['未判定', stats.unjudged, 'assessment status = unassessed'],
    ['自动判定', stats.autoJudged, '仅统计已有最终四态评价且判定方式为 auto 的条款'],
    ['人工判定', stats.manualJudged, '仅统计已有最终四态评价且判定方式为 manual 的条款'],
    ['综合合规率', `${stats.complianceRate.toFixed(1)}%`, '合规数 ÷（合规 + 不合规 + 未判定）；不涉及不计入分母'],
  ];
  values.forEach((value, index) => applyDataRow(ws.addRow({ label: value[0], value: value[1], definition: value[2] }), index, [1, 3], 'middle'));
  setupWorksheetView(ws, headerRow, 3);
}

function addGroundingSheet(workbook: ExcelJS.Workbook, context?: ExcelGroundingContext): void {
  if (!context) return;
  const ws = workbook.addWorksheet('来源与AI建议');
  ws.columns = [
    { header: '记录类型', key: 'kind', width: 14 },
    { header: '目标条款ID', key: 'targetId', width: 38 },
    { header: '法规/条款', key: 'article', width: 32 },
    { header: '来源或日志ID', key: 'sourceId', width: 38 },
    { header: '来源位置/文件名', key: 'location', width: 34 },
    { header: 'SHA-256', key: 'hash', width: 66 },
    { header: '备注/候选建议', key: 'details', width: 64 },
    { header: '待补信息/附件说明', key: 'followUp', width: 56 },
    { header: '关联Evidence ID', key: 'evidenceIds', width: 78 },
  ];
  applyHeaderRow(ws, 1);
  let index = 0;
  for (const item of context.evidence) {
    ws.addRow({
      kind: '证据附件', targetId: item.articleId,
      article: `${item.regulationName} ${item.articleNumber}`,
      sourceId: item.id,
      location: item.fileName,
      hash: item.sha256,
      details: item.note?.trim() || '未填写人工事实备注',
      followUp: `字节数 ${item.byteSize}；登记时间 ${new Date(item.createdAt).toLocaleString('zh-CN')}；附件正文未读取`,
      evidenceIds: item.id,
    });
    applyDataRow(ws.getRow(index + 2), index++, [3, 5, 7, 8], 'top');
  }
  for (const suggestion of context.suggestions) {
    const citations = suggestion.citations.map(item =>
      `${item.regulationName} ${item.articleNumber}（${item.articleId}${item.sourceAnchor ? `；${item.sourceAnchor.kind === 'pdf' ? `PDF ${item.sourceAnchor.pageStart}-${item.sourceAnchor.pageEnd}页` : `DOCX ${item.sourceAnchor.paragraphStart}-${item.sourceAnchor.paragraphEnd}段`}` : ''}）`
    ).join('；') || '无可用条款引用';
    const candidate = suggestion.conclusion === true ? '候选：合规' : suggestion.conclusion === false ? '候选：不合规' : '无候选结论';
    const action = suggestion.userAction === 'accepted' ? '人工已采纳' : suggestion.userAction === 'overridden' ? '人工已覆盖' : suggestion.userAction === 'skipped' ? '人工已跳过' : '未处理，待人工复核';
    ws.addRow({
      kind: 'AI候选建议', targetId: suggestion.targetArticleId,
      article: `${suggestion.targetRegulationName} ${suggestion.targetArticleNumber}`,
      sourceId: suggestion.logId,
      location: citations,
      hash: suggestion.citations.map(item => `${item.articleId}: ${item.contentHash}`).join('\n') || '无可用引用哈希',
      details: `${candidate}；${action}；${suggestion.modelUsed}/${suggestion.modelId}；建议不等于最终评价；文本检索相关度不代表合规概率`,
      followUp: [...suggestion.missingInformation, ...suggestion.recommendedActions].join('；') || '无额外记录',
      evidenceIds: suggestion.evidenceIds.join(', ') || '无引用证据附件',
    });
    applyDataRow(ws.getRow(index + 2), index++, [3, 5, 7, 8], 'top');
  }
  if (index === 0) {
    ws.addRow({ kind: '说明', details: '本次范围没有已登记证据或结构化AI建议。AI建议不等于最终评价。' });
    applyDataRow(ws.getRow(2), 0, [7], 'top');
  }
  setupWorksheetView(ws, 1, 9);
}

/** 设置工作表视图（冻结窗格、自动筛选、默认行高） */
function setupWorksheetView(ws: ExcelJS.Worksheet, headerRow: number, columnCount: number): void {
  const endCol = colLetter(columnCount);
  ws.views = [{ state: 'frozen', ySplit: headerRow }];
  ws.autoFilter = { from: `A${headerRow}`, to: `${endCol}${headerRow}` };
  ws.properties.defaultRowHeight = 20;
}

/** 合并基础信息单元格（A-D 列）并设置加粗样式 */
function mergeAndStyleBasicInfo(
  ws: ExcelJS.Worksheet,
  firstRow: number,
  lastRow: number,
  alwaysStyle: boolean = false
): void {
  const shouldMerge = lastRow > firstRow;
  if (shouldMerge) {
    for (const col of ['A', 'B', 'C', 'D']) {
      ws.mergeCells(`${col}${firstRow}:${col}${lastRow}`);
    }
  }
  if (shouldMerge || alwaysStyle) {
    for (const col of ['A', 'B', 'C', 'D']) {
      const cell = ws.getCell(`${col}${firstRow}`);
      cell.font = { bold: true, size: 11 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
  }
}

// ===== 导出函数 =====

export async function generateExcelBuffer(
  regulationFile: RegulationFile,
  articles: RegulationArticle[],
  context?: ExcelGroundingContext,
): Promise<Buffer> {
  const workbook = createWorkbook();
  const sheetName = (regulationFile.regulationName || '条款导出').slice(0, 31);
  const ws = workbook.addWorksheet(sheetName);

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
    { header: '条款ID', key: 'articleId', width: 38 },
    { header: '来源位置', key: 'sourceAnchor', width: 26 },
  ];

  const stats = statsFor(articles);
  const metaCount = applyMetaRows(ws, [
    { text: '法规合规条款导出', style: 'title' },
    { text: `法规名称: ${regulationFile.regulationName || '未知'}`, style: 'meta-bold' },
    { text: `发布机构: ${regulationFile.publishOrg || '未知'}    发布日期: ${regulationFile.publishDate || '未知'}    生效日期: ${regulationFile.effectiveDate || '未知'}`, style: 'meta' },
    { text: `合规 ${stats.compliant} 项；不合规 ${stats.nonCompliant} 项；不涉及 ${stats.notApplicable} 项；未判定 ${stats.unjudged} 项；合规率 ${stats.complianceRate.toFixed(1)}%；自动 ${stats.autoJudged} 项；人工 ${stats.manualJudged} 项`, style: 'meta' },
    { text: `导出时间: ${new Date().toLocaleString('zh-CN')}`, style: 'info' },
    { style: 'separator' },
    { style: 'separator' },
  ], 13);
  const headerRowNum = metaCount + 1;

  applyHeaderRow(ws, headerRowNum);

  articles.forEach((article, idx) => {
    const statusInfo = getStatusInfo(article);

    const row = ws.addRow({
      articleNumber: article.articleNumber,
      content: article.content,
      status: statusInfo.text,
      method: getMethodText(article),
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
      articleId: article.id,
      sourceAnchor: formatSourceAnchor(article.sourceAnchor),
    });

    applyDataRow(row, idx, [2, 7, 8, 9, 13], 'top');

    // 状态列条件填充（col C = 3）
    const statusCell = row.getCell(3);
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };
  });

  setupWorksheetView(ws, headerRowNum, 13);
  addAssessmentSummary(workbook, articles);
  addGroundingSheet(workbook, context);
  return finalizeWorkbook(workbook);
}

// 法规清单导出（仅基本信息）
export async function generateInventoryExcel(files: RegulationFile[], context?: ExcelGroundingContext): Promise<Buffer> {
  const workbook = createWorkbook();
  const ws = workbook.addWorksheet('法规清单');

  ws.columns = [
    { header: '序号', key: 'index', width: 8 },
    { header: '法规名称', key: 'regulationName', width: 45 },
    { header: '发布机构', key: 'publishOrg', width: 20 },
    { header: '发布时间', key: 'publishDate', width: 15 },
    { header: '生效时间', key: 'effectiveDate', width: 15 },
    { header: '分类类别', key: 'categoryName', width: 15 },
    { header: '条款数', key: 'articleCount', width: 10 },
    { header: '合规', key: 'compliantCount', width: 10 },
    { header: '不合规', key: 'nonCompliantCount', width: 10 },
    { header: '不涉及', key: 'notApplicableCount', width: 10 },
    { header: '未判定', key: 'unjudgedCount', width: 10 },
    { header: '自动判定', key: 'autoJudgedCount', width: 11 },
    { header: '人工判定', key: 'manualJudgedCount', width: 11 },
    { header: '合规率', key: 'complianceRate', width: 10 },
  ];

  const metaCount = applyMetaRows(ws, [
    { text: '法规文件清单', style: 'title' },
    { text: `导出时间: ${new Date().toLocaleString('zh-CN')}    共 ${files.length} 项`, style: 'info' },
    { style: 'separator' },
  ], 14);
  const headerRowNum = metaCount + 1;

  applyHeaderRow(ws, headerRowNum);

  files.forEach((file, idx) => {
    const stats = fileStats(file, context);
    const row = ws.addRow({
      index: idx + 1,
      regulationName: file.regulationName || '未知',
      publishOrg: file.publishOrg || '-',
      publishDate: file.publishDate || '-',
      effectiveDate: file.effectiveDate || '-',
      categoryName: file.categoryName || '未分类',
      articleCount: stats.total,
      compliantCount: stats.compliant,
      nonCompliantCount: stats.nonCompliant,
      notApplicableCount: stats.notApplicable,
      unjudgedCount: stats.unjudged,
      autoJudgedCount: stats.autoJudged,
      manualJudgedCount: stats.manualJudged,
      complianceRate: `${stats.complianceRate.toFixed(1)}%`,
    });
    applyDataRow(row, idx, [2], 'middle');
  });

  setupWorksheetView(ws, headerRowNum, 14);
  if (context?.articles) addAssessmentSummary(workbook, context.articles);
  addGroundingSheet(workbook, context);
  return finalizeWorkbook(workbook);
}

// 法规条款合并导出（基本信息 + 条款内容，单表）
export async function generateFileWithClausesExcel(
  regulationFile: RegulationFile,
  articles: RegulationArticle[],
  context?: ExcelGroundingContext,
): Promise<Buffer> {
  const workbook = createWorkbook();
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
    { header: '条款ID', key: 'articleId', width: 38 },
    { header: '来源位置', key: 'sourceAnchor', width: 26 },
  ];

  const stats = statsFor(articles);
  const metaCount = applyMetaRows(ws, [
    { text: '法规文件与条款详情', style: 'title' },
    { text: `合规 ${stats.compliant} 项；不合规 ${stats.nonCompliant} 项；不涉及 ${stats.notApplicable} 项；未判定 ${stats.unjudged} 项；合规率 ${stats.complianceRate.toFixed(1)}%；自动 ${stats.autoJudged} 项；人工 ${stats.manualJudged} 项`, style: 'meta' },
    { text: `导出时间: ${new Date().toLocaleString('zh-CN')}`, style: 'info' },
    { style: 'separator' },
  ], 13);
  const headerRowNum = metaCount + 1;

  applyHeaderRow(ws, headerRowNum);

  // Data rows: each article gets its own row, basic info repeated
  articles.forEach((article, idx) => {
    const statusInfo = getStatusInfo(article);

    const row = ws.addRow({
      regName: regulationFile.regulationName || '未知',
      pubOrg: regulationFile.publishOrg || '-',
      pubDate: regulationFile.publishDate || '-',
      effDate: regulationFile.effectiveDate || '-',
      articleNumber: article.articleNumber,
      content: article.content,
      status: statusInfo.text,
      method: getMethodText(article),
      notes: article.notes || '',
      ncDescription: article.nonComplianceDetail?.description || '',
      ncRemediation: article.nonComplianceDetail?.remediationPlan || '',
      articleId: article.id,
      sourceAnchor: formatSourceAnchor(article.sourceAnchor),
    });

    applyDataRow(row, idx, [6, 9, 10, 11, 12, 13], 'top');

    // 状态列条件填充
    const statusCell = row.getCell(7);
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };
  });

  // 合并基础信息单元格（A-D）
  const firstDataRow = headerRowNum + 1;
  const lastDataRow = headerRowNum + articles.length;
  mergeAndStyleBasicInfo(ws, firstDataRow, lastDataRow, false);

  setupWorksheetView(ws, headerRowNum, 13);
  addAssessmentSummary(workbook, articles);
  addGroundingSheet(workbook, context);
  return finalizeWorkbook(workbook);
}

/**
 * 导出所有法规文件及其条款到单个工作表。
 * 左侧 A-D 为法规基础信息（合并），右侧 E-K 为条款详情。
 */
export async function generateAllFilesWithClausesExcel(
  files: { file: RegulationFile; articles: RegulationArticle[] }[],
  context?: ExcelGroundingContext,
): Promise<Buffer> {
  const workbook = createWorkbook();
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
    { header: '条款ID', key: 'articleId', width: 38 },
    { header: '来源位置', key: 'sourceAnchor', width: 26 },
  ];

  const allArticles = files.flatMap(item => item.articles);
  const stats = statsFor(allArticles);
  const metaCount = applyMetaRows(ws, [
    { text: '全部法规文件与条款导出', style: 'title' },
    { text: `合规 ${stats.compliant} 项；不合规 ${stats.nonCompliant} 项；不涉及 ${stats.notApplicable} 项；未判定 ${stats.unjudged} 项；合规率 ${stats.complianceRate.toFixed(1)}%；自动 ${stats.autoJudged} 项；人工 ${stats.manualJudged} 项`, style: 'meta' },
    { text: `导出时间: ${new Date().toLocaleString('zh-CN')}　　共 ${files.length} 部法规`, style: 'info' },
    { style: 'separator' },
  ], 13);
  const headerRowNum = metaCount + 1;

  applyHeaderRow(ws, headerRowNum);

  let currentRow = headerRowNum + 1;
  let globalIdx = 0;

  for (const { file, articles } of files) {
    if (articles.length === 0) continue;

    const firstRowOfFile = currentRow;

    for (const article of articles) {
      const statusInfo = getStatusInfo(article);

      const row = ws.addRow({
        regName: file.regulationName || '未知',
        pubOrg: file.publishOrg || '-',
        pubDate: file.publishDate || '-',
        effDate: file.effectiveDate || '-',
        articleNumber: article.articleNumber,
        content: article.content,
        status: statusInfo.text,
        method: getMethodText(article),
        notes: article.notes || '',
        ncDescription: article.nonComplianceDetail?.description || '',
        ncRemediation: article.nonComplianceDetail?.remediationPlan || '',
        articleId: article.id,
        sourceAnchor: formatSourceAnchor(article.sourceAnchor),
      });

      applyDataRow(row, globalIdx, [6, 9, 10, 11, 12, 13], 'top');

      const statusCell = row.getCell(7);
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusInfo.fill } };

      currentRow++;
      globalIdx++;
    }

    // 合并当前法规的基础信息单元格（A-D）
    const lastRowOfFile = currentRow - 1;
    mergeAndStyleBasicInfo(ws, firstRowOfFile, lastRowOfFile, true);
  }

  setupWorksheetView(ws, headerRowNum, 13);
  addAssessmentSummary(workbook, context?.articles || allArticles);
  addGroundingSheet(workbook, context);
  return finalizeWorkbook(workbook);
}

function formatSourceAnchor(anchor?: RegulationArticle['sourceAnchor']): string {
  if (!anchor) return '来源位置未记录';
  if (anchor.kind === 'pdf') {
    return anchor.pageStart === anchor.pageEnd ? `PDF 第 ${anchor.pageStart} 页` : `PDF 第 ${anchor.pageStart}-${anchor.pageEnd} 页`;
  }
  return anchor.paragraphStart === anchor.paragraphEnd ? `DOCX 第 ${anchor.paragraphStart} 段` : `DOCX 第 ${anchor.paragraphStart}-${anchor.paragraphEnd} 段`;
}
