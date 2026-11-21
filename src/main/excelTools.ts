import ExcelJS from 'exceljs';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'path';
import { inflateRawSync } from 'zlib';

const MAX_XLSX_SIZE = 20 * 1024 * 1024;
const MAX_ENTRY_SIZE = 30 * 1024 * 1024;
const MAX_ARCHIVE_SIZE = 100 * 1024 * 1024;
const MAX_SHEET_ROWS = 5001;
const MAX_WORKBOOK_CELLS = 100_000;

// 使用 ExcelJS 自己解析工作表时所用的 saxes 版本。
const { SaxesParser } = createRequire(require.resolve('exceljs'))('saxes') as typeof import('saxes');

export const PERSONNEL_HEADERS = ['姓名', '工号', '电话', '角色', '证书类型', '证书编号', '发证日期', '到期日期', '发证机关'];
export function table(w: ExcelJS.Workbook, name: string, headers: string[], rows: ExcelJS.CellValue[][]) {
  const s = w.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  s.columns = headers.map(h => ({ header: h, width: Math.min(45, Math.max(18, h.length * 2 + 6)) }));
  rows.forEach(row => s.addRow(row));
  s.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  s.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD97757' } };
  s.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, s.rowCount), column: headers.length } };
  return s;
}
export function workbook() {
  const output = new ExcelJS.Workbook();
  output.creator = 'ComplianceVault';
  output.created = new Date();
  return output;
}

export async function buffer(w: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await w.xlsx.writeBuffer());
}

function invalidSheet(): never {
  throw new Error('无效的XLSX工作表结构');
}

function boundedIndex(value: string, max: number): number {
  if (!/^[1-9]\d*$/.test(value ?? '')) invalidSheet();
  const index = Number(value);
  if (index > max) throw new Error('工作表仅支持9列、5000数据行和1行表头');
  return index;
}

function cellAddress(value: string, allowAbsolute = false) {
  const match = (allowAbsolute ? /^\$?([A-Z]+)\$?(\d+)$/ : /^([A-Z]+)(\d+)$/).exec(value ?? '');
  if (!match) invalidSheet();
  const column = match[1].length === 1 ? match[1].charCodeAt(0) - 64 : 26;
  return { column: boundedIndex(String(column), PERSONNEL_HEADERS.length), row: boundedIndex(match[2], MAX_SHEET_ROWS) };
}

function rangeArea(value: string) {
  const endpoints = value?.split(':', 3);
  if (!endpoints?.length || endpoints.length > 2) invalidSheet();
  const start = cellAddress(endpoints[0], true);
  const end = endpoints.length === 2 ? cellAddress(endpoints[1], true) : start;
  if (start.column > end.column || start.row > end.row) invalidSheet();
  return (end.column - start.column + 1) * (end.row - start.row + 1);
}

