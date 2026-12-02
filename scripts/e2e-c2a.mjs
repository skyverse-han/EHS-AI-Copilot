import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const tempParent = await realpath(os.tmpdir());
const temp = await mkdtemp(path.join(tempParent, 'compliancevault-c2a-'));
const userData = path.join(temp, 'userData');
const queue = path.join(userData, 'dialogs.json');
const out = path.join(root, 'artifacts/c2a-20261109', 'e2e-' + new Date().toISOString().replace(/[:.]/g, '-'));
const emptyQueue = { save: [], open: [], message: [] };
const passes = [];
const ownedProcesses = [];
const pageErrors = [];
const alerts = [];
const dialogErrors = [];
let app;
let page;

function assertChild(parent, child) {
  assert(path.isAbsolute(child));
  const relative = path.relative(parent, child);
  assert(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
    'Expected isolated path: ' + child);
}

function pass(name) {
  passes.push(name);
  console.log('PASS ' + name);
}

async function launch() {
  assertChild(tempParent, userData);
  app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(root, 'scripts/e2e-entry.cjs')],
    env: {
      ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: queue,
    },
  });
  ownedProcesses.push(app.process());
  console.log('OWNED_PID ' + app.process().pid + ' TEMP ' + temp);
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => {
    alerts.push(dialog.message());
    try {
      await dialog.accept();
    } catch (error) {
      // Electron can dismiss an alert before Playwright answers its opening event.
      if (!/No dialog is showing/.test(error.message)) dialogErrors.push(error.message);
    }
  });
  assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData')), userData);
  await page.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0);
}

async function shot(name) {
  await page.screenshot({ path: path.join(out, name + '.png') });
  await writeFile(path.join(out, name + '.txt'), await page.locator('body').innerText());
}

async function raw(method, ...args) {
  return page.evaluate(({ method, args }) => window.electronAPI[method](...args), { method, args });
}

async function call(method, ...args) {
  const result = await raw(method, ...args);
  assert.equal(result.success, true, method + ' ' + JSON.stringify(result));
  return result.data;
}

async function reject(method, args, pattern) {
  const result = await raw(method, ...args);
  assert.equal(result.success, false, method + ' ' + JSON.stringify(result));
  assert.match(result.error, pattern, method);
}

function button(name) {
  return page.getByRole('button', { name, exact: typeof name === 'string' });
}

async function chooseModule(name) {
  await page.getByTitle('切换功能模块').click();
  await button(name).click();
}

async function waitCompany(name) {
  const current = page.locator('div.relative.mb-2 > button').filter({
    has: page.getByText(name, { exact: true }),
  });
  await current.waitFor();
  const company = await call('getActiveCompany');
  assert.equal(company.name, name);
  assertChild(userData, company.dataPath);
  assertChild(await realpath(userData), await realpath(company.dataPath));
  return company;
}

async function createCompany(name, industry) {
  await page.getByPlaceholder('如：XX科技有限公司').fill(name);
  await page.locator('#wizard-industry').selectOption(industry);
  await button('开始使用').click();
  await button(/^导入任务与法规搜索(?: \d+)?$/).waitFor();
}

const companyMenu = () => page.locator('div.absolute.bottom-full');
async function openCompanyMenu() {
  await page.locator('div.relative.mb-2 > button').first().click();
}

async function switchCompany(name) {
  await openCompanyMenu();
  await companyMenu().getByRole('button').filter({ hasText: name }).click();
  const company = await waitCompany(name);
  await page.waitForFunction(() => document.activeElement?.id === 'workspace-content');
  await page.waitForFunction(() => document.querySelector('div.relative.mb-2 > button')?.getAttribute('aria-expanded') === 'false');
  return company;
}

