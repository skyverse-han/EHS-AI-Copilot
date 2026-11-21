import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { WorkPermitAction, WorkPermitUpdate } from '../contracts/workPermits';
import { closeDB, getDB } from './database';
import { CURRENT_SCHEMA_VERSION, initDatabase } from './init';
import {
  addCertificate,
  addPersonnel,
  createWorkPermit,
  createWorkType,
  deleteCertificate,
  deletePersonnel,
  deleteWorkPermit,
  getAIAnalysisReport,
  getPersonnelExcelSnapshot,
  getWorkPermitById,
  getWorkPermits,
  importPersonnelRows,
  saveAIAnalysisReport,
  transitionWorkPermitLifecycle,
  updateCertificate,
  updatePersonnel,
  updateWorkPermit,
  validateCertificates,
  type PersonnelImportRow,
} from './workPermits';

const companyId = 'test-company-a';
const anotherCompany = 'test-company-b';
const dirs: string[] = [];
const firstDay = new Date(2030, 5, 14).getTime();
const finalDay = new Date(2030, 5, 15).getTime();
const finalMillisecond = new Date(2030, 5, 15, 23, 59, 59, 999).getTime();

function open(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2a-permit-'));
  dirs.push(dir);
  initDatabase(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  closeDB();
  const temp = fs.realpathSync(os.tmpdir());
  for (const dir of dirs.splice(0)) {
    const resolved = fs.realpathSync(dir);
    if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('c2a-permit-')) {
      throw new Error('测试目录超出预期范围');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

function fixture(owner = companyId) {
  const type = createWorkType({ name: '设备检修', category: 'custom' });
  const permit = createWorkPermit({
    companyId: owner, workTypeId: type.id, workLocation: '试验车间',
    workStartTime: firstDay, workEndTime: finalMillisecond, workContent: '测试检修', applicantName: '申请人',
  });
  const current = () => getWorkPermitById(permit.id, owner)!;
  const change = (action: WorkPermitAction, expectedRevision = current().revision, actor = '甲', note = '现场记录') =>
    transitionWorkPermitLifecycle({ id: permit.id, action, expectedRevision, actor, note }, owner);
  const certificateData = { certificateType: type.name, certificateNumber: '0001', issueDate: firstDay, expiryDate: finalDay };
  const qualify = () => {
    const person = addPersonnel(permit.id, { name: '乙', employeeId: '001', role: '作业人员' }, owner);
    const certificate = addCertificate(person.id, certificateData, owner);
    return { person, certificate };
  };
  return { permit, current, change, certificateData, qualify };
}

describe('C2a 许可生命周期（真实 SQLite）', () => {
  it('提交、驳回、再次提交、审核和执行写入可重开的历史与审核摘要', () => {
    const dir = open();
    const { permit, current, change, qualify } = fixture();
    const { person, certificate } = qualify();
    const stale = current().revision;
    const submitted = change('submit', stale);
    expect(() => change('approve', stale)).toThrow(/已变更/);
    expect(() => change('reject', submitted.revision, '', '记录')).toThrow(/操作人和说明/);
    expect(() => updateWorkPermit(permit.id, { expectedRevision: submitted.revision, workLocation: '越权' }, companyId)).toThrow(/草稿/);
    expect(() => addPersonnel(permit.id, { name: '丙', role: '负责人' }, companyId)).toThrow(/草稿/);
    expect(() => updatePersonnel(person.id, { name: '丙' }, companyId)).toThrow(/草稿/);
    expect(() => deletePersonnel(person.id, companyId)).toThrow(/草稿/);
    expect(() => addCertificate(person.id, { certificateType: '新证' }, companyId)).toThrow(/草稿/);
    expect(() => updateCertificate(certificate.id, { certificateNumber: '002' }, companyId)).toThrow(/草稿/);
    expect(() => deleteCertificate(certificate.id, companyId)).toThrow(/草稿/);
    expect(() => importPersonnelRows(companyId, permit.id, submitted.revision, [])).toThrow(/草稿/);
    expect(current()).toEqual(submitted);

    const rejected = change('reject', submitted.revision, '审核人一', '补充作业地点');
    expect(rejected).toMatchObject({
      status: 'rejected', reviewerName: '审核人一', reviewStatus: 'rejected', reviewComments: '补充作业地点',
      reviewTime: rejected.events.at(-1)!.createdAt,
    });
    expect(() => deleteWorkPermit(permit.id, companyId)).toThrow(/正式流转/);
    expect(() => updateWorkPermit(permit.id, { expectedRevision: stale, workLocation: '过时资料' }, companyId)).toThrow(/已变更/);
    expect(() => updateWorkPermit(permit.id, {
      expectedRevision: rejected.revision, status: 'approved',
    } as WorkPermitUpdate, companyId)).toThrow(/基本资料/);
    updateWorkPermit(permit.id, { expectedRevision: rejected.revision, workLocation: '车间一' }, companyId);
    const resubmitted = change('submit');
    expect(resubmitted).toMatchObject({ reviewerName: null, reviewStatus: null, reviewComments: null, reviewTime: null });
    expect(resubmitted.events.some(event => event.action === 'reject')).toBe(true);
    const approved = change('approve', resubmitted.revision, '审核人二', '资质及计划已核对');
    expect(approved).toMatchObject({
      status: 'approved', reviewerName: '审核人二', reviewStatus: 'approved', reviewComments: '资质及计划已核对',
      reviewTime: approved.events.at(-1)!.createdAt,
    });

    const clock = vi.spyOn(Date, 'now').mockReturnValue(firstDay - 1);
    expect(() => change('start')).toThrow(/当前时刻/);
    clock.mockReturnValue(firstDay);
    expect(change('start').status).toBe('executing');
    expect(change('suspend').status).toBe('suspended');
    clock.mockReturnValue(finalMillisecond + 1);
    expect(() => change('resume')).toThrow(/当前时刻/);
    clock.mockReturnValue(finalMillisecond);
    expect(change('resume').status).toBe('executing');
    const closed = change('close', current().revision, '负责人', '作业完成，已检查现场');
    expect(closed.status).toBe('closed');
    expect(closed.events.filter(event => event.action !== 'roster').map(event => event.action))
      .toEqual(['submit', 'reject', 'submit', 'approve', 'start', 'suspend', 'resume', 'close']);
    expect(closed.events.at(-1)).toMatchObject({ actor: '负责人', note: '作业完成，已检查现场' });
    expect(() => change('cancel')).toThrow(/当前状态/);
    expect(() => deleteWorkPermit(permit.id, companyId)).toThrow(/正式流转/);
    closeDB();
    initDatabase(dir);
    expect(current()).toEqual(closed);
  });

  it('逐人校验编号、日期顺序、计划全区间及匹配类型，忽略无关证书和历史有效标志', () => {
    open();
    const { permit, current, change, certificateData } = fixture();
    expect(() => change('submit')).toThrow(/至少录入一名/);
    const person = addPersonnel(permit.id, { name: '测试作业人', role: '作业人员' }, companyId);
    addCertificate(person.id, { ...certificateData, certificateType: '其他类型', expiryDate: firstDay }, companyId);
    expect(() => change('submit')).toThrow(/测试作业人.*缺少设备检修证书/);
    const certificate = addCertificate(person.id, {
      ...certificateData, certificateNumber: '', issueDate: null,
    }, companyId);
    expect(() => change('submit')).toThrow(/缺少证书编号/);
    updateCertificate(certificate.id, { certificateNumber: '001' }, companyId);
    expect(() => change('submit')).toThrow(/缺少有效发证/);
    updateCertificate(certificate.id, { issueDate: finalDay, expiryDate: firstDay }, companyId);
    expect(() => change('submit')).toThrow(/晚于到期日期/);
    updateCertificate(certificate.id, { expiryDate: finalDay }, companyId);
    expect(() => change('submit')).toThrow(/尚未生效/);
    updateCertificate(certificate.id, { issueDate: firstDay, expiryDate: firstDay }, companyId);
    expect(() => change('submit')).toThrow(/计划结束前到期/);
    updateCertificate(certificate.id, { expiryDate: finalDay }, companyId);
    getDB().prepare('UPDATE personnel_certificates SET is_valid = 0 WHERE id = ?').run(certificate.id);
    expect(validateCertificates(permit.id, companyId)).toEqual({
      valid: true, issues: [], workStartTime: firstDay, workEndTime: finalMillisecond,
    });
    const submitted = change('submit');
    expect(submitted.events.at(-1)?.qualificationSnapshot).toEqual(validateCertificates(permit.id, companyId));

    // 模拟数据库中残留的旧流程异常，确认每个执行门禁重新校验。
    const updateExpiry = (expiry: number) =>
      getDB().prepare('UPDATE personnel_certificates SET expiry_date = ? WHERE id = ?').run(expiry, certificate.id);
    updateExpiry(firstDay);
    expect(() => change('approve')).toThrow(/计划结束前到期/);
    updateExpiry(finalDay);
    change('approve');
    vi.spyOn(Date, 'now').mockReturnValue(firstDay);
    updateExpiry(firstDay);
    expect(() => change('start')).toThrow(/计划结束前到期/);
    updateExpiry(finalDay);
    change('start');
    change('suspend');
    updateExpiry(firstDay);
    expect(() => change('resume')).toThrow(/计划结束前到期/);
    expect(current().status).toBe('suspended');
  });

  it('新建和更新只接受有效毫秒，草稿可编辑直到计划起止顺序有效', () => {
    open();
    const { permit, current, change, qualify } = fixture();
    const { companyId, workTypeId, workLocation, workContent, applicantName } = permit;
    const data = { companyId, workTypeId, workLocation, workContent, applicantName };
    qualify();
    const original = current();
    const invalidTimes = [String(firstDay), new Date(firstDay).toISOString(), NaN, Infinity, -1, 0.5, 8_640_000_000_000_001, Number.MAX_SAFE_INTEGER + 1];
    for (const invalid of invalidTimes) {
      const time = invalid as number;
      expect(() => createWorkPermit({ ...data, workStartTime: time, workEndTime: finalDay })).toThrow(/时间无效/);
      expect(() => createWorkPermit({ ...data, workStartTime: firstDay, workEndTime: time })).toThrow(/时间无效/);
      expect(() => updateWorkPermit(permit.id, {
        expectedRevision: original.revision, workEndTime: time,
      }, companyId)).toThrow(/类型无效/);
    }
    expect(getWorkPermits({ companyId })).toHaveLength(1);
    expect(current()).toEqual(original);

    const draft = createWorkPermit({ ...data, workStartTime: firstDay, workEndTime: 0 });
    expect(draft).toMatchObject({ status: 'draft', workStartTime: firstDay, workEndTime: 0 });
    const unordered = updateWorkPermit(permit.id, {
      expectedRevision: original.revision, workEndTime: firstDay,
    }, companyId);
    expect(() => change('submit')).toThrow(/计划起止时间无效/);
    expect(current()).toEqual(unordered);
    updateWorkPermit(permit.id, { expectedRevision: unordered.revision, workEndTime: finalDay }, companyId);
    expect(change('submit').status).toBe('submitted');
  });

  it('旧库文本计划拒绝资质与正式流转，草稿修正后可提交', () => {
    open();
    const { permit, current, change, qualify } = fixture();
    qualify();
    vi.spyOn(Date, 'now').mockReturnValue(firstDay);
    const setPeriod = getDB().prepare('UPDATE work_permits SET work_start_time = ?, work_end_time = ? WHERE id = ?');
    const textStart = new Date(firstDay).toISOString();
    const textEnd = new Date(finalMillisecond).toISOString();
    const checkLegacyPeriod = (action: WorkPermitAction) => {
      setPeriod.run(textStart, textEnd, permit.id);
      const before = current();
      expect(before).toMatchObject({ workStartTime: textStart, workEndTime: textEnd });
      expect(validateCertificates(permit.id, companyId)).toMatchObject({
        valid: false, issues: ['计划起止时间无效'],
      });
      expect(() => change(action)).toThrow(/计划起止时间无效/);
      expect(current()).toEqual(before);
    };

    checkLegacyPeriod('submit');
    updateWorkPermit(permit.id, {
      expectedRevision: current().revision, workStartTime: firstDay, workEndTime: finalMillisecond,
    }, companyId);
    change('submit');
    checkLegacyPeriod('approve');
    setPeriod.run(firstDay, finalMillisecond, permit.id);
    change('approve');
    checkLegacyPeriod('start');
    setPeriod.run(firstDay, finalMillisecond, permit.id);
    change('start');
    change('suspend');
    checkLegacyPeriod('resume');
  });

  it('事件写入失败时回滚状态、审核摘要、人员、证书及版本', () => {
    open();
    const { permit, current, change, qualify } = fixture();
    const { certificate } = qualify();
    const db = getDB();
    const submitted = change('submit');
    db.exec(`CREATE TRIGGER test_fail_event BEFORE INSERT ON work_permit_events
      BEGIN SELECT RAISE(ABORT, 'test event failure'); END;`);
    expect(() => change('approve')).toThrow('test event failure');
    expect(current()).toEqual(submitted);
    db.exec('DROP TRIGGER test_fail_event');
    const rejected = change('reject');
    db.exec(`CREATE TRIGGER test_fail_event BEFORE INSERT ON work_permit_events
      BEGIN SELECT RAISE(ABORT, 'test event failure'); END;`);
    expect(() => addPersonnel(permit.id, { name: '回滚', role: '监护人' }, companyId)).toThrow('test event failure');
    expect(() => deleteCertificate(certificate.id, companyId)).toThrow('test event failure');
    expect(current()).toEqual(rejected);
  });

  it('同库企业的读取、证书和人员变更、导入、状态流转彼此隔离', () => {
    open();
    const { permit, current, qualify } = fixture(anotherCompany);
    const { person, certificate } = qualify();
    const report = saveAIAnalysisReport({
      workPermitId: permit.id, reportType: 'gsa', overallRiskScore: 1, riskLevel: 'low',
      reportContent: '历史报告', recommendations: [],
    });
    const original = current();
    expect(getWorkPermits({ companyId })).toEqual([]);
    expect(getWorkPermitById(permit.id, companyId)).toBeNull();
    expect(getAIAnalysisReport(report.id, companyId)).toBeNull();
    for (const mutate of [
      () => getPersonnelExcelSnapshot(companyId, permit.id),
      () => validateCertificates(permit.id, companyId),
      () => updateWorkPermit(permit.id, { expectedRevision: original.revision, workLocation: '越权' }, companyId),
      () => deleteWorkPermit(permit.id, companyId),
      () => addPersonnel(permit.id, { name: '越权', role: '监护人' }, companyId),
      () => updatePersonnel(person.id, { name: '越权' }, companyId),
      () => deletePersonnel(person.id, companyId),
      () => addCertificate(person.id, { certificateType: '越权' }, companyId),
      () => updateCertificate(certificate.id, { certificateNumber: '越权' }, companyId),
      () => deleteCertificate(certificate.id, companyId),
      () => importPersonnelRows(companyId, permit.id, original.revision, []),
      () => transitionWorkPermitLifecycle({ id: permit.id, expectedRevision: original.revision, action: 'cancel', actor: '甲', note: '越权' }, companyId),
    ]) {
      expect(mutate).toThrow(/当前企业.*不存在/);
    }
    expect(current()).toEqual(original);
  });

  it('普通变更使 Excel 快照失效，导入可重试且冲突行回滚整批', () => {
    open();
    const { permit, current, qualify, certificateData } = fixture();
    const { person, certificate } = qualify();
    const snapshot = getPersonnelExcelSnapshot(companyId, permit.id);
    expect(snapshot.personnel?.[0].certificates).toHaveLength(1);
    updatePersonnel(person.id, { phone: '010' }, companyId);
    updateCertificate(certificate.id, { issuingAuthority: '单位一' }, companyId);
    expect(current().revision).toBe(snapshot.revision + 2);
    expect(() => importPersonnelRows(companyId, permit.id, snapshot.revision, [])).toThrow(/人员数据已变更/);

    const fresh: PersonnelImportRow = { name: '新人员', employeeId: '002', role: '监护人', certificates: [certificateData] };
    const different: PersonnelImportRow = { name: '其他姓名', employeeId: '001', role: '作业人员', rowNumber: 9, certificates: [] };
    const before = current();
    expect(() => importPersonnelRows(companyId, permit.id, before.revision, [fresh, different])).toThrow(/第9行.*姓名/);
    expect(current()).toEqual(before);
    const rows = [fresh, { ...fresh, certificates: [] }];
    expect(importPersonnelRows(companyId, permit.id, before.revision, rows))
      .toEqual({ addedPersonnel: 1, addedCertificates: 1, skippedDuplicates: 1 });
    const imported = current();
    expect(imported.revision).toBe(before.revision + 1);
    expect(imported.events).toHaveLength(before.events.length + 1);
    expect(imported.events.at(-1)).toMatchObject({ action: 'roster', note: 'Excel导入人员及资质' });
    expect(importPersonnelRows(companyId, permit.id, imported.revision, rows))
      .toEqual({ addedPersonnel: 0, addedCertificates: 0, skippedDuplicates: 3 });
    expect(current()).toEqual(imported);
    expect(() => importPersonnelRows(companyId, permit.id, imported.revision, [{
      ...fresh, rowNumber: 20, certificates: [{ ...certificateData, issueDate: finalDay }],
    }])).toThrow(/第20行.*发证日期/);
    expect(current()).toEqual(imported);
    deleteCertificate(certificate.id, companyId);
    deletePersonnel(person.id, companyId);
    expect(current().revision).toBe(imported.revision + 2);
    expect(current().events.slice(-2).map(event => event.note)).toEqual(['删除资质证书', '删除人员']);
    deleteWorkPermit(permit.id, companyId);
    expect(getWorkPermitById(permit.id, companyId)).toBeNull();
    expect(getDB().prepare('SELECT COUNT(*) AS count FROM work_permit_events').get()).toEqual({ count: 0 });
  });
});

function legacyFixture(version: '3' | '8', broken = false) {
  const dir = open();
  const { permit, current, qualify } = fixture();
  const { person, certificate } = qualify();
  const report = saveAIAnalysisReport({
    workPermitId: permit.id, reportType: 'gsa', overallRiskScore: 1, riskLevel: 'low',
    reportContent: '历史报告', recommendations: ['历史建议'],
  });
  const db = getDB();
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec('DROP TABLE work_permit_events; ALTER TABLE work_permits DROP COLUMN revision;');
    const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'work_permits'").get() as { sql: string };
    const columns = (db.pragma('table_info(work_permits)') as { name: string }[]).map(column => column.name).join(', ');
    db.exec(ddl.sql.replace(/^(CREATE TABLE )"?work_permits"?/, '$1legacy_permits')
      .replace(/, 'executing', 'suspended', 'closed'/, ''));
    db.exec(`
      INSERT INTO legacy_permits (${columns}) SELECT ${columns} FROM work_permits;
      DROP TABLE work_permits;
      ALTER TABLE legacy_permits RENAME TO work_permits;
      ALTER TABLE work_permits ADD COLUMN legacy_custom TEXT;
      CREATE INDEX idx_test_legacy_permits ON work_permits(legacy_custom);
      UPDATE work_permits SET status = 'ai_completed', ai_report_id = '${report.id}', legacy_custom = '保留';
      UPDATE settings SET value = '${version}' WHERE key = 'schema_version';
    `);
    if (broken) {
      db.prepare('UPDATE work_permit_personnel SET work_permit_id = ? WHERE id = ?').run('missing-parent', person.id);
    }
  })();
  closeDB();
  return { dir, permit, current, person, certificate, report };
}

describe('C2a 许可迁移（真实 SQLite）', () => {
  it.each(['3', '8'] as const)('schema %s 保留旧状态、人员、证书、报告、自定义列、索引和迁移备份', version => {
    const { dir, permit, current, person, certificate, report } = legacyFixture(version);
    initDatabase(dir);
    expect(current()).toMatchObject({
      status: 'ai_completed', aiReportId: report.id, revision: 0, events: [],
      personnel: [{ id: person.id, certificates: [{ id: certificate.id }] }],
    });
    expect(getAIAnalysisReport(report.id, companyId)).toEqual(report);
    expect(getDB().prepare('SELECT legacy_custom FROM work_permits WHERE id = ?').get(permit.id)).toEqual({ legacy_custom: '保留' });
    expect(getDB().prepare("SELECT name FROM sqlite_master WHERE name = 'idx_test_legacy_permits'").get()).toBeTruthy();
    expect(getDB().pragma('foreign_key_check')).toEqual([]);
    expect(getDB().pragma('foreign_keys', { simple: true })).toBe(1);
    expect(getDB().prepare("SELECT value FROM settings WHERE key = 'schema_version'").get()).toEqual({ value: String(CURRENT_SCHEMA_VERSION) });
    const approved = transitionWorkPermitLifecycle({
      id: permit.id, expectedRevision: 0, action: 'approve', actor: '历史审核人', note: '人工核对完成',
    }, companyId);
    expect(approved.status).toBe('approved');
    vi.spyOn(Date, 'now').mockReturnValue(firstDay);
    const started = transitionWorkPermitLifecycle({
      id: permit.id, expectedRevision: 1, action: 'start', actor: '负责人', note: '开始作业',
    }, companyId);
    expect(started.status).toBe('executing');

    const backup = new Database(path.join(dir, 'compliance-vault.db.backup'), { readonly: true });
    try {
      expect(backup.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get()).toEqual({ value: version });
      expect(backup.prepare('SELECT status FROM work_permits WHERE id = ?').get(permit.id)).toEqual({ status: 'ai_completed' });
      expect(backup.prepare('SELECT id FROM personnel_certificates').get()).toEqual({ id: certificate.id });
    } finally {
      backup.close();
    }
  });

  it('外键完整性检查失败时回滚 schema 8 表重建，并保留恢复用备份', () => {
    const { dir, permit, person, certificate, report } = legacyFixture('8', true);
    expect(() => initDatabase(dir)).toThrow(/迁移失败，已回滚.*外键完整性检查失败/);
    const db = getDB();
    expect(db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get()).toEqual({ value: '8' });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('work_permits_c2a', 'work_permit_events')").all()).toEqual([]);
    expect(() => db.prepare("UPDATE work_permits SET status = 'executing' WHERE id = ?").run(permit.id)).toThrow(/CHECK constraint/);
    expect(db.prepare('SELECT id, work_permit_id FROM work_permit_personnel').get())
      .toEqual({ id: person.id, work_permit_id: 'missing-parent' });
    expect(db.prepare('SELECT id FROM personnel_certificates').get()).toEqual({ id: certificate.id });
    expect(db.prepare('SELECT id FROM ai_analysis_reports').get()).toEqual({ id: report.id });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(fs.existsSync(path.join(dir, 'compliance-vault.db.backup'))).toBe(true);
  });
});
