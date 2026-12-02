import assert from 'node:assert/strict';
import { verifyPanels } from './e2e-motion-panels.mjs';
import { openLongReport, verifyWorkflows } from './e2e-motion-workflows.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const userData = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-motion-'));
const evidenceDir = path.join(root, 'artifacts', 'motion');
await mkdir(evidenceDir, { recursive: true });
const evidence = await mkdtemp(path.join(evidenceDir, 'run-'));
const errors = [];
const measurements = {};
let app;
let page;

async function sample(mode, fraction = 0) {
  return page.evaluate(async ({ mode, fraction }) => {
    const source = mode === 'report' ? document.querySelector('.report-document') : document.querySelector('[data-index]');
    let scroller = source.parentElement;
    while (scroller && !['scroll', 'auto'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller || scroller.scrollHeight < 10000) throw new Error('长列表没有生成可滚动区域');
    const start = Math.floor(Math.max(0, scroller.scrollHeight - scroller.clientHeight - 5760) * fraction);
    scroller.scrollTop = start;
    const menu = [...document.querySelectorAll('button[title="切换功能模块"]')].find(button => button.getClientRects().length);
    if (mode === 'menu' && !menu) throw new Error('功能菜单入口不可见');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    for (let i = 0; i < 12; i++) await frame();
    const deltas = [];
    let previous = await frame();
    const first = previous;
    for (let i = 0; i < 180; i++) {
      if (mode === 'scroll' || mode === 'report') scroller.scrollTop = start + (i + 1) * 32;
      if (mode === 'menu' && i % 15 === 0) menu.click();
      const now = await frame();
      deltas.push(now - previous);
      previous = now;
    }
    const sorted = [...deltas].sort((a, b) => a - b);
    const percentile = q => Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(2));
    return { frames: deltas.length, fps: +(deltas.length * 1000 / (previous - first)).toFixed(2),
      p50ms: percentile(0.5), p95ms: percentile(0.95), p99ms: percentile(0.99), maxMs: percentile(1),
      over25ms: deltas.filter(t => t > 25).length, visibleRows: document.querySelectorAll('[data-index]').length,
      lastRenderedIndex: mode === 'report' ? null : Number([...document.querySelectorAll('[data-index]')].at(-1).dataset.index), start, scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop };
  }, { mode, fraction });
}

