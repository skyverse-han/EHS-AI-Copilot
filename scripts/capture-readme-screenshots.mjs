import { mkdir, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const userData = await mkdtemp(path.join(os.tmpdir(), 'ehs-readme-shot-'));
const out = path.join(root, 'docs', 'screenshots');
await mkdir(out, { recursive: true });

const app = await electron.launch({
  executablePath: require('electron'),
  args: [`--user-data-dir=${userData}`, root],
  env: { ...process.env, COMPLIANCE_VAULT_TEST_MODE: '' },
});
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });

async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: path.join(out, name), animations: 'disabled' });
  console.log('shot', name);
}

try {
  console.log('url', page.url());
  console.log('text', (await page.locator('body').innerText()).slice(0, 500));
  await page.getByPlaceholder('如：XX科技有限公司').fill('演练企业');
  await page.getByLabel('所属行业').selectOption('制造业');
  await button('开始使用').click();
  await page.getByTitle('切换功能模块').waitFor();
  await shot('workspace-zh.png');

  await page.getByTitle('设置', { exact: true }).click();
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor();
  await shot('settings-language-zh.png');
  await button('English').click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  await shot('settings-language-en.png');
  await button('Cancel').click();

  await page.getByTitle('Switch module').or(page.getByTitle('切换功能模块')).click();
  await shot('modules-en.png');
  await button(/Hazardous work permits|危险作业许可/).click();
  await button(/Work type|作业类型/).click();
  await page.getByText(/Hot work|动火作业/).first().waitFor();
  await shot('permit-types-en.png');

  await page.getByTitle('Switch module').or(page.getByTitle('切换功能模块')).click();
  await button(/Safety training|安全培训/).click();
  await page.getByRole('heading', { name: /Safety training content|安全培训内容生成器/ }).waitFor();
  await shot('training-en.png');

  await page.getByTitle('Switch module').or(page.getByTitle('切换功能模块')).click();
  await button(/Risk classification|风险分级/).click();
  await page.getByRole('heading', { name: /Company profile|企业信息录入/ }).first().waitFor();
  await shot('risk-en.png');

  await page.getByTitle('Settings', { exact: true }).or(page.getByTitle('设置', { exact: true })).click();
  await button('简体中文').click();
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor();
  await button('取消').click();
  await page.getByTitle('切换功能模块').click();
  await button('危险作业许可管理').click();
  await button('作业类型').click();
  await page.getByText('动火作业', { exact: true }).first().waitFor();
  await shot('permit-types-zh.png');
  await page.getByTitle('切换功能模块').click();
  await button('安全培训管理').click();
  await page.getByRole('heading', { name: '安全培训内容生成器' }).waitFor();
  await shot('training-zh.png');
  await page.getByTitle('切换功能模块').click();
  await button('法规合规智能体检系统').click();
  await shot('workspace-zh.png');
  console.log('done', out);
} finally {
  await app.close();
}
