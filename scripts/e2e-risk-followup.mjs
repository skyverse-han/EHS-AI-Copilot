import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const tempParent = await realpath(tmpdir());
const out = path.join(root, 'artifacts/risk-followup', 'e2e-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(out, { recursive: true });
const prefix = 'compliancevault-risk-followup-';
const temp = await mkdtemp(path.join(tempParent, prefix));
const userData = path.join(temp, 'userData');
const entry = path.join(root, 'scripts/e2e-entry.cjs');
const passes = [];
const ownedProcesses = [];
const pageErrors = [];
const alerts = [];
const dialogErrors = [];
const requests = [];
const responses = [];
const nameA = '合成验收甲企业';
const activityName = '动火焊接检维修';
const sourceA = '动火作业必须隔离可燃物，并设置专人监护。';
const sourceTitle = '合成动火安全规程';
const secret = 'synthetic-risk-test-auth-key';
const model = 'controlled-risk-e2e-stub';
const hazardSource = '动火飞溅火花引燃可燃物';
const control = {
  hierarchy: 'engineering',
  controlLevel: 'post',
  content: '采用不燃挡板隔离动火飞溅火花',
  responsibleRole: '动火岗位',
  verification: '现场核对挡板材质、位置和完整性',
  citations: ['R1'],
};
const inspection = {
  frequency: 'daily',
  controlLevel: 'post',
  content: '逐班检查动火挡板及周边隔离',
  standard: '挡板连续完整，周边可燃物清除',
  method: '现场目视',
  responsibleRole: '巡检岗位',
  verification: '检查执行前现场复核布置',
  citations: ['R1'],
};
const manualMeasure = '预置备选措施，保持动火监护通讯畅通';
const followupTables = [
  'dp_risk_items', 'dp_control_measures', 'dp_inspection_items',
  'risk_followup_adoptions', 'inspection_executions', 'remediation_orders',
];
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
      COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: '',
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

async function chooseModule(name) {
  await page.getByTitle('切换功能模块').click();
  await button(name).click();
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
    const reply = responses.shift();
    if (!reply) {
      response.writeHead(500).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content: reply.content ?? JSON.stringify({ items: reply.items }) } }] }));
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

async function seedRisk(company) {
  await call('saveRiskCompanyProfile', {
    id: company.id, name: company.name, industry: company.industry, scale: '100人',
    processDesc: '合成企业画像保密标记', specialEquipment: [], chemicals: [], riskTags: [],
  });
  const [activity] = await call('dpSaveActivities', [{
    name: activityName, status: 'confirmed', companyId: company.id,
    activityType: 'regular', source: 'manual', sortOrder: 0,
  }]);
  const [risk] = await call('dpSaveRiskItems', [{
    activityId: activity.id, hazardSource, accidentType: '火灾',
    companyId: company.id, hazardCategory: 'energy', evalMethod: 'lec',
    lecL: 1, lecE: 1, lecC: 3, lecD: 3, riskLevel: 'blue', legalBasis: '合成未发送的历史依据',
    aiAdjusted: 0, matrixLikelihood: null, matrixSeverity: null, matrixLevel: null, adjustReason: null,
  }]);
  await call('dpSaveControlMeasures', [{
    riskItemId: risk.id, content: manualMeasure,
    hierarchy: 'engineering', controlLevel: 'post', responsibleRole: '合成预置岗位',
  }]);
  return { activity, risk };
}

async function databaseState(company) {
  const dataPath = await realpath(company.dataPath);
  assertChild(await realpath(userData), dataPath);
  const dbPath = await realpath(path.join(dataPath, 'compliance-vault.db'));
  assertChild(dataPath, dbPath);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return Object.fromEntries(followupTables.map(table => [
      table, db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all(),
    ]));
  } finally {
    db.close();
  }
}

async function showRiskStep(step) {
  const returnButton = button('返回风险步骤');
  if (await returnButton.isVisible()) await returnButton.click();
  const steps = ['作业活动梳理', '危险源辨识与风险评价', '管控措施生成', '隐患排查表生成'];
  for (const label of steps.slice(0, step + 1)) await button(new RegExp('^' + label)).first().click();
}