async function verifyFailedCompanySwitch(active, target, activePermit) {
  const configPath = path.join(userData, 'companies.json');
  const configBefore = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(configBefore.activeCompanyId, active.id);
  const dbPath = path.join(target.dataPath, 'compliance-vault.db');
  assertChild(await realpath(userData), await realpath(dbPath));
  const savedDbPath = dbPath + '.switch-test';

  // 用目录占据目标 SQLite 文件路径，让真实数据库打开失败。甲企业保持可用。
  await rename(dbPath, savedDbPath);
  try {
    await mkdir(dbPath);
    try {
      const { result, sessionBefore, sessionAfter, events } = await page.evaluate(async id => {
        const api = window.electronAPI;
        const sessionBefore = await api.getCompanySession();
        const events = [];
        api.onCompanySessionChanged(event => events.push(event));
        const result = await api.switchCompany(id);
        const sessionAfter = await api.getCompanySession();
        return { result, sessionBefore, sessionAfter, events };
      }, target.id);
      assert.equal(result.success, false);
      assert.match(result.code, /^SQLITE_CANTOPEN/);
      assert.equal(sessionBefore.success, true);
      assert.equal(sessionBefore.data.companyId, active.id);
      assert.deepEqual(sessionAfter, sessionBefore);
      assert.deepEqual(events, []);
      assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), configBefore);
      assert.deepEqual(await call('getActiveCompany'), active);
      assert.equal((await call('getStartupState')).type, 'ready');
      assert.deepEqual(await call('getWorkPermitById', activePermit.id), activePermit);

      const marker = await call('createWorkType', { name: '切换回滚后写入验证', category: 'custom' });
      assert.ok((await call('getWorkTypes')).some(item => item.id === marker.id));
      await call('deleteWorkType', marker.id);
    } finally {
      await rmdir(dbPath);
    }
  } finally {
    await rename(savedDbPath, dbPath);
  }
  pass('目标 SQLite 打开失败后恢复完整企业配置和原数据库读写，会话版本不变且无切换事件');
}

async function enqueue(kind, ...items) {
  const pending = JSON.parse(await readFile(queue, 'utf8'));
  assert.deepEqual(pending[kind], [], 'Unexpected unread dialog: ' + kind);
  pending[kind].push(...items);
  await writeFile(queue, JSON.stringify(pending));
}

const headers = ['姓名', '工号', '电话', '角色', '证书类型', '证书编号', '发证日期', '到期日期', '发证机关'];
const workTypeName = 'C2a 测试动火';
const row = ['测试甲', '0001', '012340', '负责人', workTypeName, '0007', '2024-02-29', '2030-03-01', '测试发证机关'];

async function fixture(filename, rows, mergedRange) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('人员与资质');
  sheet.addRow(headers);
  sheet.addRows(rows);
  if (mergedRange) sheet.mergeCells(mergedRange);
  const filePath = path.join(userData, filename);
  await workbook.xlsx.writeFile(filePath);
  await copyFile(filePath, path.join(out, filename));
  return filePath;
}

async function readRows(filePath, sheetName) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.getWorksheet(sheetName);
  assert(sheet, 'Missing XLSX sheet ' + sheetName);
  const rows = [];
  sheet.eachRow(row => rows.push(row.values.slice(1)));
  return rows;
}

async function snapshot(company) {
  const actualPath = await realpath(company.dataPath);
  assertChild(await realpath(userData), actualPath);
  const Database = require('better-sqlite3');
  const db = new Database(path.join(actualPath, 'compliance-vault.db'), { readonly: true, fileMustExist: true });
  try {
    const tables = [
      'work_types', 'work_permits', 'work_permit_personnel', 'personnel_certificates', 'work_permit_events',
      'dp_activities', 'dp_risk_items', 'dp_control_measures', 'dp_inspection_items',
    ];
    return Object.fromEntries(tables.map(table => [table, db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()]));
  } finally {
    db.close();
  }
}

