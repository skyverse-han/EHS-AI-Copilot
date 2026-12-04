import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

// 企业和配置使用独立临时目录，截图和结果保存在 artifacts。
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const temp = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-renderer-'));
const userData = path.join(temp, 'userData');
const evidenceRoot = path.join(root, 'artifacts', 'renderer-regression');
await mkdir(evidenceRoot, { recursive: true });
const out = await mkdtemp(path.join(evidenceRoot, new Date().toISOString().replace(/[:.]/g, '-') + '-'));
const passes = [], pageErrors = [], renderErrors = [], consoleErrors = [], externalRequests = [];
let app, page;
const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
const pass = name => { passes.push(name); console.log('PASS ' + name); };
async function visible(locator) { await locator.waitFor({ state: 'visible' }); }
async function healthy() {
  assert.equal(await page.locator('#root').evaluate(el => el.childElementCount > 0 && el.getBoundingClientRect().height > 100), true);
  assert.equal(await page.getByText('界面出现错误', { exact: true }).count(), 0);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(renderErrors, []);
}
async function shot(name) {
  await healthy();
  // 等待 React 更新后的实际合成帧，避免截图保留上一次绘制状态。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' });
  await writeFile(path.join(out, name + '.txt'), await page.locator('body').innerText());
}
async function call(method, ...args) {
  const result = await page.evaluate(({ method, args }) => window.electronAPI[method](...args), { method, args });
  assert.equal(result?.success, true, method + ': ' + JSON.stringify(result));
  return result.data;
}
async function choose(name) {
  await page.getByTitle('切换功能模块').click();
  await button(name).click();
}
async function companyReady(name) {
  await visible(page.locator('div.relative.mb-2 > button').filter({ has: page.getByText(name, { exact: true }) }));
  const company = await call('getActiveCompany');
  assert.equal(company.name, name);
  const relative = path.relative(userData, company.dataPath);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), company.dataPath);
  assert.equal(await call('getVaultPath'), path.join(company.dataPath, 'vault'));
  assert.equal((await call('getSettings')).vaultPath, path.join(company.dataPath, 'vault'));
  await healthy();
  return company;
}
async function switchCompany(name) {
  await page.locator('div.relative.mb-2 > button').click();
  await page.locator('div.absolute.bottom-full').getByRole('button').filter({ hasText: name }).click();
  return companyReady(name);
}
async function inspectModules(suffix) {
  await choose('法规合规智能体检系统');
  await visible(page.getByRole('heading', { name: '上传法规文件开始合规体检' }));
  await shot('compliance-' + suffix);
  await button(/^导入任务与法规搜索(?: \d+)?$/).click();
  await visible(page.getByRole('heading', { name: '文档导入与法规检索' }));
  await button('全库搜索').click();
  await visible(page.getByRole('heading', { name: '全库法规搜索' }));
  await page.getByPlaceholder('搜索条款编号或正文').fill('隔离巡检无匹配');
  await button('搜索').click();
  await visible(page.getByText('没有找到匹配条款。', { exact: true }));
  await button('法规版本').click();
  await shot('document-versions-' + suffix);
  await button('导入任务').click();
  await visible(page.getByRole('heading', { name: '持久导入任务' }));
  await button('关闭文档工作区').click();

  await page.getByTitle('设置', { exact: true }).click();
  await visible(page.getByRole('heading', { name: '设置', exact: true }));
  for (const tab of ['通用', 'API 配置', '语义模型', '数据管理']) {
    await button(tab).click();
    await shot('settings-' + tab + '-' + suffix);
  }
  await button('取消').click();
  await choose('风险分级管控');
  await button('企业信息录入').click();
  await visible(page.getByRole('heading', { name: '企业信息录入', exact: true }).first());
  await shot('risk-' + suffix);
  await button('作业活动梳理').click();
  await visible(page.getByRole('heading', { name: '作业活动梳理', exact: true }).first());
  await button('检查与整改').click();
  await visible(page.getByRole('heading', { name: '整改工单', exact: true }));
  await shot('remediation-' + suffix);
  await button('返回风险步骤').click();

  await choose('危险作业许可管理');
  await visible(page.getByRole('heading', { name: '危险作业许可管理', exact: true }));
  await button('作业类型').click();
  await visible(page.getByText('动火作业', { exact: true }).first());
  await shot('permit-types-' + suffix);
  await button('作业申请').click();
  await shot('permit-' + suffix);
  await choose('安全培训管理');
  await visible(page.getByRole('heading', { name: '安全培训内容生成器', exact: true }));
  await page.getByPlaceholder('例如：受限空间作业安全').fill('隔离巡检培训主题');
  await button(/^管理层/).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(el => el.textContent.startsWith('管理层') && el.className.includes('bg-accent-primary/10')));
  await button('2 小时').click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(el => el.textContent === '2 小时' && el.className.includes('font-medium')));
  await shot('training-' + suffix);
  // 新建入口保持可用，不调用 AI 或外部服务。
  await button('新建').click();
  await page.waitForFunction(() => document.querySelector('input[placeholder="例如：受限空间作业安全"]')?.value === '');
  await healthy();
  pass('四模块、文档三页签、设置四页签、整改入口及培训表单 ' + suffix);
}

