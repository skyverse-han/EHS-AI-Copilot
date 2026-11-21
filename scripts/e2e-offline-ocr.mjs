import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'artifacts', 'offline-ocr');
const fileName = '扫描版安全检修规程.pdf';
const scan = path.join(output, fileName);
const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && args[0] === '--source'), '用法：node scripts/e2e-offline-ocr.mjs [--source]');
const sourceMode = args[0] === '--source';
const key = new Date().toISOString().replace(/[:.]/g, '-');
const tempParent = await realpath(tmpdir());
const temp = await mkdtemp(path.join(tempParent, 'compliancevault-offline-ocr-'));
const userData = path.join(temp, 'userData');
let app, page, failure;
const evidence = { runtime: null, assertions: [], pageErrors: [], externalRequests: [], consoleWarnings: [], stderr: '' };

const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
async function call(method, ...args) {
  const result = await page.evaluate(({method, args}) => window.electronAPI[method](...args), {method, args});
  assert(result?.success, `${method}: ${result?.error ?? 'invalid response'}`);
  return result.data;
}
function pass(text) {
  console.log('PASS', text);
  evidence.assertions.push(text);
}
const comparable = text => text.replace(/\s+/gu, '');

try {
  await mkdir(userData, { recursive: true });
  app = await electron.launch({
    executablePath: sourceMode ? require('electron') : path.join(root, 'dist/win-unpacked/EHS management system.exe'),
    ...(sourceMode ? { args: [path.join(root, 'scripts/e2e-entry.cjs')] } : {}),
    env: { ...process.env, COMPLIANCE_VAULT_TEST_MODE: '1', COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: '' },
  });
  app.process().stderr?.on('data', chunk => { evidence.stderr = (evidence.stderr + chunk).slice(-8000); });
  const runtime = await app.evaluate(({app}) => ({ packaged: app.isPackaged, userData: app.getPath('userData') }));
  assert.equal(runtime.packaged, !sourceMode);
  assert.equal(await realpath(runtime.userData), await realpath(userData));
  evidence.runtime = { mode: sourceMode ? 'source-dist' : 'packaged', packaged: runtime.packaged };
  const context = app.context();
  await context.setOffline(true);
  context.on('request', req => { if (/^https?:/i.test(req.url())) evidence.externalRequests.push(req.url()); });
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => evidence.pageErrors.push(error.message));
  page.on('console', msg => {
    if (msg.type() === 'warning' || msg.type() === 'error') evidence.consoleWarnings.push(msg.text());
  });
  await page.getByPlaceholder('如：XX科技有限公司').fill('OCR 合成验收企业');
  await page.locator('#wizard-industry').selectOption('制造业');
  await button('开始使用').click();
  await button(/^导入任务与法规搜索(?: \d+)?$/).click();
  const workspace = page.getByRole('dialog', { name: '文档导入与法规检索' });
  await workspace.locator('input[type="file"][accept=".pdf,.docx"]').setInputFiles(scan);
  const task = workspace.locator('aside article').filter({ hasText: fileName });
  try {
    await task.getByRole('button', { name: '继续核对', exact: true }).waitFor({ timeout: 75_000 });
  } catch (error) {
    throw new Error(`等待扫描件核对超时。任务状态 ${JSON.stringify(await call('getDocumentImports'))}`, {cause: error});
  }
  const [job] = await call('getDocumentImports');
  const parsed = await call('getDocumentImport', job.id);
  assert.equal(parsed.status, 'needs_review');
  const first = parsed.draft.clauses.find(clause => comparable(clause.articleNumber) === '第一条');
  const second = parsed.draft.clauses.find(clause => comparable(clause.articleNumber) === '第二条');
  assert(first && second, JSON.stringify(parsed.draft));
  assert(comparable(first.content).includes('设备检修计划'), first.content);
  assert(comparable(second.content).includes('填写检查记录'), second.content);
  if (sourceMode) assert(!comparable(first.content).includes('设备安全检修规程'), first.content);
  for (const [clause, pageNumber] of [[first, 1], [second, 2]]) {
    assert.equal(clause.sourceAnchor?.kind, 'pdf');
    assert.equal(clause.sourceAnchor?.pageStart, pageNumber);
    if (sourceMode) assert.equal(clause.sourceAnchor?.pageEnd, pageNumber);
  }
  assert.equal((await call('getRegulationFiles')).length, 0);
  pass(`${sourceMode ? '源代码版' : '打包版'}断网识别两页中文扫描件，草稿保留两页来源`);

  await task.getByRole('button', { name: '继续核对', exact: true }).click();
  const review = workspace.locator('main');
  await review.getByText('核对法规草稿', { exact: true }).waitFor();
  await review.getByRole('button', {name: '下一页', exact: true}).click();
  await review.locator('canvas[aria-label="PDF 第 2 页"]').waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas[aria-label="PDF 第 2 页"]');
    if (!canvas || canvas.width < 300 || canvas.height < 300) return false;
    const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100) return true;
    return false;
  });
  await page.screenshot({ path: path.join(output, `review-${sourceMode ? 'source-' : ''}${key}.png`) });
  await review.getByRole('button', {name: '确认入库', exact: true}).click();
  await page.getByRole('dialog', {name: '确认加入法规库？'}).getByRole('button', {name: '确认入库', exact: true}).click();
  await page.waitForFunction(async id => {
    const result = await window.electronAPI.getDocumentImport(id);
    return result.success && result.data.status === 'completed' && result.data.regulationFileId;
  }, job.id);
  const completed = await call('getDocumentImport', job.id);
  const articles = await call('getArticles', completed.regulationFileId);
  if (sourceMode) {
    for (const [articleNumber, pageNumber] of [['第一条', 1], ['第二条', 2]]) {
      const article = articles.find(item => comparable(item.articleNumber) === articleNumber);
      assert.equal(article?.sourceAnchor?.pageStart, pageNumber);
      assert.equal(article?.sourceAnchor?.pageEnd, pageNumber);
    }
  } else {
    assert.equal(articles.find(article => comparable(article.articleNumber) === '第二条')?.sourceAnchor?.pageStart, 2);
  }
  const originalHash = await page.evaluate(async id => {
    const original = await window.electronAPI.getDocumentOriginal({kind: 'regulation', id});
    if (!original.success) return null;
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', original.data.bytes)), value => value.toString(16).padStart(2, '0')).join('');
  }, completed.regulationFileId);
  assert.equal(originalHash, createHash('sha256').update(await readFile(scan)).digest('hex'));
  assert.deepEqual(evidence.pageErrors, []);
  assert.deepEqual(evidence.externalRequests, []);
  pass('原页预览与人工确认入库通过，正式条款保留页码和原始文件');
  evidence.clauses = articles.map(({ articleNumber, content, sourceAnchor }) => ({ articleNumber, content, sourceAnchor }));
} catch (error) {
  failure = String(error.stack ?? error);
  console.error(failure);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, `failure-${sourceMode ? 'source-' : ''}${key}.png`) }).catch(() => {});
  evidence.mainLog = await readFile(path.join(userData, 'logs/main.log'), 'utf8').then(log => log.slice(-9000), () => '');
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  assert.equal(path.dirname(await realpath(temp)), tempParent);
  assert(path.basename(temp).startsWith('compliancevault-offline-ocr-'));
  await rm(temp, {recursive: true, force: true, maxRetries: 3});
  const file = path.join(output, `result-${sourceMode ? 'source-' : ''}${key}.json`);
  await writeFile(file, JSON.stringify({ ...evidence, failure }, null, 2));
  console.log('EVIDENCE', file);
}
