import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const tempParent = await realpath(tmpdir());
const out = path.join(root, 'artifacts/risk-report-candidates', 'e2e-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(out, { recursive: true });
const prefix = 'compliancevault-risk-upgrade-';
const temp = await mkdtemp(path.join(tempParent, prefix));
const userData = path.join(temp, 'userData');
const queue = path.join(userData, 'dialogs.json');
const entry = path.join(root, 'scripts/e2e-entry.cjs');
const emptyQueue = { save: [], open: [], message: [] };
const passes = [];
const ownedProcesses = [];
const pageErrors = [];
const alerts = [];
const dialogErrors = [];
const requests = [];
const responses = [];
const nameA = '合成验收甲企业';
const nameB = '合成验收乙企业';
const activityName = '动火焊接检维修';
const sourceA = '动火作业必须隔离可燃物，并设置专人监护。';
const sourceB = '动火作业乙企业隔离专用片段。';
const sourceTitle = '合成动火安全规程';
const candidate = {
  hazardSource: '合成建议：飞溅火花引燃周边可燃物',
  hazardCategory: 'energy',
  accidentType: '火灾',
  verification: '现场检查隔离距离及动火监护人',
  citations: ['R1'],
};
const secret = 'synthetic-risk-test-auth-key';
const model = 'controlled-risk-e2e-stub';
const score = { l: 3, e: 6, c: 10 };
const pdfLabel = '导出PDF报告';
let app;
let page;
let server;
let blockedResources = 0;
let failure;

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
  assertChild(tempParent, await realpath(userData));
  app = await electron.launch({
    executablePath: require('electron'),
    args: [entry],
    env: {
      ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: queue,
    },
  });
  const child = app.process();
  ownedProcesses.push(child);
  console.log('OWNED_PID ' + child.pid + ' TEMP ' + temp);
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => {
    alerts.push(dialog.message());
    try {
      await dialog.accept();
    } catch (error) {
      if (!/No dialog is showing/.test(error.message)) dialogErrors.push(error.message);
    }
  });
  const actual = await app.evaluate(({ app: electronApp }) => ({
    userData: electronApp.getPath('userData'), appPath: electronApp.getAppPath(), packaged: electronApp.isPackaged,
  }));
  assert.equal(await realpath(actual.userData), userData);
  assert.equal(actual.packaged, false);
  const appPath = await realpath(actual.appPath);
  assert(appPath === root || [path.dirname(entry), entry].includes(appPath), 'Unexpected Electron app path ' + appPath);
  assert.equal(path.resolve(fileURLToPath(page.url())), path.join(root, 'dist', 'index.html'));
  console.log('ELECTRON_APP ' + JSON.stringify(actual));
  await page.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0);
}

