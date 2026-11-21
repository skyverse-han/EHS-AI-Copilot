import { getDB } from '../db/database';
import { getActiveCompany } from './configManager';
import { companySessionGate } from './sessionGate';

export const riskLevels = { red: '重大风险', orange: '较大风险', yellow: '一般风险', blue: '低风险' };

interface RiskRow {
  id: number;
  activity_id: number;
  activity_name: string;
  hazard_source: string;
  hazard_category: string;
  accident_type: string;
  eval_method: string;
  lec_l: number | null;
  lec_e: number | null;
  lec_c: number | null;
  lec_d: number | null;
  risk_level: keyof typeof riskLevels | null;
  legal_basis: string | null;
  matrix_likelihood: string | null;
  matrix_severity: string | null;
  matrix_level: string | null;
}

interface InspectionRow {
  id: number;
  risk_item_id: number;
  activity_id: number;
  activity_name: string;
  hazard_source: string;
  content: string;
  standard: string;
  method: string | null;
  frequency: string;
  control_level: string;
  responsible_role: string | null;
}

export interface ControlRow {
  id: number;
  risk_item_id: number;
  hierarchy: string;
  control_level: string;
  content: string;
  responsible_role: string | null;
}

interface SnapshotLimits {
  maxRows: number;
  maxTextBytes: number;
  errorMessage: string;
}

interface RiskExportSnapshot {
  activityCount: number;
  risks: RiskRow[];
  inspections: InspectionRow[];
  controls: ControlRow[];
  name: string;
  time: string;
}

export function readRiskExportSnapshot(companyId: string, limits?: SnapshotLimits): RiskExportSnapshot {
  if (!companyId || companySessionGate.getSession().companyId !== companyId) {
    throw new Error('企业会话已改变');
  }
  const db = getDB();
  return db.transaction((): RiskExportSnapshot => {
    let rowCount = 0;
    let textBytes = 0;
    function readRows<T>(sql: string): T[] {
      const statement = db.prepare<[string], T>(sql);
      if (!limits) return statement.all(companyId);
      const rows: T[] = [];
      for (const row of statement.iterate(companyId)) {
        rowCount++;
        for (const field of Object.values(row)) {
          if (typeof field === 'string') textBytes += Buffer.byteLength(field, 'utf8');
        }
        if (rowCount > limits.maxRows || textBytes > limits.maxTextBytes) {
          throw new Error(limits.errorMessage);
        }
        rows.push(row);
      }
      return rows;
    }

    const { activityCount } = db.prepare(`
      SELECT COUNT(*) AS activityCount FROM dp_activities WHERE company_id = ?
    `).get(companyId) as { activityCount: number };
    const risks = readRows<RiskRow>(`
      SELECT r.id, r.activity_id, a.name AS activity_name, r.hazard_source, r.hazard_category,
             r.accident_type, r.eval_method, r.lec_l, r.lec_e, r.lec_c, r.lec_d, r.risk_level,
             r.legal_basis, r.matrix_likelihood, r.matrix_severity, r.matrix_level
      FROM dp_risk_items r
      JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
      WHERE r.company_id = ? ORDER BY r.id
    `);
    const inspections = readRows<InspectionRow>(`
      SELECT i.id, i.risk_item_id, r.activity_id, a.name AS activity_name, r.hazard_source,
             i.content, i.standard, i.method, i.frequency, i.control_level, i.responsible_role
      FROM dp_inspection_items i
      JOIN dp_risk_items r ON r.id = i.risk_item_id AND r.company_id = i.company_id
      JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
      WHERE i.company_id = ? ORDER BY i.id
    `);
    const controls = readRows<ControlRow>(`
      SELECT c.id, c.risk_item_id, c.hierarchy, c.control_level, c.content, c.responsible_role
      FROM dp_control_measures c
      JOIN dp_risk_items r ON r.id = c.risk_item_id
      JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
      WHERE r.company_id = ? ORDER BY c.id
    `);
    const company = getActiveCompany();
    const name = company?.id === companyId ? company.name : companyId;
    return { activityCount, risks, inspections, controls, name, time: new Date().toISOString() };
  })();
}

