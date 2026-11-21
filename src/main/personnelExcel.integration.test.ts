import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeDB } from '../db/database';
import { initDatabase } from '../db/init';
import {
  createWorkPermit, createWorkType, getPersonnelExcelSnapshot, transitionWorkPermitLifecycle, validateCertificates,
} from '../db/workPermits';
import { PERSONNEL_HEADERS, workbook, table, buffer } from './excelTools';
import { generatePersonnelExcel, importPersonnelExcel } from './personnelExcel';
import { companySessionGate } from './sessionGate';

const companyId = 'company-a';
const certificateRow = ['测试人员', '0001', '01234', '负责人', '测试动火', '0007', '2024-02-29', '2028-02-29', '测试机关'];
let directory: string;
let permitId: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'c2a-personnel-sqlite-'));
  initDatabase(directory);
  companySessionGate.initialize(companyId, 1);
  const workType = createWorkType({ name: '测试动火', category: 'custom' });
  permitId = createWorkPermit({
    workTypeId: workType.id, workLocation: '测试车间', workContent: '测试工作内容', applicantName: '测试申请人',
    workStartTime: new Date(2026, 10, 11, 10).getTime(), workEndTime: new Date(2026, 10, 11, 12).getTime(),
    companyId,
  }).id;
});

afterEach(async () => {
  companySessionGate.initialize(null);
  closeDB();
  await fs.rm(directory, { recursive: true, force: true });
});

function readPermit() {
  return getPersonnelExcelSnapshot(companyId, permitId);
}

async function input(rows: ExcelJS.CellValue[][]) {
  const output = workbook();
  table(output, '人员与资质', PERSONNEL_HEADERS, rows);
  const filePath = path.join(directory, 'input.xlsx');
  await fs.writeFile(filePath, await buffer(output));
  return filePath;
}

describe('人员 XLSX 与实际 SQLite', () => {
  it('多证合并、重复幂等、持久资质检查和导出重开', async () => {
    const initial = readPermit();
    const second = [...certificateRow];
    second[4] = '另一资质';
    second[5] = '0008';
    const filePath = await input([certificateRow, second, certificateRow]);
    await expect(importPersonnelExcel(companyId, permitId, filePath)).resolves.toEqual({
      addedPersonnel: 1, addedCertificates: 2, skippedDuplicates: 3,
    });
    closeDB();
    const stored = readPermit();
    expect(stored.revision).toBe(initial.revision + 1);
    expect(stored.events).toHaveLength(initial.events.length + 1);
    expect(stored.personnel).toEqual([expect.objectContaining({
      name: '测试人员', employeeId: '0001', phone: '01234', role: '负责人',
      certificates: expect.arrayContaining([expect.objectContaining({
        certificateNumber: '0007',
        issueDate: new Date(2024, 1, 29).getTime(),
        expiryDate: new Date(2028, 1, 29).getTime(),
      })]),
    })]);
    expect(validateCertificates(permitId, companyId).valid).toBe(true);
    await expect(importPersonnelExcel(companyId, permitId, filePath)).resolves.toEqual({
      addedPersonnel: 0, addedCertificates: 0, skippedDuplicates: 6,
    });
    expect(readPermit().revision).toBe(stored.revision);

    const exported = await generatePersonnelExcel(companyId, permitId);
    const output = new ExcelJS.Workbook();
    await output.xlsx.load(exported as unknown as Parameters<typeof output.xlsx.load>[0]);
    const sheet = output.getWorksheet('人员与资质')!;
    const rows = [sheet.getRow(2).values, sheet.getRow(3).values];
    expect(rows).toEqual(expect.arrayContaining([[undefined, ...certificateRow], [undefined, ...second]]));
    const reimportPath = path.join(directory, 'reimport.xlsx');
    await fs.writeFile(reimportPath, exported);
    await expect(importPersonnelExcel(companyId, permitId, reimportPath)).resolves.toEqual({
      addedPersonnel: 0, addedCertificates: 0, skippedDuplicates: 4,
    });
  });

  it('真实行号标明证书冲突，整批人员与证书写入回滚', async () => {
    const filePath = await input([certificateRow]);
    await importPersonnelExcel(companyId, permitId, filePath);
    const before = readPermit();
    const other = ['新人员', '0002', '01235', '监护人', '测试动火', '0010', '2024-02-29', '2028-02-29', '测试机关'];
    const conflicting = [...certificateRow];
    conflicting[7] = '2029-02-28';
    await expect(importPersonnelExcel(companyId, permitId, await input([other, [], conflicting])))
      .rejects.toThrow(/第4行证书.*冲突/);
    expect(readPermit()).toEqual(before);
  });

  it('限制异企业和正式提交后的导入', async () => {
    const filePath = await input([certificateRow]);
    await importPersonnelExcel(companyId, permitId, filePath);
    const permit = readPermit();
    transitionWorkPermitLifecycle({
      id: permitId, expectedRevision: permit.revision, action: 'submit', actor: '测试申请人', note: '测试提交',
    }, companyId);
    await expect(importPersonnelExcel(companyId, permitId, filePath)).rejects.toThrow('仅草稿');
    expect(readPermit().status).toBe('submitted');

    companySessionGate.initialize('company-b', 2);
    await expect(importPersonnelExcel('company-b', permitId, filePath)).rejects.toThrow('当前企业作业申请不存在');
    await expect(generatePersonnelExcel('company-b', permitId)).rejects.toThrow('当前企业作业申请不存在');
  });
});
