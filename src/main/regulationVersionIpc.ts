import { z } from 'zod';
import { LEGAL_STATUSES, REGULATION_VERSION_CHANNELS } from '../contracts/regulationVersions';
import { REGULATION_SCOPE_CHANNEL } from '../contracts/regulationScope';
import { previewRegulationScope } from '../db/regulationScope';
import { isDBReady } from '../db/database';
import {
  getRegulationVersionOverview,
  linkRegulationVersions,
  updateRegulationVersionMetadata,
  getRegulationVersionComparison,
  getRegulationVersionChange,
  setRegulationVersionReview,
} from '../db/regulationVersions';
import type { IpcMainLike } from './documentIpc';
import { AppError, ErrorCode, wrapIpcHandler } from './ipcWrapper';

const id = z.string().trim().min(1).max(256);
const label = z.string().trim().max(200);
const optionalText = z.string().trim().max(300).optional();
const expiresOn = z.string().trim().refine(value => {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, '失效日期应为有效的年-月-日').optional();
const link = z.object({
  olderFileId: id, newerFileId: id, olderLabel: label.optional(), newerLabel: label.optional(),
}).strict();
const metadata = z.object({
  fileId: id, label: label.min(1), legalStatus: z.enum(LEGAL_STATUSES),
  expiresOn, documentNumber: optionalText, jurisdiction: optionalText,
}).strict();
const review = z.object({
  changeId: id, status: z.enum(['pending', 'reviewed']), note: z.string().trim().max(10_000),
}).strict();

export function registerRegulationVersionIpc(target?: IpcMainLike): void {
  const ipc = target || (require('electron') as { ipcMain: IpcMainLike }).ipcMain;
  function register<Args extends unknown[], Result>(
    channel: string, schema: z.ZodType<Args>, handler: (...args: Args) => Result,
  ): void {
    ipc.handle(channel, wrapIpcHandler(channel, (_event, ...args: unknown[]) => {
      if (!isDBReady()) throw new AppError(ErrorCode.DB_NOT_READY, '法规数据库未就绪');
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        throw new AppError(ErrorCode.INVALID_PARAMS, '法规版本请求参数无效', parsed.error.issues);
      }
      return handler(...parsed.data);
    }));
  }

  register(REGULATION_VERSION_CHANNELS.overview, z.tuple([]), getRegulationVersionOverview);
  register(REGULATION_SCOPE_CHANNEL, z.tuple([z.string()]), previewRegulationScope);
  register(REGULATION_VERSION_CHANNELS.link, z.tuple([link]), linkRegulationVersions);
  register(REGULATION_VERSION_CHANNELS.metadata, z.tuple([metadata]), updateRegulationVersionMetadata);
  register(REGULATION_VERSION_CHANNELS.comparison, z.tuple([id]), getRegulationVersionComparison);
  register(REGULATION_VERSION_CHANNELS.change, z.tuple([id]), getRegulationVersionChange);
  register(REGULATION_VERSION_CHANNELS.review, z.tuple([review]), setRegulationVersionReview);
}