function selector(placeholder) {
  return page.locator('select').filter({ has: page.getByRole('option', { name: placeholder, exact: true }) });
}

async function chooseRisk(seed) {
  await selector('选择作业活动').selectOption(String(seed.activity.id));
  await selector('选择风险条目').selectOption(String(seed.risk.id));
}

function verifyPrompt(sent, { company, articleId, controlContent }) {
  assert.equal(sent.method, 'POST');
  const request = JSON.parse(sent.body);
  assert.equal(request.model, model);
  const prompt = request.messages.find(message => message.role === 'user').content;
  const material = JSON.parse(prompt.split('\n').at(-1));
  const expected = {
    activityName, activityType: 'regular', riskDescription: hazardSource, accidentType: '火灾',
    sources: [{ alias: 'R1', excerpt: sourceA }],
  };
  if (controlContent) expected.controlContent = controlContent;
  assert.deepEqual(material, expected);
  for (const privateValue of [
    company.name, secret, company.id, articleId, sourceTitle,
    'synthetic-private-source.docx', '合成企业画像保密标记', '合成未发送的历史依据',
    manualMeasure, '合成预置岗位',
  ]) assert(!sent.body.includes(privateValue), 'Model payload included excluded synthetic data');
}

function verifyAudit(audit, { company, kind, risk, articleId, item, sourceMeasureId, suggestion }) {
  assert.deepEqual(
    [audit.company_id, audit.kind, audit.risk_id, audit.item_id, audit.control_measure_id, audit.model],
    [company.id, kind, risk.id, item.id, sourceMeasureId, model],
  );
  assert.match(audit.prompt_version, /^risk-followup/);
  assert(Number.isFinite(audit.adopted_at));
  const source = JSON.parse(audit.source_json);
  assert.equal(source.regulationScope.files[0].title, sourceTitle);
  assert(audit.source_json.includes(hazardSource));
  if (sourceMeasureId) assert(audit.source_json.includes(control.content));
  assert.match(audit.source_hash, /^[0-9a-f]{64}$/);
  const saved = JSON.parse(audit.suggestion_json);
  assert.equal(saved.content, suggestion.content);
  assert.equal(saved.verification, suggestion.verification);
  const [citation] = JSON.parse(audit.citations_json);
  assert.deepEqual([citation.articleId, citation.excerpt], [articleId, sourceA]);
  assert.match(citation.hash, /^[0-9a-f]{64}$/);
  assert(!JSON.stringify(audit).includes(secret));
  return source;
}

async function recordExecution(content, expectedItemId) {
  const itemContent = page.getByText(content, { exact: true });
  await itemContent.locator('..').getByRole('button', { name: '记录执行', exact: true }).click();
  await page.getByLabel('检查人', { exact: true }).fill('合成检查员');
  await page.getByLabel('检查结果', { exact: true }).selectOption('issue');
  await page.getByLabel('检查发现', { exact: true }).fill('挡板边缘存在缝隙');
  await button('保存执行记录').click();
  await page.getByLabel('检查人', { exact: true }).waitFor({ state: 'hidden' });
  await button('检查与整改').click();
  await button('创建整改工单').waitFor();
  const rows = await call('listInspectionExecutions');
  assert.equal(rows.length, 1);
  const [execution] = rows;
  assert.equal(execution.inspectionItemId, expectedItemId);
  assert.equal(execution.result, 'issue');
  assert.deepEqual(execution.sourceSnapshot, { title: content, content: inspection.standard });
  await shot('05-inspection-execution');
}

async function generateAndReadCandidate(label, suggestion) {
  const region = page.getByRole('region', { name: `${label}候选`, exact: true });
  responses.push({ items: [suggestion] });
  await region.getByRole('button', { name: `AI生成${label}候选`, exact: true }).click();
  await button('确认范围并继续').click();
  await region.getByRole('heading', { name: suggestion.content, exact: true }).scrollIntoViewIfNeeded();
  await region.getByText(sourceA, { exact: true }).scrollIntoViewIfNeeded();
  return region.getByRole('button', { name: '确认核实并采纳', exact: true });
}

