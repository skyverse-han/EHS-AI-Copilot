import { readRiskExportSnapshot, riskLevels, type ControlRow } from './riskExportSnapshot';
import { workbook, table, buffer } from './excelTools';

function addSummary(
  output: ReturnType<typeof workbook>, data: ReturnType<typeof readRiskExportSnapshot>, companyId: string, detailCount: number,
) {
  table(output, '统计', ['项目', '值'], [
    ['企业', data.name],
    ['企业ID', companyId],
    ['导出时间', data.time],
    ['活动数量', data.activityCount],
    ['风险数量', data.risks.length],
    ['排查项数量', data.inspections.length],
    ['本表明细数量', detailCount],
    ...Object.entries(riskLevels).map(([key, label]) => [
      label, data.risks.filter(risk => risk.risk_level === key).length,
    ]),
    ['未分级', data.risks.filter(risk => !riskLevels[risk.risk_level]).length],
    ['评分规则', 'LEC D=L×E×C；D值和风险等级采用保存值。'],
  ]);
}

export async function generateRiskExcel(companyId: string): Promise<Buffer> {
  const data = readRiskExportSnapshot(companyId);
  const output = workbook();
  const controlsByRisk = new Map<number, ControlRow[]>();
  for (const control of data.controls) {
    const controls = controlsByRisk.get(control.risk_item_id) ?? [];
    controls.push(control);
    controlsByRisk.set(control.risk_item_id, controls);
  }
  table(output, '风险清单', [
    '风险ID', '活动ID', '作业活动', '危险源', '危险源类别', '事故类型', '评价方法', 'L', 'E', 'C',
    '实际D', '风险等级', '法规依据', '管控措施', '责任岗位', '矩阵可能性', '矩阵严重性', '矩阵等级',
  ], data.risks.map(risk => {
    const controls = controlsByRisk.get(risk.id) ?? [];
    return [
      risk.id, risk.activity_id, risk.activity_name, risk.hazard_source, risk.hazard_category, risk.accident_type,
      risk.eval_method, risk.lec_l ?? '', risk.lec_e ?? '', risk.lec_c ?? '', risk.lec_d ?? '',
      riskLevels[risk.risk_level] ?? '未分级', risk.legal_basis ?? '',
      controls.map(control => control.content).join('\n'),
      controls.map(control => control.responsible_role ?? '').join('\n'),
      risk.matrix_likelihood ?? '', risk.matrix_severity ?? '', risk.matrix_level ?? '',
    ];
  }));
  addSummary(output, data, companyId, data.risks.length);
  return buffer(output);
}

export async function generateInspectionExcel(companyId: string): Promise<Buffer> {
  const data = readRiskExportSnapshot(companyId);
  const output = workbook();
  table(output, '隐患排查表', [
    '排查项ID', '风险ID', '活动ID', '作业活动', '危险源', '检查内容', '检查标准', '检查方式',
    '频率', '管控层级', '责任岗位',
  ], data.inspections.map(item => [
    item.id, item.risk_item_id, item.activity_id, item.activity_name, item.hazard_source,
    item.content, item.standard, item.method ?? '', item.frequency, item.control_level, item.responsible_role ?? '',
  ]));
  addSummary(output, data, companyId, data.inspections.length);
  return buffer(output);
}
