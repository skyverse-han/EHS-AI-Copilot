import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReasoningControls } from './ReasoningControls';

describe('ReasoningControls action lock', () => {
  it('disables adoption, skip, and rerun while one action is pending', () => {
    const onAdopt = vi.fn();
    const onReReason = vi.fn();
    const onSkip = vi.fn();
    render(<ReasoningControls onAdopt={onAdopt} onReReason={onReReason} onSkip={onSkip} canAdopt actionBusy />);

    const adopt = screen.getByRole('button', { name: '人工确认并采纳' });
    const rerun = screen.getByRole('button', { name: '重新生成建议' });
    const skip = screen.getByRole('button', { name: '跳过' });
    expect(adopt).toBeDisabled();
    expect(rerun).toBeDisabled();
    expect(skip).toBeDisabled();
    fireEvent.click(adopt);
    fireEvent.click(rerun);
    fireEvent.click(skip);
    expect(onAdopt).not.toHaveBeenCalled();
    expect(onReReason).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();
  });
});