try {
  app = await electron.launch({ executablePath: require('electron'), args: [path.join(root, 'scripts/e2e-entry.cjs')],
    env: { ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1', COMPLIANCE_VAULT_TEST_USER_DATA: userData } });
  console.log('OWNED_PID ' + app.process().pid + ' TEMP ' + temp);
  // 在首个页面创建前后都监听，覆盖启动与卸载时的异常。
  app.on('window', target => {
    target.on('pageerror', error => pageErrors.push(error.message));
    target.on('crash', () => renderErrors.push('renderer crashed'));
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on('console', message => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
      if (/React error|ErrorBoundary|TypeError|ReferenceError|Invariant|not a function|unsubscribe|渲染.*失败/i.test(message.text())) renderErrors.push(message.text());
    }
  });
  await page.route(/^https?:\/\//, route => { externalRequests.push(route.request().url()); return route.abort(); });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await visible(page.getByRole('heading', { name: '欢迎使用 EHS management system' }));
  await shot('first-time-wizard');
  assert.equal((await call('getStartupState')).type, 'first_time');
  await page.getByPlaceholder('如：XX科技有限公司').fill('Renderer 隔离甲');
  await page.locator('#wizard-industry').selectOption({ label: '制造业' });
  await button('开始使用').click();
  const a = await companyReady('Renderer 隔离甲');
  pass('首次向导创建企业并渲染主界面，数据路径在隔离 userData 内');
  await inspectModules('1440x900');
  await page.getByTitle('设置', { exact: true }).click();
  await button(/浅色/).click();
  await button('API 配置').click();
  const weatherField = page.getByPlaceholder('输入 OpenWeatherMap API Key...');
  const testValue = 'offline-renderer-test-value';
  await weatherField.fill(testValue);
  await button('保存设置').click();
  await page.reload();
  await companyReady(a.name);
  await visible(page.locator('body.light'));
  await page.getByTitle('设置', { exact: true }).click();
  await button('API 配置').click();
  assert.equal(await weatherField.inputValue(), testValue);
  await button('取消').click();
  pass('重载后保留浅色主题和天气设置测试值');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 760));
  await inspectModules('1100x760');

  await choose('法规合规智能体检系统');
  await page.locator('div.relative.mb-2 > button').click();
  await button('新增公司').click();
  await page.getByPlaceholder('如：XX科技有限公司').fill('Renderer 隔离乙');
  await button('开始使用').click();
  // 第二家企业创建后保留当前会话，随后通过界面切换。
  await companyReady(a.name);
  const b = (await call('getCompanyConfig')).companies.find(company => company.name === 'Renderer 隔离乙');
  assert(b);
  await switchCompany(b.name);
  const registration = await page.evaluate(() => {
    window.__rendererSessionEvents = [];
    window.__rendererCleanup = window.electronAPI.onCompanySessionChanged(event => window.__rendererSessionEvents.push(event));
    return { frozen: Object.isFrozen(window.electronAPI), cleanupType: typeof window.__rendererCleanup };
  });
  assert.deepEqual(registration, { frozen: true, cleanupType: 'function' });
  await switchCompany(a.name);
  await page.waitForFunction(id => window.__rendererSessionEvents.some(e => e.companyId === id), a.id);
  const firstEvents = await page.evaluate(() => window.__rendererSessionEvents);
  assert.equal(firstEvents.length, 1);
  await page.evaluate(() => { window.__rendererCleanup(); window.__rendererCleanup(); });
  await switchCompany(b.name);
  assert.equal(await page.evaluate(() => window.__rendererSessionEvents.length), 1);
  await page.evaluate(() => { window.__rendererCleanup = window.electronAPI.onCompanySessionChanged(event => window.__rendererSessionEvents.push(event)); });
  await switchCompany(a.name);
  await page.waitForFunction(() => window.__rendererSessionEvents.length === 2);
  const events = await page.evaluate(() => { window.__rendererCleanup(); return window.__rendererSessionEvents; });
  assert(events[1].revision > events[0].revision);
  await shot('session-switch-resubscribed');
  pass('冻结 bridge 同步返回 cleanup；真实企业切换每次只通知一次；重复清理、退订及重新订阅正确');
  await page.reload();
  await companyReady(a.name);
  await shot('reload-remounted');
  await switchCompany(b.name);
  await switchCompany(a.name);
  await healthy();
  pass('renderer reload 后 App 重新挂载并继续接收企业会话切换');
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(externalRequests, []);
  pass('无 pageerror、React 渲染错误、崩溃或外部 HTTP 请求');
} catch (error) {
  if (page && !page.isClosed()) await shot('failure').catch(() => page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {}));
  throw error;
} finally {
  if (app) await app.close();
  assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
  assert(path.basename(temp).startsWith('compliancevault-renderer-'));
  await rm(temp, { recursive: true, force: true });
  await writeFile(path.join(out, 'results.json'), JSON.stringify({ passes, pageErrors, renderErrors, consoleErrors, externalRequests }, null, 2));
  console.log('EVIDENCE ' + out);
}
