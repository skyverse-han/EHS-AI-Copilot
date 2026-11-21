import { ipcMain } from 'electron';
import { RISK_FOLLOWUP_IPC_CHANNELS } from '../contracts/riskFollowup';
import { getCurrentIpcAbortSignal, wrapIpcHandler } from './ipcWrapper';
import { RiskFollowupService } from './riskFollowupService';
import { companySessionGate } from './sessionGate';

export function registerRiskFollowupIpc(): void {
  const service = new RiskFollowupService();
  const { generate, adopt } = RISK_FOLLOWUP_IPC_CHANNELS;
  ipcMain.handle(generate, wrapIpcHandler(generate, (_event, input: unknown) =>
    service.generate(input, companySessionGate.getSession(), getCurrentIpcAbortSignal()),
  ));
  ipcMain.handle(adopt, wrapIpcHandler(adopt, (_event, input: unknown) =>
    service.adopt(input, companySessionGate.getSession()),
  ));
}
