import assert from 'node:assert/strict';

const activeMotion = '[data-panel-motion]';

async function captureToggle(button) {
  return button.evaluate(async toggle => {
    const side = document.getElementById(toggle.getAttribute('aria-controls')).parentElement;
    const work = document.getElementById('workspace-content');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const state = () => ({
      width: side.getBoundingClientRect().width,
      contentWidth: work.getBoundingClientRect().width,
      moving: side.hasAttribute('data-panel-motion'),
      visible: getComputedStyle(side).visibility === 'visible',
      inert: side.inert,
    });
    const before = state();
    const frames = [];
    let previous = await frame();
    toggle.click();
    for (let i = 0; i < 80; i++) {
      const now = await frame();
      frames.push({ ...state(), delta: now - previous });
      previous = now;
      if (!frames.at(-1).moving) break;
    }
    const after = state();
    const low = Math.min(before.width, after.width) + 2;
    const high = Math.max(before.width, after.width) - 2;
    const inBetween = frames.filter(item => item.width > low && item.width < high);
    const movingFrames = frames.filter(item => item.moving);
    const opticalWidths = frames.map(item => +item.width.toFixed(1));
    return {
      before, after, opticalWidths,
      distinctIntermediateWidths: new Set(inBetween.map(item => Math.round(item.width))).size,
      pinnedCenterWidths: [...new Set(movingFrames.map(item => item.contentWidth))],
      inBetweenVisible: inBetween.every(item => item.visible),
      inBetweenInert: inBetween.every(item => item.inert),
      frameDeltasMs: frames.map(item => +item.delta.toFixed(2)),
    };
  });
}

