import { ipcMain } from 'electron';
import { TRAINING_C3_IPC_CHANNELS, type SaveTrainingChapterInput } from '../contracts/trainingC3';
import type { RegulationScopeInput } from '../contracts/regulationScope';
import { isDBReady } from '../db/database';
import { collectTrainingSources, saveTrainingChapter } from '../db/safetyTraining';
import { AppError, ErrorCode, wrapIpcHandler } from './ipcWrapper';

function requireDatabase(): void {
  if (!isDBReady()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
}

export function registerTrainingC3Ipc(): void {
  const channels = TRAINING_C3_IPC_CHANNELS;
  ipcMain.handle(channels.collectTrainingSources, wrapIpcHandler(channels.collectTrainingSources, (_, id: string, scope?: RegulationScopeInput) => {
    requireDatabase();
    return collectTrainingSources(id, scope);
  }));
  ipcMain.handle(channels.saveTrainingChapter, wrapIpcHandler(channels.saveTrainingChapter, (_, id: string, input: SaveTrainingChapterInput) => {
    requireDatabase();
    return saveTrainingChapter(id, input);
  }));
}
