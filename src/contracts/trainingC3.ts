import type { ChapterContent, TrainingJob, TrainingJobInput, TrainingSource } from '../types';

export type { TrainingSource, TrainingSourceSnapshot } from '../types';

export const TRAINING_C3_IPC_CHANNELS = {
  collectTrainingSources: 'collect-training-sources',
  saveTrainingChapter: 'save-training-chapter',
  exportTrainingPackage: 'export-training-package',
} as const;

export interface CreateTrainingJobInput {
  input: TrainingJobInput;
  sourceRiskItemId?: number;
  source?: TrainingSource;
}

export type UpdateTrainingJobInput = Partial<Pick<TrainingJob,
  'stage' | 'status' | 'errorMessage' | 'stage1Output' | 'stage2Output' | 'stage3Output' |
  'stage4Output' | 'stage5Outputs' | 'userEdits' | 'tokenUsage'
>> & { expectedOutlineRevision?: number };

export interface SaveTrainingChapterInput {
  outlineRevision: number;
  index: number;
  content: ChapterContent;
}

export interface ExportTrainingPackageInput {
  outlineRevision: number;
  quiz: unknown;
}
