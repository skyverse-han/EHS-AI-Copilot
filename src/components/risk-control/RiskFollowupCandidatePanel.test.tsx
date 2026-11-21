import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RiskFollowupCandidatePanel from './RiskFollowupCandidatePanel';

const originalAPI = window.electronAPI;
afterEach(() => { cleanup(); window.electronAPI = originalAPI; });

it.each(['control', 'inspection'] as const)('%s 候选先预览范围再生成，并显示领域错误', async kind => {
  const generateRiskFollowupCandidates = vi.fn(async () => ({ success: false, error: '法规范围已变化，请重新确认' }));
  window.electronAPI = {
    previewRegulationScope: vi.fn(async (asOf: string) => ({ success: true, data: {
      asOf, revision: 'r-scope', entries: [{ fileId: 'f1', title: '测试法规', disposition: 'recommended', explanation: '有效' }],
    } })),
    generateRiskFollowupCandidates,
  } as unknown as Window['electronAPI'];
  const input = kind === 'control' ? { kind, riskId: 8 } : { kind, riskId: 8, controlMeasureId: 9 };
  render(<RiskFollowupCandidatePanel kind={kind} input={input} refresh={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: kind === 'control' ? 'AI生成管控措施候选' : 'AI生成排查项候选' }));
  expect(generateRiskFollowupCandidates).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: '确认范围并继续' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('法规范围已变化，请重新确认');
  expect(generateRiskFollowupCandidates).toHaveBeenCalledExactlyOnceWith({
    ...input, regulationScope: expect.objectContaining({ fileIds: ['f1'], revision: 'r-scope' }),
  });
});
