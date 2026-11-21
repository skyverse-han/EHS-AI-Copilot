import { getPersonnelExcelSnapshot, importPersonnelRows } from '../db/workPermits';
import type { PersonnelImportRow } from '../db/workPermits';
import { companySessionGate } from './sessionGate';
import {
  PERSONNEL_HEADERS, workbook, table, buffer, readPersonnelWorkbook, textCell, dateCell, localDateText,
} from './excelTools';

const PERSONNEL_SHEET = '人员与资质';
const MAX_DATA_ROWS = 5000;

export async function importPersonnelExcel(
  companyId: string,
  permitId: string,
  filePath: string,
  assertCurrentRequest?: () => void,
) {
  const session = companySessionGate.getSession();
  if (session.companyId !== companyId) throw new Error('企业会话已改变');
  const permit = getPersonnelExcelSnapshot(companyId, permitId);
  if (!['draft', 'rejected'].includes(permit.status)) throw new Error('仅草稿或驳回状态可导入');

  const input = await readPersonnelWorkbook(filePath);
  const sheet = input.getWorksheet(PERSONNEL_SHEET);
  if (!sheet) throw new Error(`缺少工作表：${PERSONNEL_SHEET}`);
  PERSONNEL_HEADERS.forEach((header, index) => {
    if (sheet.getRow(1).getCell(index + 1).value !== header) {
      throw new Error(`第1行 ${header}：表头不匹配`);
    }
  });
  if (sheet.rowCount > MAX_DATA_ROWS + 1 || sheet.columnCount > PERSONNEL_HEADERS.length) {
    throw new Error('仅支持9列、5000数据行');
  }

  const rows: PersonnelImportRow[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const text = (column: number) => textCell(row.getCell(column), rowNumber, PERSONNEL_HEADERS[column - 1]);
    const name = text(1);
    const employeeId = text(2);
    const phone = text(3);
    const role = text(4);
    const certificateType = text(5);
    const certificateNumber = text(6);
    const issueDate = dateCell(row.getCell(7), rowNumber, PERSONNEL_HEADERS[6]);
    const expiryDate = dateCell(row.getCell(8), rowNumber, PERSONNEL_HEADERS[7]);
    const issuingAuthority = text(9);
    const hasCertificate = Boolean(certificateType || certificateNumber || issuingAuthority)
      || issueDate !== undefined || expiryDate !== undefined;

    if (!name && !employeeId && !phone && !role && !hasCertificate) return;
    if (!name) throw new Error(`第${rowNumber}行 姓名：必填`);
    if (role !== '负责人' && role !== '监护人' && role !== '作业人员') {
      throw new Error(`第${rowNumber}行 角色：请选择负责人、监护人或作业人员`);
    }

    const certificates: PersonnelImportRow['certificates'] = [];
    if (hasCertificate) {
      if (!certificateType) throw new Error(`第${rowNumber}行 证书类型：必填`);
      if (!certificateNumber) throw new Error(`第${rowNumber}行 证书编号：必填`);
      if (issueDate === undefined) throw new Error(`第${rowNumber}行 发证日期：必填`);
      if (expiryDate === undefined) throw new Error(`第${rowNumber}行 到期日期：必填`);
      if (issueDate > expiryDate) throw new Error(`第${rowNumber}行 到期日期：不得早于发证日期`);
      certificates.push({ certificateType, certificateNumber, issueDate, expiryDate, issuingAuthority });
    }
    rows.push({ name, employeeId, phone, role, certificates, rowNumber });
  });
  if (rows.length === 0) throw new Error('没有有效人员数据行');

  const current = companySessionGate.getSession();
  if (current.companyId !== companyId || current.revision !== session.revision) {
    throw new Error('企业会话已改变，请重新导入');
  }
  assertCurrentRequest?.();
  return importPersonnelRows(companyId, permitId, permit.revision, rows);
}

export async function generatePersonnelExcel(companyId: string, permitId: string): Promise<Buffer> {
  if (companySessionGate.getSession().companyId !== companyId) throw new Error('企业会话已改变');
  const permit = getPersonnelExcelSnapshot(companyId, permitId);
  const output = workbook();
  const rows = (permit.personnel ?? []).flatMap(person => {
    const certificates = person.certificates?.length ? person.certificates : [null];
    return certificates.map(certificate => [
      person.name, person.employeeId ?? '', person.phone ?? '', person.role,
      certificate?.certificateType ?? '', certificate?.certificateNumber ?? '',
      localDateText(certificate?.issueDate), localDateText(certificate?.expiryDate),
      certificate?.issuingAuthority ?? '',
    ]);
  });
  const sheet = table(output, PERSONNEL_SHEET, PERSONNEL_HEADERS, rows);
  sheet.columns.forEach(column => { column.numFmt = '@'; });
  table(output, '来源', ['项目', '值'], [
    ['企业ID', companyId], ['作业票ID', permitId], ['版本', permit.revision], ['导出时间', new Date().toISOString()],
  ]);
  return buffer(output);
}