function fingerprint(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

async function createPermit(company, workType, now) {
  return call('createWorkPermit', {
    workTypeId: workType.id, companyId: company.id, workLocation: '测试车间',
    workStartTime: now - 20 * 60_000, workEndTime: now + 90 * 60_000,
    workContent: '检查设备', applicantName: '测试申请人',
  });
}

async function riskSeed(company, prefix, count) {
  await call('saveRiskCompanyProfile', {
    id: company.id, name: company.name, industry: company.industry, scale: '100人',
    processDesc: prefix + '合成生产流程', specialEquipment: [], chemicals: [], riskTags: [],
  });
  const items = Array.from({ length: count }, (_, index) => ({
    suffix: index + 1, l: index, level: index === 0 ? 'blue' : 'red',
    frequency: index === 0 ? 'daily' : 'monthly',
  }));
  const activities = await call('dpSaveActivities', items.map(item => ({
    companyId: company.id, name: prefix + '活动' + item.suffix, activityType: 'regular',
    sortOrder: item.suffix, status: 'confirmed', source: 'manual',
  })));
  const risks = await call('dpSaveRiskItems', items.map((item, index) => ({
    activityId: activities[index].id, companyId: company.id, hazardSource: prefix + '危险源' + item.suffix,
    hazardCategory: 'energy', accidentType: '灼伤', evalMethod: 'lec',
    lecL: item.l, lecE: 2, lecC: 4, lecD: item.l * 8, riskLevel: item.level,
    legalBasis: '规程' + item.suffix, aiAdjusted: 0,
    matrixLikelihood: null, matrixSeverity: null, matrixLevel: null, adjustReason: null,
  })));
  const measures = await call('dpSaveControlMeasures', risks.map((risk, index) => ({
    riskItemId: risk.id, hierarchy: 'engineering', controlLevel: 'post',
    content: prefix + '隔离' + items[index].suffix, responsibleRole: '巡检员',
  })));
  const inspections = await call('dpSaveInspectionItems', risks.map((risk, index) => ({
    riskItemId: risk.id, companyId: company.id, frequency: items[index].frequency, controlLevel: 'post',
    content: prefix + '检查' + items[index].suffix, standard: '隔离完整', method: '目视', responsibleRole: '巡检员',
  })));
  return { activities, risks, measures, inspections };
}

async function selectPermit(permit) {
  await page.getByText(permit.permitNumber, { exact: true }).click();
  await page.getByRole('heading', { name: permit.permitNumber, exact: true }).waitFor();
}

async function dismissToast(message) {
  const announcement = page.getByRole('status').filter({ hasText: message });
  await announcement.waitFor();
  const toast = page.getByRole('button', { name: '关闭通知' }).locator('..').filter({ hasText: message });
  await toast.getByRole('button', { name: '关闭通知' }).click();
  await toast.waitFor({ state: 'hidden' });
  await announcement.waitFor({ state: 'hidden' });
}

async function riskExport(label, filePath) {
  // The native save dialog has accepted this exact existing file for overwrite.
  await writeFile(filePath, 'Existing test file');
  const count = alerts.length;
  await enqueue('save', { canceled: false, filePath });
  await button(label).click();
  await button(label).and(page.locator(':enabled')).waitFor();
  await dismissToast('已导出：' + filePath);
  assert.equal(alerts.length, count);
  await copyFile(filePath, path.join(out, path.basename(filePath)));
}

async function rejectRiskExportTargets(label, basename) {
  const wrongExtension = path.join(userData, basename + '.txt');
  const directory = path.join(userData, basename + '-directory.xlsx');
  await mkdir(directory);
  const marker = path.join(directory, 'keep.txt');
  const original = 'Existing test content';
  await writeFile(wrongExtension, original);
  await writeFile(marker, original);
  for (const [filePath, expected] of [
    [wrongExtension, /请将文件保存为 \.xlsx/],
    [directory, /保存目标必须是普通文件/],
  ]) {
    const alertCount = alerts.length;
    await enqueue('save', { canceled: false, filePath });
    await button(label).click();
    await button(label).and(page.locator(':enabled')).waitFor();
    const error = page.getByRole('alert').filter({ hasText: '导出失败：' }).filter({ hasText: expected });
    await error.waitFor();
    assert.equal(alerts.length, alertCount);
  }
  assert.equal(await readFile(wrongExtension, 'utf8'), original);
  assert.equal(await readFile(marker, 'utf8'), original);
}

async function cancelRiskExport(label, filePath) {
  const existing = await readFile(filePath);
  const alertCount = alerts.length;
  const toastIds = new Set(await page.locator('[data-toast-id]').evaluateAll(items => items.map(item => item.getAttribute('data-toast-id'))));
  await enqueue('save', { canceled: true, filePath });
  await button(label).click();
  await button(label).and(page.locator(':enabled')).waitFor();
  assert.deepEqual(JSON.parse(await readFile(queue, 'utf8')).save, []);
  assert.deepEqual(await readFile(filePath), existing);
  assert.equal(alerts.length, alertCount);
  const afterToastIds = await page.locator('[data-toast-id]').evaluateAll(items => items.map(item => item.getAttribute('data-toast-id')));
  const newToastIds = afterToastIds.filter(id => id && !toastIds.has(id));
  assert.deepEqual(newToastIds, []);
  assert.equal(await page.getByRole('alert').filter({ hasText: '导出失败：' }).count(), 0);
}

async function main() {
  await mkdir(userData, { recursive: true });
  await mkdir(out, { recursive: true });
  await writeFile(queue, JSON.stringify(emptyQueue));
  await launch();
  await page.getByPlaceholder('如：XX科技有限公司').waitFor();
  await shot('01-first-launch');
  await createCompany('C2a甲企业', '制造业');
  const companyA = await waitCompany('C2a甲企业');
  await openCompanyMenu();
  await companyMenu().getByRole('button', { name: '新增公司', exact: true }).click();
  await createCompany('C2a乙企业', '能源');
  const companyB = await switchCompany('C2a乙企业');
  assert.notEqual(companyA.id, companyB.id);
  pass('通过首次使用和新增公司界面建立甲乙隔离数据库');

  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const typeB = await call('createWorkType', { name: 'C2a乙测试类型', category: 'custom' });
  const permitB = await createPermit(companyB, typeB, now);
  await riskSeed(companyB, '乙企业', 1);
  const bFingerprint = fingerprint(await snapshot(companyB));
  const activeCompanyA = await switchCompany(companyA.name);
  const type = await call('createWorkType', { name: workTypeName, category: 'custom' });
  const initial = await createPermit(companyA, type, now);
  await verifyFailedCompanySwitch(activeCompanyA, companyB, initial);
  const permitId = initial.id;
  const readPermit = () => call('getWorkPermitById', permitId);
  const risks = await riskSeed(companyA, '甲企业', 2);
  await chooseModule('危险作业许可管理');
  await selectPermit(initial);

  const location = page.getByPlaceholder('请输入作业地点');
  const content = page.getByPlaceholder('请详细描述作业内容');
  await location.fill('测试车间一号区');
  await content.fill('更换设备防护件');
  await button('保存').click();
  await button('保存').and(page.locator(':enabled')).waitFor();
  let current = await readPermit();
  assert.equal(current.workLocation, '测试车间一号区');
  assert.equal(current.workContent, '更换设备防护件');
  assert.equal(current.revision, initial.revision + 1);
  assert.deepEqual(current.events, initial.events);
  const existingPermits = await call('getWorkPermits');
  await reject('createWorkPermit', [{
    workTypeId: type.id, companyId: companyA.id, workLocation: '测试车间',
    workStartTime: String(now), workEndTime: now + 60_000,
    workContent: '测试无效计划类型', applicantName: '测试申请人',
  }], /请求参数不符合接口约束/);
  await reject('updateWorkPermit', [permitId, {
    expectedRevision: current.revision, workEndTime: String(current.workEndTime),
  }], /请求参数不符合接口约束/);
  assert.deepEqual(await call('getWorkPermits'), existingPermits);
  await reject('updateWorkPermit', [permitId, { expectedRevision: current.revision, reviewStatus: 'approved' }], /请求参数不符合接口约束/);
  await reject('updateWorkPermit', [permitId, { expectedRevision: initial.revision, workContent: '旧版本写入' }], /变更/);
  await reject('transitionWorkPermitLifecycle', [{ id: permitId, expectedRevision: current.revision, action: 'approve', actor: '测试', note: '非法批准' }], /状态/);
  assert.deepEqual(await readPermit(), current);
  assert(await button('提交审核').isDisabled());
  await page.getByLabel('操作人', { exact: true }).fill('测试申请人');
  await page.getByLabel('操作说明', { exact: true }).fill('尝试无资质提交');
  await button('提交审核').click();
  await page.getByRole('alert').filter({ hasText: '至少录入一名作业人员' }).waitFor();
  assert.deepEqual(await readPermit(), current);
  await shot('02-no-qualification');
  pass('UI保存白名单字段，空资质、错误计划时间类型、伪造审核、旧版本和非法批准不改变许可');

  await button('作业人员').click();
  const importPath = await fixture('personnel-input.xlsx', [[...row.slice(0, 6), new Date('2024-02-29T00:00:00Z'), ...row.slice(7)]]);
  async function importFrom(filePath, message, role) {
    await enqueue('open', { canceled: false, filePaths: [filePath] });
    await button('导入 XLSX').click();
    if (role === 'status') await dismissToast(message);
    else await page.getByRole(role).filter({ hasText: message }).waitFor();
  }
  await importFrom(importPath, '导入成功：新增人员 1，证书 1，重复 0', 'status');
  const withRoster = await readPermit();
  assert.equal(withRoster.revision, current.revision + 1);
  assert.equal(withRoster.events.at(-1).action, 'roster');
  assert.equal(withRoster.personnel.length, 1);
  const person = withRoster.personnel[0];
  assert.deepEqual([person.name, person.employeeId, person.phone, person.role], row.slice(0, 4));
  assert.equal(person.certificates.length, 1);
  const certificate = person.certificates[0];
  assert.equal(certificate.certificateNumber, '0007');
  assert.equal(certificate.issueDate, new Date(2024, 1, 29).getTime());
  assert.equal(certificate.expiryDate, new Date(2030, 2, 1).getTime());
  await importFrom(importPath, '导入成功：新增人员 0，证书 0，重复 2', 'status');
  assert.deepEqual(await readPermit(), withRoster);
  const newPerson = ['新人员', '0002', '012341', '监护人', ...row.slice(4)];
  const invalid = [...row];
  invalid[6] = '2025-02-29';
  const conflict = [...row];
  conflict[7] = '2030-03-02';
  await importFrom(await fixture('personnel-invalid.xlsx', [newPerson, invalid]), '第3行 发证日期', 'alert');
  assert.deepEqual(await readPermit(), withRoster);
  await importFrom(await fixture('personnel-conflict.xlsx', [newPerson, [], conflict]), '第4行证书', 'alert');
  assert.deepEqual(await readPermit(), withRoster);
  await importFrom(await fixture('personnel-merged.xlsx', [newPerson], 'A2:B2'), '合并单元格', 'alert');
  assert.deepEqual(await readPermit(), withRoster);
  const personnelPath = path.join(userData, 'personnel-export.xlsx');
  await enqueue('save', { canceled: false, filePath: personnelPath });
  await button('导出 XLSX').click();
  await dismissToast('已导出：' + personnelPath);
  assert.deepEqual(await readRows(personnelPath, '人员与资质'), [headers, row]);
  assert.deepEqual((await readRows(personnelPath, '来源')).slice(0, 4), [
    ['项目', '值'], ['企业ID', companyA.id], ['作业票ID', permitId], ['版本', withRoster.revision],
  ]);
  await copyFile(personnelPath, path.join(out, 'personnel-export.xlsx'));
  await button('验证资质').click();
  await page.getByText('✓ 所有人员资质验证通过', { exact: true }).waitFor();
  await shot('03-qualification-and-export');
  pass('UI导入真实XLSX，幂等，非法日期、跨行冲突及合并单元格不修改许可，导出重开逐格一致');

  const statusLabels = {
    submitted: '已提交', rejected: '已驳回', approved: '已批准',
    executing: '执行中', suspended: '已暂停', closed: '已关闭',
  };
  async function move(action, label, status, actor, note) {
    const before = await readPermit();
    await page.getByLabel('操作人', { exact: true }).fill(actor);
    await page.getByLabel('操作说明', { exact: true }).fill(note);
    await button(label).click();
    const title = page.getByRole('heading', { name: initial.permitNumber, exact: true });
    await title.locator('..').getByText(statusLabels[status], { exact: true }).waitFor();
    const after = await readPermit();
    assert.equal(after.status, status);
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.events.length, before.events.length + 1);
    assert.deepEqual(after.events.slice(0, -1), before.events);
    const event = after.events.at(-1);
    assert.equal(event.permitId, permitId);
    assert.equal(event.action, action);
    assert.equal(event.fromStatus, before.status);
    assert.equal(event.toStatus, status);
    assert.equal(event.actor, actor);
    assert.equal(event.note, note);
    assert(event.id && event.createdAt > 0);
    if (['submit', 'approve', 'start', 'resume'].includes(action)) {
      assert.deepEqual(event.qualificationSnapshot, {
        valid: true, issues: [], workStartTime: after.workStartTime, workEndTime: after.workEndTime,
      });
    }
    if (['approve', 'reject'].includes(action)) {
      assert.equal(after.reviewStatus, status);
      assert.equal(after.reviewerName, actor);
      assert.equal(after.reviewComments, note);
      assert.equal(after.reviewTime, event.createdAt);
    }
    return after;
  }
  const submitted = await move('submit', '提交审核', 'submitted', '测试申请人', '申请作业审核');
  assert.equal(await button('导入 XLSX').count(), 0);
  assert.equal(await button('+ 添加人员').count(), 0);
  await reject('addWorkPermitPersonnel', [permitId, { name: '冻结后写入', role: '负责人' }], /修改|草稿/);
  await reject('updateWorkPermitPersonnel', [person.id, { name: '冻结后写入' }], /修改|草稿/);
  await reject('updatePersonnelCertificate', [certificate.id, { certificateNumber: '篡改' }], /修改|草稿/);
  await reject('updateWorkPermit', [permitId, { expectedRevision: submitted.revision, workContent: '冻结后写入' }], /修改|草稿/);
  assert.deepEqual(await readPermit(), submitted);
  await move('reject', '驳回', 'rejected', '测试审核人甲', '明确隔离范围');
  await button('基本信息').click();
  await content.fill('更换设备防护件并确认东侧隔离');
  await button('保存').click();
  await button('保存').and(page.locator(':enabled')).waitFor();
  assert.equal((await readPermit()).workContent, '更换设备防护件并确认东侧隔离');
  const submittedAgain = await move('submit', '提交审核', 'submitted', '测试申请人', '补充隔离范围后再次提交');
  assert.equal(submittedAgain.reviewStatus, null);
  assert.equal(submittedAgain.reviewerName, null);
  await move('approve', '批准', 'approved', '测试审核人乙', '批准计划与隔离措施');
  await move('start', '开始作业', 'executing', '测试负责人', '现场确认后开始');
  await move('suspend', '暂停', 'suspended', '测试负责人', '停工复查');
  await move('resume', '恢复', 'executing', '测试负责人', '现场复查后恢复');
  const closed = await move('close', '完成关闭', 'closed', '测试负责人', '完成清场与交接');
  assert.equal(closed.reviewStatus, 'approved');
  assert.equal(closed.reviewerName, '测试审核人乙');
  assert.deepEqual(closed.personnel, withRoster.personnel);
  await button('审核信息').click();
  await page.getByRole('heading', { name: '操作历史', exact: true }).waitFor();
  await page.getByText('完成清场与交接', { exact: true }).scrollIntoViewIfNeeded();
  await shot('04-closed-history');
  await reject('transitionWorkPermitLifecycle', [{ id: permitId, expectedRevision: closed.revision, action: 'start', actor: '测试', note: '非法重开' }], /状态/);
  await reject('deleteWorkPermit', [permitId], /删除/);
  assert.deepEqual(await readPermit(), closed);
  pass('真实界面提交、驳回、修正再审、批准、执行、暂停、恢复、关闭，逐步复读版本事件与审核摘要');

  await chooseModule('风险分级管控');
  for (const label of ['作业活动梳理', '危险源辨识与风险评价']) await button(new RegExp('^' + label)).click();
  await page.locator('select').filter({ has: page.getByRole('option', { name: '选择作业活动', exact: true }) })
    .selectOption(String(risks.activities[0].id));
  await page.getByRole('heading', { name: risks.risks[0].hazardSource, exact: true }).waitFor();
  await page.getByText(risks.risks[0].legalBasis, { exact: true }).waitFor();
  const riskLabel = '导出企业风险清单 XLSX';
  const riskPath = path.join(userData, 'risk-export.xlsx');
  await riskExport(riskLabel, riskPath);
  const riskRows = await readRows(riskPath, '风险清单');
  assert.deepEqual(riskRows[0], [
    '风险ID', '活动ID', '作业活动', '危险源', '危险源类别', '事故类型', '评价方法', 'L', 'E', 'C',
    '实际D', '风险等级', '法规依据', '管控措施', '责任岗位', '矩阵可能性', '矩阵严重性', '矩阵等级',
  ]);
  assert.deepEqual(riskRows.slice(1), risks.risks.map((risk, index) => [
    risk.id, risk.activityId, risks.activities[index].name, risk.hazardSource, risk.hazardCategory, risk.accidentType,
    risk.evalMethod, risk.lecL, risk.lecE, risk.lecC, risk.lecD, index === 0 ? '低风险' : '重大风险',
    risk.legalBasis, risks.measures[index].content, risks.measures[index].responsibleRole, '', '', '',
  ]));
  await cancelRiskExport(riskLabel, riskPath);
  await rejectRiskExportTargets(riskLabel, 'risk-export');
  await shot('05-risk-export');
  for (const label of ['管控措施生成', '隐患排查表生成']) await button(new RegExp('^' + label)).click();
  await page.locator('select').filter({ has: page.getByRole('option', { name: '选择风险条目', exact: true }) })
    .selectOption(String(risks.risks[0].id));
  await page.getByText(risks.inspections[0].content, { exact: true }).waitFor();
  const inspectionPath = path.join(userData, 'inspection-export.xlsx');
  const inspectionLabel = '导出企业隐患排查表 XLSX';
  await riskExport(inspectionLabel, inspectionPath);
  const inspectionRows = await readRows(inspectionPath, '隐患排查表');
  assert.deepEqual(inspectionRows[0], [
    '排查项ID', '风险ID', '活动ID', '作业活动', '危险源', '检查内容', '检查标准', '检查方式', '频率', '管控层级', '责任岗位',
  ]);
  assert.deepEqual(inspectionRows.slice(1), risks.inspections.map((item, index) => [
    item.id, item.riskItemId, risks.activities[index].id, risks.activities[index].name, risks.risks[index].hazardSource,
    item.content, item.standard, item.method, item.frequency, item.controlLevel, item.responsibleRole,
  ]));
  for (const file of [riskPath, inspectionPath]) {
    const stats = await readRows(file, '统计');
    const timestamp = stats[3][1];
    assert(Number.isFinite(Date.parse(timestamp)));
    assert.deepEqual(stats, [
      ['项目', '值'], ['企业', companyA.name], ['企业ID', companyA.id], ['导出时间', timestamp],
      ['活动数量', 2], ['风险数量', 2], ['排查项数量', 2], ['本表明细数量', 2],
      ['重大风险', 1], ['较大风险', 0], ['一般风险', 0], ['低风险', 1], ['未分级', 0],
      ['评分规则', 'LEC D=L×E×C；D值和风险等级采用保存值。'],
    ]);
  }
  await cancelRiskExport(inspectionLabel, inspectionPath);
  await rejectRiskExportTargets(inspectionLabel, 'inspection-export');
  assert.deepEqual((await readdir(userData)).filter(name => name.startsWith('.cv-c2a-')), []);
  await shot('06-inspection-export');
  pass('UI选中单个活动/风险时导出企业两项明细和统计，保留零LEC，确认覆盖、取消及非法路径保护均通过');

  await chooseModule('法规合规智能体检系统');
  await switchCompany(companyB.name);
  assert.deepEqual((await call('getWorkPermits')).map(item => item.id), [permitB.id]);
  assert.equal(await readPermit(), null);
  await reject('updateWorkPermit', [permitId, { expectedRevision: closed.revision, workContent: '异企修改' }], /企业|不存在/);
  await reject('transitionWorkPermitLifecycle', [{ id: permitId, expectedRevision: closed.revision, action: 'cancel', actor: '测试', note: '异企操作' }], /企业|不存在/);
  assert.equal(fingerprint(await snapshot(companyB)), bFingerprint);
  await switchCompany(companyA.name);
  await app.close();
  app = null;
  await launch();
  await button(/^导入任务与法规搜索(?: \d+)?$/).waitFor();
  await waitCompany(companyA.name);
  assert.deepEqual(await readPermit(), closed);
  await chooseModule('危险作业许可管理');
  await selectPermit(initial);
  await button('审核信息').click();
  await page.getByText('完成清场与交接', { exact: true }).scrollIntoViewIfNeeded();
  await shot('07-restart-closed');
  pass('乙企业不能读写甲许可，重启后甲许可关闭历史与人员证书完整');

  const beforeBackup = await snapshot(companyA);
  const backup = path.join(userData, 'c2a-backup.zip');
  await chooseModule('法规合规智能体检系统');
  await page.getByTitle('设置', { exact: true }).click();
  await button('数据管理').click();
  await enqueue('save', { canceled: false, filePath: backup });
  await button('导出数据').click();
  const visibleNotice = page.locator('[data-presence="visible"]').filter({ has: button('关闭通知') });
  await visibleNotice.getByText(`数据已导出到: ${backup}`, { exact: true }).waitFor({ state: 'visible' });
  const archive = await readFile(backup);
  assert(archive.length > 1000);
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  await copyFile(backup, path.join(out, 'c2a-backup.zip'));
  await button('取消').click();
  await switchCompany(companyB.name);
  await call('deleteCompany', companyA.id);
  const target = path.join(userData, 'empty-restore-target');
  await mkdir(target);
  assert.deepEqual(await readdir(target), []);
  await page.getByTitle('设置', { exact: true }).click();
  await button('数据管理').click();
  await enqueue('open', { canceled: false, filePaths: [backup] }, { canceled: false, filePaths: [target] });
  await enqueue('message', { response: 0 });
  await button('从 ZIP 备份恢复企业').click();
  const restored = await waitCompany(companyA.name);
  assert.equal(restored.id, companyA.id);
  assertChild(target, restored.dataPath);
  assert.deepEqual(await snapshot(restored), beforeBackup);
  assert.deepEqual(await readPermit(), closed);
  assert.equal(fingerprint(await snapshot(companyB)), bFingerprint);
  await chooseModule('危险作业许可管理');
  await selectPermit(initial);
  await button('审核信息').click();
  await page.getByText('完成清场与交接', { exact: true }).scrollIntoViewIfNeeded();
  await shot('08-zip-restore');
  assert.deepEqual(JSON.parse(await readFile(queue, 'utf8')), emptyQueue);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(alerts, []);
  assert.deepEqual(dialogErrors, []);
  await writeFile(path.join(out, 'state.json'), JSON.stringify({
    closed, companyIds: [companyA.id, companyB.id], restoredFingerprint: fingerprint(beforeBackup),
    companyBFingerprint: bFingerprint, backupSha256: createHash('sha256').update(archive).digest('hex'),
  }, null, 2));
  pass('实际ZIP恢复到空目标，许可人员证书事件及风险数据逐表相同，乙企业指纹不变');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  if (page) await shot('failure').catch(() => {});
} finally {
  try {
    if (app) await app.close();
    for (const child of ownedProcesses) {
      assert(child.exitCode !== null || child.signalCode !== null, 'Owned Electron PID still active: ' + child.pid);
    }
    assertChild(tempParent, await realpath(temp));
    assert.equal(path.dirname(temp), tempParent);
    assert(path.basename(temp).startsWith('compliancevault-c2a-'));
    await rm(temp, { recursive: true, force: true, maxRetries: 4 });
    await assert.rejects(access(temp));
    console.log('CLEANED ' + temp + ' OWNED_PIDS_EXITED ' + ownedProcesses.map(child => child.pid).join(','));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
  await writeFile(path.join(out, 'result.json'), JSON.stringify({
    passes, alerts, pageErrors, dialogErrors, exitCode: process.exitCode || 0,
  }, null, 2));
  console.log('EVIDENCE ' + out);
}