export async function verifyPanels(page) {
  const left = page.locator('[data-workspace-toggle="left"]');
  const right = page.locator('[data-workspace-toggle="right"]');
  const leftPanel = page.locator('.workspace-side').first();
  const handle = page.locator('#workspace-resize-left');
  const evidence = {};
  const width = async () => (await leftPanel.boundingBox()).width;
  const settle = () => page.waitForFunction(selector => !document.querySelector(selector), activeMotion);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await right.waitFor();
  const keywords = page.getByTitle('管理引力关键词');
  const draft = page.getByPlaceholder('输入新关键词...');
  await keywords.click();
  await draft.fill('保留未提交关键词');
  const scroll = await page.locator('[data-index]').first().evaluateHandle(row => {
    let scroller = row.parentElement;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) throw new Error('工作区长列表没有可滚动容器');
    return scroller;
  });
  const startingScroll = await scroll.evaluate(scroller => {
    const previous = scroller.scrollTop;
    scroller.scrollTop = 1200;
    return previous;
  });
  const listPosition = () => scroll.evaluate(async scroller => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const y = scroller.getBoundingClientRect().top;
    const row = [...scroller.querySelectorAll('[data-index]')].find(item => item.getBoundingClientRect().bottom > y + 1);
    return { index: Number(row?.dataset.index), article: row?.querySelector('.article-row-content')?.innerText.split('\n')[0],
      offset: row?.getBoundingClientRect().top - y, scrollTop: scroller.scrollTop };
  });
  const positionBefore = await listPosition();
  for (const [side, button] of [['left', left], ['right', right]]) {
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    const collapse = await captureToggle(button);
    const expand = await captureToggle(button);
    assert.equal(collapse.after.width, 0);
    assert(Math.abs(expand.after.width - collapse.before.width) < 1, `${side} 展开宽度未恢复 ${JSON.stringify({ collapse, expand })}`);
    assert(collapse.inBetweenInert, `${side} 收起中仍可交互`);
    for (const sample of [collapse, expand]) {
      assert(sample.distinctIntermediateWidths >= 2, `${side} 缺少连续栏宽变化 ${JSON.stringify(sample)}`);
      assert(sample.inBetweenVisible, `${side} 过渡中内容提前隐藏`);
      assert.equal(sample.pinnedCenterWidths.length, 1, `${side} 过渡过程中工作区正文宽度发生变化`);
    }
    evidence[side] = { collapse, expand };
  }
  const positionAfter = await listPosition();
  assert.equal(positionAfter.article, positionBefore.article, `收展后列表首条变化 ${JSON.stringify({ positionBefore, positionAfter })}`);
  assert(Math.abs(positionAfter.offset - positionBefore.offset) < 2, `收展后列表位置变化 ${JSON.stringify({ positionBefore, positionAfter })}`);
  assert.equal(await draft.inputValue(), '保留未提交关键词');
  evidence.retained = { positionBefore, positionAfter, keywordDraft: true };
  await draft.clear();
  await keywords.click();
  await draft.waitFor({ state: 'hidden' });
  const viewport = await scroll.boundingBox();
  assert(viewport);
  await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await left.evaluate(async toggle => {
    toggle.click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    for (const panel of document.querySelectorAll('[data-panel-motion]')) {
      for (const animation of panel.getAnimations()) animation.pause();
    }
  });
  try {
    assert(await page.locator(activeMotion).count(), '滚轮测试需要处于收展期间');
    const scrollBeforeWheel = await scroll.evaluate(scroller => scroller.scrollTop);
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(({ scroller, previous }) => scroller.scrollTop > previous + 200,
      { scroller: scroll, previous: scrollBeforeWheel });
  } finally {
    await page.evaluate(() => {
      for (const panel of document.querySelectorAll('[data-panel-motion]')) {
        for (const animation of panel.getAnimations()) animation.play();
      }
    });
  }
  await settle();
  await left.click();
  await settle();
  const afterWheel = await listPosition();
  assert(afterWheel.index > positionAfter.index, `收展结束时覆盖了主动滚动 ${JSON.stringify({ positionAfter, afterWheel })}`);
  evidence.retained.afterWheel = afterWheel;
  await scroll.evaluate((scroller, position) => { scroller.scrollTop = position; }, startingScroll);
  await scroll.dispose();

  for (const [side, button, shortcut, control] of [
    ['left', left, 'Control+b', page.getByTitle('切换功能模块').first()],
    ['right', right, 'Control+Shift+b', page.locator('#workspace-details button').first()],
  ]) {
    await control.focus();
    assert(await control.evaluate(el => el === document.activeElement), `${side} 焦点准备失败`);
    await page.keyboard.press(shortcut);
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    assert(await button.evaluate(el => el === document.activeElement), `${side} 收起后焦点未归还`);
    await page.keyboard.press(shortcut);
    await settle();
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
  }
  evidence.shortcutFocus = true;

  const documents = page.getByRole('dialog', { name: '文档导入与法规检索' });
  await page.getByRole('button', { name: /^导入任务与法规搜索(?:\s+\d+)?$/ }).click();
  await documents.waitFor();
  // 把焦点放在模态框外，验证拦截依据是模态状态，而非键盘事件来自哪个节点。
  await left.focus();
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+Shift+b');
  await page.keyboard.press('Control+,');
  assert.equal(await left.getAttribute('aria-expanded'), 'true');
  assert.equal(await right.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.getByRole('dialog', { name: '设置', exact: true }).count(), 0);
  await documents.getByRole('button', { name: '关闭文档工作区' }).click();
  await documents.waitFor({ state: 'hidden' });
  evidence.modalShortcutsBlocked = true;

  const reversal = await left.evaluate(async toggle => {
    const panel = document.getElementById(toggle.getAttribute('aria-controls')).parentElement;
    const width = () => panel.getBoundingClientRect().width;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const initial = width();
    toggle.click();
    await frame();
    // 固定在真实动画的中间帧，精确验证反向起点，避免机器负载影响取样时刻。
    for (const animation of [...panel.parentElement.children].flatMap(el => el.getAnimations())) {
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration / 2;
    }
    const middle = width();
    toggle.click();
    await Promise.resolve();
    const restarted = width();
    for (let i = 0; i < 80 && panel.hasAttribute('data-panel-motion'); i++) await frame();
    return { initial, middle, restarted, final: width() };
  });
  assert(reversal.middle > 2 && reversal.middle < reversal.initial - 2);
  assert(Math.abs(reversal.middle - reversal.restarted) < 3, `反向时发生跳动 ${JSON.stringify(reversal)}`);
  assert(Math.abs(reversal.initial - reversal.final) < 1);
  evidence.reversal = reversal;

  const baseline = await width();
  await left.click();
  await settle();
  async function pauseExpansion(progress = 0.5) {
    await left.evaluate(async (toggle, progress) => {
      const panel = document.getElementById(toggle.getAttribute('aria-controls')).parentElement;
      toggle.click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      for (const animation of [...panel.parentElement.children].flatMap(el => el.getAnimations())) {
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration * progress;
      }
      if (!panel.hasAttribute('data-panel-motion')) throw new Error('侧栏入场尚未启动');
    }, progress);
  }
  await pauseExpansion();
  const box = await handle.boundingBox();
  assert(box && box.height > 200);
  const grabbedWidth = await width();
  assert(grabbedWidth > baseline * 0.7 && grabbedWidth < baseline - 5, '拖动接管应发生在最小宽度以上的中间帧');
  const x = box.x + box.width + 2;
  const y = box.y + box.height * 0.3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await settle();
    const pointerDownWidth = await width();
    assert(Math.abs(pointerDownWidth - grabbedWidth) < 1.5, '手柄在按下瞬间跳离鼠标');
    const dragWidths = [];
    for (const dx of [25, 50, 20, Math.round(baseline - grabbedWidth)]) {
      await page.mouse.move(x + dx, y);
      await page.waitForFunction(({ start, dx }) => {
        const panel = document.getElementById('workspace-navigation').parentElement;
        return !panel.hasAttribute('data-panel-motion') && Math.abs(panel.getBoundingClientRect().width - start - dx) < 3;
      }, { start: grabbedWidth, dx }, { timeout: 1500 });
      dragWidths.push(await width());
    }
    evidence.drag = { grabbedWidth, pointerDownWidth, dragWidths };
  } finally {
    await page.mouse.up();
  }

  await handle.focus();
  await page.keyboard.press('ArrowRight');
  assert(await width() > baseline + 20);
  assert.equal(await page.locator(activeMotion).count(), 0);
  await page.keyboard.press('ArrowLeft');
  assert(Math.abs(await width() - baseline) < 3);
  evidence.keyboardResize = true;

  await left.click();
  await settle();
  // 低于库的最小宽度时沿用库的中点吸附，避免把视觉中间值持久化为非法栏宽。
  for (const [progress, expected] of [[0.05, 0], [0.2, baseline * 0.7]]) {
    await pauseExpansion(progress);
    const grabbed = await width();
    assert(grabbed > 0 && grabbed < baseline * 0.7);
    assert.equal(grabbed < baseline * 0.35, expected === 0);
    const bounds = await handle.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.3);
    await page.mouse.down();
    try {
      await settle();
      const snapped = await width();
      assert(Math.abs(snapped - expected) < 3, `低于最小宽度时吸附异常 ${JSON.stringify({ grabbed, snapped, expected })}`);
      (evidence.minimumSnaps ??= []).push({ grabbed, snapped });
    } finally {
      await page.mouse.up();
    }
    if (expected) {
      // 将经本轮测试改变的最小栏宽拖回原始尺寸。
      const minBounds = await handle.boundingBox();
      const minX = minBounds.x + minBounds.width / 2;
      const minY = minBounds.y + minBounds.height * 0.3;
      await page.mouse.move(minX, minY);
      await page.mouse.down();
      await page.mouse.move(minX + Math.round(baseline - expected), minY);
      await page.mouse.up();
      await left.click();
      await settle();
    }
  }
  await pauseExpansion();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await settle();
  assert(Math.abs(await width() - baseline) < 3);
  const reduced = await captureToggle(left);
  assert.equal(reduced.after.width, 0);
  assert.equal(reduced.distinctIntermediateWidths, 0);
  assert.equal(reduced.pinnedCenterWidths.length, 0);
  evidence.reduced = reduced;

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pauseExpansion();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 720, deviceScaleFactor: 1, mobile: false });
    await page.getByRole('button', { name: '工作区', exact: true }).waitFor();
    await settle();
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.detach();
  }
  await left.waitFor();
  assert.equal(await left.getAttribute('aria-expanded'), 'true');
  assert(Math.abs(await width() - baseline) < 3);
  evidence.breakpointInterruptedMotion = true;

  await page.waitForFunction(() => {
    const saved = JSON.parse(localStorage.getItem('react-resizable-panels:compliance-vault-layout') || '{}');
    const current = Number(document.getElementById('workspace-navigation').parentElement.dataset.panelSize);
    return Object.values(saved).some(({ layout }) => Math.abs(layout[0] - current) < 0.1);
  });
  evidence.persistedWidth = await width();
  return evidence;
}