function button(name) {
  return page.getByRole('button', { name, exact: typeof name === 'string' });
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

async function waitCompany(name) {
  await page.locator('div.relative.mb-2 > button').filter({ has: page.getByText(name, { exact: true }) }).waitFor();
  const company = await call('getActiveCompany');
  assert.equal(company.name, name);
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
  return waitCompany(name);
}

async function chooseModule(name) {
  await page.getByTitle('切换功能模块').click();
  await button(name).click();
}

async function enqueueSave(item) {
  assertChild(userData, item.filePath);
  const pending = JSON.parse(await readFile(queue, 'utf8'));
  assert.deepEqual(pending, emptyQueue);
  await writeFile(queue, JSON.stringify({ ...pending, save: [item] }));
}

async function exportFromUi(label, filePath, canceled = false) {
  const before = Buffer.from('Existing synthetic target');
  await writeFile(filePath, before);
  const alertCount = alerts.length;
  const message = '已导出：' + filePath;
  const announcement = page.getByRole('status').filter({ hasText: message });
  await enqueueSave({ canceled, filePath });
  await button(label).click();
  await button(label).and(page.locator(':enabled')).waitFor();
  assert.deepEqual(JSON.parse(await readFile(queue, 'utf8')), emptyQueue);
  const bytes = await readFile(filePath);
  if (canceled) {
    assert.deepEqual(bytes, before);
    assert.equal(alerts.length, alertCount);
    assert.equal(await announcement.count(), 0);
    assert.equal(await page.getByRole('alert').filter({ hasText: '导出失败：' }).count(), 0);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    return;
  }
  await announcement.waitFor();
  const toast = page.getByRole('button', { name: '关闭通知' }).locator('..').filter({ hasText: message });
  await toast.getByRole('button', { name: '关闭通知' }).click();
  await toast.waitFor({ state: 'hidden' });
  await announcement.waitFor({ state: 'hidden' });
  assert.equal(alerts.length, alertCount);
  assert.notDeepEqual(bytes, before);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  assert.deepEqual((await readdir(userData)).filter(name => /^\.cv-(?:c2a|pdf)-/.test(name)), []);
  return bytes;
}

async function startServer() {
  server = createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions') {
      blockedResources++;
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    requests.push({ method: request.method, body });
    const content = responses.shift();
    if (!content) {
      response.writeHead(500).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: [content] }) } }] }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function seedRegulation(contents, title) {
  const fileId = randomUUID();
  const articleId = randomUUID();
  await call('addRegulationFile', {
    id: fileId, fileName: 'synthetic-private-source.docx', fileType: 'docx', uploadTime: Date.now(),
    vaultFilePath: '', regulationName: title, publishOrg: '合成发文机关', publishDate: '2024-01-01', effectiveDate: '2024-02-01',
    articleCount: 1, categoryId: null, categoryConfidence: null, complianceRate: 0,
    compliantCount: 0, nonCompliantCount: 0, unjudgedCount: 1, autoJudgedCount: 0, manualJudgedCount: 0,
  }, [{
    id: articleId, regulationFileId: fileId, articleNumber: '第一条', title: '动火管理', content: contents,
    contentHash: createHash('sha256').update(contents).digest('hex'),
  }]);
  return articleId;
}

async function seedRisk(company, origin) {
  await call('saveRiskCompanyProfile', {
    id: company.id, name: company.name, industry: company.industry, scale: '100人',
    processDesc: '合成企业画像保密标记', specialEquipment: [], chemicals: [], riskTags: [],
  });
  const activityIds = await call('dpSaveActivities', [activityName, '设备巡检', '待确认活动'].map((name, index) => ({
    companyId: company.id, name, activityType: 'regular', sortOrder: index,
    status: index === 2 ? 'draft' : 'confirmed', source: 'manual',
  })));
  const markup = `<img src="${origin}/blocked-image">`;
  const riskItems = await call('dpSaveRiskItems', activityIds.slice(0, 2).map((activity, index) => ({
    activityId: activity.id, companyId: company.id,
    hazardSource: index === 0 ? '合成热源 ' + markup : '合成高压部件',
    hazardCategory: 'energy', accidentType: index === 0 ? '灼伤' : '触电', evalMethod: 'lec',
    lecL: index === 0 ? 0 : 5, lecE: 2, lecC: 20, lecD: index === 0 ? 0 : 200,
    riskLevel: index === 0 ? 'blue' : 'red', legalBasis: index === 0 ? '历史文本依据 & 标识' : '["数组依据甲","数组依据乙"]',
    aiAdjusted: 0, matrixLikelihood: null, matrixSeverity: null, matrixLevel: null, adjustReason: null,
  })));
  const measures = await call('dpSaveControlMeasures', Array.from({ length: 14 }, (_, index) => ({
    riskItemId: riskItems[index % 2].id, hierarchy: 'engineering', controlLevel: 'post',
    content: '控制措施合成项目' + (index + 1) + '，设置隔离设施并检查确认',
    responsibleRole: '合成巡检岗位',
  })));
  const inspections = await call('dpSaveInspectionItems', Array.from({ length: 18 }, (_, index) => ({
    riskItemId: riskItems[index % 2].id, companyId: company.id, frequency: 'monthly', controlLevel: 'post',
    content: index === 17 ? '末页完整性标记' : '排查合成项目' + (index + 1),
    standard: '隔离完整，记录设备位置并确认标志和台账情况。',
    method: '目视', responsibleRole: '合成排查岗位',
  })));
  return { activityIds, riskItems, measures, inspections, markup };
}

async function databaseState(company) {
  const dataPath = await realpath(company.dataPath);
  assertChild(await realpath(userData), dataPath);
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataPath, 'compliance-vault.db'), { readonly: true, fileMustExist: true });
  try {
    return {
      risks: db.prepare('SELECT * FROM dp_risk_items ORDER BY id').all(),
      adoptions: db.prepare('SELECT * FROM risk_candidate_adoptions ORDER BY adopted_at').all(),
    };
  } finally {
    db.close();
  }
}