async function verifyRenameDuringAssessment(name) {
  const apiCall = (method, ...args) => page.evaluate(async ({ method, args }) => {
    const result = await window.electronAPI[method](...args);
    if (!result.success) throw new Error(result.error);
    return result.data;
  }, { method, args });
  const [file] = await apiCall('getRegulationFiles');
  await page.locator('[data-index]').first().evaluate(row => {
    let el = row.parentElement;
    while (el && !['scroll', 'auto'].includes(getComputedStyle(el).overflowY)) el = el.parentElement;
    el.scrollTop = 0;
  });
  const firstRow = page.locator('[data-index="0"]');
  const firstNumber = await firstRow.locator('.article-row-content').innerText();
  const rowsBefore = await apiCall('getArticles', file.id);
  const article = rowsBefore.find(row => firstNumber.split('\n')[0] === row.articleNumber);
  assert(article, '首行需要对应真实条款');
  const company = await apiCall('getActiveCompany');
  const databasePath = path.join(company.dataPath, 'compliance-vault.db');
  const relative = path.relative(userData, databasePath);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  const Database = require('better-sqlite3');
  function storedCounts() {
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      return db.prepare('SELECT compliant_count, unjudged_count, compliance_rate FROM regulation_files WHERE id = ?').get(file.id);
    } finally { db.close(); }
  }
  const newName = name + '（修订）';
  await firstRow.getByRole('button', { name: '待确认', exact: true }).click();
  // 在同一个浏览器任务中提交评价并打开编辑框，使编辑先于异步评价回复。
  const edit = await page.getByRole('main').getByRole('button', { name: '编辑', exact: true }).elementHandle();
  await page.getByRole('button', { name: '合规', exact: true }).evaluate((choice, editButton) => {
    choice.click();
    editButton.click();
  }, edit);
  await edit.dispose();
  const dialog = page.getByRole('dialog', { name: '编辑文件信息' });
  const field = dialog.getByLabel('法规名称');
  await field.fill(newName);
  await page.getByRole('main').getByText('1 合规', { exact: true }).first().waitFor();
  const stored = storedCounts();
  assert.equal(stored.compliant_count, 1);
  assert.equal(stored.unjudged_count, measurements.rows - 1);
  const [evaluated] = await apiCall('getRegulationFiles');
  assert.equal(evaluated.compliantCount, 1);
  assert.equal(evaluated.unjudgedCount, measurements.rows - 1);
  assert.equal(await field.inputValue(), newName);
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const [saved] = await apiCall('getRegulationFiles');
  assert.equal(saved.regulationName, newName);
  assert.deepEqual(storedCounts(), stored, '改名保存覆盖了法规表中刚更新的统计');
  for (const key of ['articleCount', 'compliantCount', 'nonCompliantCount', 'unjudgedCount',
    'notApplicableCount', 'complianceRate', 'autoJudgedCount', 'manualJudgedCount']) {
    assert.equal(saved[key], evaluated[key], '保存名称改写了 ' + key);
  }
  const rows = await apiCall('getArticles', file.id);
  assert.equal(rows.find(row => row.id === article.id)?.isCompliant, true);
  await page.getByRole('main').getByRole('heading', { name: newName }).waitFor();
  await page.getByRole('main').getByText('1 合规', { exact: true }).first().waitFor();
  measurements.renameDuringAssessment = {
    nameSaved: true, articleStillCompliant: true, compliantCount: saved.compliantCount,
    unjudgedCount: saved.unjudgedCount, complianceRate: saved.complianceRate,
  };
}

