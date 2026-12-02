import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ImperativePanelGroupHandle } from 'react-resizable-panels';

const reducedMotion = '(prefers-reduced-motion: reduce)';

export function useWorkspacePanelMotion(
  groupContainer: RefObject<HTMLDivElement>, groupHandle: RefObject<ImperativePanelGroupHandle>, compact: boolean,
) {
  const stopMotion = useRef<() => void>();
  const requestedMotion = useRef<'enter' | 'exit'>();
  const transferringLayout = useRef(false);
  const dragging = useRef(false);
  const cancelMotion = useCallback(() => stopMotion.current?.(), []);

  useLayoutEffect(() => {
    function prepareDrag(event: PointerEvent) {
      if (!stopMotion.current || !groupHandle.current || event.button !== 0 || !(event.target instanceof Element)) return;
      const handle = event.target.closest('.workspace-resize');
      const group = groupContainer.current?.firstElementChild;
      if (!handle || !group?.contains(handle)) return;

      // 在库的 body 捕获监听器前交接当前栏宽。保持动画样式到 onDragging，供库命中原位置的手柄。
      const sizes = [...group.querySelectorAll<HTMLElement>(':scope > .workspace-panel')]
        .map(panel => panel.getBoundingClientRect().width);
      const total = sizes.reduce((sum, size) => sum + size, 0);
      if (!total) return;
      transferringLayout.current = true;
      try {
        // setLayout 会按原有最小宽度约束吸附，0 与最小宽度之间的动画位置不能作为拖动布局。
        groupHandle.current.setLayout(sizes.map(size => size * 100 / total));
      } finally {
        transferringLayout.current = false;
      }
    }

    const preference = window.matchMedia?.(reducedMotion);
    preference?.addEventListener('change', cancelMotion);
    window.addEventListener('resize', cancelMotion);
    window.addEventListener('pointerdown', prepareDrag, true);
    return () => {
      window.removeEventListener('pointerdown', prepareDrag, true);
      window.removeEventListener('resize', cancelMotion);
      preference?.removeEventListener('change', cancelMotion);
      cancelMotion();
    };
  }, [cancelMotion, compact, groupContainer, groupHandle]);

  function onLayout(layout: number[]) {
    const intent = requestedMotion.current;
    const group = groupContainer.current?.firstElementChild;
    if (!intent || !group || compact || window.matchMedia?.(reducedMotion).matches
      || typeof group.animate !== 'function') {
      if (!transferringLayout.current) cancelMotion();
      return;
    }

    const panels = [...group.querySelectorAll<HTMLElement>(':scope > .workspace-panel')];
    // 在 PanelGroup 提交新布局前读取当前帧，连续点击会从屏幕上的栏宽反向。
    const widths = panels.map(panel => panel.getBoundingClientRect().width);
    const totalWidth = widths.reduce((sum, width) => sum + width, 0);
    const moving = panels.flatMap((panel, index) => {
      const from = parseFloat(getComputedStyle(panel).flexGrow);
      const to = Number(layout[index].toPrecision(3));
      if (Math.abs(from - to) < 0.001) return [];
      const oldContentWidth = panel.firstElementChild?.getBoundingClientRect().width ?? 0;
      return [{ panel, from, to, contentWidth: Math.max(oldContentWidth, widths[index], totalWidth * to / 100) }];
    });
    const style = getComputedStyle(group);
    const durationToken = style.getPropertyValue(intent === 'enter' ? '--motion-enter' : '--motion-exit').trim();
    const duration = parseFloat(durationToken) * (durationToken.endsWith('ms') ? 1 : 1000);
    const easing = style.getPropertyValue('--motion-ease').trim();
    cancelMotion();
    if (!moving.length || !duration) return;

    const animations = moving.map(({ panel, from, to, contentWidth }) => {
      // 只移动栏位边界，保留子树及滚动位置，避免正文在每一帧按新宽度重排。
      panel.dataset.panelMotion = '';
      panel.style.setProperty('--workspace-panel-body-width', `${contentWidth}px`);
      return panel.animate({ flexGrow: [from, to] }, { duration, easing, fill: 'both' });
    });
    const stop = () => {
      for (const { panel } of moving) {
        delete panel.dataset.panelMotion;
        panel.style.removeProperty('--workspace-panel-body-width');
      }
      for (const animation of animations) animation.cancel();
      stopMotion.current = undefined;
    };
    stopMotion.current = stop;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (stopMotion.current === stop) stop();
    });
  }

  const runWithMotion = useCallback((intent: 'enter' | 'exit', updateLayout: () => void) => {
    if (dragging.current) return;
    requestedMotion.current = intent;
    try {
      updateLayout();
    } finally {
      requestedMotion.current = undefined;
    }
  }, []);

  function onDragging(active: boolean) {
    dragging.current = active;
    if (active) cancelMotion();
  }

  return { onLayout, runWithMotion, onDragging };
}