async function showRiskEvaluation() {
  await chooseModule('风险分级管控');
  for (const label of ['作业活动梳理', '危险源辨识与风险评价']) await button(new RegExp('^' + label)).click();
}

async function showInspection() {
  for (const label of ['管控措施生成', '隐患排查表生成']) await button(new RegExp('^' + label)).click();
  await button(pdfLabel).waitFor();
}

async function verifyXlsx(label, filename, sheetName, expectedRows, expectedSummary) {
  const file = path.join(userData, filename);
  await exportFromUi(label, file);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), [sheetName, '统计']);
  function rows(name) {
    const values = [];
    workbook.getWorksheet(name).eachRow(row => values.push(row.values.slice(1)));
    return values;
  }
  assert.deepEqual(rows(sheetName).slice(1), expectedRows);
  const stats = Object.fromEntries(rows('统计').slice(1));
  assert(Number.isFinite(Date.parse(stats.导出时间)));
  delete stats.导出时间;
  assert.deepEqual(stats, expectedSummary);
}

async function verifyPdf(filename, canceled = false) {
  const file = path.join(userData, filename);
  const bytes = await exportFromUi(pdfLabel, file, canceled);
  if (canceled) return;
  assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  await copyFile(file, path.join(out, filename));
}

async function checkCandidates(company, otherCompany, seed, articleId, origin) {
  const confirmed = seed.activityIds[0];
  const draft = seed.activityIds[2];
  const selector = page.getByLabel('作业活动', { exact: true });
  const generate = async () => {
    await button('生成危险源候选').click();
    await button('确认范围并继续').click();
  };
  const panel = page.getByRole('region', { name: '危险源候选' });
  const settings = { apiProvider: 'custom', apiAuthMethod: 'api_key', apiBaseUrl: origin + '/v1/chat/completions', apiKey: secret, apiModel: model };
  await call('saveSettings', { ...settings, apiEnabled: false });
  await selector.selectOption(String(draft.id));
  await page.getByText('请先在作业活动列表确认此活动，再生成危险源候选。').waitFor();
  assert.equal(await button('生成危险源候选').count(), 0);
  await reject('generateRiskCandidates', [draft.id], /请先确认/);
  assert.equal(requests.length, 0);
  await selector.selectOption(String(confirmed.id));
  await generate();
  await panel.getByRole('alert').filter({ hasText: '请先在设置中启用 AI API' }).waitFor();
  assert.equal(requests.length, 0);
  pass('草稿活动和禁用 API 均未向本机模型发送请求');

  await call('saveSettings', { ...settings, apiEnabled: true });
  const baseline = await databaseState(company);
  for (const [response, expected] of [
    [{ ...candidate, citations: ['R6'] }, '未提供的法规引用'],
    [{ ...candidate, lecD: 180 }, '候选字段无效'],
  ]) {
    responses.push(response);
    await generate();
    await panel.getByRole('alert').filter({ hasText: expected }).waitFor();
    assert.deepEqual(await databaseState(company), baseline);
  }
  responses.push(candidate);
  await generate();
  await panel.getByRole('heading', { name: candidate.hazardSource }).waitFor();
  await panel.getByText('《' + sourceTitle + '》第一条').waitFor();
  await panel.getByText(sourceA, { exact: true }).waitFor();
  assert.equal(requests.length, 3);
  for (const sent of requests) {
    assert.equal(sent.method, 'POST');
    const request = JSON.parse(sent.body);
    const prompt = request.messages.find(message => message.role === 'user').content;
    const material = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(material, { activityName, activityType: 'regular', sources: [{ alias: 'R1', excerpt: sourceA }] });
    for (const privateValue of [
      nameA, nameB, secret, company.id, otherCompany.id, articleId, sourceTitle, sourceB,
      'synthetic-private-source.docx', '合成企业画像保密标记', '合成巡检岗位',
    ]) assert(!sent.body.includes(privateValue), 'Model payload included excluded synthetic data');
  }
  assert.deepEqual(await databaseState(company), baseline);
  const adopt = button('确认核实并采纳');
  assert(await adopt.isDisabled());
  await page.getByLabel('L（事故发生可能性）', { exact: true }).fill(String(score.l));
  await page.getByLabel('E（暴露频率）', { exact: true }).fill(String(score.e));
  assert(await adopt.isDisabled());
  await page.getByLabel('C（后果严重性）', { exact: true }).fill(String(score.c));
  await shot('candidate-before-adoption');
  await adopt.click();
  await panel.getByRole('status').filter({ hasText: '已采纳，风险条目已刷新' }).waitFor();
  assert.equal(await panel.getByRole('heading', { name: candidate.hazardSource }).count(), 0);
  await page.getByRole('heading', { name: candidate.hazardSource }).waitFor();
  const after = await databaseState(company);
  assert.equal(after.risks.length, baseline.risks.length + 1);
  assert.equal(after.adoptions.length, 1);
  const [audit] = after.adoptions;
  const [citation] = JSON.parse(audit.citations_json);
  assert.deepEqual([audit.company_id, audit.activity_id, audit.prompt_version, audit.model], [company.id, confirmed.id, 'risk-candidates-v1', model]);
  assert.deepEqual([audit.lec_l, audit.lec_e, audit.lec_c, audit.lec_d, audit.risk_level], [3, 6, 10, 180, 'red']);
  assert.deepEqual([citation.articleId, citation.excerpt], [articleId, sourceA]);
  assert.match(citation.hash, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(audit.suggestion_json).regulationScope.files[0].title, sourceTitle);
  assert(!JSON.stringify(audit).includes(secret));
  const input = { candidateId: audit.candidate_id, ...score };
  const result = { riskId: audit.risk_id, activityId: confirmed.id, lecD: 180, riskLevel: 'red' };
  assert.deepEqual(await call('adoptRiskCandidate', input), result);
  await reject('adoptRiskCandidate', [{ ...input, c: 11 }], /已采纳/);
  assert.deepEqual(await databaseState(company), after);
  await shot('candidate-after-adoption');
  pass('回环模型有效候选仅含当前企业条文，拒绝坏引用和额外评分，人工 LEC 采纳刷新且重复请求幂等');
  return { confirmed, input, result, after };
}

