import { afterEach, expect, it, vi } from 'vitest';
import { applyCompanySession } from '../renderer/api/companySession';
import { useSafetyTrainingStore as store } from './safetyTrainingStore';
import type { TrainingJob } from '../types';

const originalAPI = window.electronAPI;
afterEach(() => {
  window.electronAPI = originalAPI;
  store.setState({ currentJob: null, jobs: [], isLoading: false, error: undefined });
});

it('阶段 2 传递用户确认的法规范围并保留阶段 1 和范围快照', async () => {
  await applyCompanySession({ companyId: 'training-scope-test', revision: 100 });
  let job = {
    id: 'job-scope', input: { topic: '消防', audience: 'operator', duration: 60 },
    stage: 1, status: 'paused', outlineRevision: 0,
    stage1Output: { objectives: ['目标'], knowledgePoints: ['知识'], searchKeywords: ['消防'] },
  } as TrainingJob;
  const snapshot = { asOf: '2026-11-19', files: [] };
  const output = { regulations: [], standards: [], accidentCases: [], regulationScope: snapshot };
  const collectTrainingSources = vi.fn(async () => ({ success: true, data: output }));
  window.electronAPI = {
    collectTrainingSources,
    updateTrainingJob: vi.fn(async (_id, changes) => {
      job = { ...job, ...changes };
      return { success: true, data: job };
    }),
  } as unknown as Window['electronAPI'];
  store.setState({ currentJob: job, jobs: [job], isLoading: false });
  const scope = { asOf: '2026-11-19', fileIds: [], revision: 'r1' };
  await store.getState().runStage(job.id, 2, scope);
  expect(collectTrainingSources).toHaveBeenCalledExactlyOnceWith(job.id, scope);
  expect(store.getState().currentJob).toMatchObject({
    status: 'paused', stage: 2, stage1Output: job.stage1Output, stage2Output: output,
  });
});
