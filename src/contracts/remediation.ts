import { z } from 'zod';
const text = z.string().trim().min(1).max(10000);
const id = z.string().min(1).max(512);
export const riskCompanyProfileSchema = z.object({
    id,
    name: text,
    industry: z.string().max(1000),
    scale: z.string().max(1000),
    processDesc: z.string().max(20000),
    specialEquipment: z.array(text).max(500),
    chemicals: z.array(text).max(500),
    riskTags: z.array(text).max(500)
}).strict();
export type RiskCompanyProfile = z.infer<typeof riskCompanyProfileSchema>;
export interface SourceSnapshot {
    title: string;
    content: string;
    [key: string]: unknown;
}
export const recordInspectionInputSchema = z.object({
    inspectionItemId: z.number().int().positive(),
    result: z.enum([
        'passed', 'issue'
    ]),
    inspector: text,
    note: z.string().trim().max(20000),
    inspectedAt: z.number().int().positive().optional()
}).strict().refine(v => v.result !== 'issue' || v.note.length > 0, '发现问题必须填写说明');
export type RecordInspectionInput = z.infer<typeof recordInspectionInputSchema>;
export interface InspectionExecution {
    id: string;
    companyId: string;
    inspectionItemId: number;
    result: 'passed' | 'issue';
    inspector: string;
    note: string;
    inspectedAt: number;
    sourceSnapshot: SourceSnapshot;
}
const deadline = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
    const d = new Date(v + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, '期限无效');
export const createRemediationInputSchema = z.object({
    requestId: id,
    sourceKind: z.enum([
        'article', 'inspection'
    ]),
    sourceId: id,
    title: text,
    description: text,
    responsiblePerson: text,
    deadline,
    plan: text,
    actor: text
}).strict();
export type CreateRemediationInput = z.infer<typeof createRemediationInputSchema>;
export type RemediationStatus = 'open' | 'in_progress' | 'pending_review' | 'closed';
export interface RemediationEvent {
    id: string;
    actor: string;
    action: string;
    note: string;
    fromStatus: RemediationStatus | null;
    toStatus: RemediationStatus;
    createdAt: number;
}
export interface RemediationEvidence {
    id: string;
    orderId: string;
    fileName: string;
    sha256: string;
    byteSize: number;
    note: string;
    createdAt: number;
}
export interface RemediationOrder {
    id: string;
    companyId: string;
    sourceKind: 'article' | 'inspection';
    sourceId: string;
    sourceSnapshot: SourceSnapshot;
    title: string;
    description: string;
    responsiblePerson: string;
    deadline: string;
    plan: string;
    status: RemediationStatus;
    revision: number;
    createdAt: number;
    updatedAt: number;
    events: RemediationEvent[];
    evidence: RemediationEvidence[];
}
export type RemediationOrderSummary = Pick<RemediationOrder,
    'id' | 'title' | 'responsiblePerson' | 'deadline' | 'status' | 'revision'>;
export const transitionRemediationInputSchema = z.object({
    id,
    expectedRevision: z.number().int().positive(),
    action: z.enum([
        'start', 'submit', 'close', 'return'
    ]),
    actor: text,
    note: z.string().trim().max(20000)
}).strict();
export type TransitionRemediationInput = z.infer<typeof transitionRemediationInputSchema>;
export const addRemediationEvidenceInputSchema = z.object({
    orderId: id,
    expectedRevision: z.number().int().positive(),
    fileName: z.string().min(1).max(255).refine(v => !/[\\/\x00-\x1f]/.test(v) && v !== '.' && v !== '..'),
    bytes: z.instanceof(Uint8Array).refine(v => v.byteLength > 0 && v.byteLength <= 20 * 1024 * 1024, '附件需为1字节至20MB'),
    note: z.string().max(20000).optional()
}).strict();
export type AddRemediationEvidenceInput = z.infer<typeof addRemediationEvidenceInputSchema>;
export const removeRemediationEvidenceInputSchema = z.object({
    id,
    expectedRevision: z.number().int().positive()
}).strict();
export type RemoveRemediationEvidenceInput = z.infer<typeof removeRemediationEvidenceInputSchema>;
export interface RemediationEvidenceRead {
    fileName: string;
    bytes: Uint8Array;
    sha256: string;
}
export const remediationIdentitySchema = id;
export const REMEDIATION_IPC_CHANNELS = {
    getRiskCompanyProfile: 'get-risk-company-profile',
    saveRiskCompanyProfile: 'save-risk-company-profile',
    recordInspection: 'record-inspection',
    listInspectionExecutions: 'list-inspection-executions',
    createRemediation: 'create-remediation',
    listRemediations: 'list-remediations',
    listRemediationOrderSummaries: 'list-remediation-order-summaries',
    getRemediation: 'get-remediation',
    transitionRemediation: 'transition-remediation',
    addRemediationEvidence: 'add-remediation-evidence',
    removeRemediationEvidence: 'remove-remediation-evidence',
    readRemediationEvidence: 'read-remediation-evidence'
} as const;
