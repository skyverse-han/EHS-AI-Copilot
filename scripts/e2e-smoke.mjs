import { _electron as electron } from 'playwright';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const projectRoot = path.resolve(import.meta.dirname, '..');
const appEntry = path.resolve(projectRoot, 'scripts/e2e-entry.cjs');
const appBundle = path.resolve(projectRoot, 'dist/main.js');

async function assertBuilt() {
  for (const file of [appEntry, appBundle]) {
    try {
      await access(file, constants.R_OK);
    } catch {
      throw new Error(`E2E 入口或构建产物不存在，请先运行 npm run build:app: ${file}`);
    }
  }
}

await assertBuilt();

const tempUserData = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-e2e-'));
const tempRelativePath = path.relative(path.resolve(os.tmpdir()), path.resolve(tempUserData));
if (!tempRelativePath || tempRelativePath === '..' || tempRelativePath.startsWith(`..${path.sep}`) || path.isAbsolute(tempRelativePath)) {
  throw new Error(`E2E userData must be a dedicated child of the OS temp directory: ${tempUserData}`);
}
let app;

try {
  app = await electron.launch({
    executablePath: electronExecutable,
    args: [appEntry],
    env: {
      ...process.env,
      COMPLIANCE_VAULT_TEST_MODE: '1',
      COMPLIANCE_VAULT_TEST_USER_DATA: tempUserData,
      NODE_ENV: 'test',
    },
    timeout: 30_000,
  });

  const actualUserData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  if (path.resolve(actualUserData) !== path.resolve(tempUserData)) {
    throw new Error(`E2E userData mismatch: expected ${tempUserData}, got ${actualUserData}`);
  }

  const testMode = await app.evaluate(() => process.env.COMPLIANCE_VAULT_TEST_MODE);
  if (testMode !== '1') {
    throw new Error(`E2E test mode mismatch: expected 1, got ${testMode}`);
  }

  const window = await app.firstWindow({ timeout: 30_000 });
  const pageErrors = [];
  window.on('pageerror', error => pageErrors.push(error.message));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(() => {
    const root = document.querySelector('#root');
    return !!root && root.childElementCount > 0;
  }, undefined, { timeout: 30_000 });

  const sessionResult = await window.evaluate(async () => {
    if (!window.electronAPI?.getCompanySession) return null;
    return window.electronAPI.getCompanySession();
  });
  if (!sessionResult?.success || !sessionResult.data
      || !(sessionResult.data.companyId === null || typeof sessionResult.data.companyId === 'string')
      || !Number.isInteger(sessionResult.data.revision)) {
    throw new Error(`Renderer could not read a valid company session: ${JSON.stringify(sessionResult)}`);
  }

  const visibleWizard = await window.locator('#root h1').filter({ hasText: '欢迎使用' }).isVisible().catch(() => false);
  const visibleBusinessUI = await window.locator('#root .h-screen.w-screen').isVisible().catch(() => false);
  if (!visibleWizard && !visibleBusinessUI) {
    throw new Error('Renderer mounted no visible company setup wizard or business UI');
  }

  const rendererAssets = await window.evaluate(() => ({
    stylesheets: Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .map(link => link.href),
    scripts: Array.from(document.querySelectorAll('script[type="module"]'))
      .map(script => script.src),
    rootText: document.querySelector('#root')?.textContent?.trim() || '',
  }));
  if (!rendererAssets.stylesheets.some(url => url.includes('/assets/'))
      || !rendererAssets.scripts.some(url => url.includes('/assets/'))
      || !rendererAssets.rootText) {
    throw new Error(`Built renderer assets or visible content did not load: ${JSON.stringify(rendererAssets)}`);
  }
  if (pageErrors.length) throw new Error(`Renderer page errors: ${pageErrors.join(' | ')}`);

  console.log(`E2E smoke passed: userData=${actualUserData}, companyId=${sessionResult.data.companyId ?? '(none)'}, visibleUI=${visibleWizard ? 'CompanySetupWizard' : 'business UI'}, stylesheets=${rendererAssets.stylesheets.length}, scripts=${rendererAssets.scripts.length}, pageErrors=0`);
} finally {
  if (app) await app.close();
  await rm(tempUserData, { recursive: true, force: true });
}
