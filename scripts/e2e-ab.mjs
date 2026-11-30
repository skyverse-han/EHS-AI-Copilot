import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { createChineseDocx } from './e2e-ab-fixtures.mjs';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const projectRoot = path.resolve(import.meta.dirname, '..');
const appEntry = path.join(projectRoot, 'scripts', 'e2e-entry.cjs');
const appBundle = path.join(projectRoot, 'dist', 'main.js');
const pdfGenerator = path.join(projectRoot, 'scripts', 'e2e-ab-generate-pdf.cjs');
const artifactsRoot = path.join(projectRoot, 'artifacts', 'ab-final-validation');
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const evidenceDir = path.join(artifactsRoot, runId);
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-ab-final-'));
const userData = path.join(tempRoot, 'userData');
const dialogQueuePath = path.join(userData, 'e2e-dialog-queue.json');
const exportsDir = path.join(userData, 'exports');
const sharedVaultPath = path.join(userData, 'shared-vault');
const pdfPath = path.join(tempRoot, 'inputs', '中文安全生产法规.pdf');
const docxPath = path.join(tempRoot, 'inputs', '中文企业落实条例.docx');
const resumeDocxPath = path.join(tempRoot, 'inputs', '重启恢复法规.docx');
const bDocxPath = path.join(tempRoot, 'inputs', '乙企业隔离法规.docx');
const results = [];
const errors = [];
const rendererErrors = [];
let app;
let page;
let fakeApi;
let fakeApiPort;
let failureScreenshot = null;

function assertTempChild(parent, candidate, label) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  assert(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `${label} must be an isolated child of ${parent}: ${candidate}`);
}

function record(name, details = '') {
  results.push({ name, details, at: new Date().toISOString() });
  console.log(`PASS ${name}${details ? ` — ${details}` : ''}`);
}

function okEnvelope(result, label) {
  assert.equal(result?.success, true, `${label} failed: ${JSON.stringify(result)}`);
  return result.data;
}

async function apiCall(targetPage, method, ...args) {
  return targetPage.evaluate(async ({ methodName, values }) => {
    const api = window.electronAPI;
    if (!api || typeof api[methodName] !== 'function') throw new Error(`ElectronAPI.${methodName} is unavailable`);
    if (['addArticleEvidence', 'beginDocumentImport'].includes(methodName)) {
      const input = values[0];
      if (!input || !Array.isArray(input.bytes)) throw new Error(`${methodName} test payload must carry bytes as a serializable number array`);
      values[0] = { ...input, bytes: Uint8Array.from(input.bytes) };
    }
    return api[methodName](...values);
  }, { methodName: method, values: args });
}

async function dataCall(targetPage, method, ...args) {
  return okEnvelope(await apiCall(targetPage, method, ...args), method);
}

async function configureDialog(kind, item, queueFile = dialogQueuePath) {
  const queue = JSON.parse(await readFile(queueFile, 'utf8'));
  queue[kind].push(item);
  await writeFile(queueFile, JSON.stringify(queue));
}

function summarizeImportDetail(job) {
  if (!job || typeof job !== 'object') return { detailType: typeof job };
  return {
    id: job.id,
    companyId: job.companyId,
    fileName: job.fileName,
    status: job.status,
    progress: job.progress,
    stage: job.stage ?? null,
    attempt: job.attempt,
    error: typeof job.error === 'string' ? job.error.slice(0, 500) : null,
    hasDraft: !!job.draft,
    draftClauseCount: Array.isArray(job.draft?.clauses) ? job.draft.clauses.length : null,
    checkpoints: Array.isArray(job.checkpoints) ? job.checkpoints.map(checkpoint => ({
      stage: checkpoint.stage,
      completed: checkpoint.completed,
      attempt: checkpoint.attempt,
      parserVersion: checkpoint.value?.parserVersion,
      normalizedTextLength: typeof checkpoint.value?.normalizedText === 'string' ? checkpoint.value.normalizedText.length : null,
      blockCount: Array.isArray(checkpoint.value?.blocks) ? checkpoint.value.blocks.length : null,
      blockKinds: Array.isArray(checkpoint.value?.blocks) ? [...new Set(checkpoint.value.blocks.map(block => block.kind))] : [],
    })) : [],
  };
}

async function waitForJob(jobId, status, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let lastJob = null;
  let lastResponseError = null;
  while (Date.now() < deadline) {
    const result = await apiCall(page, 'getDocumentImports').catch(error => ({ success: false, error: String(error) }));
    if (result?.success) {
      lastJob = result.data?.find(job => job.id === jobId) || null;
      if (lastJob?.status === status) return lastJob;
    } else {
      lastResponseError = result?.error || result?.message || 'getDocumentImports failed';
    }
    if (lastJob && ['failed', 'cancelled', 'interrupted'].includes(lastJob.status) && lastJob.status !== status) {
      throw new Error(`import ${jobId} ended as ${lastJob.status} while waiting for ${status}: ${JSON.stringify(summarizeImportDetail(lastJob))}`);
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for import ${jobId} status=${status}; last=${JSON.stringify(lastJob ? summarizeImportDetail(lastJob) : { responseError: lastResponseError })}`);
}

async function waitForReviewDetail(jobId, minClauses = 1, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let lastDetail = null;
  let lastResponseError = null;
  while (Date.now() < deadline) {
    const result = await apiCall(page, 'getDocumentImport', jobId).catch(error => ({ success: false, error: String(error) }));
    if (result?.success) {
      const detail = result.data;
      lastDetail = summarizeImportDetail(detail);
      const parsedCheckpoint = detail?.checkpoints?.find(checkpoint => checkpoint.stage === 'parsed-document-v1' && checkpoint.completed);
      if (detail?.status === 'needs_review'
          && Array.isArray(detail.draft?.clauses)
          && detail.draft.clauses.length >= minClauses
          && parsedCheckpoint) return detail;
      if (detail && ['failed', 'cancelled', 'interrupted', 'completed'].includes(detail.status)) {
        throw new Error(`import ${jobId} ended as ${detail.status} before a persisted review draft was ready: ${JSON.stringify(lastDetail)}`);
      }
    } else {
      lastResponseError = result?.error || result?.message || result?.code || 'getDocumentImport failed';
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for import ${jobId} detail with needs_review + draft + parsed checkpoint; last=${JSON.stringify(lastDetail || { responseError: lastResponseError })}`);
}

async function getCompany() {
  return okEnvelope(await apiCall(page, 'getActiveCompany'), 'getActiveCompany');
}

async function getRegulations() {
  return dataCall(page, 'getRegulationFiles');
}

async function openWorkspace() {
  const dialog = page.getByRole('dialog', { name: '文档导入与法规检索' });
  if (await dialog.isVisible().catch(() => false)) return dialog;
  await page.getByRole('button', { name: '导入任务与法规搜索' }).click();
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

async function waitForPdfCanvas(pageNumber, previousHash = null) {
  let handle;
  try {
    handle = await page.waitForFunction(({ expectedPage, priorHash }) => {
      const section = [...document.querySelectorAll('section')]
        .find(item => item.textContent?.includes('原文来源') && item.querySelector('canvas'));
      const canvas = section?.querySelector(`canvas[aria-label="PDF 第 ${expectedPage} 页"]`);
      const pageInput = section?.querySelector('input[type="number"][min="1"]');
      if (!section || !canvas || !pageInput || Number(pageInput.value) !== expectedPage || !canvas.width || !canvas.height) return false;
      if (section.textContent?.includes('渲染中') || section.querySelector('[role="alert"]')) return false;
      const context = canvas.getContext('2d');
      if (!context) return false;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let darkPixels = 0;
      let hash = 2166136261;
      for (let index = 0; index < pixels.length; index += 4) {
        const red = pixels[index];
        const green = pixels[index + 1];
        const blue = pixels[index + 2];
        if (red < 180 && green < 180 && blue < 180) darkPixels += 1;
        if (index % 4096 === 0) {
          hash ^= red; hash = Math.imul(hash, 16777619);
          hash ^= green; hash = Math.imul(hash, 16777619);
          hash ^= blue; hash = Math.imul(hash, 16777619);
        }
      }
      if (darkPixels < 100) return false;
      const imageHash = (hash >>> 0).toString(16).padStart(8, '0');
      if (priorHash && imageHash === priorHash) return false;
      return { page: expectedPage, width: canvas.width, height: canvas.height, darkPixels, imageHash };
    }, { expectedPage: pageNumber, priorHash: previousHash }, { timeout: 30_000, polling: 100 });
    return await handle.jsonValue();
  } catch (error) {
    const state = await page.evaluate(expectedPage => {
      const section = [...document.querySelectorAll('section')]
        .find(item => item.textContent?.includes('原文来源') && item.querySelector('canvas'));
      const canvas = section?.querySelector(`canvas[aria-label="PDF 第 ${expectedPage} 页"]`);
      return {
        pageInput: section?.querySelector('input[type="number"][min="1"]')?.value ?? null,
        rendering: section?.textContent?.includes('渲染中') ?? null,
        alerts: [...(section?.querySelectorAll('[role="alert"]') || [])].map(item => item.textContent?.slice(0, 300)),
        canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      };
    }, pageNumber).catch(() => ({ unavailable: true }));
    throw new Error(`PDF page ${pageNumber} did not finish rendering with readable text pixels: state=${JSON.stringify(state)}; wait=${error.message}`);
  } finally {
    await handle?.dispose().catch(() => undefined);
  }
}

async function commitImportedFile(filePath, regulationName, options = {}) {
  const formalRegulationIdsBefore = (await getRegulations()).map(file => file.id).sort();
  const workspace = await openWorkspace();
  const input = workspace.locator('input[type="file"][accept=".pdf,.docx"]');
  await input.setInputFiles(filePath);
  const fileName = path.basename(filePath);
  await page.waitForFunction(async fileName => {
    const result = await window.electronAPI.getDocumentImports();
    return result?.success && result.data?.some(job => job.fileName === fileName);
  }, fileName, { timeout: 30_000 });
  const jobs = await dataCall(page, 'getDocumentImports');
  const job = jobs.find(item => item.fileName === fileName);
  assert(job, `no import task created for ${fileName}`);
  const detail = await waitForReviewDetail(job.id, options.minClauses || 2);
  assert(detail.draft?.clauses?.length >= (options.minClauses || 2),
    `${fileName} parser found too few clauses: ${JSON.stringify(summarizeImportDetail(detail))}`);
  const parsedCheckpoint = detail.checkpoints?.find(checkpoint => checkpoint.stage === 'parsed-document-v1' && checkpoint.completed);
  assert(parsedCheckpoint, `${fileName} has no completed parsed-text/source checkpoint`);

  const task = workspace.locator('aside article').filter({ hasText: fileName });
  await task.getByRole('button', { name: '继续核对' }).click();
  await page.getByText('核对法规草稿', { exact: true }).waitFor({ state: 'visible' });
  const review = workspace.locator('main');

  if (options.pdfPreview) {
    const source = workspace.locator('section').filter({ hasText: '原文来源' }).first();
    await source.waitFor({ state: 'visible' });
    const pageOne = source.locator('canvas[aria-label="PDF 第 1 页"]');
    await pageOne.waitFor({ state: 'visible' });
    const pageOnePixels = await waitForPdfCanvas(1);
    const pageControl = source.locator('input[type="number"][min="1"]');
    await pageControl.fill('2');
    const pageTwo = await waitForPdfCanvas(2, pageOnePixels.imageHash);
    assert((parsedCheckpoint.value.blocks || []).some(block => block.kind === 'pdf' && block.page === 2),
      'PDF parser did not preserve page 2 source location');
    await page.screenshot({ path: path.join(evidenceDir, 'pdf-local-preview-page-2.png'), fullPage: false });
    record('真实 PDF 解析与 file:// PDF.js 预览', `${fileName}, 2 页来源块；第 1 页文字像素=${pageOnePixels.darkPixels}, 第 2 页文字像素=${pageTwo.darkPixels}, canvas hash ${pageOnePixels.imageHash}→${pageTwo.imageHash}`);
  } else {
    assert((parsedCheckpoint.value.blocks || []).some(block => block.kind === 'docx' && block.paragraph > 0),
      `${fileName} parser did not preserve DOCX paragraph source blocks`);
    await page.getByText('提取段 1', { exact: true }).waitFor({ state: 'visible' });
    await page.screenshot({ path: path.join(evidenceDir, `docx-review-${fileName.replace(/[^\w.-]/g, '_')}.png`), fullPage: false });
    record('真实 DOCX 解析与段落来源预览', `${fileName}, ${parsedCheckpoint.value.blocks.filter(block => block.kind === 'docx').length} 段`);
  }

  await review.locator('input[placeholder="法规名称 *"]').fill(regulationName);
  await review.getByRole('button', { name: '保存核对稿' }).click();
  await page.waitForFunction(async id => {
    const result = await window.electronAPI.getDocumentImport(id);
    return result?.success && result.data?.status === 'needs_review' && result.data.draft?.metadata?.regulationName;
  }, job.id, { timeout: 15_000 });
  const persistedReview = await dataCall(page, 'getDocumentImport', job.id);
  assert.equal(persistedReview.regulationFileId ?? null, null, 'needs_review job unexpectedly references a formal regulation');
  assert.deepEqual((await getRegulations()).map(file => file.id).sort(), formalRegulationIdsBefore,
    'needs_review draft added a formal regulation row before confirmation');
  record('草稿持久化且未进入正式法规库', `${fileName}: needs_review + saved draft; no new formal regulation ID`);

  await review.getByRole('button', { name: '确认入库' }).click();
  const confirm = page.getByRole('dialog', { name: '确认加入法规库？' });
  await confirm.waitFor({ state: 'visible' });
  if (options.testCancelConfirmation) {
    await confirm.getByRole('button', { name: '继续核对' }).click();
    assert.deepEqual((await getRegulations()).map(file => file.id).sort(), formalRegulationIdsBefore,
      'cancelled confirmation unexpectedly committed a regulation');
    record('取消人工确认保持未入库', `${fileName}: formal regulation IDs unchanged after cancel`);
    await review.getByRole('button', { name: '确认入库' }).click();
    await page.getByRole('dialog', { name: '确认加入法规库？' }).getByRole('button', { name: '确认入库' }).click();
  } else {
    await confirm.getByRole('button', { name: '确认入库' }).click();
  }
  const completed = await waitForJob(job.id, 'completed');
  assert(completed.regulationFileId, `${fileName} completed without a regulation file id`);
  const regulationsAfterCommit = await getRegulations();
  const newFormalFiles = regulationsAfterCommit.filter(item => !formalRegulationIdsBefore.includes(item.id));
  assert.equal(newFormalFiles.length, 1, `${fileName} confirmation should add exactly one formal regulation`);
  assert.equal(newFormalFiles[0].id, completed.regulationFileId, `${fileName} completed job is not linked to its newly added regulation`);
  const file = regulationsAfterCommit.find(item => item.id === completed.regulationFileId);
  assert(file, `${fileName} is not visible in formal regulations after confirmation`);
  const articles = await dataCall(page, 'getArticles', file.id);
  assert(articles.length >= (options.minClauses || 2), `${fileName} formal article count is too small`);
  await page.screenshot({ path: path.join(evidenceDir, `committed-${file.id}.png`), fullPage: false });
  record('待核对与人工确认边界', `${fileName} became formal only after the nested confirmation; ${articles.length} articles`);
  return { job: completed, detail: await dataCall(page, 'getDocumentImport', job.id), file, articles };
}

async function switchCompany(name) {
  const toggle = page.locator('div.relative.mb-2 > button').first();
  const menu = page.locator('div.absolute.bottom-full');
  const current = await getCompany();
  if (current.name === name) return current;
  await toggle.getByText(current.name, { exact: false }).waitFor({ state: 'visible' });
  if (await menu.isVisible().catch(() => false)) await menu.waitFor({ state: 'hidden', timeout: 10_000 });
  await toggle.click();
  await menu.waitFor({ state: 'visible' });
  const option = menu.locator('button').filter({ hasText: name });
  assert.equal(await option.count(), 1, `company switch menu did not expose one option for ${name}`);
  await option.click();
  await page.waitForFunction(async name => {
    const result = await window.electronAPI.getActiveCompany();
    return result?.success && result.data?.name === name;
  }, name, { timeout: 20_000 });
  await toggle.getByText(name, { exact: false }).waitFor({ state: 'visible', timeout: 20_000 });
  await menu.waitFor({ state: 'hidden', timeout: 20_000 });
  const active = await getCompany();
  return active;
}

function readDbState(databasePath) {
  const Database = require('better-sqlite3');
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const hasTable = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    const count = table => hasTable(table) ? Number(db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count) : 0;
    const settings = hasTable('settings') ? Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(row => [row.key, row.value])) : {};
    return {
      regulations: count('regulation_files'),
      articles: count('articles'),
      reports: count('reports'),
      jobs: count('document_import_jobs'),
      evidence: count('article_evidence'),
      settings,
      statuses: hasTable('articles') ? db.prepare(`
        SELECT assessment_status, COUNT(*) AS count FROM articles GROUP BY assessment_status ORDER BY assessment_status
      `).all() : [],
      articleRows: hasTable('articles') ? db.prepare('SELECT id, regulation_file_id, is_compliant, judgment_method, assessment_status FROM articles ORDER BY id').all() : [],
      vaultSetting: settings.vaultPath || '',
    };
  } finally {
    db.close();
  }
}