async function main() {
  await mkdir(userData);
  await writeFile(queue, JSON.stringify(emptyQueue));
  const origin = await startServer();
  await launch();
  await createCompany(nameA, '制造业');
  const companyA = await waitCompany(nameA);
  await openCompanyMenu();
  await companyMenu().getByRole('button', { name: '新增公司', exact: true }).click();
  await createCompany(nameB, '能源');
  const companyB = await switchCompany(nameB);
  assert.notEqual(companyA.id, companyB.id);
  await seedRegulation(sourceB, '合成乙企业规程');
  await switchCompany(nameA);
  const articleId = await seedRegulation(sourceA, sourceTitle);
  const seed = await seedRisk(companyA, origin);
  pass('创建两个隔离合成企业，分别预置法规和风险数据');

  await showRiskEvaluation();
  await page.getByLabel('作业活动', { exact: true }).selectOption(String(seed.activityIds[0].id));
  const expectedSummary = {
    企业: nameA, 企业ID: companyA.id, 活动数量: 3, 风险数量: 2, 排查项数量: 18,
    本表明细数量: 2, 重大风险: 1, 较大风险: 0, 一般风险: 0, 低风险: 1, 未分级: 0,
    评分规则: 'LEC D=L×E×C；D值和风险等级采用保存值。',
  };
  await verifyXlsx('导出企业风险清单 XLSX', 'risk.xlsx', '风险清单', seed.riskItems.map((risk, index) => {
    const measures = seed.measures.filter(item => item.riskItemId === risk.id);
    return [
      risk.id, risk.activityId, seed.activityIds[index].name, risk.hazardSource, risk.hazardCategory, risk.accidentType,
      risk.evalMethod, risk.lecL, risk.lecE, risk.lecC, risk.lecD, index === 0 ? '低风险' : '重大风险',
      risk.legalBasis, measures.map(item => item.content).join('\n'), measures.map(item => item.responsibleRole).join('\n'), '', '', '',
    ];
  }), expectedSummary);
  await showInspection();
  await page.locator('select').filter({ has: page.getByRole('option', { name: '选择风险条目', exact: true }) })
    .selectOption(String(seed.riskItems[0].id));
  await verifyXlsx('导出企业隐患排查表 XLSX', 'inspection.xlsx', '隐患排查表', seed.inspections.map((item, index) => [
    item.id, item.riskItemId, seed.activityIds[index % 2].id, seed.activityIds[index % 2].name,
    seed.riskItems[index % 2].hazardSource, item.content, item.standard, item.method, item.frequency, item.controlLevel,
    item.responsibleRole,
  ]), { ...expectedSummary, 本表明细数量: 18 });
  await verifyPdf('canceled.pdf', true);
  await verifyPdf('risk-company-a.pdf');
  await shot('risk-pdf-ui');
  assert.equal(blockedResources, 0);
  pass('真实 UI 两张 XLSX 逐列复读通过，PDF 取消保留原字节，接受目标后覆盖为 PDF 且未请求注入资源');

  await chooseModule('法规合规智能体检系统');
  await switchCompany(nameB);
  assert.deepEqual(await databaseState(companyB), { risks: [], adoptions: [] });
  await reject('dpExportPdfReport', [companyA.id], /企业/);
  await showRiskEvaluation();
  await showInspection();
  await verifyPdf('risk-company-b-empty.pdf');
  execFileSync(process.env.COMPLIANCE_VAULT_PDF_PYTHON || 'python', [
    path.join(import.meta.dirname, 'verify-risk-pdf.py'), out, seed.markup,
  ], { stdio: 'inherit' });
  pass('真实 PDF 提取验证通过，甲企业多页和末页记录完整，乙企业风险库为零');

  await chooseModule('法规合规智能体检系统');
  await switchCompany(nameA);
  await showRiskEvaluation();
  const adopted = await checkCandidates(companyA, companyB, seed, articleId, origin);
  await chooseModule('法规合规智能体检系统');
  await switchCompany(nameB);
  await reject('adoptRiskCandidate', [adopted.input], /过期|企业/);
  assert.deepEqual(await databaseState(companyB), { risks: [], adoptions: [] });
  await switchCompany(nameA);
  await app.close();
  app = null;
  await launch();
  await waitCompany(nameA);
  assert.deepEqual(await databaseState(companyA), adopted.after);
  assert.deepEqual(await call('adoptRiskCandidate', adopted.input), adopted.result);
  await showRiskEvaluation();
  await page.getByLabel('作业活动', { exact: true }).selectOption(String(adopted.confirmed.id));
  await page.getByRole('heading', { name: candidate.hazardSource }).waitFor();
  await page.getByText(/^采纳时法规依据 .* · 1 份$/).click();
  await page.getByText(sourceTitle, { exact: true }).waitFor();
  await shot('candidate-restart');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(alerts, []);
  assert.deepEqual(dialogErrors, []);
  assert.deepEqual(responses, []);
  await writeFile(path.join(out, 'candidate-audit.json'), JSON.stringify(adopted.after.adoptions[0], null, 2));
  pass('跨企业重试遭拒，重启后审计、风险、重复采纳结果及实际界面均一致');
}

try {
  await main();
} catch (error) {
  failure = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
  if (page && !page.isClosed()) await shot('failure').catch(() => {});
} finally {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  try {
    if (app) await app.close();
    for (const child of ownedProcesses) {
      assert(child.exitCode !== null || child.signalCode !== null, 'Owned Electron PID still active: ' + child.pid);
    }
    assertChild(tempParent, await realpath(temp));
    assert.equal(path.dirname(temp), tempParent);
    assert(path.basename(temp).startsWith(prefix));
    await rm(temp, { recursive: true, force: true, maxRetries: 4 });
    await assert.rejects(access(temp));
    console.log('CLEANED ' + temp + ' OWNED_PIDS_EXITED ' + ownedProcesses.map(child => child.pid).join(','));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    failure = [failure, String(error.stack || error)].filter(Boolean).join('\n');
  }
  await writeFile(path.join(out, 'result.json'), JSON.stringify({
    passes, alerts, pageErrors, dialogErrors, failure, requestCount: requests.length,
    blockedResources, exitCode: process.exitCode || 0,
  }, null, 2));
  console.log('EVIDENCE ' + out);
}