function validateWorksheetXml(data: Buffer, countCells: (count: number) => void) {
  const parser = new SaxesParser();
  const tags: string[] = [];
  let lastRow = 0;
  let lastCellColumn = 0;
  let lastColumnDefinition = 0;
  let seenSheetData = false;
  let extendedRange: string | undefined;

  function checkRanges(value: string, expanded: boolean) {
    if (!value?.trim()) invalidSheet();
    for (const [range] of value.matchAll(/\S+/g)) {
      const area = rangeArea(range);
      // ExcelJS 会把每条数据验证范围展开成独立的单元格地址。
      if (expanded) countCells(area);
    }
  }

  parser.on('error', invalidSheet);
  parser.on('doctype', invalidSheet);
  parser.on('opentag', ({ name, attributes }) => {
    const parent = tags.at(-1);
    if (tags.length >= 64 || (!parent && name !== 'worksheet') || (parent && name === 'worksheet')) invalidSheet();
    switch (name) {
      case 'mergeCells':
      case 'mergeCell':
        throw new Error('人员工作簿不支持合并单元格');
      case 'sheetData':
        if (seenSheetData || parent !== 'worksheet') invalidSheet();
        seenSheetData = true;
        break;
      case 'row': {
        if (parent !== 'sheetData') invalidSheet();
        const row = boundedIndex(attributes.r, MAX_SHEET_ROWS);
        if (row <= lastRow) invalidSheet();
        lastRow = row;
        lastCellColumn = 0;
        if (attributes.spans !== undefined) {
          if (!attributes.spans.trim()) invalidSheet();
          for (const [span] of attributes.spans.matchAll(/\S+/g)) {
            const match = /^(\d+):(\d+)$/.exec(span);
            if (!match) invalidSheet();
            const first = boundedIndex(match[1], PERSONNEL_HEADERS.length);
            if (first > boundedIndex(match[2], PERSONNEL_HEADERS.length)) invalidSheet();
          }
        }
        break;
      }
      case 'c': {
        if (parent !== 'row') invalidSheet();
        const { column, row } = cellAddress(attributes.r);
        if (row !== lastRow || column <= lastCellColumn) invalidSheet();
        lastCellColumn = column;
        countCells(1);
        break;
      }
      case 'cols':
        if (parent !== 'worksheet') invalidSheet();
        break;
      case 'col': {
        if (parent !== 'cols') invalidSheet();
        const first = boundedIndex(attributes.min, PERSONNEL_HEADERS.length);
        const last = boundedIndex(attributes.max, PERSONNEL_HEADERS.length);
        if (first > last || first <= lastColumnDefinition) invalidSheet();
        lastColumnDefinition = last;
        break;
      }
      case 'dimension':
      case 'autoFilter':
      case 'hyperlink':
        rangeArea(attributes.ref);
        break;
      case 'xm:sqref':
        if (extendedRange !== undefined) invalidSheet();
        extendedRange = '';
        break;
      case 'f':
        if (attributes.ref !== undefined) rangeArea(attributes.ref);
        break;
    }
    if (name === 'dataValidation' || name === 'conditionalFormatting' || attributes.sqref !== undefined) {
      checkRanges(attributes.sqref, name === 'dataValidation');
    }
    tags.push(name);
  });
  parser.on('text', value => {
    if (extendedRange === undefined) return;
    if (tags.at(-1) !== 'xm:sqref' || extendedRange.length + value.length > MAX_WORKBOOK_CELLS) invalidSheet();
    extendedRange += value;
  });
  parser.on('closetag', ({ name }) => {
    if (name === 'xm:sqref') {
      checkRanges(extendedRange, false);
      extendedRange = undefined;
    }
    tags.pop();
  });
  parser.write(data.toString('utf8')).close();
  if (!seenSheetData) invalidSheet();
}

function validateWorkbookNames(data: Buffer, countCells: (count: number) => void) {
  const parser = new SaxesParser();
  const invalidName = () => { throw new Error('无效的XLSX名称范围'); };
  let range: string | undefined;
  parser.on('error', invalidName);
  parser.on('doctype', invalidName);
  parser.on('opentag', ({ name, attributes }) => {
    if (range !== undefined) invalidName();
    if (name !== 'definedName') return;
    // Excel 保存自动筛选时会写入这个内置名称。自定义名称无需在人员导入中展开。
    if (attributes.name !== '_xlnm._FilterDatabase') throw new Error('人员工作簿不支持自定义名称或打印范围');
    range = '';
  });
  parser.on('text', value => {
    if (range === undefined) return;
    if (range.length + value.length > 128) invalidName();
    range += value;
  });
  parser.on('closetag', ({ name }) => {
    if (name !== 'definedName') return;
    const match = /^(?:'(?:[^'[\]!]|'')+'|[^'[\]!,\s]+)!(.+)$/.exec(range ?? '');
    if (!match) invalidName();
    countCells(rangeArea(match[1]));
    range = undefined;
  });
  parser.write(data.toString('utf8')).close();
}

