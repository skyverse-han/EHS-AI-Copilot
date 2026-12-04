import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { createChineseDocx } from './e2e-ab-fixtures.mjs';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, '..');
const appEntry = path.join(projectRoot, 'scripts', 'e2e-entry.cjs');
const appBundle = path.join(projectRoot, 'dist', 'main.js');
const electronExecutable = require('electron');
const tempParent = await realpath(os.tmpdir());
const tempRoot = await mkdtemp(path.join(tempParent, 'compliancevault-vault-lifecycle-'));
const sourceUserData = path.join(tempRoot, 'source-userData');
const restoreUserData = path.join(tempRoot, 'restore-userData');
const sourceQueue = path.join(sourceUserData, 'dialogs.json');
const restoreQueue = path.join(restoreUserData, 'dialogs.json');
const inputsDir = path.join(tempRoot, 'inputs');
const movedBasePath = path.join(tempRoot, 'moved-A-root');
const restoreBasePath = path.join(restoreUserData, 'restored-companies');
const backupPath = path.join(sourceUserData, 'exports', 'company-a.zip');
const restoreBackupPath = path.join(restoreUserData, 'company-a.zip');
const runId = process.env.COMPLIANCE_VAULT_LIFECYCLE_RUN_ID || new Date().toISOString().replace(/[:.]/g, '-');
assert.match(runId, /^[A-Za-z0-9_-]+$/, 'COMPLIANCE_VAULT_LIFECYCLE_RUN_ID must be a safe path segment');
const evidenceDir = path.join(projectRoot, 'artifacts', 'vault-lifecycle', runId);
const emptyQueue = { save: [], open: [], message: [] };
const assertions = [];
const ownedProcesses = [];
const pageErrors = [];
const consoleErrors = [];
const warnings = [];
let app = null;
let page = null;
let activeProcess = null;
let currentProfile = null;

function assertChild(parent, candidate, label) {
  const resolvedParent = path.resolve(parent);
  const resolvedCandidate = path.resolve(candidate);
  const relative = path.relative(resolvedParent, resolvedCandidate);
  assert(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `${label} must be a strict child of ${resolvedParent}: ${resolvedCandidate}`);
}

function pass(name, detail = '') {
  assertions.push({ name, detail });
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function okEnvelope(result, label) {
  assert.equal(result?.success, true, `${label} failed: ${JSON.stringify(result)}`);
  return result.data;
}

async function apiCall(targetPage, method, ...args) {
  return targetPage.evaluate(async ({ methodName, values }) => {
    const api = window.electronAPI;
    if (!api || typeof api[methodName] !== 'function') throw new Error(`ElectronAPI.${methodName} is unavailable`);
    return api[methodName](...values);
  }, { methodName: method, values: args });
}

async function call(method, ...args) {
  return okEnvelope(await apiCall(page, method, ...args), method);
}

async function writeQueueItem(queuePath, kind, item) {
  const queue = JSON.parse(await readFile(queuePath, 'utf8'));
  assert(Array.isArray(queue[kind]), `invalid dialog queue kind: ${kind}`);
  queue[kind].push(item);
  await writeFile(queuePath, JSON.stringify(queue));
}

async function assertQueueEmpty(queuePath) {
  assert.deepEqual(JSON.parse(await readFile(queuePath, 'utf8')), emptyQueue, `unconsumed native dialog for ${currentProfile}`);
}

async function launchProfile(userData, profile) {
  assertChild(tempParent, userData, `${profile} userData`);
  const launched = await electron.launch({
    executablePath: electronExecutable,
    args: [appEntry],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData,
      COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: path.join(userData, 'dialogs.json'),
    },
    timeout: 45_000,
  });
  activeProcess = launched.process();
  ownedProcesses.push(activeProcess);
  const launchedPage = await launched.firstWindow({ timeout: 45_000 });
  launchedPage.setDefaultTimeout(15_000);
  launchedPage.on('pageerror', error => pageErrors.push(`${profile}: ${error.stack || error.message}`));
  launchedPage.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(`${profile}: ${message.text()}`);
    else if (message.type() === 'warning') warnings.push(`${profile}: ${message.text()}`);
  });
  await launchedPage.waitForLoadState('domcontentloaded');
  await launchedPage.waitForFunction(() => (document.querySelector('#root')?.childElementCount || 0) > 0, undefined, { timeout: 45_000 });
  const actualUserData = await launched.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  assert.equal(path.resolve(actualUserData), path.resolve(userData), `${profile} Electron process escaped isolated userData`);
  assert(launchedPage.url().startsWith('file:'), `expected packaged renderer from file:, got ${launchedPage.url()}`);
  app = launched;
  page = launchedPage;
  currentProfile = profile;
  console.log(`ELECTRON profile=${profile} pid=${launched.process().pid} userData=${actualUserData}`);
  return launchedPage;
}

async function closeProfile() {
  if (!app) return;
  const closing = app;
  const processHandle = activeProcess;
  app = null;
  page = null;
  activeProcess = null;
  await closing.close();
  assert(processHandle.exitCode !== null || processHandle.signalCode !== null,
    `Electron process for ${currentProfile} did not exit`);
  console.log(`CLOSED profile=${currentProfile} pid=${processHandle.pid}`);
}

async function activeCompany() {
  return call('getActiveCompany');
}