function fingerprintState(state) {
  return createHash('sha256').update(JSON.stringify({
    regulations: state.regulations,
    articles: state.articles,
    reports: state.reports,
    jobs: state.jobs,
    evidence: state.evidence,
    articleRows: state.articleRows,
    keywords: state.settings.graphKeywords,
  })).digest('hex');
}

async function createZip(outputPath, sourceDirectory, mutate) {
  const archiver = require('archiver');
  await mkdir(path.dirname(outputPath), { recursive: true });
  await new Promise((resolve, reject) => {
    const output = require('node:fs').createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 6 } });
    output.once('close', resolve);
    output.once('error', reject);
    archive.once('error', reject);
    archive.pipe(output);
    Promise.resolve(mutate(archive, sourceDirectory))
      .then(() => archive.finalize())
      .catch(reject);
  });
}

async function walkFiles(root, current = root, output = []) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`unexpected symlink while checking archive: ${absolute}`);
    if (entry.isDirectory()) await walkFiles(root, absolute, output);
    else if (entry.isFile()) output.push(absolute);
  }
  return output;
}

async function createFutureSchemaBackup(sourceZip, destination) {
  const extractZip = require('extract-zip');
  const unpacked = path.join(tempRoot, 'future-package');
  await mkdir(unpacked, { recursive: true });
  await extractZip(sourceZip, { dir: unpacked });
  const databasePath = path.join(unpacked, 'compliance-vault.db');
  const Database = require('better-sqlite3');
  const db = new Database(databasePath);
  try {
    db.prepare("UPDATE settings SET value='999' WHERE key='schema_version'").run();
  } finally { db.close(); }
  const manifestPath = path.join(unpacked, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const dbBytes = await readFile(databasePath);
  const entry = manifest.files.find(item => item.path === 'compliance-vault.db');
  assert(entry, 'backup manifest omits compliance-vault.db');
  entry.size = dbBytes.byteLength;
  entry.sha256 = createHash('sha256').update(dbBytes).digest('hex');
  await writeFile(manifestPath, JSON.stringify(manifest));
  await createZip(destination, unpacked, async (archive, root) => {
    for (const absolute of await walkFiles(root)) {
      const relative = path.relative(root, absolute).replaceAll(path.sep, '/');
      archive.file(absolute, { name: relative });
    }
  });
  return unpacked;
}

async function createTraversalBackup(destination) {
  const archiver = require('archiver');
  await mkdir(path.dirname(destination), { recursive: true });
  await new Promise((resolve, reject) => {
    const output = require('node:fs').createWriteStream(destination);
    const archive = archiver('zip');
    output.once('close', resolve);
    output.once('error', reject);
    archive.once('error', reject);
    archive.pipe(output);
    archive.append('outside', { name: '../escape.txt' });
    archive.finalize().catch(reject);
  });
}

async function startFakeApi() {
  const pending = [];
  let responseSequence = [];
  let requestCount = 0;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requestCount += 1;
    const body = Buffer.concat(chunks).toString('utf8');
    const responseBody = responseSequence.shift();
    const item = { body, requestCount, response, responseBody, settled: false };
    pending.push(item);
    item.resolve = () => {
      if (item.settled || response.destroyed) return;
      item.settled = true;
      const content = responseBody ?? '{"candidateConclusion":null,"citationArticleIds":["forged-article"],"evidenceIds":[],"logicChain":[],"missingInformation":["no valid references"],"recommendedActions":[]}';
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    };
    item.cancelled = new Promise(resolve => response.once('close', () => resolve(!item.settled)));
    if (responseBody !== 'DELAY') item.resolve();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  fakeApi = {
    server,
    pending,
    setResponses(values) { responseSequence = [...values]; },
    get requestCount() { return requestCount; },
    get port() { return server.address().port; },
  };
  fakeApiPort = fakeApi.port;
  return fakeApi;
}

async function launchApp(existingUserData = userData) {
  assertTempChild(os.tmpdir(), existingUserData, 'Electron userData');
  const launched = await electron.launch({
    executablePath: electronExecutable,
    args: [appEntry],
    env: {
      ...process.env,
      COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: existingUserData,
      COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: path.join(existingUserData, 'e2e-dialog-queue.json'),
      NODE_ENV: 'test',
    },
    timeout: 45_000,
  });
  const errorsForApp = [];
  const win = await launched.firstWindow({ timeout: 45_000 });
  win.on('pageerror', error => { const value = `pageerror: ${error.message}`; errorsForApp.push(value); rendererErrors.push(value); });
  win.on('console', message => { if (message.type() === 'error') { const value = `console: ${message.text()}`; errorsForApp.push(value); rendererErrors.push(value); } });
  win.on('requestfailed', request => { const value = `requestfailed: ${request.url()} ${request.failure()?.errorText || ''}`; errorsForApp.push(value); rendererErrors.push(value); });
  await win.waitForLoadState('domcontentloaded');
  await win.waitForFunction(() => (document.querySelector('#root')?.childElementCount || 0) > 0, undefined, { timeout: 45_000 });
  const actualUserData = await launched.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  assert.equal(path.resolve(actualUserData), path.resolve(existingUserData), 'Electron used unexpected userData');
  const currentUrl = win.url();
  assert(currentUrl.startsWith('file:'), `E2E must load the built file:// renderer, saw ${currentUrl}`);
  record('隔离 Electron renderer 启动', `userData=${actualUserData}; URL=${currentUrl}`);
  return { app: launched, page: win, pageErrors: errorsForApp };
}

async function main() {
  assertTempChild(os.tmpdir(), tempRoot, 'E2E root');
  assertTempChild(tempRoot, userData, 'userData');
  await mkdir(userData, { recursive: true });
  await mkdir(exportsDir, { recursive: true });
  await mkdir(sharedVaultPath, { recursive: true });
  await mkdir(path.dirname(pdfPath), { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(dialogQueuePath, JSON.stringify({ save: [], open: [], message: [] }));
  await writeFile(path.join(tempRoot, 'TEST-ONLY.txt'), 'This directory is isolated under os.tmpdir and contains no user-company data.\n');
  for (const file of [appEntry, appBundle, pdfGenerator]) await access(file, constants.R_OK);

  const pdfUserData = path.join(tempRoot, 'pdf-userData');
  const pdfOut = path.join(tempRoot, 'inputs', '中文安全生产法规.pdf');
  await mkdir(pdfUserData, { recursive: true });
  const pdfSpawn = await new Promise((resolve, reject) => {
    const child = spawn(electronExecutable, [`--user-data-dir=${pdfUserData}`, pdfGenerator], {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        COMPLIANCE_VAULT_PDF_USER_DATA: pdfUserData,
        COMPLIANCE_VAULT_PDF_OUTPUT: pdfOut,
        COMPLIANCE_VAULT_E2E_ROOT: tempRoot,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code: code ?? 1, signal, stdout, stderr }));
  });
  assert.equal(pdfSpawn.code, 0, `PDF generator failed: ${pdfSpawn.stderr}\n${pdfSpawn.stdout}`);
  assert((await stat(pdfOut)).size > 2_000, 'printToPDF produced an unexpectedly small file');
  await createChineseDocx(docxPath, { paragraphs: [
    'ComplianceVault 企业安全与应急条例',
    '第一章 责任制度',
    '第1条 企业应当建立安全生产责任制度，明确岗位职责并保存设备检查记录。',
    '第2条 企业应当每月核验安全生产责任制度执行情况，记录整改并复核。',
    '第3条 企业应当建立应急照明设施巡检记录并及时完成缺陷整改。',
  ] });
  await createChineseDocx(resumeDocxPath, { paragraphs: [
    'ComplianceVault 重启恢复法规',
    '第1条 企业应当保存恢复任务的原始材料并接受人工核对。',
  ] });
  await createChineseDocx(bDocxPath, { paragraphs: [
    'ComplianceVault 乙企业隔离法规',
    '第1条 乙企业应当维护专属的安全检查台账。',
  ] });
  record('真实 PDF / DOCX 测试资产已生成', `PDF ${ (await stat(pdfOut)).size } bytes；3 个 DOCX 由 archiver 写入 OOXML`);

  const first = await launchApp();
  app = first.app;
  page = first.page;
  await page.screenshot({ path: path.join(evidenceDir, 'first-company-wizard.png'), fullPage: false });
  assert(await page.getByRole('heading', { name: '欢迎使用 EHS management system' }).isVisible(), 'first-run company wizard is not visible');
  const initialSession = okEnvelope(await apiCall(page, 'getCompanySession'), 'getCompanySession');
  assert.equal(initialSession.companyId, null, 'first-run test profile unexpectedly has an active company');
  const localAssets = await page.evaluate(() => ({
    styles: [...document.querySelectorAll('link[rel="stylesheet"]')].map(item => item.href),
    scripts: [...document.querySelectorAll('script[type="module"]')].map(item => item.src),
  }));
  assert(localAssets.styles.some(url => url.startsWith('file:') && url.includes('/assets/')));
  assert(localAssets.scripts.some(url => url.startsWith('file:') && url.includes('/assets/')));
  record('首次向导可见且本地 renderer 资源加载', 'no localhost/dev-server assets');

  await page.getByPlaceholder('如：XX科技有限公司').fill('甲企业安全测试公司');
  await page.locator('#wizard-industry').selectOption('制造业');
  await page.getByRole('button', { name: '开始使用' }).click();
  await page.getByRole('button', { name: '导入任务与法规搜索' }).waitFor({ state: 'visible', timeout: 30_000 });
  const companyA = await getCompany();
  assert(companyA?.id && companyA.name === '甲企业安全测试公司');
  await apiCall(page, 'setVaultPath', sharedVaultPath).then(result => okEnvelope(result, 'setVaultPath A'));

  await page.locator('div.relative.mb-2 > button').first().click();
  await page.locator('div.absolute.bottom-full').getByRole('button', { name: '新增公司' }).click();
  const addCompanyName = page.getByPlaceholder('如：XX科技有限公司');
  await addCompanyName.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '开始使用' }).waitFor({ state: 'visible' });
  await addCompanyName.fill('乙企业隔离测试公司');
  await page.locator('#wizard-industry').selectOption('能源');
  await page.getByRole('button', { name: '开始使用' }).click();
  await addCompanyName.waitFor({ state: 'hidden', timeout: 20_000 });
  await page.waitForFunction(async id => {
    const config = await window.electronAPI.getCompanyConfig();
    return config?.success && config.data?.companies?.some(company => company.id === id);
  }, companyA.id, { timeout: 20_000 });
  const config = okEnvelope(await apiCall(page, 'getCompanyConfig'), 'getCompanyConfig');
  const companyB = config.companies.find(item => item.name === '乙企业隔离测试公司');
  assert(companyB && companyB.id !== companyA.id);
  assert.equal((await getCompany()).id, companyA.id, 'creating inactive B unexpectedly switched away from A');
  record('甲乙企业配置建立', `A=${companyA.id}; B=${companyB.id}; creating B preserved active A`);
  await switchCompany(companyB.name);
  await apiCall(page, 'setVaultPath', sharedVaultPath).then(result => okEnvelope(result, 'setVaultPath B'));
  await apiCall(page, 'saveSettings', { enterpriseName: '共享企业报告标题' }).then(result => okEnvelope(result, 'set B report title'));
  const bImported = await commitImportedFile(bDocxPath, '共享标题·企业隔离条例', { minClauses: 1 });
  await apiCall(page, 'syncToVault', bImported.file.id).then(result => okEnvelope(result, 'syncToVault B'));
  const bReport = okEnvelope(await apiCall(page, 'generateReport', 'enterprise'), 'generate B report');
  const bReportFiles = await walkFiles(sharedVaultPath);
  const bReportOutput = bReportFiles.find(file => file.includes(bReport.id.slice(0, 24)) && file.includes(companyB.id));
  assert(bReportOutput, 'B report did not get a stable company/report Vault path');
  const companyBStateBeforeA = readDbState(path.join(companyB.dataPath, 'compliance-vault.db'));
  const bVaultArtifacts = await walkFiles(sharedVaultPath);
  assert(bVaultArtifacts.some(file => file.includes(companyB.id) && file.includes(bImported.file.id)), 'B external Vault output is missing its stable company/file IDs');
  await switchCompany(companyA.name);
  record('企业 A/B 创建与会话隔离', `A=${companyA.id}; B=${companyB.id}; B 的外部 Vault 资产使用独立稳定路径`);

  const regulationName = '共享标题·企业隔离条例';
  const importedPdf = await commitImportedFile(pdfPath, regulationName, { pdfPreview: true, testCancelConfirmation: true, minClauses: 3 });
  const importedDocx = await commitImportedFile(docxPath, regulationName, { minClauses: 3 });
  const pdfArticles = importedPdf.articles;
  const docxArticles = importedDocx.articles;
  assert.deepEqual(pdfArticles.map(article => article.articleNumber), ['第1条', '第2条', '第3条'],
    'the PDF fixture should contain exactly the three legal articles, excluding chapter headings');
  assert.deepEqual(pdfArticles.map(article => [article.sourceAnchor?.kind, article.sourceAnchor?.pageStart]),
    [['pdf', 1], ['pdf', 1], ['pdf', 2]], 'PDF articles did not retain the expected source pages');
  assert.equal(docxArticles.length, 4, 'the DOCX fixture should contain four searchable clauses');
  assert(docxArticles.some(article => article.sourceAnchor?.kind === 'docx' && article.sourceAnchor.paragraphStart > 0), 'DOCX paragraph source anchor was not persisted');
  await apiCall(page, 'syncToVault', importedPdf.file.id).then(result => okEnvelope(result, 'syncToVault PDF'));
  await apiCall(page, 'syncToVault', importedDocx.file.id).then(result => okEnvelope(result, 'syncToVault DOCX'));
  const vaultAfterSameTitle = await walkFiles(sharedVaultPath);
  for (const file of [importedPdf.file, importedDocx.file]) {
    assert(vaultAfterSameTitle.some(absolute => absolute.includes(file.id) && absolute.includes(companyA.id)), `same-title Vault output missing stable file identity for ${file.id}`);
  }
  assert(vaultAfterSameTitle.some(file => file.includes(companyB.id) && file.includes(bImported.file.id)), 'A sync overwrote or removed B shared-Vault artifact');
  record('同标题法规 Vault 隔离', 'A 中两个同名 fileId 各有独立产物，B 共用外部 Vault 产物仍在');

  const workspace = await openWorkspace();
  await workspace.getByRole('button', { name: '全库搜索' }).click();
  await workspace.getByPlaceholder('搜索条款编号或正文').fill('应急照明设施');
  await workspace.getByRole('button', { name: '搜索', exact: true }).click();
  await workspace.getByText('应急照明设施', { exact: false }).first().waitFor({ state: 'visible', timeout: 15_000 });
  const searchResult = workspace.locator('article').filter({ hasText: '应急照明设施' }).first();
  assert(await searchResult.getByText(regulationName).isVisible());
  await searchResult.getByRole('button', { name: '打开并定位' }).click();
  await page.getByRole('dialog', { name: '文档导入与法规检索' }).waitFor({ state: 'hidden', timeout: 20_000 });
  await page.getByText('应急照明设施', { exact: false }).first().waitFor({ state: 'visible' });
  record('未打开法规的全库搜索与定位', '在 DOCX 当前文件中检索到 PDF 第 2 页的独立条款并跳转');
  const secondSearchWorkspace = await openWorkspace();
  await secondSearchWorkspace.getByRole('button', { name: '全库搜索' }).click();
  await secondSearchWorkspace.getByPlaceholder('搜索条款编号或正文').fill('每月核验安全生产责任制度');
  await secondSearchWorkspace.getByRole('button', { name: '搜索', exact: true }).click();
  const docxSearchResult = secondSearchWorkspace.locator('article').filter({ hasText: '每月核验安全生产责任制度' }).first();
  await docxSearchResult.getByRole('button', { name: '打开并定位' }).click();
  await page.getByRole('dialog', { name: '文档导入与法规检索' }).waitFor({ state: 'hidden', timeout: 20_000 });
  await page.getByText('每月核验安全生产责任制度', { exact: false }).first().waitFor({ state: 'visible' });
  record('全库检索另一法规并定位', '在 PDF 当前上下文中检索到 DOCX 第 2 条并打开对应条款');

  const [pdfSource, pdfNonCompliant, pdfThird] = pdfArticles;
  const expectedPdfRate = (2 / 3) * 100;
  const targetArticle = docxArticles.find(article => article.articleNumber.includes('1')) || docxArticles[0];
  const secondPending = docxArticles.find(article => article.id !== targetArticle.id && article.articleNumber.includes('2')) || docxArticles.find(article => article.id !== targetArticle.id);
  const naArticle = docxArticles.find(article => article.id !== targetArticle.id && article.id !== secondPending?.id) || docxArticles.find(article => article.id !== targetArticle.id);
  assert(pdfSource && pdfNonCompliant && pdfThird && targetArticle && secondPending && naArticle, 'four-state test could not map fixture clauses');
  okEnvelope(await apiCall(page, 'updateArticleStatus', pdfSource.id, true, 'manual'), 'mark source compliant');
  okEnvelope(await apiCall(page, 'updateArticleStatus', pdfNonCompliant.id, false, 'manual'), 'mark source non-compliant');
  okEnvelope(await apiCall(page, 'updateArticleStatus', pdfThird.id, true, 'manual', 73), 'mark second source compliant');
  const naArticleRow = page.locator('[data-index]').filter({ hasText: naArticle.articleNumber }).first();
  await naArticleRow.waitFor({ state: 'visible', timeout: 15_000 });
  await naArticleRow.getByRole('button', { name: '待确认', exact: true }).click();
  const notApplicableChoice = page.getByRole('button', { name: '不涉及', exact: true });
  assert.equal(await notApplicableChoice.count(), 1, 'UI did not expose a unique not-applicable option');
  await notApplicableChoice.click();
  await page.waitForFunction(async ({ fileId, articleId }) => {
    const result = await window.electronAPI.getArticles(fileId);
    return result?.success && result.data?.some(article => article.id === articleId && article.isCompliant === 'not_applicable');
  }, { fileId: importedDocx.file.id, articleId: naArticle.id }, { timeout: 15_000 });
  assert.equal((await dataCall(page, 'getArticles', importedDocx.file.id)).find(article => article.id === naArticle.id)?.judgmentMethod, 'manual');
  record('真实界面人工设置不涉及状态', `${naArticle.articleNumber}；通过条款状态菜单写入后从主进程重读为 not_applicable/manual`);
  const pdfStats = (await getRegulations()).find(file => file.id === importedPdf.file.id);
  const docxStats = (await getRegulations()).find(file => file.id === importedDocx.file.id);
  assert(pdfStats && docxStats, 'get-regulation-files omitted a four-state test fixture');
  assert.deepEqual({
    compliant: pdfStats.compliantCount,
    nonCompliant: pdfStats.nonCompliantCount,
    notApplicable: pdfStats.notApplicableCount,
    unjudged: pdfStats.unjudgedCount,
    manualJudged: pdfStats.manualJudgedCount,
    rate: pdfStats.complianceRate,
  }, { compliant: 2, nonCompliant: 1, notApplicable: 0, unjudged: 0, manualJudged: 3, rate: expectedPdfRate });
  assert.deepEqual({
    compliant: docxStats.compliantCount,
    nonCompliant: docxStats.nonCompliantCount,
    notApplicable: docxStats.notApplicableCount,
    unjudged: docxStats.unjudgedCount,
    manualJudged: docxStats.manualJudgedCount,
    rate: docxStats.complianceRate,
  }, { compliant: 0, nonCompliant: 0, notApplicable: 1, unjudged: docxArticles.length - 1, manualJudged: 1, rate: 0 });
  record('主进程法规统计符合四态领域口径', `PDF rate=${pdfStats.complianceRate}%, DOCX notApplicable=${docxStats.notApplicableCount}, unjudged=${docxStats.unjudgedCount}`);

  const invalidSingleMethod = await apiCall(page, 'updateArticleStatus', pdfSource.id, false, 'not_applicable');
  assert.equal(invalidSingleMethod.success, false);
  assert.equal(invalidSingleMethod.code, 'INVALID_PARAMS', `single update invalid method reached the database: ${JSON.stringify(invalidSingleMethod)}`);
  const invalidBatchMethod = await apiCall(page, 'batchUpdateArticleStatus', [targetArticle.id], false, 'pending_review');
  assert.equal(invalidBatchMethod.success, false);
  assert.equal(invalidBatchMethod.code, 'INVALID_PARAMS', `batch update invalid method reached the database: ${JSON.stringify(invalidBatchMethod)}`);
  const unchangedAfterRejectedUpdates = await dataCall(page, 'getArticles', importedPdf.file.id);
  assert.equal(unchangedAfterRejectedUpdates.find(article => article.id === pdfSource.id)?.isCompliant, true);
  record('非法评价来源在进入数据库前被拒绝', '单条与批量更新均返回 INVALID_PARAMS，已评价条款保持原值');

  await apiCall(page, 'batchUpdateArticles', [{
    id: pdfThird.id,
    isCompliant: 'not_applicable',
    judgmentMethod: 'manual',
    notes: '批量状态端点回归备注',
    nonComplianceDetail: null,
  }, {
    id: targetArticle.id,
    isCompliant: 'not_applicable',
    judgmentMethod: 'manual',
    notes: '跨法规批量统计验收备注',
    nonComplianceDetail: null,
  }]).then(result => okEnvelope(result, 'batchUpdateArticles set not-applicable'));
  const batchNaArticle = (await dataCall(page, 'getArticles', importedPdf.file.id)).find(article => article.id === pdfThird.id);
  assert.deepEqual({ value: batchNaArticle?.isCompliant, method: batchNaArticle?.judgmentMethod, confidence: batchNaArticle?.judgmentConfidence, notes: batchNaArticle?.notes }, {
    value: 'not_applicable', method: 'manual', confidence: 73, notes: '批量状态端点回归备注',
  });
  const pdfStatsWithBatchNa = (await getRegulations()).find(file => file.id === importedPdf.file.id);
  assert.deepEqual({ compliant: pdfStatsWithBatchNa?.compliantCount, nonCompliant: pdfStatsWithBatchNa?.nonCompliantCount, notApplicable: pdfStatsWithBatchNa?.notApplicableCount, unjudged: pdfStatsWithBatchNa?.unjudgedCount, rate: pdfStatsWithBatchNa?.complianceRate }, {
    compliant: 1, nonCompliant: 1, notApplicable: 1, unjudged: 0, rate: 50,
  });
  const docxStatsWithBatchNa = (await getRegulations()).find(file => file.id === importedDocx.file.id);
  assert.deepEqual({ notApplicable: docxStatsWithBatchNa?.notApplicableCount, unjudged: docxStatsWithBatchNa?.unjudgedCount, rate: docxStatsWithBatchNa?.complianceRate }, {
    notApplicable: 2, unjudged: docxArticles.length - 2, rate: 0,
  });
  await apiCall(page, 'batchUpdateArticles', [{
    id: pdfThird.id,
    isCompliant: true,
    judgmentMethod: 'manual',
    notes: null,
    nonComplianceDetail: null,
  }, {
    id: targetArticle.id,
    isCompliant: null,
    judgmentMethod: 'pending_review',
    notes: null,
    nonComplianceDetail: null,
  }]).then(result => okEnvelope(result, 'batchUpdateArticles restore original status'));
  const pdfStatsAfterBatchRestore = (await getRegulations()).find(file => file.id === importedPdf.file.id);
  assert.equal(pdfStatsAfterBatchRestore?.complianceRate, expectedPdfRate, 'batch update did not restore the original compliance denominator');
  const restoredBatchArticle = (await dataCall(page, 'getArticles', importedPdf.file.id)).find(article => article.id === pdfThird.id);
  assert.equal(restoredBatchArticle?.judgmentConfidence, 73, 'batch update changed the judgement confidence field that its API did not edit');
  const restoredTargetArticle = (await dataCall(page, 'getArticles', importedDocx.file.id)).find(article => article.id === targetArticle.id);
  assert.deepEqual({ value: restoredTargetArticle?.isCompliant, method: restoredTargetArticle?.judgmentMethod }, {
    value: null, method: 'pending_review',
  });
  const docxStatsAfterBatchRestore = (await getRegulations()).find(file => file.id === importedDocx.file.id);
  assert.equal(docxStatsAfterBatchRestore?.notApplicableCount, 1, 'cross-regulation batch update did not restore the DOCX counts');
  record('批量条款端点写入四态并同步跨法规统计', 'PDF 临时设为不涉及时合规率为 50%，恢复后为 66.7%。DOCX 统计同步恢复，置信度保持不变');

  const beforeEvidence = await dataCall(page, 'getArticles', docxArticles[0].regulationFileId);
  assert.equal(beforeEvidence.find(article => article.id === targetArticle.id)?.isCompliant, null, 'AI target should begin unassessed');

  const testEvidenceBytes = Buffer.from('甲企业2026年设备巡检记录：目标设备已完成现场核验，发现项均已整改并由负责人复核。', 'utf8');
  const targetEvidence = okEnvelope(await apiCall(page, 'addArticleEvidence', {
    articleId: targetArticle.id,
    fileName: '甲企业现场巡检记录.txt',
    bytes: [...testEvidenceBytes],
    note: '2026年6月现场巡检已完成，设备检查记录和整改复核均由安全负责人签字。',
    mimeType: 'text/plain',
  }), 'addArticleEvidence');

  const firstEvidenceList = await dataCall(page, 'listArticleEvidence', targetArticle.id);
  assert.equal(firstEvidenceList.length, 1);
  const evidenceRead = okEnvelope(await page.evaluate(async ({ id, bytes }) => {
    const result = await window.electronAPI.readArticleEvidence(id);
    if (result.success) result.data.bytes = Array.from(result.data.bytes);
    return { result, expected: bytes };
  }, { id: firstEvidenceList[0].id, bytes: [...testEvidenceBytes] }).then(value => value.result), 'readArticleEvidence');
  assert.deepEqual(Array.from(evidenceRead.bytes), [...testEvidenceBytes], 'evidence bytes did not round-trip');
  await apiCall(page, 'deleteArticleEvidence', firstEvidenceList[0].id).then(result => okEnvelope(result, 'deleteArticleEvidence'));
  assert.equal((await dataCall(page, 'listArticleEvidence', targetArticle.id)).length, 0, 'evidence delete left a visible record');
  const deletedRead = await apiCall(page, 'readArticleEvidence', firstEvidenceList[0].id);
  assert.equal(deletedRead.success, false, `reading deleted evidence falsely succeeded: ${JSON.stringify(deletedRead)}`);
  const liveEvidence = okEnvelope(await apiCall(page, 'addArticleEvidence', {
    articleId: targetArticle.id,
    fileName: '甲企业现场巡检记录.txt',
    bytes: [...testEvidenceBytes],
    note: '2026年6月现场巡检已完成，设备检查记录和整改复核均由安全负责人签字。',
    mimeType: 'text/plain',
  }), 'restore evidence for AI provenance');
  const badTargetEvidenceBytes = Buffer.from('附件正文不会被系统读取，只有人工备注可用于核对。', 'utf8');
  const badTargetEvidence = okEnvelope(await apiCall(page, 'addArticleEvidence', {
    articleId: secondPending.id,
    fileName: '待复核附件.txt',
    bytes: [...badTargetEvidenceBytes],
    note: '只有文件元数据，尚无足够现场事实。',
    mimeType: 'text/plain',
  }), 'add evidence for bad response test');
  assert.equal(liveEvidence.articleId, targetArticle.id);
  record('证据附件 CRUD 与失败语义', `新增/读取字节/删除通过；删除后读取返回失败，target evidence=${liveEvidence.id}`);

  fakeApi = await startFakeApi();
  await apiCall(page, 'saveSettings', {
    apiEnabled: true,
    apiProvider: 'custom',
    apiAuthMethod: 'api_key',
    apiBaseUrl: `http://127.0.0.1:${fakeApiPort}/v1/chat/completions`,
    apiKey: 'isolated-e2e-secret-not-for-backup',
    apiModel: 'controlled-local-e2e-stub',
    graphKeywords: ['隔离关键词A', '隔离关键词B'],
    weatherApiKey: 'isolated-weather-secret-not-for-backup',
  }).then(result => okEnvelope(result, 'save controlled local API settings'));
  const validModelOutput = JSON.stringify({
    candidateConclusion: true,
    citationArticleIds: [pdfSource.id],
    evidenceIds: [liveEvidence.id],
    logicChain: ['目标条款在甲企业现场巡检备注中有具体事实记录。', '对照当前企业库已完成人工判定的安全责任条款。'],
    missingInformation: [],
    recommendedActions: ['继续按月保留巡检和整改复核记录。'],
  });
  const badModelOutput = JSON.stringify({
    candidateConclusion: true,
    citationArticleIds: ['forged-article-not-in-this-company'],
    evidenceIds: [badTargetEvidence.id],
    logicChain: ['伪造引用应被拒绝'],
    missingInformation: [],
    recommendedActions: [],
  });
  fakeApi.setResponses([validModelOutput, badModelOutput, 'DELAY']);

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(async () => (await window.electronAPI.getCompanySession())?.success);
  const targetNow = await dataCall(page, 'getArticles', targetArticle.regulationFileId);
  const targetRow = targetNow.find(article => article.id === targetArticle.id);
  assert.equal(targetRow.isCompliant, null, 'target status changed before AI suggestion');
  const targetRegulationCard = page.getByRole('article', { name: `${regulationName}，${docxArticles.length} 条款`, exact: true });
  await targetRegulationCard.waitFor({ state: 'visible' });
  assert.equal(await targetRegulationCard.count(), 1, 'could not uniquely identify the DOCX regulation card after reload');
  await targetRegulationCard.getByRole('button', { name: regulationName, exact: true }).click();
  const articleRow = page.locator('[data-index]').filter({ hasText: targetArticle.articleNumber }).first();
  await articleRow.waitFor({ state: 'visible', timeout: 15_000 });
  record('重载后按文件条数定位 AI 目标法规', `同标题 PDF=${pdfArticles.length} 条、DOCX=${docxArticles.length} 条；已显式打开 DOCX`);
  await articleRow.getByRole('button', { name: `展开 ${targetArticle.articleNumber}`, exact: true }).click();
  await page.getByRole('button', { name: '执行推理' }).waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByRole('button', { name: '执行推理' }).click();
  await page.getByText('AI 候选建议：', { exact: false }).waitFor({ state: 'visible', timeout: 45_000 });
  const targetAfterSuggestion = (await dataCall(page, 'getArticles', targetArticle.regulationFileId)).find(article => article.id === targetArticle.id);
  assert.equal(targetAfterSuggestion.isCompliant, null, 'valid AI suggestion automatically changed the official status');
  const pendingTargetLogs = await dataCall(page, 'getReasoningLogs', targetArticle.id);
  const latestGoodLog = pendingTargetLogs.find(log => log.userAction === null && log.provenance?.suggestion?.conclusion === true);
  assert(latestGoodLog, 'controlled API suggestion was not saved as a pending log');
  await page.getByRole('button', { name: '人工确认并采纳' }).click();
  await page.getByText('人工已确认：合规', { exact: false }).waitFor({ state: 'visible', timeout: 20_000 });
  const adoptedTarget = (await dataCall(page, 'getArticles', targetArticle.regulationFileId)).find(article => article.id === targetArticle.id);
  assert.equal(adoptedTarget.isCompliant, true);
  assert.equal(adoptedTarget.judgmentMethod, 'manual');
  const adoptedLog = (await dataCall(page, 'getReasoningLogs', targetArticle.id)).find(log => log.id === latestGoodLog.id);
  assert.equal(adoptedLog.userAction, 'accepted', 'manual adoption was not atomically reflected in the log');
  record('有依据 AI 建议待人工采纳', `本地受控 API 有效建议先保持待复核；UI 原子采纳后写 manual + accepted；请求数=${fakeApi.requestCount}`);

  const secondRow = page.locator('[data-index]').filter({ hasText: secondPending.articleNumber }).first();
  await secondRow.getByRole('button', { name: `展开 ${secondPending.articleNumber}`, exact: true }).click();
  await page.getByRole('button', { name: '执行推理' }).click();
  await page.getByText('AI 候选建议：', { exact: false }).first().waitFor({ state: 'visible', timeout: 45_000 });
  const secondAfterBad = (await dataCall(page, 'getArticles', secondPending.regulationFileId)).find(article => article.id === secondPending.id);
  assert.equal(secondAfterBad.isCompliant, null, 'invalid model citation changed official state');
  const badLogs = await dataCall(page, 'getReasoningLogs', secondPending.id);
  assert.equal(fakeApi.requestCount, 2, 'invalid-citation case did not reach the controlled local provider');
  const badProviderRequest = fakeApi.pending.find(item => item.requestCount === 2);
  assert.equal(badProviderRequest?.responseBody, badModelOutput, 'invalid-citation case did not consume the malicious response fixture');
  assert(badProviderRequest?.body.includes(targetArticle.id), 'bad-response provider prompt did not include the assessed same-company candidate ID');
  assert(badProviderRequest?.body.includes(badTargetEvidence.id), 'bad-response provider prompt did not include the target evidence ID');
  assert(badLogs.some(log => log.userAction === null && log.provenance?.suggestion?.conclusion === null), 'bad model response was not stored as a null/pending suggestion');
  record('坏引用响应安全降级', '本地 stub 返回不存在的 articleId，结构化日志结论为 null，正式四态保持待复核');

  const badLogIdsBeforeDelay = new Set(badLogs.map(log => log.id));
  await secondRow.getByRole('button', { name: '重新生成建议' }).click();
  const delayWaitStarted = Date.now();
  while (!fakeApi.pending.some(item => item.responseBody === 'DELAY')) {
    if (Date.now() - delayWaitStarted > 15_000) {
      const uiState = await page.evaluate(() => ({
        reasoningButtons: [...document.querySelectorAll('button')]
          .map(button => ({ text: button.textContent?.trim() || '', disabled: button.disabled }))
          .filter(button => ['执行推理', '推理中...', '重新生成建议'].includes(button.text)),
        hasReasoningError: [...document.querySelectorAll('*')].some(element => element.childElementCount === 0 && element.textContent?.trim().startsWith('推理失败：')),
      })).catch(() => ({ unavailable: true }));
      const requestState = fakeApi.pending.map(item => ({
        requestCount: item.requestCount,
        responseKind: item.responseBody === 'DELAY' ? 'delay' : item.responseBody === undefined ? 'fallback' : 'queued',
        settled: item.settled,
      }));
      throw new Error(`third delayed local API request was not received; totalRequests=${fakeApi.requestCount}; pending=${JSON.stringify(requestState)}; ui=${JSON.stringify(uiState)}`);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const delayedReq = fakeApi.pending.findLast(item => item.responseBody === 'DELAY');
  assert(delayedReq, 'delayed local API request was not received');
  record('第三个受控网络调用已延迟等待', `request=${delayedReq.requestCount}; switch will abort it before response`);

  await switchCompany(companyB.name);
  assert.equal((await getCompany()).id, companyB.id, 'A did not become B after the UI company switch');
  const sessionAfterSwitch = okEnvelope(await apiCall(page, 'getCompanySession'), 'getCompanySession after A→B switch');
  assert.equal(sessionAfterSwitch.companyId, companyB.id, 'renderer IPC session did not move to B');
  const oldSessionState = await delayedReq.cancelled;
  const bStateAfterSwitch = readDbState(path.join(companyB.dataPath, 'compliance-vault.db'));
  assert.equal(bStateAfterSwitch.regulations, companyBStateBeforeA.regulations, 'late A request wrote into B DB');
  assert.equal(bStateAfterSwitch.articles, companyBStateBeforeA.articles, 'late A request changed B articles');
  assert.equal((await getCompany()).id, companyB.id, 'late A response changed the active company after the switch');
  await switchCompany(companyA.name);
  const aLogsAfterSwitch = await dataCall(page, 'getReasoningLogs', secondPending.id);
  assert(aLogsAfterSwitch.every(log => badLogIdsBeforeDelay.has(log.id)), 'late A API response was saved after switching to B');
  assert.equal((await dataCall(page, 'getArticles', secondPending.regulationFileId)).find(item => item.id === secondPending.id).isCompliant, null);
  record('A 切 B 取消迟到网络结果', `旧 API 请求被主进程 abort=${oldSessionState}；B 条款/任务数量不变`);

  const aStateBeforeExports = readDbState(path.join(companyA.dataPath, 'compliance-vault.db'));
  const fileStatusCounts = fileId => {
    const rows = aStateBeforeExports.articleRows.filter(row => row.regulation_file_id === fileId);
    return {
      compliant: rows.filter(row => row.assessment_status === 'compliant').length,
      nonCompliant: rows.filter(row => row.assessment_status === 'non_compliant').length,
      notApplicable: rows.filter(row => row.assessment_status === 'not_applicable').length,
      unassessed: rows.filter(row => row.assessment_status === 'unassessed').length,
      total: rows.length,
    };
  };
  assert.deepEqual(fileStatusCounts(importedPdf.file.id), {
    compliant: 2, nonCompliant: 1, notApplicable: 0, unassessed: 0, total: 3,
  }, 'PDF article rows did not retain their independently expected statuses');
  assert.deepEqual(fileStatusCounts(importedDocx.file.id), {
    compliant: 1, nonCompliant: 0, notApplicable: 1, unassessed: 2, total: 4,
  }, 'DOCX article rows did not retain their independently expected statuses');
  assert.equal(aStateBeforeExports.statuses.reduce((sum, row) => sum + (row.assessment_status === 'compliant' ? row.count : 0), 0), 3);
  assert.equal(aStateBeforeExports.statuses.reduce((sum, row) => sum + (row.assessment_status === 'non_compliant' ? row.count : 0), 0), 1);
  assert.equal(aStateBeforeExports.statuses.reduce((sum, row) => sum + (row.assessment_status === 'not_applicable' ? row.count : 0), 0), 1);
  assert.equal(aStateBeforeExports.statuses.reduce((sum, row) => sum + (row.assessment_status === 'unassessed' ? row.count : 0), 0), 2);
  assert.equal(aStateBeforeExports.articles, 7, 'A fixture should contain three PDF and four DOCX articles');
  assert.equal(aStateBeforeExports.statuses.reduce((sum, row) => sum + row.count, 0), aStateBeforeExports.articles,
    'four-state totals do not account for every A article');
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const pdfCardAfterReload = page.getByRole('article', { name: `${regulationName}，${pdfArticles.length} 条款`, exact: true });
  await pdfCardAfterReload.waitFor({ state: 'visible' });
  assert.equal(await pdfCardAfterReload.count(), 1, 'could not uniquely reopen the PDF after reload for UI status verification');
  await pdfCardAfterReload.getByRole('button', { name: regulationName, exact: true }).click();
  for (const statusSummary of ['2 合规', '1 不合规', '0 不涉及', '0 待确认']) {
    await page.getByText(statusSummary, { exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 });
  }
  await page.screenshot({ path: path.join(evidenceDir, 'four-state-ui-after-late-response.png'), fullPage: false });
  record('四态数据库与 UI 统计一致', 'PDF=2/1/0/0，DOCX=1/0/1/2，全库7条=3/1/1/2，四态合计与条款数一致');

  await apiCall(page, 'saveSettings', { enterpriseName: '共享企业报告标题' }).then(result => okEnvelope(result, 'set A report title'));
  const report = okEnvelope(await apiCall(page, 'generateReport', 'enterprise'), 'generateReport enterprise');
  assert.equal(report.title, bReport.title, 'same-title report fixtures did not have an identical title');
  const aReportFiles = await walkFiles(sharedVaultPath);
  const aReportOutput = aReportFiles.find(file => file.includes(report.id.slice(0, 24)) && file.includes(companyA.id));
  assert(aReportOutput && aReportOutput !== bReportOutput, 'A report overwrote B shared-Vault report output');
  assert(report.content.includes('证据附件') && report.content.includes('AI') && report.content.includes('未判定'), 'report snapshot omitted assessment/evidence/review context');
  const expectedEnterpriseCounts = {
    total: 7,
    compliant: 3,
    nonCompliant: 1,
    notApplicable: 1,
    unjudged: 2,
    complianceRate: '50.0%',
  };
  await writeFile(path.join(evidenceDir, 'enterprise-report-snapshot.md'), report.content, 'utf8');
  const reportStatistics = report.content.split(/^## /m).find(section => /^统计口径\r?\n/.test(section));
  const reportTotalLine = report.content.split(/\r?\n/).find(line => line.startsWith('**本次评价范围：**'));
  const reportStatusMatch = reportStatistics?.match(/^- 合规[：:]\s*(\d+) 项；不合规[：:]\s*(\d+) 项；不涉及[：:]\s*(\d+) 项；未判定[：:]\s*(\d+) 项/m);
  const reportTotalMatch = reportTotalLine?.match(/涉及条款\s+\*\*(\d+)\*\*\s+项/);
  const reportRateMatch = reportStatistics?.match(/^- 综合合规率[：:]\s*\*{0,2}([\d.]+)%\*{0,2}/m);
  assert(reportStatusMatch && reportTotalMatch && reportRateMatch,
    `enterprise report omitted its numeric four-state summary: ${JSON.stringify({ reportTotalLine, reportStatistics })}`);
  const reportExportCounts = {
    total: Number(reportTotalMatch[1]),
    compliant: Number(reportStatusMatch[1]),
    nonCompliant: Number(reportStatusMatch[2]),
    notApplicable: Number(reportStatusMatch[3]),
    unjudged: Number(reportStatusMatch[4]),
    complianceRate: `${reportRateMatch[1]}%`,
  };
  assert.deepEqual(reportExportCounts, expectedEnterpriseCounts, 'enterprise report four-state values do not match the A snapshot');
  assert((await dataCall(page, 'getReports')).some(item => item.id === report.id), 'report was not persisted');
  await page.getByRole('button', { name: '合规报告', exact: true }).click();
  await page.getByTitle(report.title, { exact: true }).click();
  await page.locator('.report-document').getByText('统计口径', { exact: true }).waitFor({ state: 'visible' });
  await page.screenshot({ path: path.join(evidenceDir, 'enterprise-report-ui-state.png'), fullPage: false });
  await page.getByRole('button', { name: '法规文件', exact: true }).click();
  record('从报告列表打开报告标签', '中心面板通过报告 ID 加载并显示统计口径');

  const excelExportCounts = [];
  for (const [method, name] of [
    ['exportArticlesExcel', 'single-file.xlsx'],
    ['exportInventoryExcel', 'inventory.xlsx'],
    ['exportFileClausesExcel', 'all-clauses.xlsx'],
  ]) {
    const target = path.join(exportsDir, name);
    await configureDialog('save', { canceled: false, filePath: target });
    const result = okEnvelope(await apiCall(page, method, ...(method === 'exportArticlesExcel' ? [importedDocx.file.id] : [])), method);
    assert.equal(path.resolve(result), path.resolve(target));
    const workbook = new (require('exceljs').Workbook)();
    await workbook.xlsx.readFile(target);
    assert(workbook.getWorksheet('判定统计'), `${name} has no common four-state statistics sheet`);
    assert(workbook.getWorksheet('来源与AI建议'), `${name} has no evidence/source sheet`);
    const statsSheet = workbook.getWorksheet('判定统计');
    const statsText = statsSheet.getSheetValues().flat().join(' ');
    assert(statsText.includes('合规') && statsText.includes('不合规') && statsText.includes('不涉及') && statsText.includes('未判定'), `${name} omits a four-state category`);
    const expected = name === 'single-file.xlsx'
      ? { '条款总数': 4, '合规': 1, '不合规': 0, '不涉及': 1, '未判定': 2, '综合合规率': '33.3%' }
      : {
          '条款总数': expectedEnterpriseCounts.total,
          '合规': expectedEnterpriseCounts.compliant,
          '不合规': expectedEnterpriseCounts.nonCompliant,
          '不涉及': expectedEnterpriseCounts.notApplicable,
          '未判定': expectedEnterpriseCounts.unjudged,
          '综合合规率': expectedEnterpriseCounts.complianceRate,
        };
    const numericSummaryLabels = Object.keys(expected);
    const actual = {};
    for (let rowNumber = 2; rowNumber <= statsSheet.rowCount; rowNumber += 1) {
      const label = String(statsSheet.getCell(rowNumber, 1).value || '');
      if (numericSummaryLabels.includes(label)) actual[label] = statsSheet.getCell(rowNumber, 2).value;
    }
    assert.deepEqual(actual, expected, `${name} four-state numeric values do not match its exported scope`);
    const exportedTotal = Number(actual['条款总数']);
    assert.equal(Number(actual['合规']) + Number(actual['不合规']) + Number(actual['不涉及']) + Number(actual['未判定']), exportedTotal,
      `${name} state totals do not sum to its clause total`);
    await copyFile(target, path.join(evidenceDir, name));
    excelExportCounts.push({ file: name, total: exportedTotal, compliant: actual['合规'], nonCompliant: actual['不合规'], notApplicable: actual['不涉及'], unjudged: actual['未判定'], complianceRate: actual['综合合规率'] });
  }
  record('报告与三类真实 Excel 回读', '报告、清单和全量导出均为 7 条（3/1/1/2）、50.0%。单法规 DOCX 为 4 条（1/0/1/2）、33.3%，已核对统计与来源证据表');

  await apiCall(page, 'syncToVault', importedPdf.file.id).then(result => okEnvelope(result, 'final Vault sync PDF'));
  await apiCall(page, 'syncToVault', importedDocx.file.id).then(result => okEnvelope(result, 'final Vault sync DOCX'));
  await apiCall(page, 'saveSettings', {
    apiKey: 'backup-secret-api-e2e',
    weatherApiKey: 'backup-secret-weather-e2e',
    graphKeywords: ['消防关键字保留', '设备关键字保留'],
  }).then(result => okEnvelope(result, 'seed backup settings'));
  await page.waitForTimeout(350);
  const beforeExport = readDbState(path.join(companyA.dataPath, 'compliance-vault.db'));
  assert.equal(beforeExport.settings.apiKey, 'enc:' + beforeExport.settings.apiKey.slice(4), 'test profile failed to encrypt apiKey or set it');
  assert(beforeExport.settings.graphKeywords.includes('消防关键字保留'));
  const walPath = path.join(companyA.dataPath, 'compliance-vault.db-wal');
  const walInfo = await stat(walPath).catch(() => null);
  const backupPath = path.join(exportsDir, 'company-a-backup.zip');
  await configureDialog('save', { canceled: false, filePath: backupPath });
  const exportResult = await apiCall(page, 'exportData');
  const returnedBackupPath = okEnvelope(exportResult, 'actual exportData IPC');
  assert.equal(path.resolve(returnedBackupPath), path.resolve(backupPath));
  record('真实 exportData IPC 无 self-deadlock', `completed within app; pre-export WAL ${walInfo?.size || 0} bytes`);

  const extractZip = require('extract-zip');
  const backupInspection = path.join(tempRoot, 'backup-inspection');
  await mkdir(backupInspection, { recursive: true });
  await extractZip(backupPath, { dir: backupInspection });
  const manifest = JSON.parse(await readFile(path.join(backupInspection, 'manifest.json'), 'utf8'));
  const entries = new Map(manifest.files.map(item => [item.path, item]));
  assert(entries.has('compliance-vault.db'));
  const verifyFiles = await walkFiles(backupInspection);
  for (const absolute of verifyFiles) {
    const relative = path.relative(backupInspection, absolute).replaceAll(path.sep, '/');
    if (relative === 'manifest.json') continue;
    const item = entries.get(relative);
    assert(item, `backup manifest omits archived file: ${relative}`);
    const bytes = await readFile(absolute);
    assert.equal(bytes.byteLength, item.size, `archived size mismatch: ${relative}`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256, `archived hash mismatch: ${relative}`);
  }
  const backupDbState = readDbState(path.join(backupInspection, 'compliance-vault.db'));
  assert.equal(backupDbState.regulations, beforeExport.regulations, 'WAL-backed backup omitted committed regulation rows');
  assert.equal(backupDbState.articles, beforeExport.articles, 'WAL-backed backup omitted committed article rows');
  assert(!Object.keys(backupDbState.settings).some(key => /api|weather|secret|token|password/i.test(key)), 'backup DB contains a sensitive setting');
  assert(backupDbState.settings.graphKeywords?.includes('消防关键字保留'), 'ordinary graph keyword setting was incorrectly removed');
  assert([...entries.keys()].some(name => name.startsWith('originals/')));
  assert([...entries.keys()].some(name => name.startsWith('evidence/')));
  const activeAArtifacts = [...entries.keys()].filter(name => name.startsWith('vault/') && name.includes(companyA.id));
  assert(activeAArtifacts.length >= 3, 'A backup omitted its external Vault outputs or persisted report');
  assert(![...entries.keys()].some(name => name.startsWith('vault/') && name.includes(companyB.id)), 'A backup included B shared-Vault output');
  assert([...entries.keys()].some(name => name.includes(report.id.slice(0, 24)) && name.includes(companyA.id)), 'A backup omitted A report output');
  assert(![...entries.keys()].some(name => name.includes(bReport.id.slice(0, 24))), 'A backup included B report output');
  const originals = await dataCall(page, 'getDocumentOriginal', { kind: 'job', id: importedDocx.job.id });
  const originalEntry = entries.get(`originals/${importedDocx.job.id}.docx`);
  assert(originalEntry);
  assert.equal(originalEntry.sha256, originals.sourceHash, 'archive original hash differs from the true uploaded original');
  const aDb = require('better-sqlite3');
  const liveDb = new aDb(path.join(companyA.dataPath, 'compliance-vault.db'), { readonly: true });
  let evidenceStorage;
  try { evidenceStorage = liveDb.prepare('SELECT storage_name, sha256 FROM article_evidence WHERE id = ?').get(liveEvidence.id); }
  finally { liveDb.close(); }
  const evidenceManifestEntry = entries.get(`evidence/${evidenceStorage.storage_name}`);
  assert(evidenceManifestEntry && evidenceManifestEntry.sha256 === evidenceStorage.sha256);
  record('WAL/原件/证据/企业 Vault 备份哈希', `manifest ${manifest.files.length} files verified; A package excludes shared-Vault B artifacts and sensitive keys`);

  const traversalPath = path.join(exportsDir, 'traversal.zip');
  await createTraversalBackup(traversalPath);
  const traversalResult = await apiCall(page, 'importData', traversalPath);
  assert.equal(traversalResult.success, false, `traversal archive falsely accepted: ${JSON.stringify(traversalResult)}`);
  const futurePath = path.join(exportsDir, 'future-schema.zip');
  await createFutureSchemaBackup(backupPath, futurePath);
  const futureResult = await apiCall(page, 'importData', futurePath);
  assert.equal(futureResult.success, false, `future schema falsely accepted: ${JSON.stringify(futureResult)}`);
  const corruptPath = path.join(exportsDir, 'corrupt.zip');
  await writeFile(corruptPath, Buffer.from('not a valid ZIP archive\0\0\0'));
  const corruptResult = await apiCall(page, 'importData', corruptPath);
  assert.equal(corruptResult.success, false, `corrupt archive falsely accepted: ${JSON.stringify(corruptResult)}`);
  const unchangedState = readDbState(path.join(companyA.dataPath, 'compliance-vault.db'));
  assert.equal(fingerprintState(unchangedState), fingerprintState(beforeExport), 'invalid backup attempt altered current A DB');
  await configureDialog('message', { response: 1, checkboxChecked: false });
  const cancelImport = await apiCall(page, 'importData', backupPath);
  assert.equal(cancelImport.success, false);
  assert(['USER_CANCELED', 'USER_CANCELLED'].includes(cancelImport.code), `confirmation cancellation returned a misleading error code: ${JSON.stringify(cancelImport)}`);
  assert.equal(fingerprintState(readDbState(path.join(companyA.dataPath, 'compliance-vault.db'))), fingerprintState(beforeExport), 'cancelled restore altered current A DB');
  record('拒绝 traversal/future/corrupt ZIP 且取消不覆盖', '实际 importData IPC 返回失败；数据库行快照前后相同');

  const resumeBytes = await readFile(resumeDocxPath);
  const createdResumeJob = okEnvelope(await apiCall(page, 'beginDocumentImport', {
    fileName: '重启恢复法规.docx', bytes: [...resumeBytes],
  }), 'create resumable import job');
  const cancelledJob = okEnvelope(await apiCall(page, 'cancelDocumentImport', createdResumeJob.id), 'cancelDocumentImport');
  assert.equal(cancelledJob.status, 'cancelled');
  const retriedJob = okEnvelope(await apiCall(page, 'retryDocumentImport', createdResumeJob.id), 'retryDocumentImport');
  assert.equal(retriedJob.attempt, createdResumeJob.attempt + 1);
  okEnvelope(await apiCall(page, 'updateDocumentImportProgress', {
    id: retriedJob.id, attempt: retriedJob.attempt, progress: 0.4, stage: 'parsing',
  }), 'simulate a durable in-progress parser checkpoint');
  const beforeRestartSession = okEnvelope(await apiCall(page, 'getCompanySession'), 'session before restart');
  await app.close();
  app = null;
  const relaunched = await launchApp(userData);
  app = relaunched.app;
  page = relaunched.page;
  const afterRestartSession = okEnvelope(await apiCall(page, 'getCompanySession'), 'session after restart');
  assert.equal(afterRestartSession.companyId, beforeRestartSession.companyId);
  const interrupted = okEnvelope(await apiCall(page, 'getDocumentImport', createdResumeJob.id), 'get interrupted job');
  assert.equal(interrupted.status, 'interrupted', `startup did not recover parser state: ${interrupted.status}`);
  await openWorkspace();
  const taskCard = page.locator('aside article').filter({ hasText: '重启恢复法规.docx' });
  await taskCard.getByRole('button', { name: '重试' }).click();
  const resumed = await waitForReviewDetail(createdResumeJob.id, 1, 60_000);
  assert.equal(resumed.attempt, interrupted.attempt + 1);
  assert(!(await getRegulations()).some(file => file.fileName === '重启恢复法规.docx'), 'resumed task was committed without human confirmation');
  okEnvelope(await apiCall(page, 'cancelDocumentImport', createdResumeJob.id), 'cancel resumed review task');
  const resumedWorkspace = page.getByRole('dialog', { name: '文档导入与法规检索' });
  assert(await resumedWorkspace.isVisible(), 'resumed review workspace should still be open before explicit close');
  await resumedWorkspace.getByRole('button', { name: '关闭文档工作区' }).click();
  await resumedWorkspace.waitFor({ state: 'hidden' });
  assert(!(await resumedWorkspace.isVisible().catch(() => false)), 'document workspace overlay remained after close');
  record('取消/重试/重启中断恢复', `cancelled task => attempt ${createdResumeJob.attempt + 1}; restart recovered parsing as interrupted, UI retry produced needs_review only`);

  const finalAState = readDbState(path.join(companyA.dataPath, 'compliance-vault.db'));
  const bBefore = fingerprintState(companyBStateBeforeA);
  const bDbBeforeRestore = fingerprintState(readDbState(path.join(companyB.dataPath, 'compliance-vault.db')));
  assert.equal(bDbBeforeRestore, bBefore, 'B changed during A backup/recovery operations');

  await apiCall(page, 'saveSettings', { apiEnabled: false, apiKey: '', apiBaseUrl: '', apiModel: '' });
  await switchCompany(companyB.name);
  const activeBStateBeforeRestore = fingerprintState(readDbState(path.join(companyB.dataPath, 'compliance-vault.db')));
  okEnvelope(await apiCall(page, 'deleteCompany', companyA.id), 'delete original A to exercise empty-target migration');
  const configWithoutA = okEnvelope(await apiCall(page, 'getCompanyConfig'), 'config after deleting A');
  assert(!configWithoutA.companies.some(item => item.id === companyA.id));
  const restoreBase = path.join(userData, 'restore-target');
  await mkdir(restoreBase, { recursive: true });
  await configureDialog('open', { canceled: false, filePaths: [restoreBase] });
  await configureDialog('message', { response: 0, checkboxChecked: false });
  const restoredCompany = okEnvelope(await apiCall(page, 'restoreBackupAsCompany', backupPath), 'restoreBackupAsCompany');
  assert.equal(restoredCompany.id, companyA.id, 'migration did not preserve the original company ID');
  assert(restoredCompany.dataPath.startsWith(restoreBase), 'restored company did not use the explicitly selected target root');
  const restoredActive = await getCompany();
  assert.equal(restoredActive.id, companyA.id);
  const restoredSettings = await dataCall(page, 'getSettings');
  assert(!restoredSettings.apiKey && !restoredSettings.apiTokenPlan, 'restored company reintroduced credentials');
  const restoredDbState = readDbState(path.join(restoredCompany.dataPath, 'compliance-vault.db'));
  assert(restoredDbState.settings.graphKeywords?.includes('消防关键字保留'), 'restored database lost ordinary keyword settings');
  const restoredJob = (await dataCall(page, 'getDocumentImports')).find(job => job.id === importedDocx.job.id);
  assert.equal(restoredJob.status, 'completed');
  const restoredSource = okEnvelope(await apiCall(page, 'getDocumentOriginal', { kind: 'job', id: importedDocx.job.id }), 'read restored original');
  assert.equal(createHash('sha256').update(Buffer.from(restoredSource.bytes)).digest('hex'), importedDocx.job.sourceHash);
  const restoredEvidence = await dataCall(page, 'listArticleEvidence', targetArticle.id);
  assert(restoredEvidence.some(item => item.id === liveEvidence.id && item.sha256 === liveEvidence.sha256));
  const restoredFiles = await walkFiles(path.join(restoredCompany.dataPath, 'vault'));
  assert(restoredFiles.some(file => path.basename(file).includes(importedPdf.file.id)), 'restored Vault path did not point inside the restored company root');
  assert(restoredFiles.some(file => path.basename(file).includes(report.id.slice(0, 24))), 'restored Vault is missing the stable A report output');
  await switchCompany(companyB.name);
  assert.equal(fingerprintState(readDbState(path.join(companyB.dataPath, 'compliance-vault.db'))), activeBStateBeforeRestore, 'restoring A into a new target changed B');
  record('正常备份恢复到空目标且 B 不变', `A re-registered at ${restoredCompany.dataPath}; original/evidence/vault verified; B fingerprint unchanged`);

  const modelStatus = okEnvelope(await apiCall(page, 'getModelStatus'), 'getModelStatus');
  assert(modelStatus && modelStatus.ready === false, `model service falsely reported semantic readiness: ${JSON.stringify(modelStatus)}`);
  assert(/tokenizer|关键词|向量|embedding/i.test(modelStatus.reason || ''), `model unavailability reason was vague: ${JSON.stringify(modelStatus)}`);
  const mainNative = await app.evaluate(({ app: electronApp }) => {
    const mainModule = typeof module !== 'undefined' ? module : process.mainModule;
    const directRequire = typeof require === 'function' ? require : mainModule?.require?.bind(mainModule);
    if (!directRequire) {
      throw new Error(`Electron main module loader unavailable: require=${typeof require}, module=${typeof module}, mainModule=${typeof process.mainModule}`);
    }
    const pathApi = directRequire('node:path');
    const mainRequire = directRequire('node:module').createRequire(pathApi.join(electronApp.getAppPath(), 'package.json'));
    const Database = mainRequire('better-sqlite3');
    const db = new Database(':memory:');
    const value = db.prepare('select 1 as ok').get().ok;
    db.close();
    const ort = mainRequire('onnxruntime-node');
    return {
      sqliteQuery: value,
      onnxExports: Object.keys(ort).length,
      betterSqliteEntry: mainRequire.resolve('better-sqlite3'),
      onnxEntry: mainRequire.resolve('onnxruntime-node'),
      betterSqliteVersion: mainRequire('better-sqlite3/package.json').version,
      onnxVersion: mainRequire('onnxruntime-node/package.json').version,
      runtime: {
        node: process.versions.node,
        modules: process.versions.modules,
        napi: process.versions.napi,
        electron: process.versions.electron,
      },
    };
  });
  assert.equal(mainNative.sqliteQuery, 1);
  assert(mainNative.onnxExports > 0, 'onnxruntime-node did not load in actual app process');
  record('应用进程 native 模块加载与模型能力声明', `SQLite SELECT ${mainNative.sqliteQuery}; better-sqlite3 ${mainNative.betterSqliteVersion} ${mainNative.betterSqliteEntry}; ONNX ${mainNative.onnxVersion} exports=${mainNative.onnxExports} ${mainNative.onnxEntry}; Electron/Node/ABI ${mainNative.runtime.electron}/${mainNative.runtime.node}/${mainNative.runtime.modules}; tokenizer remains unavailable`);

  for (const [index, message] of rendererErrors.entries()) {
    if (/ERR_ABORTED|ResizeObserver loop/i.test(message)) continue;
    assert.fail(`renderer page/console/network error ${index + 1}: ${message}`);
  }
  assert.equal(errors.length, 0, `runner recorded unexpected errors: ${errors.join(' | ')}`);
  await page.screenshot({ path: path.join(evidenceDir, 'final-company-b.png'), fullPage: false });
  record('renderer console/page error check', 'two isolated app launches completed without captured page/console/request failures');

  const coldRestoreUserData = path.join(tempRoot, 'cold-restore-userData');
  const coldRestoreQueue = path.join(coldRestoreUserData, 'e2e-dialog-queue.json');
  const coldBackupPath = path.join(coldRestoreUserData, 'verified-company-a-backup.zip');
  const coldRestoreTarget = path.join(coldRestoreUserData, 'empty-restore-target');
  assertTempChild(tempRoot, coldRestoreUserData, 'cold restore userData');
  await mkdir(coldRestoreUserData, { recursive: true });
  await mkdir(coldRestoreTarget, { recursive: true });
  await copyFile(backupPath, coldBackupPath);
  await writeFile(coldRestoreQueue, JSON.stringify({ save: [], open: [], message: [] }));
  assert.equal(
    createHash('sha256').update(await readFile(coldBackupPath)).digest('hex'),
    createHash('sha256').update(await readFile(backupPath)).digest('hex'),
    'cold-start restore fixture copy differs from the already verified backup',
  );

  await app.close();
  app = null;
  const coldLaunch = await launchApp(coldRestoreUserData);
  app = coldLaunch.app;
  page = coldLaunch.page;
  assert(await page.getByRole('heading', { name: '欢迎使用 EHS management system' }).isVisible(), 'cold profile did not start at the first-use wizard');
  const coldStartup = okEnvelope(await apiCall(page, 'getStartupState'), 'cold restore startup state');
  const coldSession = okEnvelope(await apiCall(page, 'getCompanySession'), 'cold restore initial company session');
  const coldConfig = okEnvelope(await apiCall(page, 'getCompanyConfig'), 'cold restore initial company config');
  assert.equal(coldStartup.type, 'first_time', `cold profile did not have a first-time startup state: ${JSON.stringify(coldStartup)}`);
  assert.equal(coldSession.companyId, null, 'cold profile unexpectedly has an active company before restore');
  assert.equal(coldConfig.companies.length, 0, 'cold profile unexpectedly registered a company before restore');
  const coldPreRestoreRegulations = await apiCall(page, 'getRegulationFiles');
  assert.equal(coldPreRestoreRegulations.success, false, 'cold profile unexpectedly admitted regulation reads before restore');
  assert.equal(coldPreRestoreRegulations.code, 'DB_NOT_READY', `cold profile did not fence regulation reads before restore: ${JSON.stringify(coldPreRestoreRegulations)}`);
  const initialColdFiles = await walkFiles(coldRestoreUserData);
  assert(!initialColdFiles.some(file => path.basename(file) === 'compliance-vault.db'), 'cold profile unexpectedly opened a business database before restore');
  assert.equal((await readdir(coldRestoreTarget)).length, 0, 'selected cold restore target was not empty');
  await page.screenshot({ path: path.join(evidenceDir, 'cold-start-before-restore.png'), fullPage: false });
  record('全新 userData 首次向导恢复前状态', 'first_time; no registered/active company, no visible regulations, no business DB, empty restore target');

  await configureDialog('open', { canceled: false, filePaths: [coldBackupPath] }, coldRestoreQueue);
  await configureDialog('open', { canceled: false, filePaths: [coldRestoreTarget] }, coldRestoreQueue);
  await configureDialog('message', { response: 0, checkboxChecked: false }, coldRestoreQueue);
  await page.getByRole('button', { name: '从 ZIP 备份恢复企业' }).click();
  await page.getByRole('button', { name: '正在恢复企业…' }).waitFor({ state: 'hidden', timeout: 60_000 });
  const coldRestoreUiState = await page.evaluate(async () => {
    const [session, startup, config, activeCompany] = await Promise.all([
      window.electronAPI.getCompanySession(),
      window.electronAPI.getStartupState(),
      window.electronAPI.getCompanyConfig(),
      window.electronAPI.getActiveCompany(),
    ]);
    return {
      session: session?.success ? session.data : { error: session?.error, code: session?.code },
      startup: startup?.success ? startup.data : { error: startup?.error, code: startup?.code },
      companies: config?.success ? config.data?.companies?.map(item => ({ id: item.id, name: item.name })) : { error: config?.error, code: config?.code },
      activeCompany: activeCompany?.success ? activeCompany.data : { error: activeCompany?.error, code: activeCompany?.code },
      bodyText: document.body.innerText.slice(-1200),
    };
  });
  const coldRestoredCompany = coldRestoreUiState.activeCompany;
  assert(coldRestoredCompany?.id, `first-use restore did not finish into an active company: ${JSON.stringify(coldRestoreUiState)}`);
  assert.equal(coldRestoredCompany.id, companyA.id, 'cold restore did not preserve the source company ID');
  const coldSuffix = createHash('sha256').update(companyA.id).digest('hex').slice(0, 12);
  assert.equal(path.resolve(coldRestoredCompany.dataPath), path.resolve(coldRestoreTarget, `ComplianceVault-${coldSuffix}`));
  const coldRegulations = await getRegulations();
  const coldDbState = readDbState(path.join(coldRestoredCompany.dataPath, 'compliance-vault.db'));
  assert.equal(coldRegulations.length, beforeExport.regulations, 'cold restore regulation count changed');
  assert.equal(coldDbState.articles, beforeExport.articles, 'cold restore article count changed');
  const coldOriginal = okEnvelope(await apiCall(page, 'getDocumentOriginal', { kind: 'job', id: importedDocx.job.id }), 'cold restored document original');
  assert.equal(createHash('sha256').update(Buffer.from(coldOriginal.bytes)).digest('hex'), importedDocx.job.sourceHash,
    'cold restored original bytes differ from the verified source hash');
  const coldEvidence = await dataCall(page, 'listArticleEvidence', targetArticle.id);
  assert(coldEvidence.some(item => item.id === liveEvidence.id && item.sha256 === liveEvidence.sha256), 'cold restore lost the linked evidence record/hash');
  const coldEvidenceRead = okEnvelope(await apiCall(page, 'readArticleEvidence', liveEvidence.id), 'cold restored evidence bytes');
  assert.equal(createHash('sha256').update(Buffer.from(coldEvidenceRead.bytes)).digest('hex'), liveEvidence.sha256,
    'cold restored evidence bytes differ from the stored hash');
  await page.screenshot({ path: path.join(evidenceDir, 'cold-start-restored-company.png'), fullPage: false });
  record('首次向导冷启动恢复至空目标', `companyId preserved; ${coldRegulations.length} regulations/${coldDbState.articles} articles; original and evidence SHA-256 verified at ${coldRestoredCompany.dataPath}`);

  const summary = {
    runId,
    result: 'passed',
    userData: '<os.tmpdir>/compliancevault-ab-final-* (removed after run)',
    electron: await app.evaluate(({ app: electronApp }) => process.versions.electron),
    isolatedUserData: userData,
    fakeApi: `127.0.0.1:${fakeApiPort}`,
    assertions: results,
    counts: { passed: results.length, failures: 0 },
    nativeModules: mainNative,
    coldRestore: {
      userData: coldRestoreUserData,
      target: coldRestoredCompany.dataPath,
      companyId: coldRestoredCompany.id,
      regulations: coldRegulations.length,
      articles: coldDbState.articles,
      sourceHash: importedDocx.job.sourceHash,
      evidenceHash: liveEvidence.sha256,
    },
    reportExportCounts,
    excelExportCounts,
    errors,
    limits: [
      'Scanned-image OCR was not claimed; this run validates text PDF parsing and local PDF.js preview only.',
      'The controlled local API stub is not an external paid provider.',
    ],
  };
  await writeFile(path.join(evidenceDir, 'e2e-ab-results.json'), JSON.stringify(summary, null, 2));
  console.log(`E2E A+B passed: ${results.length} checkpoints; evidence=${evidenceDir}`);
}

try {
  await main();
} catch (error) {
  if (page) {
    failureScreenshot = path.join(evidenceDir, 'failure-state.png');
    await page.screenshot({ path: failureScreenshot, fullPage: false }).catch(() => { failureScreenshot = null; });
  }
  const summary = {
    runId,
    result: 'failed',
    userData: '<os.tmpdir>/compliancevault-ab-final-* (removed after run)',
    assertions: results,
    failureScreenshot: failureScreenshot ? path.relative(projectRoot, failureScreenshot) : null,
    rendererErrors: rendererErrors.slice(-20),
    coldRestoreUi: page ? await page.locator('body').innerText().then(text => text.slice(-1200)).catch(() => null) : null,
    errors: [...errors, error?.stack || String(error)],
  };
  await mkdir(evidenceDir, { recursive: true }).catch(() => undefined);
  await copyFile(path.join(tempRoot, 'cold-restore-userData', 'logs', 'main.log'), path.join(evidenceDir, 'cold-start-main.log')).catch(() => undefined);
  await writeFile(path.join(evidenceDir, 'e2e-ab-results.json'), JSON.stringify(summary, null, 2)).catch(() => undefined);
  console.error(`E2E A+B failed; evidence=${evidenceDir}`);
  console.error(error?.stack || error);
  process.exitCode = 1;
} finally {
  try { if (app) await app.close(); } catch (error) { console.error('Electron close failed:', error); }
  try { if (fakeApi) await new Promise(resolve => fakeApi.server.close(resolve)); } catch {}
  assertTempChild(os.tmpdir(), tempRoot, 'cleanup root');
  await rm(tempRoot, { recursive: true, force: true });
  console.log(`isolated temp root removed=${tempRoot}`);
}