/** Inspect the central directory before ExcelJS inflates anything. No ZIP64, encryption or hidden external links. */
export function validateXlsxArchive(b: Buffer) {
  if (b.length > MAX_XLSX_SIZE) throw new Error('Excel文件超过20MB');
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('无效XLSX ZIP目录');
  const count = b.readUInt16LE(end + 10);
  const size = b.readUInt32LE(end + 12);
  const offset = b.readUInt32LE(end + 16);
  const commentLength = b.readUInt16LE(end + 20);
  if (count === 0 || count > 2000 || offset + size !== end || end + 22 + commentLength !== b.length
      || b.readUInt16LE(end + 4) || b.readUInt16LE(end + 6) || b.readUInt16LE(end + 8) !== count) {
    throw new Error('不支持的ZIP目录');
  }
  let p = offset;
  let total = 0;
  let cells = 0;
  const countCells = (count: number) => {
    cells += count;
    if (cells > MAX_WORKBOOK_CELLS) throw new Error('XLSX单元格资源上限');
  };
  const names = new Set<string>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > end || b.readUInt32LE(p) !== 0x02014b50) throw new Error('无效ZIP目录');
    const flags = b.readUInt16LE(p + 8);
    const method = b.readUInt16LE(p + 10);
    const packed = b.readUInt32LE(p + 20);
    const unpacked = b.readUInt32LE(p + 24);
    const nameLength = b.readUInt16LE(p + 28);
    const extraLength = b.readUInt16LE(p + 30);
    const entryCommentLength = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const next = p + 46 + nameLength + extraLength + entryCommentLength;
    if (nameLength === 0 || next > end || local + 30 > offset || b.readUInt32LE(local) !== 0x04034b50) {
      throw new Error('无效ZIP数据');
    }
    const nameBytes = b.subarray(p + 46, p + 46 + nameLength);
    const entryPath = nameBytes.toString('utf8');
    const name = entryPath.toLowerCase();
    total += unpacked;
    if (total > MAX_ARCHIVE_SIZE || unpacked > MAX_ENTRY_SIZE || flags & 1 || ![0, 8].includes(method)
        || name.includes('externallinks') || name.includes('..') || name.includes('\\')
        || name.startsWith('/') || name.includes('//') || name.split('/').includes('.') || names.has(name)) {
      throw new Error('XLSX资源上限或外部引用不受支持');
    }
    names.add(name);
    // JSZip 可使用中央目录中的 Unicode 路径别名替换原名，检查前拒绝这类歧义。
    const extraEnd = next - entryCommentLength;
    for (let extra = extraEnd - extraLength; extra < extraEnd;) {
      if (extra + 4 > extraEnd) throw new Error('无效ZIP扩展字段');
      const id = b.readUInt16LE(extra);
      extra += 4 + b.readUInt16LE(extra + 2);
      if (extra > extraEnd || id === 0x0001 || (id === 0x7075 && !(flags & 0x0800))) {
        throw new Error('不支持的ZIP扩展字段');
      }
    }
    const localNameStart = local + 30;
    const localNameLength = b.readUInt16LE(local + 26);
    const start = localNameStart + localNameLength + b.readUInt16LE(local + 28);
    if (start + packed > offset || !b.subarray(localNameStart, localNameStart + localNameLength).equals(nameBytes)) {
      throw new Error('无效ZIP数据');
    }
    const raw = b.subarray(start, start + packed);
    const decoded = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.min(unpacked + 1, MAX_ENTRY_SIZE) }) : raw;
    if (decoded.length !== unpacked) throw new Error('ZIP解压规模不一致');
    if (name.endsWith('.rels') && /TargetMode\s*=\s*["']External["']/i.test(decoded.toString())) throw new Error('不支持外部引用');
    if (entryPath === 'xl/workbook.xml') validateWorkbookNames(decoded, countCells);
    // 与 ExcelJS xlsx.load 的匹配规则一致，包含所有可能进入工作表解析器的条目。
    if (!entryPath.endsWith('/') && /xl\/worksheets\/sheet\d+[.]xml/.test(entryPath)) validateWorksheetXml(decoded, countCells);
    p = next;
  }
  if (p !== offset + size) throw new Error('ZIP目录长度不一致');
}
export async function readPersonnelWorkbook(filePath: string) {
  if (path.extname(filePath).toLowerCase() !== '.xlsx') throw new Error('仅支持xlsx文件');
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error('请选择有效的xlsx文件');
  if (stat.size > MAX_XLSX_SIZE) throw new Error('Excel文件超过20MB');
  const chunks: Buffer[] = [];
  // end 包含最后一个字节，文件在读取期间增长时也最多读取上限加一个字节。
  for await (const chunk of createReadStream(filePath, { end: MAX_XLSX_SIZE })) chunks.push(chunk);
  const data = Buffer.concat(chunks);
  validateXlsxArchive(data);
  const input = new ExcelJS.Workbook();
  await input.xlsx.load(data as unknown as Parameters<typeof input.xlsx.load>[0]);
  return input;
}
export function textCell(cell: ExcelJS.Cell, row: number, field: string): string {
  const v = cell.value;
  if (v == null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`第${row}行 ${field}：不支持公式、富文本或非文本数据`);
  return String(v).trim();
}
export function dateCell(cell: ExcelJS.Cell, row: number, field: string): number | undefined {
  const value = cell.value;
  if (value == null || value === '') return undefined;
  // ExcelJS 按 UTC 解码 Excel 日期序号，业务日期按本地自然日保存。
  const dateText = value instanceof Date && Number.isFinite(value.getTime())
    ? value.toISOString().split('T')[0]
    : textCell(cell, row, field);
  if (dateText === '') return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (match && Number(match[1]) >= 1900) {
    const date = new Date(`${dateText}T00:00:00`);
    if (localDateText(date.getTime()) === dateText) return date.getTime();
  }
  throw new Error(`第${row}行 ${field}：需要有效YYYY-MM-DD日期`);
}

export function localDateText(timestamp: number | null | undefined): string {
  if (timestamp == null || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