async function waitForCompany(name, timeoutMs = 20_000) {
  await page.waitForFunction(async expected => {
    const result = await window.electronAPI.getActiveCompany();
    return result?.success && result.data?.name === expected;
  }, name, { timeout: timeoutMs });
  return activeCompany();
}

async function createCompany(name, industry) {
  await page.getByPlaceholder('如：XX科技有限公司').fill(name);
  await page.locator('#wizard-industry').selectOption(industry);
  await page.getByRole('button', { name: '开始使用' }).click();
  await page.getByRole('button', { name: '导入任务与法规搜索' }).waitFor({ state: 'visible', timeout: 30_000 });
  const config = await call('getCompanyConfig');
  const company = config.companies.find(item => item.name === name);
  assert(company, `company setup did not register ${name}`);
  if (config.activeCompanyId === company.id) assert.equal((await activeCompany()).name, name);
  return company;
}

async function switchCompany(name) {
  const current = await activeCompany();
  if (current.name === name) return current;
  const toggle = page.locator('div.relative.mb-2 > button').first();
  const menu = page.locator('div.absolute.bottom-full');
  if (await menu.isVisible().catch(() => false)) await menu.waitFor({ state: 'hidden' });
  await toggle.click();
  await menu.waitFor({ state: 'visible' });
  const option = menu.getByRole('button').filter({ hasText: name });
  assert.equal(await option.count(), 1, `company menu should expose exactly one entry for ${name}`);
  await option.click();
  await waitForCompany(name);
  await menu.waitFor({ state: 'hidden', timeout: 20_000 });
  return activeCompany();
}

