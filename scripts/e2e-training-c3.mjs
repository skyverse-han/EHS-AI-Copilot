import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const tempBase = await realpath(tmpdir());
const temp = await mkdtemp(path.join(tempBase, 'compliancevault-training-c3-'));
const userData = path.join(temp, 'userData');
const queue = path.join(userData, 'dialogs.json');
const output = path.join(root, 'artifacts', 'training-c3', `e2e-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const title = '动火隔离培训';
const hazard = '动火飞溅点燃可燃物';
const reference = '动火作业前应隔离可燃物并设置现场监护。';
const requests = [];
const replies = [];
const assertions = [];
const pageErrors = [];
let application, page, server, failure;

async function start() {
  application = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(root, 'scripts', 'e2e-entry.cjs')],
    env: {
      ...process.env, NODE_ENV: 'test', COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData, COMPLIANCE_VAULT_E2E_DIALOG_QUEUE: queue,
    },
  });
  page = await application.firstWindow();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  assert.equal(await realpath(await application.evaluate(({app}) => app.getPath('userData'))), await realpath(userData));
  await page.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0);
}

const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
async function chooseModule(name) {
  await page.getByTitle('切换功能模块').click();
  await button(name).click();
}
async function call(name, ...args) {
  const result = await page.evaluate(({name, args}) => window.electronAPI[name](...args), {name, args});
  assert.equal(result?.success, true, `${name}: ${JSON.stringify(result)}`);
  return result.data;
}
async function check(label, condition) {
  const timeout = Date.now() + 12_000;
  while (Date.now() < timeout) {
    if (await condition()) {
      assertions.push(label);
      console.log('PASS', label);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw new Error(label);
}

async function main() {
  await mkdir(userData, { recursive: true });
  await mkdir(output, { recursive: true });
  const destination = path.join(userData, '培训验收材料.zip');
  await writeFile(queue, JSON.stringify({ open: [], message: [], save: [{ canceled: false, filePath: destination }] }));
  server = createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()).messages.at(-1).content);
    const reply = replies.shift();
    if (!reply) return response.writeHead(503).end();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  await start();
  await page.getByPlaceholder('如：XX科技有限公司').fill('合成培训企业');
  await page.locator('#wizard-industry').selectOption('制造业');
  await button('开始使用').click();
  await button(/^导入任务与法规搜索(?: \d+)?$/).waitFor();
  const company = await call('getActiveCompany');
  assert((await realpath(company.dataPath)).startsWith(await realpath(userData) + path.sep));
  await call('saveSettings', {
    apiEnabled: true, apiProvider: 'custom', apiAuthMethod: 'api_key',
    apiBaseUrl: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, apiKey: 'training-c3-e2e-key', apiModel: 'controlled-c3',
  });
  const fileId = randomUUID(), articleId = randomUUID();
  await call('addRegulationFile', {
    id: fileId, fileName: '动火规程.docx', fileType: 'docx', uploadTime: Date.now(), vaultFilePath: '',
    regulationName: '合成动火规程', publishOrg: '测试', publishDate: '2024-01-01', effectiveDate: '2024-02-01', articleCount: 1,
    categoryId: null, categoryConfidence: null, complianceRate: 0, compliantCount: 0, nonCompliantCount: 0,
    unjudgedCount: 1, autoJudgedCount: 0, manualJudgedCount: 0,
  }, [{ id: articleId, regulationFileId: fileId, articleNumber: '第一条', title: '动火隔离',
    content: reference, contentHash: createHash('sha256').update(reference).digest('hex') }]);
  await call('saveRiskCompanyProfile', { id: company.id, name: company.name, industry: company.industry,
    scale: '100人', processDesc: '', specialEquipment: [], chemicals: [], riskTags: [] });
  const [activity] = await call('dpSaveActivities', [{ companyId: company.id, name: '动火检修',
    activityType: 'regular', status: 'confirmed', source: 'manual', sortOrder: 0 }]);
  const [risk] = await call('dpSaveRiskItems', [{ activityId: activity.id, companyId: company.id, hazardSource: hazard,
    accidentType: '火灾', hazardCategory: 'energy', evalMethod: 'lec', lecL: 1, lecE: 2, lecC: 3, lecD: 6,
    riskLevel: 'blue', legalBasis: '[]', aiAdjusted: 0, matrixLikelihood: null, matrixSeverity: null,
    matrixLevel: null, adjustReason: null }]);
  await chooseModule('风险分级管控');
  await button(/^作业活动梳理/).first().click();
  await button(/^危险源辨识与风险评价/).first().click();
  await page.getByLabel('作业活动', { exact: true }).selectOption(String(activity.id));
  await button('发起安全培训').click();
  await page.getByPlaceholder('例如：受限空间作业安全').fill(title);
  replies.push({ objectives: ['能够核对隔离'], knowledgePoints: ['动火隔离'], searchKeywords: ['动火'] });
  await button('开始生成培训材料').click();

  let jobId;
  await check('从风险创建任务并生成需求', async () => {
    const job = (await call('getTrainingJobs')).find(job => job.input.topic === title);
    jobId = job?.id;
    return job?.sourceSnapshot?.id === risk.id && job.stage1Output;
  });
  const job = () => call('getTrainingJob', jobId);
  await button(/继续阶段 2/).click();
  const scope = page.getByRole('dialog', { name: /选择法规依据/ });
  await scope.getByLabel('法规依据日期').fill('2025-12-31');
  await scope.getByRole('button', { name: '确认范围并继续' }).click();
  await check('本地资料保留选版范围并引用真实条款', async () => {
    const sources = (await job()).stage2Output;
    return sources?.regulationScope?.asOf === '2025-12-31' && sources.regulationScope.files[0]?.fileId === fileId
      && sources.regulations.some(r => r.articleId === articleId && r.regulationFileId === fileId && r.summary.includes(reference));
  });
  const outline = { outline: { chapters: ['隔离可燃物', '确认现场监护'].map(name => ({
    title: name, duration: 30, objectives: ['能够执行'], keyPoints: [name], interaction: '现场演示与复盘',
  })) } };
  replies.push(outline);
  await button(/继续阶段 3/).click();
  await check('已保存两章大纲', async () => (await job()).stage3Output?.outline.chapters.length === 2);

  const chapter = (name) => ({ slides: [{ title: name, bullets: ['逐项核对准备情况', '发现异常时停止作业'],
    speakerNote: `${name}：讲师请演示核对方法。`, visualDescription: '' }], interaction: ['演示后复述步骤'], keyMessage: name });
  replies.push(chapter('隔离可燃物'));
  await button(/继续阶段 4/).click();
  await check('第二章请求失败时第一章已持久化', async () => {
    const saved = await job();
    return saved.status === 'failed' && saved.chapterCheckpoints?.[0]?.keyMessage === '隔离可燃物'
      && !saved.chapterCheckpoints?.[1];
  });
  await application.close();
  application = undefined;
  await start();
  if (!await button('新建').isVisible()) await chooseModule('安全培训管理');
  await button(title).click();
  const retryStart = requests.length;
  replies.push(chapter('确认现场监护'));
  await button(/续写|重试/).first().click();
  await check('重启后只生成未保存章节', async () => (await job()).stage4Output?.chapters.length === 2);
  assert.equal(requests.length - retryStart, 1);
  assert(requests.at(-1).includes('确认现场监护'));

  replies.push({ singleChoice: [{ question: '动火前应先做什么？', options: { A: '隔离可燃物', B: '直接点火', C: '取消监护', D: '移走消防器材' },
    answer: 'A', explanation: '先隔离可燃物。' }], multiChoice: [], trueFalse: [], caseAnalysis: [] });
  await button('导出培训包').click();
  await check('完成培训包导出', async () => (await job()).stage5Outputs?.packagePath === destination);
  const exportMessage = '已导出：' + destination;
  const exportAnnouncement = page.getByRole('status').filter({ hasText: exportMessage });
  await exportAnnouncement.waitFor();
  const exportToast = page.getByRole('button', { name: '关闭通知' }).locator('..').filter({ hasText: exportMessage });
  await exportToast.getByRole('button', { name: '关闭通知' }).click();
  await exportToast.waitFor({ state: 'hidden' });
  await exportAnnouncement.waitFor({ state: 'hidden' });
  await copyFile(destination, path.join(output, '培训验收材料.zip'));
  const unpacked = path.join(output, 'package');
  await mkdir(unpacked, { recursive: true });
  await require('extract-zip')(destination, { dir: unpacked });
  const slides = path.join(output, 'pptx-xml');
  await mkdir(slides, { recursive: true });
  await require('extract-zip')(path.join(unpacked, '课件.pptx'), { dir: slides });
  assert.match(await readFile(path.join(slides, 'ppt', 'slides', 'slide1.xml'), 'utf8'), /<a:t>动火隔离培训<\/a:t>/);
  const notesPath = path.join(slides, 'ppt', 'notesSlides');
  const notes = await Promise.all((await readdir(notesPath)).filter(name => /^notesSlide\d+\.xml$/.test(name))
    .map(name => readFile(path.join(notesPath, name), 'utf8')));
  assert(notes.some(xml => xml.includes('讲师请演示核对方法')));
  const script = await readFile(path.join(unpacked, '讲稿.md'), 'utf8');
  assert.match(script, /讲师请演示核对方法/);
  assert(script.includes('法规依据日期：2025\\-12\\-31'));
  assert.equal(JSON.parse(await readFile(path.join(unpacked, '题库.json'), 'utf8')).singleChoice[0].answer, 'A');
  assert.deepEqual(pageErrors, []);
  await page.screenshot({ path: path.join(output, 'completed.png') });

  const complete = await job();
  const revised = structuredClone(complete.stage3Output);
  revised.outline.chapters[0].title = '重新核对可燃物隔离';
  await call('updateTrainingJob', jobId, { expectedOutlineRevision: complete.outlineRevision,
    stage: 3, status: 'paused', stage3Output: revised });
  await check('修改大纲后不再引用旧章节和导出包', async () => {
    const saved = await job();
    return saved.outlineRevision === complete.outlineRevision + 1 && !saved.stage4Output && !saved.stage5Outputs
      && !Object.keys(saved.chapterCheckpoints ?? {}).length;
  });
}

try {
  await main();
} catch (error) {
  failure = String(error.stack ?? error);
  console.error(failure);
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (application) await application.close();
  assert.equal(path.dirname(await realpath(temp)), tempBase);
  assert(path.basename(temp).startsWith('compliancevault-training-c3-'));
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  await assert.rejects(access(temp));
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ assertions, requests: requests.length, pageErrors, failure }, null, 2));
  console.log('EVIDENCE', output);
}
