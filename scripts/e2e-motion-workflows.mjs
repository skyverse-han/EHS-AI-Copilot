import assert from 'node:assert/strict';

const exactButton = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });

export async function openLongReport(page) {
  const report = await page.evaluate(async () => {
    const files = await window.electronAPI.getRegulationFiles();
    if (!files.success) throw new Error(files.error);
    const result = await window.electronAPI.generateReport('single', files.data[0].id);
    if (!result.success) throw new Error(result.error);
    return { title: result.data.title, characters: result.data.content.length };
  });
  assert(report.characters > 100000, '报告样本应包含完整长文');
  await exactButton(page, '合规报告').click();
  await page.getByTitle(report.title, { exact: true }).click();
  await page.locator('.report-document').waitFor();
  return report.characters;
}

export async function verifyWorkflows(page, activate, { width, reducedMotion }) {
  const main = page.getByRole('main', { name: '工作区' });
  const button = (name, scope = page) => exactButton(scope, name);
  const compact = width < 1100;
  async function nav() {
    if (compact && await button('导航').getAttribute('aria-pressed') !== 'true') await activate(button('导航'));
  }
  async function work() {
    if (compact && await button('工作区').getAttribute('aria-pressed') !== 'true') await activate(button('工作区'));
  }
  async function choose(name) {
    await nav();
    await activate(page.getByTitle('切换功能模块'));
    await activate(button(name));
    await work();
  }
  async function visibleResult(locator) {
    await locator.waitFor({ state: 'visible' });
    assert(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '工作区横向溢出');
    if (reducedMotion === 'reduce') {
      const running = await main.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
      assert.equal(running, 0, '减少动态效果下业务内容仍在播放');
    }
  }

  await choose('风险分级管控');
  await activate(button('检查与整改', main));
  await activate(button(/^待复查（/, main));
  await visibleResult(main.getByText('暂无待复查工单', { exact: true }));
  await activate(button('返回风险步骤', main));
  await visibleResult(main.getByPlaceholder('请输入企业名称'));

  await choose('危险作业许可管理');
  await nav();
  await activate(button('作业类型'));
  await page.getByText('动火作业', { exact: true }).first().waitFor();
  await activate(button('作业申请', page));
  if (!(await main.getByRole('button', { name: '基本信息', includeHidden: true }).count())) {
    await activate(button(/新建作业申请/));
  }
  await work();
  await activate(button('审核信息', main));
  await visibleResult(main.getByText('暂无流转记录', { exact: true }));
  await activate(button('基本信息', main));
  await visibleResult(main.getByPlaceholder('请输入作业地点'));

  await choose('安全培训管理');
  const option = button('消防安全与应急疏散', main);
  await activate(option);
  assert.equal(await main.getByPlaceholder('例如：受限空间作业安全').inputValue(), '消防安全与应急疏散');
  assert.equal(await option.getAttribute('aria-pressed'), 'true');
  await visibleResult(option);
  await choose('法规合规智能体检系统');
  return ['风险步骤与整改队列筛选', '作业许可选项与审批历史', '培训主题选择与草稿'];
}
