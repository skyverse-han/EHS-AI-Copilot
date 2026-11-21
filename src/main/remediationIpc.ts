import { z } from 'zod';
import * as C from '../contracts/remediation';
import * as service from './remediationService';
import { companySessionGate } from './sessionGate';
import { AppError, ErrorCode, wrapIpcHandler } from './ipcWrapper';
import type { IpcMainLike } from './documentIpc';
export function registerRemediationIpc(target?: IpcMainLike): void {
    const ipc = target || (require('electron') as {
        ipcMain: IpcMainLike;
    }).ipcMain;
    const schemas: Record<string, z.ZodTypeAny> = {
        saveRiskCompanyProfile: C.riskCompanyProfileSchema,
        recordInspection: C.recordInspectionInputSchema,
        createRemediation: C.createRemediationInputSchema,
        getRemediation: C.remediationIdentitySchema,
        transitionRemediation: C.transitionRemediationInputSchema,
        addRemediationEvidence: C.addRemediationEvidenceInputSchema,
        removeRemediationEvidence: C.removeRemediationEvidenceInputSchema,
        readRemediationEvidence: C.remediationIdentitySchema
    };
    for (const [name, channel] of Object.entries(C.REMEDIATION_IPC_CHANNELS))
        ipc.handle(channel, wrapIpcHandler(channel, (_event, ...args: unknown[]) => {
            const cid = companySessionGate.getSession().companyId;
            if (!cid)
                throw new AppError(ErrorCode.PERMISSION_DENIED, '当前没有有效企业会话');
            const schema = schemas[name];
            const parsed = schema?.safeParse(args[0]);
            if (parsed && !parsed.success)
                throw new AppError(ErrorCode.INVALID_PARAMS, '请求参数无效');
            if (args.length !== (schema ? 1 : 0))
                throw new AppError(ErrorCode.INVALID_PARAMS, '请求参数数量无效');
            return (service as any)[name](cid, parsed?.success ? parsed.data : undefined);
        }) as any);
}
