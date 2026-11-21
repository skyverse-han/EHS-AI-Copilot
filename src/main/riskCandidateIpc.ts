import { ipcMain } from 'electron';
import { RISK_CANDIDATE_IPC_CHANNELS } from '../contracts/riskCandidates';
import { getCurrentIpcAbortSignal, wrapIpcHandler } from './ipcWrapper';
import { RiskCandidateService } from './riskCandidateService';
import { companySessionGate } from './sessionGate';

export function registerRiskCandidateIpc(): void {
  const service = new RiskCandidateService();
  const { generate, adopt } = RISK_CANDIDATE_IPC_CHANNELS;
  ipcMain.handle(generate, wrapIpcHandler(generate, (_event, activityId: unknown, scope?: unknown) =>
    service.generate(activityId, companySessionGate.getSession(), getCurrentIpcAbortSignal(), scope),
  ));
  ipcMain.handle(adopt, wrapIpcHandler(adopt, (_event, input: unknown) =>
    service.adopt(input, companySessionGate.getSession()),
  ));
}