async function main() {
  await mkdir(userData);
  const origin = await startServer();
  await launch();
  await createCompany(nameA, '制造业');
  const company = await waitCompany(nameA);
  const articleId = await seedRegulation(sourceA, sourceTitle);
  const seed = await seedRisk(company);
  await call('saveSettings', {
    apiEnabled: true, apiProvider: 'custom', apiAuthMethod: 'api_key',
    apiBaseUrl: origin + '/v1/chat/completions', apiKey: secret, apiModel: model,
  });
  await chooseModule('风险分级管控');
  await showRiskStep(2);
  await chooseRisk(seed);

  const before = await databaseState(company);
  const adoptControl = await generateAndReadCandidate('管控措施', control);
  verifyPrompt(requests[0], { company, articleId });
  assert.deepEqual(await databaseState(company), before);
  await shot('01-control-candidate');
  await adoptControl.click();
  await page.getByRole('status').filter({ hasText: '已采纳，管控措施列表已刷新。' }).waitFor();
  await page.getByText(control.content, { exact: true }).first().scrollIntoViewIfNeeded();
  const afterControl = await databaseState(company);
  const controlItem = afterControl.dp_control_measures.find(row => row.content === control.content);
  assert.equal(controlItem.risk_item_id, seed.risk.id);
  assert.equal(afterControl.risk_followup_adoptions.length, 1);
  verifyAudit(afterControl.risk_followup_adoptions[0], {
    company, articleId, kind: 'control', risk: seed.risk, item: controlItem,
    sourceMeasureId: null, suggestion: control,
  });
  // 管控措施按控制层级和管控层级各展示一次。
  const controlBasis = page.locator('details').filter({ hasText: /采纳时法规依据 .* · 1 份/ }).first();
  await controlBasis.locator('summary').click();
  await controlBasis.getByText(sourceTitle, { exact: true }).waitFor();
  await shot('02-control-adopted');
  pass('生成管控措施候选时不入库，采纳后写入所选风险及引用审计');

  await button('隐患排查表生成').click();
  await chooseRisk(seed);
  await page.getByRole('combobox').filter({
    has: page.getByRole('option', { name: control.content, exact: true }),
  }).selectOption(String(controlItem.id));
  const adoptInspection = await generateAndReadCandidate('排查项', inspection);
  verifyPrompt(requests[1], { company, articleId, controlContent: control.content });
  assert.deepEqual(await databaseState(company), afterControl);
  await shot('03-inspection-candidate');
  await adoptInspection.click();
  await page.getByRole('status').filter({ hasText: '已采纳，排查项列表已刷新。' }).waitFor();
  await page.getByText(inspection.content, { exact: true }).waitFor();
  const afterInspection = await databaseState(company);
  const inspectionItem = afterInspection.dp_inspection_items.find(row => row.content === inspection.content);
  assert.equal(inspectionItem.risk_item_id, seed.risk.id);
  assert.equal(afterInspection.risk_followup_adoptions.length, 2);
  const source = verifyAudit(afterInspection.risk_followup_adoptions[1], {
    company, articleId, kind: 'inspection', risk: seed.risk, item: inspectionItem,
    sourceMeasureId: controlItem.id, suggestion: inspection,
  });
  assert.equal(source.controlMeasure.id, controlItem.id);
  const inspectionBasis = page.locator('details').filter({ hasText: /采纳时法规依据 .* · 1 份/ });
  await inspectionBasis.locator('summary').click();
  await inspectionBasis.getByText(sourceTitle, { exact: true }).waitFor();
  await page.getByText(`来源管控措施 #${controlItem.id}`, { exact: true }).scrollIntoViewIfNeeded();
  assert.deepEqual(afterInspection.dp_risk_items, before.dp_risk_items);
  assert.deepEqual(afterInspection.inspection_executions, []);
  await shot('04-inspection-adopted');
  pass('从选定措施生成并采纳排查项，保存措施关系与引用审计，原风险评分保持一致');

  await recordExecution(inspection.content, inspectionItem.id);
  assert.equal((await databaseState(company)).inspection_executions.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(responses.length, 0);
  assert.equal(blockedResources, 0);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(dialogErrors, []);
  pass('使用采纳的排查项录入一次发现问题的执行记录，检查与整改页显示对应入口');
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
