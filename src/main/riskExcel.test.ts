import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../db/init';
import { closeDB, getDB } from '../db/database';
import { companySessionGate } from './sessionGate';
import { generateInspectionExcel, generateRiskExcel } from './riskExcel';

vi.mock('./configManager', () => ({ getActiveCompany: () => ({ id: 'company-a', name: '测试企业甲' }) }));

const companyId = 'company-a';
let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'c2a-risk-xlsx-'));
  initDatabase(directory);
  companySessionGate.initialize(companyId, 1);
});

afterEach(async () => {
  companySessionGate.initialize(null);
  closeDB();
  await fs.rm(directory, { recursive: true, force: true });
});

async function open(data: Buffer) {
  const result = new ExcelJS.Workbook();
  await result.xlsx.load(data as unknown as Parameters<typeof result.xlsx.load>[0]);
  return result;
}

function readSummary(output: ExcelJS.Workbook) {
  const summary: Record<string, ExcelJS.CellValue> = {};
  output.getWorksheet('统计')!.eachRow((row, rowNumber) => {
    if (rowNumber > 1) summary[String(row.getCell(1).value)] = row.getCell(2).value;
  });
  return summary;
}

function seed() {
  getDB().exec(`
    INSERT INTO companies (id, name, created_at, updated_at)
    VALUES ('company-a', '测试企业甲', 1, 1), ('company-b', '测试企业乙', 1, 1);
    INSERT INTO dp_activities (id, company_id, name, activity_type)
    VALUES (1, 'company-a', '设备巡检', 'regular'), (2, 'company-a', '紧急维修', 'emergency'),
           (3, 'company-b', '他企业活动', 'regular'), (4, 'company-a', '待辨识活动', 'regular');
    INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type,
                               eval_method, lec_l, lec_e, lec_c, lec_d, risk_level, legal_basis,
                               matrix_likelihood, matrix_severity, matrix_level)
    VALUES (10, 1, 'company-a', '高温', 'energy', '灼伤', 'lec', 0, 2, 4, 0, 'blue', '现场规程', NULL, NULL, NULL),
           (20, 2, 'company-a', '带电部件', 'energy', '触电', 'matrix', NULL, NULL, NULL, NULL, 'red', NULL, '可能', '严重', '高'),
           (30, 3, 'company-b', '他企业风险', 'material', '中毒', 'lec', 1, 2, 3, 6, 'orange', NULL, NULL, NULL, NULL),
           (40, 3, 'company-a', '错误关联的活动', 'energy', '灼伤', 'lec', 1, 2, 3, 6, 'yellow', NULL, NULL, NULL, NULL);
    INSERT INTO dp_control_measures (id, risk_item_id, hierarchy, control_level, content, responsible_role)
    VALUES (100, 10, 'engineering', 'post', '设置隔离', '巡检员'),
           (101, 10, 'administrative', 'team', '张贴警示', '班长'),
           (102, 30, 'engineering', 'post', '他企业措施', '他企业岗位');
    INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role)
    VALUES (200, 10, 'company-a', 'daily', 'post', '检查隔离', '完整', '目视', '巡检员'),
           (201, 20, 'company-a', 'monthly', 'team', '检查断电', '无电压', '实测', '电工'),
           (202, 30, 'company-b', 'weekly', 'post', '他企业排查项', '正常', NULL, NULL),
           (203, 30, 'company-a', 'daily', 'post', '错误关联的风险', '正常', NULL, NULL),
           (204, 10, 'company-b', 'daily', 'post', '他企业关联本企业风险', '正常', NULL, NULL);
  `);
}

describe('风险与排查 XLSX 的 SQLite 集成', () => {
  it('同企业多活动完整导出，隔离异企与跨企业异常关联，保留 LEC 零值', async () => {
    seed();
    const risk = await open(await generateRiskExcel(companyId));
    const riskSheet = risk.getWorksheet('风险清单')!;
    expect(riskSheet.rowCount).toBe(3);
    expect(riskSheet.getRow(2).values).toEqual([
      undefined, 10, 1, '设备巡检', '高温', 'energy', '灼伤', 'lec', 0, 2, 4, 0,
      '低风险', '现场规程', '设置隔离\n张贴警示', '巡检员\n班长', '', '', '',
    ]);
    expect(riskSheet.getRow(3).values).toEqual([
      undefined, 20, 2, '紧急维修', '带电部件', 'energy', '触电', 'matrix', '', '', '', '',
      '重大风险', '', '', '', '可能', '严重', '高',
    ]);
    const riskSummary = readSummary(risk);
    expect(riskSummary).toMatchObject({
      企业: '测试企业甲', 企业ID: companyId, 活动数量: 3, 风险数量: 2, 排查项数量: 2, 本表明细数量: 2,
      重大风险: 1, 较大风险: 0, 一般风险: 0, 低风险: 1, 未分级: 0,
    });
    expect(Number.isFinite(Date.parse(String(riskSummary.导出时间)))).toBe(true);

    const inspection = await open(await generateInspectionExcel(companyId));
    const sheet = inspection.getWorksheet('隐患排查表')!;
    expect(sheet.rowCount).toBe(3);
    expect(sheet.getRow(2).values).toEqual([
      undefined, 200, 10, 1, '设备巡检', '高温', '检查隔离', '完整', '目视', 'daily', 'post', '巡检员',
    ]);
    expect(sheet.getRow(3).values).toEqual([
      undefined, 201, 20, 2, '紧急维修', '带电部件', '检查断电', '无电压', '实测', 'monthly', 'team', '电工',
    ]);
    expect(readSummary(inspection)).toMatchObject({
      企业ID: companyId, 活动数量: 3, 风险数量: 2, 排查项数量: 2, 本表明细数量: 2,
    });
  });

  it('空企业导出真实表头和零统计，拒绝异企业会话', async () => {
    const risk = await open(await generateRiskExcel(companyId));
    const inspection = await open(await generateInspectionExcel(companyId));
    const riskSheet = risk.getWorksheet('风险清单')!;
    const inspectionSheet = inspection.getWorksheet('隐患排查表')!;
    expect(riskSheet.rowCount).toBe(1);
    expect(riskSheet.getRow(1).values).toEqual([
      undefined, '风险ID', '活动ID', '作业活动', '危险源', '危险源类别', '事故类型', '评价方法', 'L', 'E', 'C',
      '实际D', '风险等级', '法规依据', '管控措施', '责任岗位', '矩阵可能性', '矩阵严重性', '矩阵等级',
    ]);
    expect(inspectionSheet.rowCount).toBe(1);
    expect(inspectionSheet.getRow(1).values).toEqual([
      undefined, '排查项ID', '风险ID', '活动ID', '作业活动', '危险源', '检查内容', '检查标准', '检查方式',
      '频率', '管控层级', '责任岗位',
    ]);
    for (const output of [risk, inspection]) {
      expect(readSummary(output)).toMatchObject({
        活动数量: 0, 风险数量: 0, 排查项数量: 0, 本表明细数量: 0,
        重大风险: 0, 较大风险: 0, 一般风险: 0, 低风险: 0, 未分级: 0,
      });
    }
    await expect(generateRiskExcel('company-b')).rejects.toThrow('企业会话');
    await expect(generateInspectionExcel('company-b')).rejects.toThrow('企业会话');
  });
});