async function verifyInteractions() {
  const tests = measurements.interactions = [];
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const trigger = page.getByRole('button', { name: '切换功能模块' });
  const interruption = await trigger.evaluate(async button => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    button.click();
    await frame();
    const surface = document.getElementById(button.getAttribute('aria-controls'));
    button.click();
    await frame();
    const inertOnExit = surface.inert && surface.getAttribute('aria-hidden') === 'true';
    button.click();
    await frame();
    await Promise.allSettled(surface.getAnimations().map(anim => anim.finished));
    const reopened = surface.isConnected && !surface.inert && button.getAttribute('aria-expanded') === 'true';
    button.click();
    return { inertOnExit, reopened };
  });
  assert.deepEqual(interruption, { inertOnExit: true, reopened: true });
  tests.push('菜单入场中关闭并立即重开，退出期间不可交互且旧回调未移除重开的菜单');
  const dropResult = await trigger.evaluate(async child => {
    const panel = child.closest('[data-panel-id]');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File(['验收'], '示例.DOCX'));
    const drag = (target, type) => target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    const y = child.getBoundingClientRect().top;
    drag(child, 'dragenter');
    await frame();
    drag(child.firstElementChild || child, 'dragenter');
    drag(child, 'dragleave');
    await frame();
    const overlay = panel.querySelector('[data-presence="visible"].pointer-events-none');
    const stable = Math.abs(child.getBoundingClientRect().top - y) < 1;
    drag(child, 'dragleave');
    await frame();
    return { stable, visibleWhileInside: !!overlay, cleared: !panel.querySelector('[data-presence="visible"].pointer-events-none') };
  });
  assert.deepEqual(dropResult, { stable: true, visibleWhileInside: true, cleared: true });
  tests.push('文件拖过子元素时提示持续可见，离开后清除，列表位置稳定');
  const handle = page.locator('[data-panel-resize-handle-id]').first();
  const panel = page.locator('[data-panel-id]').first();
  const box = await handle.boundingBox();
  assert(box && box.height > 200, '分隔手柄需要覆盖面板高度');
  const initial = (await panel.boundingBox()).width;
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const dx of [25, 50, 20, 0]) {
    await page.mouse.move(x + dx, y);
    await page.waitForFunction(({ start, dx }) => Math.abs(document.querySelector('[data-panel-id]').getBoundingClientRect().width - start - dx) < 3, { start: initial, dx }, { timeout: 1500 });
  }
  await page.mouse.up();
  tests.push('拖动中测得 4 个面板宽度，含中途反向和复位');

  const deleteButton = page.getByTitle('删除条款', { exact: true }).first();
  await deleteButton.click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  const cancel = confirm.getByRole('button', { name: '取消' });
  assert(await cancel.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await confirm.waitFor({ state: 'hidden' });
  const regulation = await page.evaluate(async () => (await window.electronAPI.getRegulationFiles()).data[0]);
  assert.equal(regulation.articleCount, measurements.rows);
  tests.push('取消键获焦，Enter 关闭确认框，条款数保持为 3000');

  const cdp = await page.context().newCDPSession(page);
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  const docs = page.getByRole('dialog', { name: '文档导入与法规检索' });
  const openDocs = button(/^导入任务与法规搜索(?:\s+\d+)?$/);
  async function tap(locator) {
    await locator.scrollIntoViewIfNeeded();
    await locator.waitFor({ state: 'visible' });
    const { x, y } = await locator.evaluate(el => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) throw new Error('触控目标被遮挡：' + el.textContent);
      return { x, y };
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const matrix = measurements.matrix = [];
  for (const [width, height] of [[1440, 900], [1024, 700], [740, 480], [390, 844]]) {
    const touch = width === 390;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.deepEqual(size, [width, height]);
    for (const theme of ['深色', '浅色']) {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        await page.emulateMedia({ reducedMotion });
        await page.keyboard.press('Control+,');
        await settings.waitFor();
        await settings.getByRole('button', { name: new RegExp(theme) }).click();
        await page.waitForFunction(isLight => document.body.classList.contains('light') === isLight, theme === '浅色');
        await settings.getByRole('button', { name: 'API 配置' }).click();
        await settings.getByRole('button', { name: '通用' }).click();
        const bounds = await settings.boundingBox();
        assert(bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, '设置超出窗口');
        await page.keyboard.press('Escape');
        await settings.waitFor({ state: 'hidden' });
        if (!(await openDocs.isVisible())) {
          await button('导航').click();
        }
        if (touch) await tap(openDocs); else await openDocs.click();
        await docs.waitFor();
        const search = docs.getByRole('button', { name: '全库搜索' });
        const feedback = await search.evaluate(el => {
          const control = document.querySelector('button.motion-control');
          const controlStyle = getComputedStyle(control), tabStyle = getComputedStyle(el);
          function timing(style) {
            const properties = style.transitionProperty.split(', ');
            const i = Math.max(0, properties.indexOf('background-color'));
            const duration = style.transitionDuration.split(', '), easing = style.transitionTimingFunction.split(', ');
            return { duration: duration[i % duration.length], curve: easing[i % easing.length] };
          }
          return { tab: timing(tabStyle), control: timing(controlStyle) };
        });
        assert.deepEqual(feedback.tab, feedback.control, '标签与同类控件的反馈节奏不同');
        assert.equal(parseFloat(feedback.tab.duration), reducedMotion === 'reduce' ? 0 : 0.1);
        if (touch) await tap(search); else await search.click();
        await docs.getByPlaceholder('搜索条款编号或正文').fill('不存在的条款');
        await docs.getByRole('button', { name: '搜索', exact: true }).click();
        await docs.getByText('没有找到匹配条款。').waitFor();
        const checks = await docs.evaluate(el => {
          const b = el.getBoundingClientRect();
          const close = el.querySelector('[aria-label="关闭文档工作区"],[title="关闭文档工作区"]');
          const c = close.getBoundingClientRect();
          return { inside: b.left >= -1 && b.top >= -1 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1,
            widthFits: el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1,
            closeReachable: close.contains(document.elementFromPoint(c.x + c.width/2, c.y + c.height/2)),
            running: document.getAnimations().filter(a => a.playState === 'running').length };
        });
        assert(checks.inside && checks.widthFits && checks.closeReachable, JSON.stringify({ width, height, theme, checks }));
        if (reducedMotion === 'reduce') assert.equal(checks.running, 0, '减少动态效果时存在运行中的动画');
        if (reducedMotion === 'no-preference' && (width === 390 || width === 1440)) {
          await docs.evaluate(async el => {
            const wrapper = el.closest('[data-presence]') || el;
            await Promise.allSettled(wrapper.getAnimations({ subtree: true })
              .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
              .map(animation => animation.finished));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          await page.screenshot({ path: path.join(evidence, width + '-' + theme + '.png') });
        }
        await docs.getByRole('button', { name: '关闭文档工作区' }).click();
        await docs.waitFor({ state: 'hidden' });
        const workflows = await verifyWorkflows(page, touch ? tap : locator => locator.click(), { width, reducedMotion });
        matrix.push({ width, height, theme, reducedMotion, touch, workflows, tabFeedback: feedback.tab });
      }
    }
  }
  if (!(await page.getByTitle('切换功能模块').isVisible())) await button('导航').click();
  await page.getByTitle('切换功能模块').click();
  await button('安全培训管理').click();
  const topic = page.getByPlaceholder('例如：受限空间作业安全');
  if (!(await topic.isVisible())) await button('工作区').click();
  await topic.fill('窄屏草稿保留');
  await button('详情').click();
  await button('工作区').click();
  assert.equal(await topic.inputValue(), '窄屏草稿保留');
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await topic.waitFor();
  assert.equal(await topic.inputValue(), '窄屏草稿保留');
  tests.push('手机切换工作区与详情，再恢复桌面宽度，保留未提交的培训草稿');
  await cdp.detach();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844));
  const nativeWindow = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.deepEqual(nativeWindow, { width: 390, height: 844 }, 'Electron 窗口最小尺寸阻止进入手机布局');
  assert(await page.getByRole('button', { name: '导航', exact: true }).isVisible());
  assert(await page.getByRole('button', { name: '详情', exact: true }).isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '原生窄窗口横向溢出');
  const nativeTouch = await page.context().newCDPSession(page);
  await nativeTouch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const nav = page.getByRole('button', { name: '导航', exact: true });
  await nav.scrollIntoViewIfNeeded();
  const point = await nav.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await nativeTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await nativeTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await nav.getAttribute('aria-pressed'), 'true');
  const switcher = page.getByRole('button', { name: '切换功能模块' });
  await switcher.waitFor({ state: 'visible' });
  await nativeTouch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await nativeTouch.detach();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900);
  tests.push('原生 Electron 窗口实际缩至 390×844，触控导航可达且无横向溢出');

}

