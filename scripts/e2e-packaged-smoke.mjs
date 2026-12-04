import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, '..');
const packagedRoot = path.join(projectRoot, 'dist', 'win-unpacked');
const exePath = path.resolve(process.argv[2] || path.join(packagedRoot, 'EHS management system.exe'));
const artifactsRoot = path.join(projectRoot, 'artifacts', 'ab-final-validation');
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const evidenceDir = path.join(artifactsRoot, `packaged-${runId}`);
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-packaged-'));
const userData = path.join(tempRoot, 'userData');
const checks = [];
let app;
let page;
let failureScreenshot = null;
let modelResult = null;
let pageErrors = [];
let networkProbeServer;
let networkProbeRequests = 0;
let offlineProbeResult = null;

function assertChild(parent, candidate, label) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  assert(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `${label} must be a dedicated child of ${parent}: ${candidate}`);
}

function record(name, details = '') {
  checks.push({ name, details, at: new Date().toISOString() });
  console.log(`PASS ${name}${details ? ` — ${details}` : ''}`);
}

async function main() {
  assert.equal(process.platform, 'win32', 'This packaged smoke is scoped to Windows only');
  assertChild(packagedRoot, exePath, 'packaged executable');
  assert(exePath.toLowerCase().endsWith('.exe'), `Expected a Windows executable: ${exePath}`);
  await access(exePath, constants.R_OK);
  assertChild(os.tmpdir(), tempRoot, 'packaged smoke temp root');
  assertChild(tempRoot, userData, 'packaged userData');
  await mkdir(userData, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(tempRoot, 'TEST-ONLY.txt'), 'Isolated packaged smoke profile.\n');
  record('unpacked Windows executable selected', exePath);

  networkProbeServer = createServer((_request, response) => {
    networkProbeRequests += 1;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>loopback-online</title><body>loopback-online</body>');
  });
  await new Promise((resolve, reject) => {
    networkProbeServer.once('error', reject);
    networkProbeServer.listen(0, '127.0.0.1', resolve);
  });
  const probeAddress = networkProbeServer.address();
  assert(probeAddress && typeof probeAddress !== 'string', 'Local offline probe did not bind to a loopback port');
  const networkProbeUrl = `http://127.0.0.1:${probeAddress.port}/offline-check`;

  app = await electron.launch({
    executablePath: exePath,
    args: [],
    env: {
      ...process.env,
      COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: userData,
      NODE_ENV: 'test',
    },
    timeout: 60_000,
  });

  page = await app.firstWindow({ timeout: 60_000 });
  pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const probePagePromise = new Promise(resolve => app.once('window', resolve));
  await app.evaluate(async ({ BrowserWindow }, url) => {
    const probeWindow = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    await probeWindow.loadURL(url);
    return true;
  }, networkProbeUrl);
  const probePage = await probePagePromise;
  const onlineProbe = await probePage.locator('body').innerText();
  assert.equal(onlineProbe, 'loopback-online', 'Loopback page did not load before offline emulation');
  await probePage.waitForLoadState('networkidle');
  const onlineRequestCount = networkProbeRequests;
  assert(onlineRequestCount >= 1, 'Loopback probe server did not receive the online page request');
  await page.context().setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  try {
    await probePage.reload({ waitUntil: 'domcontentloaded', timeout: 5_000 });
    offlineProbeResult = { blocked: false, error: null, requestCount: networkProbeRequests };
  } catch (error) {
    offlineProbeResult = { blocked: true, error: error?.message || String(error), requestCount: networkProbeRequests };
  }
  await probePage.close();
  assert.equal(offlineProbeResult.blocked, true, `Network remained available after offline emulation: ${JSON.stringify(offlineProbeResult)}`);
  assert.match(offlineProbeResult.error, /ERR_INTERNET_DISCONNECTED/i,
    `Offline probe did not fail with Chromium's network-disconnected error: ${JSON.stringify(offlineProbeResult)}`);
  assert.equal(networkProbeRequests, onlineRequestCount,
    `The loopback server received a request after offline emulation: before=${onlineRequestCount}; after=${networkProbeRequests}`);
  await page.waitForFunction(() => (document.querySelector('#root')?.childElementCount || 0) > 0, undefined, { timeout: 60_000 });

  const runtime = await app.evaluate(({ app: electronApp }) => ({
    isPackaged: electronApp.isPackaged,
    userData: electronApp.getPath('userData'),
    testMode: process.env.COMPLIANCE_VAULT_TEST_MODE,
    resourcesPath: process.resourcesPath,
    appPath: electronApp.getAppPath(),
    electronVersion: process.versions.electron,
    arch: process.arch,
    nodeVersion: process.versions.node,
    modulesAbi: process.versions.modules,
    napiVersion: process.versions.napi,
  }));
  assert.equal(runtime.isPackaged, true, 'The launched application is not packaged');
  assert.equal(path.resolve(runtime.userData), path.resolve(userData), 'Packaged app did not use the exact isolated userData path');
  assert.equal(runtime.testMode, '1', 'Packaged app did not receive the isolated test mode');
  assertChild(os.tmpdir(), runtime.userData, 'actual packaged userData');
  record('packaged app test mode 与精确 temp userData', `electron=${runtime.electronVersion}; userData=${runtime.userData}`);

  const renderer = await page.evaluate(() => ({
    url: location.href,
    styles: [...document.querySelectorAll('link[rel="stylesheet"]')].map(item => item.href),
    scripts: [...document.querySelectorAll('script[type="module"]')].map(item => item.src),
    rootText: document.querySelector('#root')?.textContent?.trim() || '',
    heading: document.querySelector('#root h1')?.textContent?.trim() || '',
  }));
  assert(renderer.url.startsWith('file:'), `Packaged renderer did not load from file://: ${renderer.url}`);
  assert(renderer.styles.some(url => url.startsWith('file:') && url.includes('/assets/')), 'Packaged stylesheet asset was not loaded locally');
  assert(renderer.scripts.some(url => url.startsWith('file:') && url.includes('/assets/')), 'Packaged JavaScript asset was not loaded locally');
  assert(renderer.rootText, 'Packaged renderer mounted no visible UI');
  assert.match(renderer.heading, /欢迎使用/);
  await page.screenshot({ path: path.join(evidenceDir, 'packaged-first-run.png'), fullPage: false });
  record('packaged renderer 断网重载与本地 assets', `loopback reachable before offline; blocked afterward (${offlineProbeResult.error}); file:// UI visible; ${renderer.styles.length} stylesheet(s), ${renderer.scripts.length} script(s)`);

  const sessionResult = await page.evaluate(async () => window.electronAPI.getCompanySession());
  assert.equal(sessionResult?.success, true, 'Packaged renderer could not read its company session');
  assert.equal(sessionResult.data?.companyId, null, 'Fresh packaged smoke profile unexpectedly contains a company');
  record('packaged 首启从全新 userData 开始', 'no company exists before first-use wizard submission');

  await page.getByPlaceholder('如：XX科技有限公司').fill('打包烟测隔离企业');
  await page.locator('#wizard-industry').selectOption('制造业');
  await page.getByRole('button', { name: '开始使用', exact: true }).click();
  await page.getByRole('button', { name: /^导入任务与法规搜索(?:\s+\d+)?$/ }).waitFor({ state: 'visible', timeout: 30_000 });
  const initialized = await page.evaluate(async () => {
    const [session, config, files] = await Promise.all([
      window.electronAPI.getCompanySession(),
      window.electronAPI.getCompanyConfig(),
      window.electronAPI.getRegulationFiles(),
    ]);
    const active = config?.success
      ? config.data?.companies?.find(company => company.id === session?.data?.companyId)
      : null;
    return { session, config, files, active };
  });
  assert.equal(initialized.session?.success, true);
  assert(initialized.session.data?.companyId, 'Packaged first-use wizard did not activate its isolated company');
  assert.equal(initialized.config?.success, true);
  assert(initialized.active?.dataPath, 'Packaged test company has no configured data path');
  assertChild(tempRoot, initialized.active.dataPath, 'packaged company data path');
  assert.equal(initialized.files?.success, true, `Packaged SQLite-backed regulation read failed: ${JSON.stringify(initialized.files)}`);
  assert.deepEqual(initialized.files.data, [], 'Fresh packaged company unexpectedly contains regulations');
  await access(path.join(initialized.active.dataPath, 'compliance-vault.db'), constants.R_OK);
  record('packaged 首启建库后数据库可读', `company=${initialized.session.data.companyId}; DB is inside isolated temp userData`);

  modelResult = await page.evaluate(async () => window.electronAPI.getModelStatus()) ?? null;
  assert.equal(modelResult?.success, true, `Packaged model status IPC failed: ${JSON.stringify(modelResult)}`);
  assert.equal(modelResult.data?.ready, false, 'The unpaired ONNX model was incorrectly reported as ready');
  assert(/tokenizer|关键词|向量|embedding/i.test(modelResult.data?.reason || ''),
    `Missing-tokenizer reason was not explicit: ${JSON.stringify(modelResult.data)}`);
  const modelAsset = path.join(runtime.resourcesPath, 'models', 'all-MiniLM-L6-v2', 'model.onnx');
  const modelAssetExists = await stat(modelAsset).then(info => info.isFile(), error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  record('可选模型资产与 embedding 能力', `model.onnx=${modelAssetExists ? '存在' : '未分发'}; ${modelResult.data.reason}`);

  const native = await app.evaluate(({ app: electronApp }) => {
    const mainModule = typeof module !== 'undefined' ? module : process.mainModule;
    const directRequire = typeof require === 'function' ? require : mainModule?.require?.bind(mainModule);
    if (!directRequire) {
      throw new Error(`Electron main module loader unavailable: require=${typeof require}, module=${typeof module}, mainModule=${typeof process.mainModule}`);
    }
    const pathApi = directRequire('node:path');
    const mainRequire = directRequire('node:module').createRequire(pathApi.join(electronApp.getAppPath(), 'package.json'));
    const Database = mainRequire('better-sqlite3');
    const db = new Database(':memory:');
    const sqliteQuery = db.prepare('select 1 as ok').get().ok;
    db.close();
    const onnx = mainRequire('onnxruntime-node');
    const fs = directRequire('node:fs');
    const onnxPackage = mainRequire.resolve('onnxruntime-node/package.json');
    const onnxBinRoot = pathApi.join(pathApi.dirname(onnxPackage), 'bin');
    const onnxBinaryTargets = fs.readdirSync(onnxBinRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .flatMap(abi => {
        const abiPath = pathApi.join(onnxBinRoot, abi.name);
        return fs.readdirSync(abiPath, { withFileTypes: true })
          .filter(entry => entry.isDirectory())
          .flatMap(platform => fs.readdirSync(pathApi.join(abiPath, platform.name), { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(arch => `${platform.name}/${arch.name}`));
      });
    return {
      sqliteQuery,
      betterSqliteEntry: mainRequire.resolve('better-sqlite3'),
      betterSqliteVersion: mainRequire('better-sqlite3/package.json').version,
      onnxExports: Object.keys(onnx).length,
      onnxEntry: mainRequire.resolve('onnxruntime-node'),
      onnxVersion: mainRequire('onnxruntime-node/package.json').version,
      onnxBinaryTargets,
      includesNestedPackage: fs.existsSync(pathApi.join(electronApp.getAppPath(), 'dist', 'win-unpacked')),
      archiveRoot: fs.readdirSync(electronApp.getAppPath()).sort(),
    };
  });
  assert.equal(native.sqliteQuery, 1, 'Packaged better-sqlite3 native query failed');
  assert.equal(native.includesNestedPackage, false, '解包版输出被重复收录到 app.asar');
  assert.deepEqual(native.archiveRoot, ['dist', 'node_modules', 'package.json'], '应用包中出现了额外的工作区文件');
  assert(native.onnxExports > 0, 'Packaged onnxruntime-node failed to load');
  assert(native.betterSqliteEntry.toLowerCase().includes('app.asar'), `SQLite resolved outside packaged app: ${native.betterSqliteEntry}`);
  assert(native.onnxEntry.toLowerCase().includes('app.asar'), `ONNX resolved outside packaged app: ${native.onnxEntry}`);
  assert.deepEqual([...new Set(native.onnxBinaryTargets)], [`win32/${runtime.arch}`],
    'Packaged ONNX binaries must match the Windows target architecture');
  record('packaged main process native 模块实际加载', `SQLite ${native.betterSqliteVersion} SELECT 1; ONNX ${native.onnxVersion}, exports=${native.onnxExports}; ABI=${runtime.modulesAbi}`);

  assert.deepEqual(pageErrors, [], `Packaged renderer emitted page errors: ${pageErrors.join(' | ')}`);
  const summary = {
    runId,
    result: 'passed',
    executable: exePath,
    isolatedUserData: userData,
    runtime,
    renderer,
    model: { asset: modelAsset, assetExists: modelAssetExists, status: modelResult.data },
    native,
    offlineNetworkEmulation: { verified: true, onlineProbe, blockedLoopbackFetch: offlineProbeResult },
    counts: { passed: checks.length, failures: 0 },
    checks,
    modelResult,
    rendererErrors: pageErrors,
    limits: [
      'Windows unpacked application only; macOS/Linux packaging was not run.',
      'A company was created only inside the isolated temp userData to initialize SQLite; a loopback-only page verified offline emulation; no paid provider was contacted.',
    ],
  };
  await writeFile(path.join(evidenceDir, 'packaged-smoke-results.json'), JSON.stringify(summary, null, 2));
  console.log(`Packaged Windows smoke passed: ${checks.length} checkpoints; evidence=${evidenceDir}`);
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
    executable: exePath,
    userData: '<os.tmpdir>/compliancevault-packaged-* (removed after run)',
    checks,
    modelResult,
    rendererErrors: pageErrors,
    offlineNetworkEmulation: offlineProbeResult,
    failureScreenshot: failureScreenshot ? path.relative(projectRoot, failureScreenshot) : null,
    errors: [error?.stack || String(error)],
  };
  await mkdir(evidenceDir, { recursive: true }).catch(() => undefined);
  await writeFile(path.join(evidenceDir, 'packaged-smoke-results.json'), JSON.stringify(summary, null, 2)).catch(() => undefined);
  console.error(`Packaged Windows smoke failed; evidence=${evidenceDir}`);
  console.error(error?.stack || error);
  process.exitCode = 1;
} finally {
  try { if (app) await app.close(); } catch (error) { console.error('Packaged Electron close failed:', error); }
  if (networkProbeServer?.listening) {
    await new Promise(resolve => networkProbeServer.close(() => resolve()));
  }
  assertChild(os.tmpdir(), tempRoot, 'packaged smoke cleanup root');
  await rm(tempRoot, { recursive: true, force: true });
  console.log(`isolated packaged temp root removed=${tempRoot}`);
}