async function openImportWorkspace() {
  const dialog = page.getByRole('dialog', { name: '文档导入与法规检索' });
  if (await dialog.isVisible().catch(() => false)) return dialog;
  await page.getByRole('button', { name: '导入任务与法规搜索' }).click();
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

async function waitForReviewDraft(jobId, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const response = await apiCall(page, 'getDocumentImport', jobId);
    if (response?.success) {
      last = response.data;
      if (last?.status === 'needs_review' && Array.isArray(last.draft?.clauses) && last.draft.clauses.length > 0) return last;
      if (['failed', 'cancelled', 'interrupted'].includes(last?.status)) {
        throw new Error(`synthetic regulation import ended as ${last.status}: ${JSON.stringify(last)}`);
      }
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for review draft for ${jobId}: ${JSON.stringify(last)}`);
}

async function closeImportWorkspace() {
  const dialog = page.getByRole('dialog', { name: '文档导入与法规检索' });
  if (!await dialog.isVisible().catch(() => false)) return;
  await dialog.getByRole('button', { name: '关闭文档工作区' }).click();
  await dialog.waitFor({ state: 'hidden' });
}

async function importSyntheticRegulation(filePath, regulationName) {
  const originalBytes = await readFile(filePath);
  const sourceHash = sha256(originalBytes);
  const beforeIds = (await call('getRegulationFiles')).map(file => file.id).sort();
  const workspace = await openImportWorkspace();
  await workspace.locator('input[type="file"][accept=".pdf,.docx"]').setInputFiles(filePath);
  const fileName = path.basename(filePath);
  await page.waitForFunction(async expected => {
    const result = await window.electronAPI.getDocumentImports();
    return result?.success && result.data?.some(job => job.fileName === expected);
  }, fileName, { timeout: 30_000 });
  const jobs = await call('getDocumentImports');
  const created = jobs.find(job => job.fileName === fileName);
  assert(created, `upload did not create import job for ${fileName}`);
  const draft = await waitForReviewDraft(created.id);
  const taskCard = workspace.locator('aside article').filter({ hasText: fileName });
  await taskCard.getByRole('button', { name: '继续核对' }).click();
  await page.getByText('核对法规草稿', { exact: true }).waitFor({ state: 'visible' });
  const review = page.locator('main');
  await review.locator('input[placeholder="法规名称 *"]').fill(regulationName);
  await review.getByRole('button', { name: '保存核对稿' }).click();
  await page.waitForFunction(async id => {
    const result = await window.electronAPI.getDocumentImport(id);
    return result?.success && result.data?.status === 'needs_review' && !!result.data.draft?.metadata?.regulationName;
  }, created.id, { timeout: 20_000 });
  assert.deepEqual((await call('getRegulationFiles')).map(file => file.id).sort(), beforeIds,
    'review draft appeared in the formal regulation library before confirmation');
  await review.getByRole('button', { name: '确认入库' }).click();
  const confirmation = page.getByRole('dialog', { name: '确认加入法规库？' });
  await confirmation.waitFor({ state: 'visible' });
  await confirmation.getByRole('button', { name: '确认入库' }).click();
  await page.waitForFunction(async id => {
    const result = await window.electronAPI.getDocumentImport(id);
    return result?.success && result.data?.status === 'completed';
  }, created.id, { timeout: 30_000 });
  const completed = await call('getDocumentImport', created.id);
  assert.equal(completed.sourceHash, sourceHash, 'import source hash differs from the uploaded synthetic DOCX');
  const files = await call('getRegulationFiles');
  const additions = files.filter(file => !beforeIds.includes(file.id));
  assert.equal(additions.length, 1, 'confirmed import should add exactly one formal regulation');
  const file = additions[0];
  assert.equal(file.id, completed.regulationFileId);
  assert.equal(file.regulationName, regulationName);
  const articles = await call('getArticles', file.id);
  assert(articles.length > 0, 'parsed synthetic regulation has no committed articles');
  const originalPath = path.join((await activeCompany()).dataPath, 'originals', `${created.id}.docx`);
  const persistedOriginal = await readFile(originalPath);
  assert.equal(sha256(persistedOriginal), sourceHash, 'persisted original file bytes differ from the uploaded synthetic DOCX');
  assert.deepEqual(persistedOriginal, originalBytes);
  await closeImportWorkspace();
  pass('合成法规经 UI 上传、人工核对和确认入库', `${fileName}; ${articles.length} clauses; original SHA-256 ${sourceHash}`);
  return { file, job: completed, articles, sourceHash, originalPath, originalBytes };
}

async function walkFiles(directory, current = directory, result = []) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`unexpected symlink in isolated Vault: ${absolute}`);
    if (entry.isDirectory()) await walkFiles(directory, absolute, result);
    else if (entry.isFile()) result.push(absolute);
  }
  return result;
}

async function snapshotAssetTree(companyDataPath) {
  const entries = [];
  for (const rootName of ['originals', 'vault']) {
    const assetRoot = path.join(companyDataPath, rootName);
    if (!await access(assetRoot).then(() => true, () => false)) continue;
    for (const absolute of await walkFiles(assetRoot)) {
      const relative = path.relative(companyDataPath, absolute).replaceAll(path.sep, '/');
      const bytes = await readFile(absolute);
      entries.push([relative, { size: bytes.byteLength, sha256: sha256(bytes) }]);
    }
  }
  return Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)));
}

function assertAssetTreesEqual(expected, actual, label) {
  assert.deepEqual(actual, expected, `${label}: originals/Vault relative paths or SHA-256 changed`);
}

function assertOnlyOneAssetAdded(before, after, relativePath, fileHash, label) {
  for (const [relative, value] of Object.entries(before)) {
    assert.deepEqual(after[relative], value, `${label}: pre-existing asset changed: ${relative}`);
  }
  const added = Object.keys(after).filter(relative => !(relative in before));
  assert.deepEqual(added, [relativePath], `${label}: unexpected asset changes`);
  assert.equal(after[relativePath].sha256, fileHash, `${label}: new report SHA-256 mismatch`);
}

async function findUniqueFile(root, predicate, label) {
  const matches = (await walkFiles(root)).filter(predicate);
  assert.equal(matches.length, 1, `${label}: expected one file in ${root}, found ${matches.length}: ${JSON.stringify(matches)}`);
  return matches[0];
}

async function assertMarkdownBytes(filePath, expectedContent, label) {
  const actual = await readFile(filePath);
  const expected = Buffer.from(expectedContent, 'utf8');
  assert.deepEqual(actual, expected, `${label} bytes differ from the public IPC Markdown content`);
  assert.equal(sha256(actual), sha256(expected), `${label} SHA-256 differs from its expected content`);
  return { path: filePath, size: actual.byteLength, sha256: sha256(actual) };
}

async function generateAndVerifyReport(company, label) {
  const report = await call('generateReport', 'enterprise');
  assert(report.id && typeof report.content === 'string' && report.content.length > 0, `${label} report is empty`);
  const vaultPath = await call('getVaultPath');
  assert.equal(path.resolve(vaultPath), path.resolve(company.dataPath, 'vault'), `${label} did not use the company-local Vault`);
  const outputPath = await findUniqueFile(path.join(vaultPath, 'reports'),
    file => path.basename(file).includes(report.id.slice(0, 24)) && path.basename(file).includes(company.id), `${label} report Markdown`);
  const bytes = await assertMarkdownBytes(outputPath, report.content, `${label} report`);
  const reports = await call('getReports');
  assert(reports.some(item => item.id === report.id && item.content === report.content), `${label} report is not persisted in the active company`);
  pass(`${label} 企业报告已持久化为真实 Markdown`, `${bytes.path}; ${bytes.size} bytes; SHA-256 ${bytes.sha256}`);
  return { report, outputPath, ...bytes };
}

async function companyBusinessState() {
  const regulations = await call('getRegulationFiles');
  const regulationState = [];
  for (const file of [...regulations].sort((left, right) => left.id.localeCompare(right.id))) {
    const articles = await call('getArticles', file.id);
    regulationState.push({
      id: file.id,
      fileName: file.fileName,
      regulationName: file.regulationName,
      articles: [...articles].map(article => ({
        id: article.id,
        articleNumber: article.articleNumber,
        content: article.content,
        assessmentStatus: article.assessmentStatus,
        isCompliant: article.isCompliant,
        judgmentMethod: article.judgmentMethod,
      })).sort((left, right) => left.id.localeCompare(right.id)),
    });
  }
  const reports = await call('getReports');
  return {
    regulations: regulationState,
    reports: [...reports].map(report => ({ id: report.id, title: report.title, content: report.content }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
}

async function stateFingerprint() {
  return sha256(Buffer.from(JSON.stringify(await companyBusinessState())));
}

async function verifyVaultRegulation(company, imported, label) {
  const vaultPath = await call('getVaultPath');
  assert.equal(path.resolve(vaultPath), path.resolve(company.dataPath, 'vault'), `${label} local Vault did not resolve against the active company`);
  await call('updateArticleStatus', imported.articles[0].id, true, 'manual');
  await call('syncToVault', imported.file.id);
  const regulatoryOutput = await findUniqueFile(path.join(vaultPath, 'regulations'),
    file => path.basename(file).includes(imported.file.id) && path.basename(file).includes(company.id), `${label} regulation Markdown`);
  const assessmentOutput = await findUniqueFile(path.join(vaultPath, 'assessments'),
    file => path.basename(file).includes(imported.file.id) && path.basename(file).includes(company.id), `${label} assessment Markdown`);
  const regulationBytes = await readFile(regulatoryOutput);
  const assessmentBytes = await readFile(assessmentOutput);
  assert(regulationBytes.length > 0 && assessmentBytes.length > 0, `${label} Vault Markdown output is empty`);
  assert.match(regulationBytes.toString('utf8'), /第1条|1条/);
  assert.match(assessmentBytes.toString('utf8'), /合规|评价/);
  const hashes = { regulation: sha256(regulationBytes), assessment: sha256(assessmentBytes) };
  pass(`${label} 条款评价已同步到本企业 Vault`, `regulation ${hashes.regulation}; assessment ${hashes.assessment}`);
  return { vaultPath, regulatoryOutput, assessmentOutput, hashes };
}

async function verifyBackupArchive(archivePath, inspectionRoot, imported, reports, expectedAssets) {
  const extractZip = require('extract-zip');
  await mkdir(inspectionRoot, { recursive: true });
  await extractZip(archivePath, { dir: inspectionRoot });
  const manifest = JSON.parse(await readFile(path.join(inspectionRoot, 'manifest.json'), 'utf8'));
  assert.equal(manifest.type, 'compliance-vault-backup');
  assert.equal(manifest.companyId, (await activeCompany()).id);
  const manifestEntries = new Map(manifest.files.map(item => [item.path, item]));
  for (const file of await walkFiles(inspectionRoot)) {
    const relative = path.relative(inspectionRoot, file).replaceAll(path.sep, '/');
    if (relative === 'manifest.json') continue;
    const expected = manifestEntries.get(relative);
    assert(expected, `backup manifest omits ${relative}`);
    const bytes = await readFile(file);
    assert.equal(bytes.byteLength, expected.size, `backup size mismatch for ${relative}`);
    assert.equal(sha256(bytes), expected.sha256, `backup hash mismatch for ${relative}`);
  }
  const originalRelative = `originals/${imported.job.id}.docx`;
  const original = manifestEntries.get(originalRelative);
  assert(original && original.sha256 === imported.sourceHash, 'backup omitted or changed the true uploaded original');
  for (const report of reports) {
    const relative = path.relative(path.dirname(path.dirname(path.dirname(report.outputPath))), report.outputPath).replaceAll(path.sep, '/');
    assert(manifestEntries.has(relative), `backup omitted report Markdown ${relative}`);
  }
  for (const [relative, expected] of Object.entries(expectedAssets)) {
    const archived = manifestEntries.get(relative);
    assert(archived, `backup omitted company asset ${relative}`);
    assert.equal(archived.size, expected.size, `backup asset size changed for ${relative}`);
    assert.equal(archived.sha256, expected.sha256, `backup asset SHA-256 changed for ${relative}`);
  }
  const archivedAssets = Object.fromEntries([...manifestEntries.entries()]
    .filter(([relative]) => relative.startsWith('originals/') || relative.startsWith('vault/'))
    .map(([relative, item]) => [relative, { size: item.size, sha256: item.sha256 }])
    .sort(([left], [right]) => left.localeCompare(right)));
  assert.deepEqual(archivedAssets, expectedAssets, 'backup assets differ from the source originals/Vault snapshot');
  pass('ZIP 清单与全部真实文件字节 / SHA-256 一致', `${manifest.files.length} entries; original and moved Vault outputs included`);
  return { manifest, entries: manifestEntries };
}

async function main() {
  assertChild(tempParent, tempRoot, 'lifecycle temp root');
  assertChild(tempRoot, sourceUserData, 'source profile');
  assertChild(tempRoot, restoreUserData, 'restore profile');
  assertChild(projectRoot, evidenceDir, 'evidence directory');
  await access(appEntry, constants.R_OK);
  await access(appBundle, constants.R_OK);
  await mkdir(sourceUserData, { recursive: true });
  await mkdir(restoreUserData, { recursive: true });
  await mkdir(inputsDir, { recursive: true });
  await mkdir(path.dirname(backupPath), { recursive: true });
  await mkdir(restoreBasePath, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(sourceQueue, JSON.stringify(emptyQueue));
  await writeFile(restoreQueue, JSON.stringify(emptyQueue));

  const docA = path.join(inputsDir, '合成法规-A.docx');
  const docB = path.join(inputsDir, '合成法规-B.docx');
  await createChineseDocx(docA, { paragraphs: [
    'ComplianceVault 生命周期合成法规 A',
    '第一章 消防责任',
    '第1条 甲企业每月检查消防设施，并形成整改记录。',
  ] });
  await createChineseDocx(docB, { paragraphs: [
    'ComplianceVault 生命周期合成法规 B',
    '第一章 设备责任',
    '第1条 乙企业每周检查生产设备，并保留维护记录。',
  ] });

  await launchProfile(sourceUserData, 'source');
  await page.getByPlaceholder('如：XX科技有限公司').waitFor({ state: 'visible' });
  const companyA = await createCompany('生命周期 A 合成企业', '制造业');
  assertChild(sourceUserData, companyA.dataPath, 'A initial data path');
  const configMenu = page.locator('div.relative.mb-2 > button').first();
  await configMenu.click();
  await page.locator('div.absolute.bottom-full').getByRole('button', { name: '新增公司' }).click();
  await page.getByPlaceholder('如：XX科技有限公司').waitFor({ state: 'visible' });
  const companyB = await createCompany('生命周期 B 合成企业', '能源');
  assert.notEqual(companyA.id, companyB.id);
  const config = await call('getCompanyConfig');
  assert(config.companies.some(item => item.id === companyA.id));
  assert(config.companies.some(item => item.id === companyB.id));
  assert.equal(config.activeCompanyId, companyA.id, 'creating inactive B unexpectedly switched away from A');
  assert.equal((await activeCompany()).id, companyA.id);
  pass('通过首次向导和新增公司 UI 创建 A、B', `A=${companyA.id}; B=${companyB.id}`);

  await switchCompany(companyA.name);
  const importedA = await importSyntheticRegulation(docA, '生命周期合成法规 A');
  const aVault = await verifyVaultRegulation(companyA, importedA, 'A');
  const reportA = await generateAndVerifyReport(companyA, 'A');
  const aOriginalPath = companyA.dataPath;
  const aBeforeMoveFingerprint = await stateFingerprint();

  await switchCompany(companyB.name);
  assert.deepEqual((await call('getRegulationFiles')).map(item => item.regulationName), [], 'B inherited A regulations');
  const importedB = await importSyntheticRegulation(docB, '生命周期合成法规 B');
  const bVault = await verifyVaultRegulation(companyB, importedB, 'B');
  const reportB = await generateAndVerifyReport(companyB, 'B');
  const bFingerprint = await stateFingerprint();
  assert.notEqual(aVault.vaultPath, bVault.vaultPath);
  assert.notEqual(reportA.outputPath, reportB.outputPath);

  await switchCompany(companyA.name);
  assert.deepEqual((await call('getRegulationFiles')).map(item => item.id), [importedA.file.id], 'A exposed B regulations after switch');
  assert(!(await call('getReports')).some(item => item.id === reportB.report.id), 'A exposed B report after switch');
  assert.equal(await stateFingerprint(), aBeforeMoveFingerprint, 'A state changed while B received synthetic data');
  await switchCompany(companyB.name);
  assert.deepEqual((await call('getRegulationFiles')).map(item => item.id), [importedB.file.id], 'B exposed A regulations after switch');
  assert(!(await call('getReports')).some(item => item.id === reportA.report.id), 'B exposed A report after switch');
  assert.equal(await stateFingerprint(), bFingerprint, 'B state changed during A verification');
  pass('切换 A/B 后法规、评价、报告数据相互隔离');

  await switchCompany(companyA.name);
  const aOriginalBytes = await readFile(importedA.originalPath);
  const initialReportBytes = await readFile(reportA.outputPath);
  const initialVaultHashes = {
    original: sha256(aOriginalBytes),
    report: sha256(initialReportBytes),
    regulation: aVault.hashes.regulation,
    assessment: aVault.hashes.assessment,
  };
  const sessionBeforeRestart = await call('getCompanySession');
  await closeProfile();
  await launchProfile(sourceUserData, 'source-restart-1');
  const restartCompany = await activeCompany();
  assert.equal(restartCompany.id, companyA.id, 'source profile did not reopen the last active company');
  assert.equal((await call('getCompanySession')).companyId, sessionBeforeRestart.companyId);
  assert.deepEqual((await call('getRegulationFiles')).map(item => item.id), [importedA.file.id]);
  assert.equal(await stateFingerprint(), aBeforeMoveFingerprint, 'A business data changed across Electron restart');
  assert.equal(sha256(await readFile(importedA.originalPath)), initialVaultHashes.original);
  assert.equal(sha256(await readFile(reportA.outputPath)), initialVaultHashes.report);
  pass('关闭并重启 Electron 后，A 的法规、报告和原件字节保持不变');

  await switchCompany(companyB.name);
  assert.deepEqual((await call('getRegulationFiles')).map(item => item.id), [importedB.file.id]);
  assert.equal(await stateFingerprint(), bFingerprint, 'B business data changed across source profile restart');
  await switchCompany(companyA.name);

  const aAssetsBeforeMove = await snapshotAssetTree(aOriginalPath);
  const bAssetsBeforeMove = await snapshotAssetTree(companyB.dataPath);

  const movedCompany = await call('updateCompanyDataPath', companyA.id, movedBasePath);
  assert.equal(movedCompany.id, companyA.id);
  assertChild(tempRoot, movedCompany.dataPath, 'moved A data path');
  assert.equal(path.resolve(movedCompany.dataPath), path.resolve(movedBasePath, path.basename(aOriginalPath)));
  assert.equal(path.resolve((await activeCompany()).dataPath), path.resolve(movedCompany.dataPath));
  assert.equal(path.resolve(await call('getVaultPath')), path.resolve(movedCompany.dataPath, 'vault'));
  await assert.rejects(access(aOriginalPath), 'old A data path still exists after move');
  const movedRegulation = await findUniqueFile(path.join(movedCompany.dataPath, 'vault', 'regulations'),
    file => path.basename(file).includes(importedA.file.id) && path.basename(file).includes(companyA.id), 'moved A regulation Markdown');
  const movedAssessment = await findUniqueFile(path.join(movedCompany.dataPath, 'vault', 'assessments'),
    file => path.basename(file).includes(importedA.file.id) && path.basename(file).includes(companyA.id), 'moved A assessment Markdown');
  assert.equal(sha256(await readFile(movedRegulation)), initialVaultHashes.regulation);
  assert.equal(sha256(await readFile(movedAssessment)), initialVaultHashes.assessment);
  const aAssetsAfterMove = await snapshotAssetTree(movedCompany.dataPath);
  assertAssetTreesEqual(aAssetsBeforeMove, aAssetsAfterMove, 'A directory move');
  assertAssetTreesEqual(bAssetsBeforeMove, await snapshotAssetTree(companyB.dataPath), 'A directory move isolation for B');
  assert.equal(await stateFingerprint(), aBeforeMoveFingerprint, 'moving A changed its business data');
  pass('通过 updateCompanyDataPath 将 A 移到新临时根', `${aOriginalPath} -> ${movedCompany.dataPath}; local Vault now resolves to ${path.join(movedCompany.dataPath, 'vault')}`);

  const reportAfterMove = await generateAndVerifyReport(movedCompany, 'A 移动后');
  await assert.rejects(access(aOriginalPath), 'a report write recreated the old A path');
  assert(reportAfterMove.outputPath.startsWith(path.join(movedCompany.dataPath, 'vault') + path.sep));
  const aAfterMoveFingerprint = await stateFingerprint();
  const aAssetsAfterMoveReport = await snapshotAssetTree(movedCompany.dataPath);
  assertOnlyOneAssetAdded(aAssetsAfterMove, aAssetsAfterMoveReport,
    path.relative(movedCompany.dataPath, reportAfterMove.outputPath).replaceAll(path.sep, '/'),
    reportAfterMove.sha256, 'A report generation after moving');

  await switchCompany(companyB.name);
  assert.equal(await stateFingerprint(), bFingerprint, 'moving A modified B');
  await switchCompany(companyA.name);
  await closeProfile();
  await launchProfile(sourceUserData, 'source-restart-after-move');
  const movedAfterRestart = await activeCompany();
  assert.equal(movedAfterRestart.id, companyA.id);
  assert.equal(path.resolve(movedAfterRestart.dataPath), path.resolve(movedCompany.dataPath));
  assert.equal(path.resolve(await call('getVaultPath')), path.resolve(movedCompany.dataPath, 'vault'));
  assert.equal(await stateFingerprint(), aAfterMoveFingerprint, 'moved A state did not survive restart');
  assert.equal(sha256(await readFile(reportAfterMove.outputPath)), reportAfterMove.sha256);
  assertAssetTreesEqual(aAssetsAfterMoveReport, await snapshotAssetTree(movedCompany.dataPath), 'A asset tree after moved-path restart');
  assertAssetTreesEqual(bAssetsBeforeMove, await snapshotAssetTree(companyB.dataPath), 'B asset tree after moved-path restart');
  await assert.rejects(access(aOriginalPath), 'restart recreated A at its old path');
  pass('移动后的 A 路径在第二次重启后仍生效，旧路径未重新写入');

  await writeQueueItem(sourceQueue, 'save', { canceled: false, filePath: backupPath });
  const exported = await call('exportData');
  assert.equal(path.resolve(exported), path.resolve(backupPath));
  const archiveBytes = await readFile(backupPath);
  assert(archiveBytes.byteLength > 1_000, 'backup ZIP is unexpectedly small');
  assert.equal(archiveBytes.readUInt32LE(0), 0x04034b50, 'exportData did not create a ZIP archive');
  await assertQueueEmpty(sourceQueue);
  const sourceAssetsBeforeRestore = await snapshotAssetTree(movedCompany.dataPath);
  const sourceBAssetsBeforeRestore = await snapshotAssetTree(companyB.dataPath);
  assertAssetTreesEqual(aAssetsAfterMoveReport, sourceAssetsBeforeRestore, 'A tree at backup time');
  assertAssetTreesEqual(bAssetsBeforeMove, sourceBAssetsBeforeRestore, 'B tree at backup time');
  const backupVerification = await verifyBackupArchive(path.join(sourceUserData, 'exports', 'company-a.zip'),
    path.join(tempRoot, 'backup-inspection'), importedA, [reportA, reportAfterMove], sourceAssetsBeforeRestore);
  const backupHash = sha256(archiveBytes);
  await writeFile(evidenceDir ? path.join(evidenceDir, 'backup.sha256') : path.join(tempRoot, 'backup.sha256'), `${backupHash}  company-a.zip\n`);
  pass('通过公开 exportData IPC 创建 A 企业备份 ZIP', `${archiveBytes.byteLength} bytes; SHA-256 ${backupHash}; ${backupVerification.manifest.files.length} manifest entries`);

  await closeProfile();
  const sourceDatabaseHashesAtClose = {
    A: sha256(await readFile(path.join(movedCompany.dataPath, 'compliance-vault.db'))),
    B: sha256(await readFile(path.join(companyB.dataPath, 'compliance-vault.db'))),
  };
  assertAssetTreesEqual(sourceAssetsBeforeRestore, await snapshotAssetTree(movedCompany.dataPath), 'A after source profile close');
  assertAssetTreesEqual(sourceBAssetsBeforeRestore, await snapshotAssetTree(companyB.dataPath), 'B after source profile close');
  await copyFile(backupPath, restoreBackupPath);
  assert.equal(sha256(await readFile(restoreBackupPath)), backupHash, 'staged restore ZIP differs from source archive');
  await launchProfile(restoreUserData, 'isolated-restore');
  await page.getByPlaceholder('如：XX科技有限公司').waitFor({ state: 'visible' });
  await writeQueueItem(restoreQueue, 'open', { canceled: false, filePaths: [restoreBasePath] });
  await writeQueueItem(restoreQueue, 'message', { response: 0, checkboxChecked: false });
  const restoredCompany = await call('restoreBackupAsCompany', restoreBackupPath);
  assert.equal(restoredCompany.id, companyA.id, 'supported restore should preserve source company identity');
  assert.equal(restoredCompany.name, companyA.name);
  assertChild(restoreBasePath, restoredCompany.dataPath, 'restored A target path');
  assert.equal(path.resolve(restoredCompany.dataPath), path.resolve(restoreBasePath, `ComplianceVault-${sha256(Buffer.from(companyA.id)).slice(0, 12)}`));
  assert.equal(path.resolve((await activeCompany()).dataPath), path.resolve(restoredCompany.dataPath));
  assert.equal(path.resolve(await call('getVaultPath')), path.resolve(restoredCompany.dataPath, 'vault'));
  await assertQueueEmpty(restoreQueue);

  const restoredRegulations = await call('getRegulationFiles');
  assert.deepEqual(restoredRegulations.map(item => item.id), [importedA.file.id]);
  const restoredArticles = await call('getArticles', importedA.file.id);
  assert.equal(restoredArticles.length, importedA.articles.length);
  assert(restoredArticles.some(article => article.assessmentStatus === 'compliant' || article.isCompliant === true));
  assert((await call('getReports')).some(item => item.id === reportA.report.id));
  assert((await call('getReports')).some(item => item.id === reportAfterMove.report.id));
  const restoredOriginalPath = path.join(restoredCompany.dataPath, 'originals', `${importedA.job.id}.docx`);
  assert.deepEqual(await readFile(restoredOriginalPath), importedA.originalBytes);
  assert.equal(sha256(await readFile(restoredOriginalPath)), importedA.sourceHash);
  const restoredOldReportPath = await findUniqueFile(path.join(restoredCompany.dataPath, 'vault', 'reports'),
    file => path.basename(file).includes(reportA.report.id.slice(0, 24)) && path.basename(file).includes(companyA.id), 'restored pre-move report Markdown');
  const restoredMovedReportPath = await findUniqueFile(path.join(restoredCompany.dataPath, 'vault', 'reports'),
    file => path.basename(file).includes(reportAfterMove.report.id.slice(0, 24)) && path.basename(file).includes(companyA.id), 'restored post-move report Markdown');
  assert.equal(sha256(await readFile(restoredOldReportPath)), reportA.sha256);
  assert.equal(sha256(await readFile(restoredMovedReportPath)), reportAfterMove.sha256);
  assert(!restoredRegulations.some(item => item.id === importedB.file.id), 'A backup unexpectedly included B regulations');
  pass('冷启动恢复 A ZIP 到独立 profile 与新 Vault', `${restoredCompany.dataPath}; original SHA-256 ${importedA.sourceHash}; both archived reports verified`);

  const restoredAssetsBeforeNewReport = await snapshotAssetTree(restoredCompany.dataPath);
  assertAssetTreesEqual(sourceAssetsBeforeRestore, restoredAssetsBeforeNewReport, 'ZIP restore before creating new output');
  assertAssetTreesEqual(sourceBAssetsBeforeRestore, await snapshotAssetTree(companyB.dataPath), 'ZIP restore isolation for original B');

  const restoreProfileFingerprint = await stateFingerprint();
  const restoredNewReport = await generateAndVerifyReport(restoredCompany, '恢复后 A');
  const restoreProfileFingerprintAfterWrite = await stateFingerprint();
  assert.notEqual(restoreProfileFingerprintAfterWrite, restoreProfileFingerprint, 'new post-restore report was not persisted');
  assert(restoredNewReport.outputPath.startsWith(path.join(restoredCompany.dataPath, 'vault') + path.sep));
  assert.notEqual(path.resolve(restoredNewReport.outputPath), path.resolve(reportAfterMove.outputPath), 'restore output points back at the source Vault');
  const restoredAssetsAfterNewReport = await snapshotAssetTree(restoredCompany.dataPath);
  const restoredNewRelative = path.relative(restoredCompany.dataPath, restoredNewReport.outputPath).replaceAll(path.sep, '/');
  assert(restoredNewRelative.startsWith('vault/reports/'));
  assertOnlyOneAssetAdded(restoredAssetsBeforeNewReport, restoredAssetsAfterNewReport,
    restoredNewRelative, restoredNewReport.sha256, 'new report after ZIP restoration');

  await closeProfile();
  assertAssetTreesEqual(sourceAssetsBeforeRestore, await snapshotAssetTree(movedCompany.dataPath), 'original A after isolated restore');
  assertAssetTreesEqual(sourceBAssetsBeforeRestore, await snapshotAssetTree(companyB.dataPath), 'original B after isolated restore');
  const sourceDatabaseHashesAfterRestore = {
    A: sha256(await readFile(path.join(movedCompany.dataPath, 'compliance-vault.db'))),
    B: sha256(await readFile(path.join(companyB.dataPath, 'compliance-vault.db'))),
  };
  assert.deepEqual(sourceDatabaseHashesAfterRestore, sourceDatabaseHashesAtClose,
    'original A/B SQLite file bytes changed while restoring and writing in the isolated profile');
  await launchProfile(sourceUserData, 'source-final-reopen');
  const finalCompanyA = await activeCompany();
  assert.equal(finalCompanyA.id, companyA.id);
  assert.equal(path.resolve(finalCompanyA.dataPath), path.resolve(movedCompany.dataPath));
  assert.equal(await stateFingerprint(), aAfterMoveFingerprint, 'restoring/generating in the independent profile changed original A');
  assert(!(await call('getReports')).some(item => item.id === restoredNewReport.report.id), 'restored profile report leaked into original A');
  assert.equal(sha256(await readFile(reportAfterMove.outputPath)), reportAfterMove.sha256);
  assertAssetTreesEqual(sourceAssetsBeforeRestore, await snapshotAssetTree(movedCompany.dataPath), 'original A after source profile reopen');
  await switchCompany(companyB.name);
  assert.equal(await stateFingerprint(), bFingerprint, 'restoring A changed original B');
  assert(!(await call('getReports')).some(item => item.id === reportA.report.id), 'original B exposed A report after restoration');
  assertAssetTreesEqual(sourceBAssetsBeforeRestore, await snapshotAssetTree(companyB.dataPath), 'original B after source profile reopen');
  await assert.rejects(access(aOriginalPath), 'original A data unexpectedly reappeared at its pre-move path');
  await assertQueueEmpty(sourceQueue);
  assert.deepEqual(pageErrors, [], `renderer page errors: ${JSON.stringify(pageErrors)}`);
  assert.deepEqual(consoleErrors, [], `renderer console errors: ${JSON.stringify(consoleErrors)}`);

  const summary = {
    result: 'passed',
    runId,
    electron: await app.evaluate(({ app: electronApp }) => process.versions.electron),
    sourceProfile: { userData: '<isolated OS temp>', companyA: companyA.id, companyB: companyB.id, movedCompanyADataPath: '<isolated OS temp>/moved-A-root' },
    restoreProfile: { userData: '<separate isolated OS temp profile>', companyId: restoredCompany.id, dataPath: '<restore profile>/restored-companies/ComplianceVault-*' },
    checks: assertions,
    sourceBusinessFingerprints: { movedA: aAfterMoveFingerprint, B: bFingerprint },
    sourceDatabaseHashesAtClose,
    sourceDatabaseHashesAfterRestore,
    assetSnapshots: {
      aBeforeMove: aAssetsBeforeMove,
      aAfterMoveBeforeNewReport: aAssetsAfterMove,
      aAfterMoveReport: aAssetsAfterMoveReport,
      bBeforeMove: bAssetsBeforeMove,
      sourceABeforeRestore: sourceAssetsBeforeRestore,
      sourceBBeforeRestore: sourceBAssetsBeforeRestore,
      restoredABeforeNewReport: restoredAssetsBeforeNewReport,
      restoredAAfterNewReport: restoredAssetsAfterNewReport,
    },
    hashes: {
      originalDocx: importedA.sourceHash,
      originalReport: reportA.sha256,
      movedReport: reportAfterMove.sha256,
      backupZip: backupHash,
      restoredNewReport: restoredNewReport.sha256,
    },
    warnings,
    pageErrors,
    consoleErrors,
    note: 'restoreBackupAsCompany preserves the backup company ID; restoration ran in a separate isolated userData profile, and the original A/B profile was reopened and fingerprint-checked afterward.',
  };
  await writeFile(path.join(evidenceDir, 'e2e-vault-lifecycle-results.json'), JSON.stringify(summary, null, 2));
  await writeFile(path.join(evidenceDir, 'asset-sha256.json'), JSON.stringify(summary.assetSnapshots, null, 2));
  console.log(`E2E VAULT LIFECYCLE passed: ${assertions.length} checkpoints; evidence=${evidenceDir}`);
}

let failure = null;
try {
  await main();
} catch (error) {
  failure = error;
  if (page) await page.screenshot({ path: path.join(evidenceDir, 'failure.png'), fullPage: false }).catch(() => undefined);
  console.error(`E2E VAULT LIFECYCLE failed; evidence=${evidenceDir}`);
  console.error(error?.stack || error);
  process.exitCode = 1;
} finally {
  try { await closeProfile(); }
  catch (error) { console.error(`Electron cleanup failed: ${error?.stack || error}`); process.exitCode = 1; }
  for (const child of ownedProcesses) {
    assert(child.exitCode !== null || child.signalCode !== null, `Owned Electron PID remains active: ${child.pid}`);
  }
  assertChild(tempParent, tempRoot, 'cleanup root');
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 4 });
  await assert.rejects(access(tempRoot));
  const summaryPath = path.join(evidenceDir, 'e2e-vault-lifecycle-results.json');
  if (failure) {
    await writeFile(summaryPath, JSON.stringify({
      result: 'failed', runId, checks: assertions, warnings, pageErrors, consoleErrors,
      error: failure?.stack || String(failure),
      isolatedTempRootRemoved: true,
    }, null, 2)).catch(() => undefined);
  }
  console.log(`CLEANED isolatedTempRoot=${tempRoot} ownedPids=${ownedProcesses.map(child => child.pid).join(',')}`);
  console.log(`EVIDENCE ${evidenceDir}`);
}
