import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { Presence } from './Presence';

describe('Presence', () => {
  afterEach(() => vi.useRealTimers());

  it('退出时保留已显示内容，并立即禁用交互与辅助技术访问', () => {
    vi.useFakeTimers();
    const onExitComplete = vi.fn();
    const { rerender, container } = render(
      <Presence show style={{ transitionDuration: '120ms' }}>
        <button>上一帧</button>
      </Presence>
    );

    rerender(
      <Presence show={false} style={{ transitionDuration: '120ms' }} onExitComplete={onExitComplete}>
        {null}
      </Presence>
    );

    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('[data-presence="exiting"]')).toHaveAttribute('inert');
    expect(screen.getByText('上一帧')).toBeInTheDocument();

    act(() => vi.runAllTimers());
    expect(screen.queryByText('上一帧')).toBeNull();
    expect(onExitComplete).toHaveBeenCalledOnce();
  });

  it('快速重新打开时取消退出并复用已有输入节点', () => {
    vi.useFakeTimers();
    const onExitComplete = vi.fn();
    const view = (show: boolean) => (
      <Presence show={show} style={{ transitionDuration: '0.12s' }} onExitComplete={onExitComplete}>
        {show && <input aria-label="编辑内容" defaultValue="未提交草稿" />}
      </Presence>
    );
    const { rerender } = render(view(true));
    const input = screen.getByRole('textbox');
    rerender(view(false));
    rerender(view(true));

    act(() => vi.runAllTimers());
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input).toHaveValue('未提交草稿');
    expect(input.closest('[inert]')).toBeNull();
    expect(onExitComplete).not.toHaveBeenCalled();
  });

  it('过渡时间为零时立即卸载', () => {
    const view = (show: boolean) => <Presence show={show} style={{ transitionDuration: '0s' }}>浮层</Presence>;
    const { rerender } = render(view(true));

    rerender(view(false));
    expect(screen.queryByText('浮层')).toBeNull();
  });

  it('父浮层退出后也禁用挂到 body 的嵌套浮层', () => {
    vi.useFakeTimers();
    const view = (show: boolean) => (
      <Presence show={show} style={{ transitionDuration: '120ms' }}>
        {createPortal(
          <Presence show style={{ transitionDuration: '120ms' }}><button>嵌套浮层</button></Presence>,
          document.body,
        )}
      </Presence>
    );
    const { rerender } = render(view(true));
    expect(screen.getByRole('button')).toBeInTheDocument();

    rerender(view(false));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('嵌套浮层').closest('[inert]')).toBeInTheDocument();

    act(() => vi.runAllTimers());
    expect(screen.queryByText('嵌套浮层')).toBeNull();
  });
});