try {
  const packagedExe = process.argv[2];
  app = await electron.launch({ executablePath: packagedExe || require('electron'), args: packagedExe ? [] : [path.join(root, 'scripts/e2e-entry.cjs')],
    env: { ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1', COMPLIANCE_VAULT_TEST_USER_DATA: userData } });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', err => errors.push(err.message));
  const runtime = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged, version: app.getVersion(), userData: app.getPath('userData'), executable: app.getPath('exe'),
  }));
  assert.equal(runtime.userData, userData);
  assert.equal(runtime.packaged, Boolean(packagedExe));
  if (packagedExe) {
    assert.equal(runtime.version, require('../package.json').version);
    assert.equal(path.resolve(runtime.executable), path.resolve(packagedExe));
  }
  measurements.runtime = { packaged: runtime.packaged, version: runtime.version };
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.getByPlaceholder('如：XX科技有限公司').fill('动效验收企业');
  await page.locator('#wizard-industry').selectOption('制造业');
  await page.getByRole('button', { name: '开始使用' }).click();
  await page.getByTitle('切换功能模块').first().waitFor();
  const fileName = '动效验收示例法规';
  const count = 3000;
  const result = await page.evaluate(async ({ name, count }) => {
    const id = crypto.randomUUID();
    const rows = Array.from({ length: count }, (_, i) => ({
      id: crypto.randomUUID(), regulationFileId: id, articleNumber: '第' + (i + 1) + '条',
      title: '演示记录', content: '检查设备并在表单中记录结果。'.repeat(1 + i % 8), contentHash: crypto.randomUUID(),
      isCompliant: null, judgmentMethod: 'manual', judgmentConfidence: null, judgmentTime: null,
    }));
    return window.electronAPI.addRegulationFile({ id, fileName: name + '.docx', fileType: 'docx', uploadTime: Date.now(),
      vaultFilePath: '', regulationName: name, publishOrg: '测试', publishDate: '2024-01-01', effectiveDate: '2024-02-01',
      articleCount: count, categoryId: null, categoryName: null, categoryConfidence: null, categoryManuallySet: false,
      complianceRate: 0, compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0, unjudgedCount: count,
      autoJudgedCount: 0, manualJudgedCount: 0 }, rows);
  }, { name: fileName, count });
  assert.equal(result.success, true, result.error);
  await page.reload();
  await page.getByTitle(fileName, { exact: true }).first().click();
  await page.locator('[data-index="0"]').waitFor();
  measurements.environment = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, userAgent: navigator.userAgent }));
  measurements.rows = count;
  measurements.idle = await sample('idle');
  measurements.scroll = await sample('scroll');
  measurements.menu = await sample('menu');
  const cdp = await page.context().newCDPSession(page);
  const counts = { DrawFrame: 0, BeginFrame: 0, DroppedFrame: 0 };
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) if (['DrawFrame', 'DroppedFrame', 'FramePresented', 'BeginFrame'].includes(event.name)) {
      counts[event.name] = (counts[event.name] || 0) + 1;
    }
  });
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline.frame,benchmark' });
  await sample('scroll');
  const finished = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  await finished;
  await cdp.detach();
  measurements.scrollTrace = counts;
  assert(measurements.scroll.lastRenderedIndex > 40 && measurements.scroll.visibleRows < 100 && measurements.scroll.scrollTop >= 5700);
  if (process.env.CV_MOTION_BASELINE !== '1') {
    assert(measurements.scroll.p95ms <= measurements.idle.p50ms * 1.35 + 1, '滚动 P95 超出本机显示周期预算');
  }
  if (process.env.CV_MOTION_BASELINE !== '1') {
    const budget = measurements.idle.p50ms * 1.35 + 1;
    measurements.deepScroll = [];
    for (const fraction of [0.5, 0.98]) {
      const run = await sample('scroll', fraction);
      assert(run.lastRenderedIndex > 1000 && run.visibleRows < 100 && run.scrollTop > run.start);
      assert(run.p95ms <= budget, '条款深处滚动超出本机帧预算');
      measurements.deepScroll.push(run);
    }
    await verifyRenameDuringAssessment(fileName);
    measurements.panels = await verifyPanels(page);
    await verifyInteractions();
    await page.getByTitle('切换功能模块').click();
    await page.getByRole('button', { name: '法规合规智能体检系统', exact: true }).click();
    measurements.reportCharacters = await openLongReport(page);
    measurements.reportScroll = await sample('report');
    measurements.reportDeepScroll = await sample('report', 0.9);
    assert(measurements.reportDeepScroll.start > 10000 && measurements.reportDeepScroll.p95ms <= budget, '长报告末段滚动超出本机帧预算');
    assert(measurements.reportScroll.scrollTop >= 5700 && measurements.reportScroll.p95ms <= measurements.idle.p50ms * 1.35 + 1, '长报告滚动超出本机帧预算');
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(measurements));
} catch (error) {
  if (page) await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(evidence, 'frames.json'), JSON.stringify({ ...measurements, errors }, null, 2));
  console.log('Evidence: ' + evidence);
  try { if (app) await app.close(); } finally { await rm(userData, { recursive: true, force: true }); }
}
