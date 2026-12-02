import assert from 'node:assert/strict';
import { createChineseDocx } from './e2e-ab-fixtures.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const tempParent = await realpath(tmpdir());
const temp = await mkdtemp(path.join(tempParent, 'compliancevault-versions-d1-'));
const userData = path.join(temp, 'userData');
const out = path.join(root, 'artifacts', 'regulation-versions-d1', `e2e-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const oldText = '开展设备检修前，应当切断电源。';
const newText = '开展设备检修前，应当切断电源、加锁并验电。';
const pass = [];
const pageErrors = [];
let app, page, failure;

function check(label) { pass.push(label); console.log('PASS', label); }
function button(name) { return page.getByRole('button', { name, exact: typeof name === 'string' }); }
async function api(method, ...args) {
  return page.evaluate(({method, args}) => window.electronAPI[method](...args), {method, args});
}
async function call(method, ...args) {
  const result = await api(method, ...args);
  assert.equal(result?.success, true, `${method}: ${JSON.stringify(result)}`);
  return result.data;
}
function textHash(content) { return createHash('sha256').update(content).digest('hex'); }

async function createRegulation(fileName, year, items) {
  const fileId = randomUUID();
  const articles = items.map(([articleNumber, content]) => ({ id: randomUUID(), regulationFileId: fileId,
    articleNumber, title: '', content, contentHash: textHash(content) }));
  await call('addRegulationFile', {
    id: fileId, fileName, fileType: 'docx', uploadTime: Date.now(), vaultFilePath: '',
    regulationName: '合成设备检修规程', publishOrg: '合成发布单位', publishDate: `${year}-01-01`,
    effectiveDate: `${year}-02-01`, articleCount: articles.length, categoryId: null,
    categoryConfidence: null, complianceRate: 0, compliantCount: 0, nonCompliantCount: 0,
    unjudgedCount: articles.length, autoJudgedCount: 0, manualJudgedCount: 0,
  }, articles);
  return { fileId, articles };
}

async function main() {
  await mkdir(userData, { recursive: true });
  await mkdir(out, { recursive: true });
  app = await electron.launch({
    executablePath: require('electron'), args: [path.join(root, 'scripts', 'e2e-entry.cjs')],
    env: {
      ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: '',
    },
  });
  assert.equal(await realpath(await app.evaluate(({app}) => app.getPath('userData'))), await realpath(userData));
  page = await app.firstWindow();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.getByPlaceholder('如：XX科技有限公司').fill('合成版本验收企业');
  await page.locator('#wizard-industry').selectOption('制造业');
  await button('开始使用').click();
  const openWorkspace = button(/^导入任务与法规搜索(?: \d+)?$/);
  await openWorkspace.waitFor();

  const old = await createRegulation('检修旧版.docx', '2022', [['第一条', oldText], ['第二条', '应记录检修情况。'], ['第三条', '旧版记录要求。']]);
  const docx = path.join(temp, '检修新版.docx');
  await createChineseDocx(docx, { paragraphs: ['合成设备检修规程', '第一条 ' + newText,
    '第二条 应记录检修情况。', '第四条 完成后核对作业区域。'] });
  await openWorkspace.click();
  const workspace = page.getByRole('dialog', { name: '文档导入与法规检索' });
  await workspace.locator('input[type="file"][accept=".pdf,.docx"]').setInputFiles(docx);
  await page.waitForFunction(async () => (await window.electronAPI.getDocumentImports()).data?.some(j => j.fileName === '检修新版.docx'), null, { timeout: 30_000 });
  const job = (await call('getDocumentImports')).find(j => j.fileName === '检修新版.docx');
  await page.waitForFunction(async id => {
    const j = (await window.electronAPI.getDocumentImport(id)).data;
    return j?.status === 'needs_review' && j.draft?.clauses?.length === 3;
  }, job.id, { timeout: 90_000 });
  await page.locator('aside article').filter({ hasText: '检修新版.docx' }).getByRole('button', { name: '继续核对' }).click();
  await page.getByPlaceholder('法规名称 *', { exact: true }).fill('合成设备检修规程');
  await page.getByPlaceholder('发布日期', { exact: true }).fill('2026-01-01');
  await page.getByPlaceholder('生效日期', { exact: true }).fill('2026-02-01');
  await button('保存核对稿').click();
  await page.waitForFunction(async id => {
    const j = (await window.electronAPI.getDocumentImport(id)).data;
    return j?.draft?.metadata?.publishDate === '2026-01-01' && j.draft.metadata.effectiveDate === '2026-02-01';
  }, job.id);
  assert.equal((await call('getDocumentImport', job.id)).regulationFileId ?? null, null);
  await button('确认入库').click();
  await page.getByRole('dialog', { name: '确认加入法规库？' }).getByRole('button', { name: '确认入库' }).click();
  await page.waitForFunction(async id => (await window.electronAPI.getDocumentImport(id)).data?.status === 'completed', job.id);
  const fileId = (await call('getDocumentImport', job.id)).regulationFileId;
  const importedFile = (await call('getRegulationFiles')).find(f => f.id === fileId);
  assert.equal(importedFile.publishDate, '2026-01-01');
  assert.equal(importedFile.effectiveDate, '2026-02-01');
  const revised = { fileId, articles: (await call('getArticles', fileId)).sort((a, b) => a.articleNumber.localeCompare(b.articleNumber, 'zh-CN')) };
  // Identify by content rather than relying on parser ordering.
  revised.articles.sort((a, b) => Number(b.content === newText) - Number(a.content === newText));
  assert.equal(revised.articles[0].content, newText);
  assert.equal(revised.articles.length, 3);
  await workspace.waitFor({ state: 'hidden' });
  await page.screenshot({ path: path.join(out, 'new-version-import.png') });
  check('实际上传合成 DOCX、核对日期并确认新版入库');
  await call('updateArticleStatus', old.articles[0].id, true, 'manual');
  const historical = await call('generateReport', 'single', old.fileId);
  const training = await call('createTrainingJob', { input: { topic: '检修断电培训', audience: 'operator', duration: 30 } });
  await call('updateTrainingJob', training.id, { stage: 2, status: 'paused',
    stage2Output: { regulations: [{ name: '合成设备检修规程', article: '第一条', summary: oldText,
      articleId: old.articles[0].id, contentHash: textHash(oldText) }], accidentCases: [], standards: [], structureNotes: [] },
  });

  await openWorkspace.click();
  await button('法规版本').click();
  await page.getByRole('combobox', { name: /^旧版法规/ }).selectOption(old.fileId);
  await page.getByRole('combobox', { name: /^新版法规/ }).selectOption(revised.fileId);
  await page.getByLabel('旧版标签（可选）').fill('2022 版');
  await page.getByLabel('新版标签（可选）').fill('2026 版');
  await button('关联版本').click();
  await page.getByLabel('旧版条款', {exact:true}).getByText(oldText, { exact: true }).waitFor();
  await page.getByLabel('新版条款', {exact:true}).getByText(newText, { exact: true }).waitFor();
  await page.getByLabel('引用影响').getByText('检修断电培训', { exact: true }).waitFor();
  const overview = await call('getRegulationVersionOverview');
  const [comparison] = overview.comparisons;
  assert.equal(comparison.unchangedCount, 1);
  const detail = await call('getRegulationVersionComparison', comparison.id);
  assert.deepEqual(detail.changes.map(change => change.kind).sort(), ['added', 'changed', 'removed']);
  const changed = detail.changes.find(change => change.kind === 'changed');
  const affected = await call('getRegulationVersionChange', changed.id);
  assert(affected.impacts.some(item => item.kind === 'assessment' && item.articleId === old.articles[0].id));
  assert(affected.impacts.some(item => item.kind === 'training' && item.entityId === training.id));
  check('界面关联新旧版本、并排显示差异及真实引用影响');

  await page.getByLabel('复核说明').fill('已核对新增加锁和验电要求，安排更新培训。');
  await button('标记已复核').click();
  await page.getByLabel('复核记录').getByRole('status').filter({ hasText: '已复核' }).waitFor();
  const saved = await call('getRegulationVersionChange', changed.id);
  assert.equal(saved.change.status, 'reviewed');
  assert.equal(saved.change.note, '已核对新增加锁和验电要求，安排更新培训。');
  await page.locator('section[aria-label="版本历史"] li').filter({ hasText: '2026 版' })
    .getByRole('button', { name: '编辑版本资料' }).click();
  await page.getByLabel('文号', { exact: true }).fill('检修规程〔2026〕1号');
  await page.getByRole('combobox', { name: /^法律效力/ }).selectOption('in_force');
  await button('保存版本资料').click();
  await page.getByLabel('版本历史').getByText('检修规程〔2026〕1号', { exact: true }).waitFor();
  await page.getByLabel('引用影响').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, 'versions-review.png') });
  check('保存复核说明、版本文号和效力');

  assert.equal((await api('deleteRegulationFile', old.fileId)).success, false);
  const before = await call('getArticles', old.fileId);
  const after = await call('getArticles', revised.fileId);
  assert.equal(before.find(a => a.id === old.articles[0].id)?.isCompliant, true);
  assert.equal(after.find(a => a.id === revised.articles[0].id)?.isCompliant, null);
  assert.equal((await call('getReports')).find(report => report.id === historical.id)?.content, historical.content);
  const report = await call('generateReport', 'enterprise', undefined, [old.fileId, revised.fileId]);
  for (const value of ['评价所依据的法规版本', '2022 版', '2026 版', '检修规程〔2026〕1号', old.fileId, revised.fileId]) {
    assert(report.content.includes(value), value);
  }
  assert.deepEqual(pageErrors, []);
  check('旧版与历史判定、旧报告保留；新报告注明版本');

  await button('打开新版条款').click();
  const row = page.locator('[data-index]').filter({ hasText: newText });
  await row.getByRole('button', { name: '待确认', exact: true }).click();
  await button('不合规').click();
  const modal = page.locator('div').filter({ has: page.getByRole('heading', { name: '不合规详情', exact: true }) }).filter({ has: page.getByRole('button', { name: '确认', exact: true }) }).last();
  await page.getByPlaceholder('请描述不合规的具体情况...').fill('未落实新版加锁与验电要求');
  await modal.locator('textarea').nth(1).fill('配置锁具并完成验电记录');
  await page.getByPlaceholder('姓名', { exact: true }).fill('合成负责人');
  const localDay = offset => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  const today = localDay(0);
  await modal.locator('input[type="date"]').fill(today);
  await button('确认').click();
  await row.getByRole('button', { name: '创建整改工单', exact: true }).click();
  const form = page.getByRole('dialog', { name: '创建整改工单' });
  const orderTitle = '新版检修加锁验电整改';
  for (const [label, value] of Object.entries({ '工单标题': orderTitle, '问题描述': '未落实新版加锁与验电要求', '负责人': '合成负责人', '期限': today, '整改方案': '配置锁具并完成验电记录', '记录人': '合成检查员' })) {
    await form.getByLabel(label, { exact: true }).fill(value);
  }
  await form.getByRole('button', { name: '创建工单', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  const order = (await call('listRemediations')).find(o => o.title === orderTitle);
  assert(order);
  const unrelated = old.articles[1];
  await call('updateArticleStatus', unrelated.id, false, 'manual');
  const overdue = await call('createRemediation', { requestId: randomUUID(), sourceKind: 'article', sourceId: unrelated.id,
    title: '独立逾期队列样本', description: '合成无关条款问题', responsiblePerson: '合成负责人', deadline: localDay(-1), plan: '补充记录', actor: '合成检查员' });
  await page.getByTitle('切换功能模块').click();
  await button('风险分级管控').click();
  await button('检查与整改').click();
  await button(/^已逾期/).click();
  await button(/独立逾期队列样本/).waitFor();
  assert.equal(await button(new RegExp(orderTitle)).count(), 0);
  await button(/独立逾期队列样本/).click();
  assert.equal((await call('getRemediation', overdue.id)).status, 'open');
  await button(/^即将到期/).click();
  assert.equal(await button(/独立逾期队列样本/).count(), 0);
  await button(new RegExp(orderTitle)).click();
  await page.getByLabel('操作人', { exact: true }).fill('合成负责人');
  await button('开始整改').click();
  await button('提交复查').waitFor();
  const evidenceBytes = Buffer.from('合成整改证据：锁具已配置，断电、加锁、验电记录已核对。');
  await page.getByLabel('操作说明').fill('已落实新版检修措施');
  await page.getByLabel(/添加证据/).setInputFiles({ name: '加锁验电证据.txt', mimeType: 'text/plain', buffer: evidenceBytes });
  await page.getByRole('button', { name: /加锁验电证据\.txt \(\d+字节\)$/ }).waitFor();
  await button('提交复查').click();
  await button('通过并关闭').waitFor();
  await button(/^待复查/).click();
  await button(new RegExp(orderTitle)).click();
  await page.screenshot({ path: path.join(out, 'remediation-queue.png') });
  await page.getByLabel('操作人', { exact: true }).fill('合成复查员');
  await page.getByLabel('操作说明').fill('现场复查通过，证据齐全');
  await button('通过并关闭').click();
  await page.getByRole('heading', { name: orderTitle + ' · 已关闭', exact: true }).waitFor();
  assert.equal(await button(new RegExp(orderTitle)).count(), 0);
  const closed = await call('getRemediation', order.id);
  assert.equal(closed.status, 'closed');
  assert.deepEqual(closed.events.map(e => e.action), ['create', 'start', 'add_evidence', 'submit', 'close']);
  assert.equal(closed.evidence[0].sha256, textHash(evidenceBytes));
  const evidenceRead = await call('readRemediationEvidence', closed.evidence[0].id);
  assert.equal(evidenceRead.sha256, textHash(evidenceBytes));
  assert.equal(Buffer.from(evidenceRead.bytes).toString('utf8'), evidenceBytes.toString('utf8'));
  await page.screenshot({ path: path.join(out, 'remediation-closed.png') });
  await page.getByTitle('切换功能模块').click();
  await button('法规合规智能体检系统').click();
  assert.equal((await call('getArticles', revised.fileId)).find(a => a.id === revised.articles[0].id).isCompliant, false);
  await call('updateRegulationVersionMetadata', { fileId: old.fileId, label: '2022 版', legalStatus: 'superseded', expiresOn: '2026-02-01' });
  await button('合规报告').click();
  await button('生成企业整体报告').click();
  const scope = page.getByRole('dialog', { name: /选择法规依据/ });
  await scope.getByLabel('法规依据日期').fill('2026-03-02');
  assert(await scope.getByRole('checkbox', { name: /2026 版.*建议纳入/ }).isChecked());
  await scope.getByRole('button', { name: '确认范围并继续' }).click();
  await page.waitForFunction(async () => (await window.electronAPI.getReports()).data?.some(row => row.content.includes('法规依据截至日期：2026-03-02')));
  const currentReport = (await call('getReports')).find(row => row.content.includes('法规依据截至日期：2026-03-02'));
  for (const value of ['不合规：1 项', '未判定：2 项', '已关闭', order.id, revised.fileId, textHash(newText)]) assert(currentReport.content.includes(value), value);
  assert(!currentReport.content.includes(old.fileId));
  const currentExport = path.join(userData, '新版整改闭环报告.md');
  await call('exportReport', currentReport.id, currentExport);
  assert.equal(await readFile(currentExport, 'utf8'), currentReport.content);
  await writeFile(path.join(out, '新版整改闭环报告.md'), currentReport.content);
  check('新版条款实际判为不合规、工单队列和复查关闭、按日期出报告保留工单状态和新版依据');

  await button('生成企业整体报告').click();
  await scope.getByLabel('法规依据日期').fill('2025-12-31');
  assert(await scope.getByRole('checkbox', { name: /2022 版.*建议纳入/ }).isChecked());
  assert(!await scope.getByRole('checkbox', { name: /2026 版.*建议排除/ }).isChecked());
  await scope.getByRole('button', { name: '确认范围并继续' }).click();
  await page.waitForFunction(async () => (await window.electronAPI.getReports()).data?.some(row => row.content.includes('法规依据截至日期：2025-12-31')));
  const scopedReport = (await call('getReports')).find(row => row.content.includes('法规依据截至日期：2025-12-31'));
  assert(scopedReport.title.includes('合成版本验收企业'));
  assert(scopedReport.content.includes(old.fileId) && scopedReport.content.includes(textHash(oldText)));
  assert(!scopedReport.content.includes(revised.fileId));
  await call('exportReport', scopedReport.id, path.join(userData, '按日期选版的企业合规报告.md'));
  const exported = await readFile(path.join(userData, '按日期选版的企业合规报告.md'), 'utf8');
  assert.equal(exported, scopedReport.content);
  await writeFile(path.join(out, '按日期选版的企业合规报告.md'), exported);
  await button('生成企业整体报告').click();
  await scope.getByLabel('法规依据日期').fill('2026-03-01');
  assert(await scope.getByRole('checkbox', { name: /2026 版.*建议纳入/ }).isChecked());
  await scope.getByRole('checkbox', { name: /2022 版.*建议排除/ }).check();
  const confirmScope = scope.getByRole('button', { name: '确认范围并继续' });
  assert(await confirmScope.isDisabled());
  await scope.getByLabel(/选用理由/).fill('核对过渡安排，保留旧规程作为本次比较依据。');
  await confirmScope.click();
  await page.waitForFunction(async () => (await window.electronAPI.getReports()).data?.some(row => row.content.includes('法规依据截至日期：2026-03-01')));
  const transitionReport = (await call('getReports')).find(row => row.content.includes('法规依据截至日期：2026-03-01'));
  assert(transitionReport.content.includes('核对过渡安排') && transitionReport.content.includes(old.fileId) && transitionReport.content.includes(revised.fileId));
  assert.equal((await call('getReports')).find(report => report.id === scopedReport.id)?.content, scopedReport.content);
  assert.equal((await call('getReports')).find(row => row.id === historical.id)?.content, historical.content);
  assert.deepEqual(pageErrors, []);
  check('两次历史日期选版方向不同，保留人工并行选择理由；导出保留文件 ID、内容哈希和历史报告');
}

try { await main(); }
catch (error) {
  failure = String(error.stack ?? error);
  process.exitCode = 1;
  console.error(failure);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
} finally {
  if (app) await app.close();
  assert.equal(path.dirname(await realpath(temp)), tempParent);
  assert(path.basename(temp).startsWith('compliancevault-versions-d1-'));
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ pass, pageErrors, failure }, null, 2));
  console.log('EVIDENCE', out);
}
