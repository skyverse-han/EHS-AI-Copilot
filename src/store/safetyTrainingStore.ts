import { buildStage1Prompt, buildStage3Prompt, buildStage4Prompt, buildStage5QuizPrompt } from '../prompts/safetyTraining';
import { parseTrainingOutput, validateOutline, validateStage1Output } from '../domain/safetyTrainingOutput';
import type { RegulationScopeInput } from '../contracts/regulationScope';
import { captureCompanySession, getCompanyScopedAPI, isCompanySessionCurrent, IpcRequestError } from '../renderer/api/companySession';
import { create } from 'zustand';
import type {
  TrainingJob,
  TrainingJobInput,
  TrainingSource,
  Stage1Output,
  Stage3Output,
  ChapterContent,
} from '../types';
import type { UpdateTrainingJobInput } from '../contracts/trainingC3';
import type { ElectronAPI } from '../contracts/electronApi';
import { useUIStore } from './uiStore';
type TrainingPrefill = Partial<TrainingJobInput> & { source: TrainingSource };
type ChapterStatus = 'generating' | 'failed';

interface SafetyTrainingState {
  jobs: TrainingJob[];
  currentJob: TrainingJob | null;
  prefill?: TrainingPrefill;
  draftRevision: number;
  isLoading: boolean;
  error?: string;
  activeChapter?: { index: number; status: ChapterStatus };
  setPrefill: (prefill?: TrainingPrefill) => void;
  loadJobs: () => Promise<void>;
  loadJob: (jobId: string) => Promise<void>;
  deleteJob: (jobId: string) => Promise<void>;
  createJob: (input: TrainingJobInput) => Promise<void>;
  runStage: (jobId: string, stage: number, scope?: RegulationScopeInput) => Promise<void>;
  updateStage3Output: (jobId: string, outline: Stage3Output) => Promise<boolean | undefined>;
}

const initialState = {
  jobs: [] as TrainingJob[],
  currentJob: null,
  prefill: undefined,
  draftRevision: 0,
  isLoading: false,
  error: undefined,
  activeChapter: undefined,
};

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

async function requestJson<T>(api: ElectronAPI, prompt: string): Promise<T> {
  const { data } = await api.callAiTraining(prompt);
  return parseTrainingOutput<T>(data);
}

