import {
  WORK_PERMIT_ACTIONS,
  type WorkPermitAction,
  type WorkPermitEvent,
  type WorkPermitLifecycleInput,
  type WorkPermitQualification,
  type WorkPermitStatus,
  type WorkPermitUpdate,
} from '../contracts/workPermits';
import { getDB } from './database';
import {
  WorkType,
  WorkPermit,
  WorkPermitPersonnel,
  PersonnelCertificate,
  AIAnalysisReport,
  FactoryZone,
  EquipmentAsset
} from '../types';
import crypto from 'crypto';

// ==================== 辅助函数 ====================

function generateId(): string {
  return crypto.randomUUID();
}

function generatePermitNumber(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `WZP-${year}${month}-${random}`;
}

// 数据库行映射到业务对象
function mapWorkTypeRow(row: any): WorkType {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    riskLevel: row.risk_level,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkPermitEventRow(row: any): WorkPermitEvent {
  return {
    id: row.id,
    permitId: row.permit_id,
    actor: row.actor,
    action: row.action,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    note: row.note,
    createdAt: row.created_at,
    qualificationSnapshot: row.qualification_snapshot ? JSON.parse(row.qualification_snapshot) ?? undefined : undefined,
  };
}

function mapWorkPermitRow(row: any): WorkPermit {
  const events = getDB().prepare('SELECT * FROM work_permit_events WHERE permit_id = ? ORDER BY rowid').all(row.id);
  return {
    revision: row.revision,
    events: events.map(mapWorkPermitEventRow),
    id: row.id,
    permitNumber: row.permit_number,
    workTypeId: row.work_type_id,
    workTypeName: row.work_type_name,
    status: row.status,
    workLocation: row.work_location,
    workStartTime: row.work_start_time,
    workEndTime: row.work_end_time,
    workContent: row.work_content,
    workAreaDescription: row.work_area_description,
    applicantName: row.applicant_name,
    applicantDepartment: row.applicant_department,
    applicantPhone: row.applicant_phone,
    applicationTime: row.application_time,
    aiAnalysisId: row.ai_analysis_id,
    aiAnalysisTime: row.ai_analysis_time,
    aiAnalysisResult: row.ai_analysis_result ? JSON.parse(row.ai_analysis_result) : undefined,
    aiReportId: row.ai_report_id,
    reviewerName: row.reviewer_name,
    reviewTime: row.review_time,
    reviewComments: row.review_comments,
    reviewStatus: row.review_status,
    companyId: row.company_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPersonnelRow(row: any): WorkPermitPersonnel {
  return {
    id: row.id,
    workPermitId: row.work_permit_id,
    name: row.name,
    employeeId: row.employee_id,
    phone: row.phone,
    role: row.role,
    createdAt: row.created_at,
  };
}

function mapCertificateRow(row: any): PersonnelCertificate {
  return {
    id: row.id,
    personnelId: row.personnel_id,
    certificateType: row.certificate_type,
    certificateNumber: row.certificate_number,
    issueDate: row.issue_date,
    expiryDate: row.expiry_date,
    issuingAuthority: row.issuing_authority,
    isValid: row.is_valid === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapReportRow(row: any): AIAnalysisReport {
  return {
    id: row.id,
    workPermitId: row.work_permit_id,
    reportType: row.report_type,
    weatherAnalysis: row.weather_analysis ? JSON.parse(row.weather_analysis) : undefined,
    crossWorkAnalysis: row.cross_work_analysis ? JSON.parse(row.cross_work_analysis) : undefined,
    personnelAnalysis: row.personnel_analysis ? JSON.parse(row.personnel_analysis) : undefined,
    equipmentAnalysis: row.equipment_analysis ? JSON.parse(row.equipment_analysis) : undefined,
    overallRiskScore: row.overall_risk_score,
    riskLevel: row.risk_level,
    reportContent: row.report_content,
    recommendations: row.recommendations ? JSON.parse(row.recommendations) : [],
    aiModelUsed: row.ai_model_used,
    analysisDuration: row.analysis_duration,
    createdAt: row.created_at,
  };
}

// ==================== 作业类型 CRUD ====================

export function getWorkTypes(): WorkType[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM work_types ORDER BY category, risk_level DESC, name').all();
  return rows.map(mapWorkTypeRow);
}

export function getWorkTypeById(id: string): WorkType | null {
  const db = getDB();
  const row = db.prepare('SELECT * FROM work_types WHERE id = ?').get(id);
  return row ? mapWorkTypeRow(row) : null;
}

export function createWorkType(data: { name: string; category: 'standard' | 'custom'; description?: string; riskLevel?: number }): WorkType {
  const db = getDB();
  const now = Date.now();
  const id = generateId();

  db.prepare(`
    INSERT INTO work_types (id, name, category, description, risk_level, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, data.name, data.category, data.description || null, data.riskLevel || 1, now, now);

  return getWorkTypeById(id)!;
}

export function updateWorkType(id: string, updates: Partial<{ name: string; description: string; riskLevel: number }>): WorkType {
  const db = getDB();
  const now = Date.now();

  const setClauses: string[] = [];
  const values: any[] = [];

  if (updates.name !== undefined) {
    setClauses.push('name = ?');
    values.push(updates.name);
  }
  if (updates.description !== undefined) {
    setClauses.push('description = ?');
    values.push(updates.description);
  }
  if (updates.riskLevel !== undefined) {
    setClauses.push('risk_level = ?');
    values.push(updates.riskLevel);
  }

  setClauses.push('updated_at = ?');
  values.push(now);
  values.push(id);

  db.prepare(`UPDATE work_types SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);

  return getWorkTypeById(id)!;
}

export function deleteWorkType(id: string): void {
  const db = getDB();
  // 只允许删除自定义类型
  const type = getWorkTypeById(id);
  if (type && type.category === 'standard') {
    throw new Error('不能删除标准作业类型');
  }
  db.prepare('DELETE FROM work_types WHERE id = ?').run(id);
}

// ==================== 作业申请 CRUD ====================

export function getWorkPermits(filters?: { status?: string; startDate?: number; endDate?: number; companyId?: string }): WorkPermit[] {
  const db = getDB();
  let sql = 'SELECT * FROM work_permits WHERE 1=1';
  const params: any[] = [];

  if (filters?.status) {
    sql += ' AND status = ?';
    params.push(filters.status);
  }
  if (filters?.startDate) {
    sql += ' AND work_start_time >= ?';
    params.push(filters.startDate);
  }
  if (filters?.endDate) {
    sql += ' AND work_end_time <= ?';
    params.push(filters.endDate);
  }
  if (filters?.companyId) {
    sql += ' AND company_id = ?';
    params.push(filters.companyId);
  }

  sql += ' ORDER BY created_at DESC';

  const rows = db.prepare(sql).all(...params);
  return rows.map(mapWorkPermitRow);
}

export function getWorkPermitById(id: string, companyId?: string): WorkPermit | null {
  const db = getDB();
  const row = companyId === undefined
    ? db.prepare('SELECT * FROM work_permits WHERE id = ?').get(id)
    : db.prepare('SELECT * FROM work_permits WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!row) return null;

  const permit = mapWorkPermitRow(row);
  permit.personnel = getPersonnelByPermitId(id);
  return permit;
}

function isPermitTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    && Number.isFinite(new Date(value).getTime());
}

export function createWorkPermit(data: {
  workTypeId: string;
  workLocation: string;
  workStartTime: number;
  workEndTime: number;
  workContent: string;
  workAreaDescription?: string | null;
  applicantName: string;
  applicantDepartment?: string | null;
  applicantPhone?: string | null;
  companyId: string;
}): WorkPermit {
  if (!isPermitTime(data.workStartTime) || !isPermitTime(data.workEndTime)) {
    throw new Error('计划起止时间无效');
  }
  const db = getDB();
  const now = Date.now();
  const id = generateId();
  const permitNumber = generatePermitNumber();

  // 获取作业类型名称
  const workType = getWorkTypeById(data.workTypeId);
  if (!workType) {
    throw new Error('作业类型不存在');
  }

  db.prepare(`
    INSERT INTO work_permits (
      id, permit_number, work_type_id, work_type_name, status,
      work_location, work_start_time, work_end_time, work_content, work_area_description,
      applicant_name, applicant_department, applicant_phone, application_time,
      company_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, permitNumber, data.workTypeId, workType.name,
    data.workLocation, data.workStartTime, data.workEndTime, data.workContent, data.workAreaDescription || null,
    data.applicantName, data.applicantDepartment || null, data.applicantPhone || null, now,
    data.companyId, now, now
  );

  return getWorkPermitById(id)!;
}

const permitFields = {
  workTypeId: 'work_type_id',
  workLocation: 'work_location',
  workStartTime: 'work_start_time',
  workEndTime: 'work_end_time',
  workContent: 'work_content',
  workAreaDescription: 'work_area_description',
  applicantName: 'applicant_name',
  applicantDepartment: 'applicant_department',
  applicantPhone: 'applicant_phone',
} as const;

export function updateWorkPermit(id: string, updates: WorkPermitUpdate, companyId: string): WorkPermit {
  const db = getDB();
  return db.transaction(() => {
    const current = assertEditablePermitForCompany(id, companyId);
    const { expectedRevision, ...fields } = updates;
    assertRevision(current, expectedRevision);
    const setClauses: string[] = [];
    const values: (string | number)[] = [];

    for (const [key, value] of Object.entries(fields)) {
      if (!Object.prototype.hasOwnProperty.call(permitFields, key)) {
        throw new Error('只能修改作业申请的基本资料');
      }
      if (value === undefined) continue;
      const timeField = key === 'workStartTime' || key === 'workEndTime';
      if (timeField ? !isPermitTime(value) : typeof value !== 'string') {
        throw new Error('作业申请字段类型无效');
      }
      if (value === current[key]) continue;
      setClauses.push(permitFields[key] + ' = ?');
      values.push(value);
    }

    if (updates.workTypeId !== undefined && updates.workTypeId !== current.workTypeId) {
      const workType = getWorkTypeById(updates.workTypeId);
      if (!workType) throw new Error('作业类型不存在');
      setClauses.push('work_type_name = ?');
      values.push(workType.name);
    }
    if (setClauses.length === 0) return current;

    const changed = db.prepare(
      'UPDATE work_permits SET revision = revision + 1, updated_at = ?, ' + setClauses.join(', ')
      + ' WHERE id = ? AND company_id = ? AND revision = ?'
    ).run(Date.now(), ...values, id, companyId, expectedRevision);
    if (changed.changes !== 1) throw new Error('申请已变更，请刷新后重试');
    return getWorkPermitById(id, companyId)!;
  }).immediate();
}

export function deleteWorkPermit(id: string, companyId: string): void {
  const db = getDB();
  db.transaction(() => {
    const permit = requirePermit(id, companyId);
    if (permit.status !== 'draft' || permit.events.some(event => event.action !== 'roster')) {
      throw new Error('只能删除从未正式流转的草稿');
    }
    db.prepare('DELETE FROM work_permit_events WHERE permit_id = ?').run(id);
    db.prepare('DELETE FROM work_permits WHERE id = ? AND company_id = ?').run(id, companyId);
  }).immediate();
}

// ==================== 作业人员管理 ====================

interface PersonnelInput {
  name: string;
  employeeId?: string;
  phone?: string;
  role: WorkPermitPersonnel['role'];
}

interface CertificateInput {
  certificateType: string;
  certificateNumber?: string;
  issueDate?: number | null;
  expiryDate?: number | null;
  issuingAuthority?: string;
}

function insertPersonnel(permitId: string, data: PersonnelInput): WorkPermitPersonnel {
  const db = getDB();
  const id = generateId();
  db.prepare(
    'INSERT INTO work_permit_personnel (id, work_permit_id, name, employee_id, phone, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, permitId, data.name, data.employeeId || null, data.phone || null, data.role, Date.now());
  return mapPersonnelRow(db.prepare('SELECT * FROM work_permit_personnel WHERE id = ?').get(id));
}

export function addPersonnel(permitId: string, data: PersonnelInput, companyId: string): WorkPermitPersonnel {
  return getDB().transaction(() => {
    const permit = assertEditablePermitForCompany(permitId, companyId);
    const person = insertPersonnel(permitId, data);
    touchRoster(permit, '新增人员');
    return person;
  }).immediate();
}

export function updatePersonnel(id: string, updates: Partial<PersonnelInput>, companyId: string): WorkPermitPersonnel {
  const db = getDB();
  return db.transaction(() => {
    const permit = assertEditablePersonnel(id, companyId);
    const current = mapPersonnelRow(db.prepare('SELECT * FROM work_permit_personnel WHERE id = ?').get(id));
    const name = updates.name ?? current.name;
    const employeeId = updates.employeeId === undefined ? current.employeeId : updates.employeeId || null;
    const phone = updates.phone === undefined ? current.phone : updates.phone || null;
    const role = updates.role ?? current.role;
    if (name === current.name && employeeId === current.employeeId && phone === current.phone && role === current.role) {
      return current;
    }

    db.prepare('UPDATE work_permit_personnel SET name = ?, employee_id = ?, phone = ?, role = ? WHERE id = ?')
      .run(name, employeeId, phone, role, id);
    touchRoster(permit, '修改人员');
    return mapPersonnelRow(db.prepare('SELECT * FROM work_permit_personnel WHERE id = ?').get(id));
  }).immediate();
}

export function deletePersonnel(id: string, companyId: string): void {
  const db = getDB();
  db.transaction(() => {
    const permit = assertEditablePersonnel(id, companyId);
    db.prepare('DELETE FROM work_permit_personnel WHERE id = ?').run(id);
    touchRoster(permit, '删除人员');
  }).immediate();
}
export function getPersonnelByPermitId(workPermitId: string): WorkPermitPersonnel[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM work_permit_personnel WHERE work_permit_id = ? ORDER BY role, name').all(workPermitId);

  return rows.map(row => {
    const person = mapPersonnelRow(row);
    // 加载资质证书
    const certRows = db.prepare('SELECT * FROM personnel_certificates WHERE personnel_id = ?').all(person.id);
    person.certificates = certRows.map(mapCertificateRow);
    return person;
  });
}

// ==================== 资质证书管理 ====================

function localDay(time: number, end = false): number {
  const date = new Date(time);
  if (end) date.setHours(23, 59, 59, 999);
  else date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function isCertificateCurrent(issueDate: number | null, expiryDate: number | null, now: number): number {
  return Number.isFinite(issueDate) && Number.isFinite(expiryDate)
    && localDay(issueDate) <= now && localDay(expiryDate, true) >= now ? 1 : 0;
}

function insertCertificate(personnelId: string, data: CertificateInput): PersonnelCertificate {
  const db = getDB();
  const now = Date.now();
  const id = generateId();
  db.prepare(
    'INSERT INTO personnel_certificates (id, personnel_id, certificate_type, certificate_number, issue_date, expiry_date, issuing_authority, is_valid, created_at, updated_at)'
    + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, personnelId, data.certificateType, data.certificateNumber || null, data.issueDate ?? null,
    data.expiryDate ?? null, data.issuingAuthority || null, isCertificateCurrent(data.issueDate, data.expiryDate, now), now, now);
  return mapCertificateRow(db.prepare('SELECT * FROM personnel_certificates WHERE id = ?').get(id));
}

export function addCertificate(personnelId: string, data: CertificateInput, companyId: string): PersonnelCertificate {
  return getDB().transaction(() => {
    const permit = assertEditablePersonnel(personnelId, companyId);
    const certificate = insertCertificate(personnelId, data);
    touchRoster(permit, '新增资质证书');
    return certificate;
  }).immediate();
}

export function updateCertificate(id: string, updates: Partial<CertificateInput>, companyId: string): PersonnelCertificate {
  const db = getDB();
  return db.transaction(() => {
    const permit = assertEditableCertificate(id, companyId);
    const current = mapCertificateRow(db.prepare('SELECT * FROM personnel_certificates WHERE id = ?').get(id));
    const type = updates.certificateType ?? current.certificateType;
    const number = updates.certificateNumber === undefined ? current.certificateNumber : updates.certificateNumber || null;
    const issue = updates.issueDate === undefined ? current.issueDate : updates.issueDate;
    const expiry = updates.expiryDate === undefined ? current.expiryDate : updates.expiryDate;
    const authority = updates.issuingAuthority === undefined ? current.issuingAuthority : updates.issuingAuthority || null;
    if (type === current.certificateType && number === current.certificateNumber && issue === current.issueDate
      && expiry === current.expiryDate && authority === current.issuingAuthority) {
      return current;
    }

    const now = Date.now();
    db.prepare(
      'UPDATE personnel_certificates SET certificate_type = ?, certificate_number = ?, issue_date = ?, expiry_date = ?,'
      + ' issuing_authority = ?, is_valid = ?, updated_at = ? WHERE id = ?'
    ).run(type, number, issue, expiry, authority, isCertificateCurrent(issue, expiry, now), now, id);
    touchRoster(permit, '修改资质证书');
    return mapCertificateRow(db.prepare('SELECT * FROM personnel_certificates WHERE id = ?').get(id));
  }).immediate();
}

export function deleteCertificate(id: string, companyId: string): void {
  const db = getDB();
  db.transaction(() => {
    const permit = assertEditableCertificate(id, companyId);
    db.prepare('DELETE FROM personnel_certificates WHERE id = ?').run(id);
    touchRoster(permit, '删除资质证书');
  }).immediate();
}

function certificateIssue(certificate: PersonnelCertificate, workStartTime: number, workEndTime: number): string | null {
  if (!certificate.certificateNumber?.trim()) return '缺少证书编号';
  const { issueDate, expiryDate } = certificate;
  if (!Number.isFinite(issueDate) || !Number.isFinite(expiryDate)) return '缺少有效发证或到期日期';
  const validFrom = localDay(issueDate);
  const validThrough = localDay(expiryDate, true);
  if (!Number.isFinite(validFrom) || !Number.isFinite(validThrough)) return '发证或到期日期无效';
  if (validFrom > validThrough) return '发证日期晚于到期日期';
  if (validFrom > workStartTime) return '计划开始时证书尚未生效';
  if (validThrough < workEndTime) return '证书在计划结束前到期';
  return null;
}

function assessQualifications(permit: WorkPermit): WorkPermitQualification {
  const { workStartTime, workEndTime, workTypeName, personnel = [] } = permit;
  const issues: string[] = [];
  const validPeriod = isPermitTime(workStartTime) && isPermitTime(workEndTime) && workEndTime > workStartTime;
  if (!validPeriod) issues.push('计划起止时间无效');
  if (!personnel.length) issues.push('至少录入一名作业人员');
  if (validPeriod) {
    for (const person of personnel) {
      if (!person.name?.trim()) {
        issues.push('作业人员缺少姓名');
        continue;
      }
      const label = person.name + '（' + person.role + '）';
      const matching = (person.certificates ?? []).filter(certificate => certificate.certificateType === workTypeName);
      if (!matching.length) {
        issues.push(label + '缺少' + workTypeName + '证书');
        continue;
      }
      const reasons = matching.map(certificate => certificateIssue(certificate, workStartTime, workEndTime));
      if (!reasons.includes(null)) issues.push(label + '的' + workTypeName + '证书：' + [...new Set(reasons)].join('、'));
    }
  }
  return { valid: issues.length === 0, issues, workStartTime, workEndTime };
}

export function validateCertificates(permitId: string, companyId: string): WorkPermitQualification {
  return assessQualifications(requirePermit(permitId, companyId));
}
// ==================== AI 分析报告 ====================

export function saveAIAnalysisReport(data: {
  workPermitId: string;
  reportType: 'gsa' | 'risk_assessment' | 'compliance_check';
  weatherAnalysis?: any;
  crossWorkAnalysis?: any;
  personnelAnalysis?: any;
  equipmentAnalysis?: any;
  overallRiskScore: number;
  riskLevel: string;
  reportContent: string;
  recommendations: string[];
  aiModelUsed?: string;
  analysisDuration?: number;
}): AIAnalysisReport {
  const db = getDB();
  const now = Date.now();
  const id = generateId();

  db.prepare(`
    INSERT INTO ai_analysis_reports (
      id, work_permit_id, report_type,
      weather_analysis, cross_work_analysis, personnel_analysis, equipment_analysis,
      overall_risk_score, risk_level,
      report_content, recommendations,
      ai_model_used, analysis_duration, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, data.workPermitId, data.reportType,
    data.weatherAnalysis ? JSON.stringify(data.weatherAnalysis) : null,
    data.crossWorkAnalysis ? JSON.stringify(data.crossWorkAnalysis) : null,
    data.personnelAnalysis ? JSON.stringify(data.personnelAnalysis) : null,
    data.equipmentAnalysis ? JSON.stringify(data.equipmentAnalysis) : null,
    data.overallRiskScore, data.riskLevel,
    data.reportContent, JSON.stringify(data.recommendations),
    data.aiModelUsed || null, data.analysisDuration || null, now
  );

  return mapReportRow(db.prepare('SELECT * FROM ai_analysis_reports WHERE id = ?').get(id));
}

export function getAIAnalysisReport(id: string, companyId?: string): AIAnalysisReport | null {
  const db = getDB();
  const row = companyId === undefined
    ? db.prepare('SELECT * FROM ai_analysis_reports WHERE id = ?').get(id)
    : db.prepare(`
        SELECT r.* FROM ai_analysis_reports r
        JOIN work_permits p ON p.id = r.work_permit_id
        WHERE r.id = ? AND p.company_id = ?
      `).get(id, companyId);
  return row ? mapReportRow(row) : null;
}

export function getAIAnalysisReportsByPermitId(workPermitId: string): AIAnalysisReport[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM ai_analysis_reports WHERE work_permit_id = ? ORDER BY created_at DESC').all(workPermitId);
  return rows.map(mapReportRow);
}

// ==================== 工厂区域管理 ====================

export function getFactoryZones(): FactoryZone[] {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM factory_zones ORDER BY zone_name').all();
  return rows.map(row => ({
    id: row.id,
    zoneName: row.zone_name,
    zoneType: row.zone_type,
    parentZoneId: row.parent_zone_id,
    boundaryData: row.boundary_data ? JSON.parse(row.boundary_data) : undefined,
    riskLevel: row.risk_level,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function createFactoryZone(data: {
  zoneName: string;
  zoneType?: string;
  parentZoneId?: string;
  boundaryData?: any;
  riskLevel?: number;
  description?: string;
}): FactoryZone {
  const db = getDB();
  const now = Date.now();
  const id = generateId();

  db.prepare(`
    INSERT INTO factory_zones (id, zone_name, zone_type, parent_zone_id, boundary_data, risk_level, description, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, data.zoneName, data.zoneType || null, data.parentZoneId || null,
    data.boundaryData ? JSON.stringify(data.boundaryData) : null,
    data.riskLevel || 1, data.description || null, now, now
  );

  return getFactoryZones().find(z => z.id === id)!;
}

export function updateFactoryZone(id: string, updates: Partial<{
  zoneName: string;
  zoneType: string;
  parentZoneId: string;
  boundaryData: any;
  riskLevel: number;
  description: string;
}>): FactoryZone {
  const db = getDB();
  const now = Date.now();

  const setClauses: string[] = [];
  const values: any[] = [];

  if (updates.zoneName !== undefined) {
    setClauses.push('zone_name = ?');
    values.push(updates.zoneName);
  }
  if (updates.zoneType !== undefined) {
    setClauses.push('zone_type = ?');
    values.push(updates.zoneType);
  }
  if (updates.parentZoneId !== undefined) {
    setClauses.push('parent_zone_id = ?');
    values.push(updates.parentZoneId);
  }
  if (updates.boundaryData !== undefined) {
    setClauses.push('boundary_data = ?');
    values.push(JSON.stringify(updates.boundaryData));
  }
  if (updates.riskLevel !== undefined) {
    setClauses.push('risk_level = ?');
    values.push(updates.riskLevel);
  }
  if (updates.description !== undefined) {
    setClauses.push('description = ?');
    values.push(updates.description);
  }

  setClauses.push('updated_at = ?');
  values.push(now);
  values.push(id);

  db.prepare(`UPDATE factory_zones SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);

  return getFactoryZones().find(z => z.id === id)!;
}

export function deleteFactoryZone(id: string): void {
  const db = getDB();
  // 检查是否有子区域
  const children = db.prepare('SELECT COUNT(*) as count FROM factory_zones WHERE parent_zone_id = ?').get(id) as any;
  if (children.count > 0) {
    throw new Error('请先删除子区域');
  }
  // 检查是否有设备
  const equipment = db.prepare('SELECT COUNT(*) as count FROM equipment_assets WHERE location_zone_id = ?').get(id) as any;
  if (equipment.count > 0) {
    throw new Error('该区域下还有设备，请先移除设备');
  }
  db.prepare('DELETE FROM factory_zones WHERE id = ?').run(id);
}

// ==================== 设备台账管理 ====================

export function getEquipmentAssets(filters?: { zoneId?: string; status?: string }): EquipmentAsset[] {
  const db = getDB();
  let sql = 'SELECT * FROM equipment_assets WHERE 1=1';
  const params: any[] = [];

  if (filters?.zoneId) {
    sql += ' AND location_zone_id = ?';
    params.push(filters.zoneId);
  }
  if (filters?.status) {
    sql += ' AND status = ?';
    params.push(filters.status);
  }

  sql += ' ORDER BY equipment_name';

  const rows = db.prepare(sql).all(...params);
  return rows.map(row => ({
    id: row.id,
    equipmentName: row.equipment_name,
    equipmentCode: row.equipment_code,
    equipmentType: row.equipment_type,
    locationZoneId: row.location_zone_id,
    status: row.status,
    lastMaintenanceDate: row.last_maintenance_date,
    nextMaintenanceDate: row.next_maintenance_date,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function createEquipmentAsset(data: {
  equipmentName: string;
  equipmentCode?: string;
  equipmentType?: string;
  locationZoneId?: string;
  status?: 'normal' | 'maintenance' | 'out_of_service';
  lastMaintenanceDate?: number;
  nextMaintenanceDate?: number;
  description?: string;
}): EquipmentAsset {
  const db = getDB();
  const now = Date.now();
  const id = generateId();

  db.prepare(`
    INSERT INTO equipment_assets (id, equipment_name, equipment_code, equipment_type, location_zone_id, status, last_maintenance_date, next_maintenance_date, description, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, data.equipmentName, data.equipmentCode || null, data.equipmentType || null,
    data.locationZoneId || null, data.status || 'normal',
    data.lastMaintenanceDate || null, data.nextMaintenanceDate || null,
    data.description || null, now, now
  );

  return getEquipmentAssets().find(e => e.id === id)!;
}

export function updateEquipmentAsset(id: string, updates: Partial<{
  equipmentName: string;
  equipmentCode: string;
  equipmentType: string;
  locationZoneId: string;
  status: 'normal' | 'maintenance' | 'out_of_service';
  lastMaintenanceDate: number;
  nextMaintenanceDate: number;
  description: string;
}>): EquipmentAsset {
  const db = getDB();
  const now = Date.now();

  const setClauses: string[] = [];
  const values: any[] = [];

  if (updates.equipmentName !== undefined) {
    setClauses.push('equipment_name = ?');
    values.push(updates.equipmentName);
  }
  if (updates.equipmentCode !== undefined) {
    setClauses.push('equipment_code = ?');
    values.push(updates.equipmentCode);
  }
  if (updates.equipmentType !== undefined) {
    setClauses.push('equipment_type = ?');
    values.push(updates.equipmentType);
  }
  if (updates.locationZoneId !== undefined) {
    setClauses.push('location_zone_id = ?');
    values.push(updates.locationZoneId);
  }
  if (updates.status !== undefined) {
    setClauses.push('status = ?');
    values.push(updates.status);
  }
  if (updates.lastMaintenanceDate !== undefined) {
    setClauses.push('last_maintenance_date = ?');
    values.push(updates.lastMaintenanceDate);
  }
  if (updates.nextMaintenanceDate !== undefined) {
    setClauses.push('next_maintenance_date = ?');
    values.push(updates.nextMaintenanceDate);
  }
  if (updates.description !== undefined) {
    setClauses.push('description = ?');
    values.push(updates.description);
  }

  setClauses.push('updated_at = ?');
  values.push(now);
  values.push(id);

  db.prepare(`UPDATE equipment_assets SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);

  return getEquipmentAssets().find(e => e.id === id)!;
}

export function deleteEquipmentAsset(id: string): void {
  const db = getDB();
  db.prepare('DELETE FROM equipment_assets WHERE id = ?').run(id);
}

function requirePermit(id: string, companyId: string): WorkPermit {
  if (!companyId) throw new Error('请先选择企业');
  const permit = getWorkPermitById(id, companyId);
  if (!permit) throw new Error('当前企业作业申请不存在');
  return permit;
}

export function assertEditablePermitForCompany(id: string, companyId: string): WorkPermit {
  const permit = requirePermit(id, companyId);
  if (permit.status !== 'draft' && permit.status !== 'rejected') {
    throw new Error('只有草稿和驳回的申请可修改');
  }
  return permit;
}

function assertEditablePersonnel(id: string, companyId: string): WorkPermit {
  const row = getDB().prepare(
    'SELECT p.id AS permit_id FROM work_permit_personnel person'
    + ' JOIN work_permits p ON p.id = person.work_permit_id WHERE person.id = ? AND p.company_id = ?'
  ).get(id, companyId) as { permit_id: string } | undefined;
  if (!row) throw new Error('当前企业作业人员不存在');
  return assertEditablePermitForCompany(row.permit_id, companyId);
}

function assertEditableCertificate(id: string, companyId: string): WorkPermit {
  const row = getDB().prepare(
    'SELECT p.id AS permit_id FROM personnel_certificates c'
    + ' JOIN work_permit_personnel person ON person.id = c.personnel_id'
    + ' JOIN work_permits p ON p.id = person.work_permit_id WHERE c.id = ? AND p.company_id = ?'
  ).get(id, companyId) as { permit_id: string } | undefined;
  if (!row) throw new Error('当前企业资质证书不存在');
  return assertEditablePermitForCompany(row.permit_id, companyId);
}

function assertRevision(permit: WorkPermit, expectedRevision: number): void {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== permit.revision) {
    throw new Error('申请已变更，请刷新后重试');
  }
}

function insertPermitEvent(event: Omit<WorkPermitEvent, 'id'>): void {
  getDB().prepare(
    'INSERT INTO work_permit_events (id, permit_id, actor, action, from_status, to_status, note, created_at, qualification_snapshot)'
    + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(generateId(), event.permitId, event.actor, event.action, event.fromStatus, event.toStatus, event.note, event.createdAt,
    event.qualificationSnapshot ? JSON.stringify(event.qualificationSnapshot) : null);
}

function touchRoster(permit: WorkPermit, note: string): void {
  const now = Date.now();
  getDB().prepare(
    'UPDATE work_permits SET revision = revision + 1, updated_at = ? WHERE id = ? AND company_id = ?'
  ).run(now, permit.id, permit.companyId);
  insertPermitEvent({
    permitId: permit.id,
    actor: '本机操作人',
    action: 'roster',
    fromStatus: permit.status,
    toStatus: permit.status,
    note,
    createdAt: now,
  });
}

const lifecycleRoutes: Record<WorkPermitAction, { from: WorkPermitStatus[]; to: WorkPermitStatus }> = {
  submit: { from: ['draft', 'rejected'], to: 'submitted' },
  approve: { from: ['submitted', 'ai_completed'], to: 'approved' },
  reject: { from: ['submitted', 'ai_completed'], to: 'rejected' },
  start: { from: ['approved'], to: 'executing' },
  suspend: { from: ['executing'], to: 'suspended' },
  resume: { from: ['suspended'], to: 'executing' },
  close: { from: ['executing', 'suspended'], to: 'closed' },
  cancel: { from: ['draft', 'rejected', 'submitted', 'approved', 'ai_analyzing', 'ai_completed'], to: 'cancelled' },
};

export function transitionWorkPermitLifecycle(input: WorkPermitLifecycleInput, companyId: string): WorkPermit {
  const db = getDB();
  return db.transaction(() => {
    const permit = requirePermit(input.id, companyId);
    assertRevision(permit, input.expectedRevision);
    const actor = typeof input.actor === 'string' ? input.actor.trim() : '';
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!actor || !note) throw new Error('请填写操作人和说明');

    const { action } = input;
    if (!WORK_PERMIT_ACTIONS.includes(action)) throw new Error('许可流程操作无效');
    const route = lifecycleRoutes[action];
    if (!route.from.includes(permit.status)) throw new Error('当前状态不允许该操作');

    let qualification: WorkPermitQualification | undefined;
    if (action === 'submit' || action === 'approve' || action === 'start' || action === 'resume') {
      if (![permit.workTypeId, permit.workLocation, permit.workContent, permit.applicantName].every(value => value?.trim())) {
        throw new Error('请填写作业类型、地点、内容和申请人');
      }
      qualification = assessQualifications(permit);
      if (!qualification.valid) throw new Error(qualification.issues.join('；'));
    }
    const now = Date.now();
    if ((action === 'start' || action === 'resume') && (now < permit.workStartTime || now > permit.workEndTime)) {
      throw new Error('当前时刻不在计划作业期间内');
    }

    const isReview = action === 'approve' || action === 'reject';
    const clearReview = action === 'submit';
    const changed = db.prepare(
      'UPDATE work_permits SET status = ?, revision = revision + 1, updated_at = ?,'
      + ' reviewer_name = ?, review_time = ?, review_comments = ?, review_status = ?'
      + ' WHERE id = ? AND company_id = ? AND revision = ?'
    ).run(
      route.to, now,
      clearReview ? null : isReview ? actor : permit.reviewerName,
      clearReview ? null : isReview ? now : permit.reviewTime,
      clearReview ? null : isReview ? note : permit.reviewComments,
      clearReview ? null : isReview ? route.to : permit.reviewStatus,
      permit.id, companyId, input.expectedRevision,
    );
    if (changed.changes !== 1) throw new Error('申请已变更，请刷新后重试');

    insertPermitEvent({
      permitId: permit.id,
      actor,
      action,
      fromStatus: permit.status,
      toStatus: route.to,
      note,
      createdAt: now,
      qualificationSnapshot: qualification,
    });
    return getWorkPermitById(permit.id, companyId)!;
  }).immediate();
}

export function getPersonnelExcelSnapshot(companyId: string, permitId: string): WorkPermit {
  return getDB().transaction(() => requirePermit(permitId, companyId))();
}

export interface PersonnelImportRow extends PersonnelInput {
  rowNumber?: number;
  certificates: CertificateInput[];
}

function personnelKey(person: PersonnelInput): string {
  return JSON.stringify(person.employeeId ? [person.employeeId] : [person.name, person.phone || '', person.role]);
}

function certificateKey(certificate: CertificateInput): string {
  return JSON.stringify([certificate.certificateType, certificate.certificateNumber || '']);
}

function sameCertificateDay(existing: number | null | undefined, incoming: number | null | undefined): boolean {
  if (existing == null || incoming == null) return existing == null && incoming == null;
  return localDay(existing) === localDay(incoming);
}

export function importPersonnelRows(
  companyId: string,
  permitId: string,
  expectedRevision: number,
  rows: PersonnelImportRow[],
): { addedPersonnel: number; addedCertificates: number; skippedDuplicates: number } {
  return getDB().transaction(() => {
    const permit = assertEditablePermitForCompany(permitId, companyId);
    if (permit.revision !== expectedRevision) throw new Error('人员数据已变更，请重新导入');
    const result = { addedPersonnel: 0, addedCertificates: 0, skippedDuplicates: 0 };
    const people = new Map<string, WorkPermitPersonnel | null>();
    for (const person of permit.personnel ?? []) {
      const key = personnelKey(person);
      people.set(key, people.has(key) ? null : person);
    }

    for (const [index, row] of rows.entries()) {
      const line = '第' + (row.rowNumber ?? index + 2) + '行';
      const key = personnelKey(row);
      let person = people.get(key);
      if (person === null) throw new Error(line + '工号或姓名、电话和角色对应多条已有人员记录');
      if (person) {
        if (person.name !== row.name || person.role !== row.role || (person.phone || '') !== (row.phone || '')) {
          throw new Error(line + '姓名、角色或电话与已有工号记录冲突');
        }
        result.skippedDuplicates++;
      } else {
        person = insertPersonnel(permitId, row);
        person.certificates = [];
        people.set(key, person);
        result.addedPersonnel++;
      }

      const certificates = person.certificates ?? [];
      for (const certificate of row.certificates) {
        const matches = certificates.filter(existing => certificateKey(existing) === certificateKey(certificate));
        if (matches.length) {
          const same = matches.every(existing =>
            sameCertificateDay(existing.issueDate, certificate.issueDate)
            && sameCertificateDay(existing.expiryDate, certificate.expiryDate)
            && (existing.issuingAuthority || '') === (certificate.issuingAuthority || ''));
          if (!same) throw new Error(line + '证书发证日期、到期日期或发证机关与已有证书冲突');
          result.skippedDuplicates++;
        } else {
          certificates.push(insertCertificate(person.id, certificate));
          result.addedCertificates++;
        }
      }
    }
    if (result.addedPersonnel || result.addedCertificates) touchRoster(permit, 'Excel导入人员及资质');
    return result;
  }).immediate();
}