export const useSafetyTrainingStore = create<SafetyTrainingState>((set, get) => {
  function showJob(job: TrainingJob) {
    set(({ jobs }) => ({
      currentJob: job,
      jobs: jobs.some(item => item.id === job.id)
        ? jobs.map(item => item.id === job.id ? job : item)
        : [job, ...jobs],
    }));
  }

  async function runExclusive<T>(action: (api: ElectronAPI) => Promise<T>): Promise<T | undefined> {
    if (get().isLoading) return;
    const session = captureCompanySession();
    set({ isLoading: true, error: undefined });
    try {
      const api = getCompanyScopedAPI(window.electronAPI, session);
      return await action(api);
    } catch (error) {
      if (isCompanySessionCurrent(session)) set({ error: errorMessage(error) });
    } finally {
      if (isCompanySessionCurrent(session)) set({ isLoading: false });
    }
  }

  async function update(api: ElectronAPI, job: TrainingJob, changes: UpdateTrainingJobInput) {
    const { data } = await api.updateTrainingJob(job.id, {
      ...changes,
      expectedOutlineRevision: job.outlineRevision ?? 0,
    });
    if (!data) throw new Error('未能读取已更新的培训任务。');
    showJob(data);
    return data;
  }

  async function executeStage(api: ElectronAPI, original: TrainingJob, stage: number, scope?: RegulationScopeInput) {
    let job = await update(api, original, { stage, status: 'running', errorMessage: '' });
    set({ activeChapter: undefined });
    try {
      if (stage === 1) {
        const output = await requestJson<Stage1Output>(api, buildStage1Prompt(job));
        validateStage1Output(output);
        await update(api, job, { stage1Output: output, status: 'paused' });
      } else if (stage === 2) {
        const { data } = await api.collectTrainingSources(job.id, scope);
        await update(api, job, { stage2Output: data, status: 'paused' });
      } else if (stage === 3) {
        const output = await requestJson<Stage3Output>(api, buildStage3Prompt(job, job.stage1Output!, job.stage2Output!));
        validateOutline(output, job.input.duration);
        await update(api, job, { stage3Output: output, status: 'paused' });
      } else if (stage === 4) {
        const chapters = job.stage3Output!.outline.chapters;
        for (const [index, chapter] of chapters.entries()) {
          if (job.chapterCheckpoints?.[index]) continue;
          set({ activeChapter: { index, status: 'generating' } });
          const content = await requestJson<ChapterContent>(api, buildStage4Prompt(job, job.stage2Output!, chapter));
          const { data } = await api.saveTrainingChapter(job.id, {
            outlineRevision: job.outlineRevision ?? 0, index, content,
          });
          if (!data) throw new Error('未能读取已保存的培训章节。');
          job = data;
          showJob(job);
        }
        set({ activeChapter: undefined });
        if (!job.stage4Output) throw new Error('章节尚未完整保存，请重试。');
      } else if (stage === 5) {
        const quiz = await requestJson(api, buildStage5QuizPrompt(job, job.stage3Output!, job.stage4Output!));
        const { data } = await api.exportTrainingPackage(job.id, { outlineRevision: job.outlineRevision ?? 0, quiz });
        if (!data) throw new Error('未能读取培训包的导出结果。');
        showJob(data);
      }
    } catch (error) {
      const canceled = error instanceof IpcRequestError && error.code === 'USER_CANCELED';
      // 先更新持久状态。企业切换后的旧请求会被同一会话的 API 拒绝。
      try {
        await update(api, job, canceled
          ? { stage, status: 'paused', errorMessage: '' }
          : { stage, status: 'failed', errorMessage: errorMessage(error) });
      } catch {
        const { data } = await api.getTrainingJob(job.id);
        if (data) showJob(data);
        throw error;
      }
      const active = get().activeChapter;
      if (active) set({ activeChapter: { ...active, status: 'failed' } });
    }
  }

  return {
    ...initialState,
    setPrefill: (prefill) => {
      if (get().isLoading) return;
      set(state => ({
        prefill, currentJob: null, draftRevision: state.draftRevision + 1,
        activeChapter: undefined, error: undefined,
      }));
      if (prefill) useUIStore.getState().setActiveModule('safety_training');
    },
    loadJobs: async () => {
      await runExclusive(async api => {
        const { data } = await api.getTrainingJobs();
        set({ jobs: data ?? [] });
      });
    },
    loadJob: async jobId => {
      await runExclusive(async api => {
        const { data } = await api.getTrainingJob(jobId);
        if (!data) throw new Error('此培训任务已不存在。');
        set({ prefill: undefined, activeChapter: undefined });
        showJob(data);
      });
    },
    deleteJob: async jobId => {
      await runExclusive(async api => {
        await api.deleteTrainingJob(jobId);
        set(({ jobs, currentJob }) => ({
          jobs: jobs.filter(job => job.id !== jobId),
          currentJob: currentJob?.id === jobId ? null : currentJob,
        }));
      });
    },
    createJob: async input => {
      await runExclusive(async api => {
        const source = get().prefill?.source;
        const { data } = await api.createTrainingJob({ input, source });
        if (!data) throw new Error('未能创建培训任务。');
        set({ prefill: undefined });
        showJob(data);
        await executeStage(api, data, 1);
      });
    },
    runStage: async (jobId, stage, scope) => {
      await runExclusive(async api => {
        const job = get().currentJob;
        if (!job || job.id !== jobId || job.stage5Outputs) return;
        if (stage !== nextTrainingStage(job)) return;
        await executeStage(api, job, stage, scope);
      });
    },
    updateStage3Output: (jobId, outline) => runExclusive(async api => {
      const job = get().currentJob;
      if (!job || job.id !== jobId || !job.stage3Output) return false;
      validateOutline(outline, job.input.duration);
      // 只更改大纲，由后台按实际内容变更原子调整任务进度。
      await update(api, job, { stage3Output: outline });
      set({ activeChapter: undefined });
      return true;
    }),
  };
});

export function nextTrainingStage(job: TrainingJob): number {
  if (!job.stage1Output) return 1;
  if (!job.stage2Output) return 2;
  if (!job.stage3Output) return 3;
  return job.stage4Output ? 5 : 4;
}

export const resetSafetyTrainingStore = () => useSafetyTrainingStore.setState(initialState);
