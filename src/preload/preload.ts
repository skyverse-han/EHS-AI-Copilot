import type { SearchArticlesOptions } from '../contracts/documents';
import type { RegulationFileMetadataUpdate } from '../types';
import { REMEDIATION_IPC_CHANNELS } from '../contracts/remediation';
import { OCR_CHANNELS, type OcrPageInput } from '../contracts/ocr';
import { REGULATION_VERSION_CHANNELS, type LinkRegulationVersionsInput, type UpdateRegulationVersionMetadataInput, type SetRegulationVersionReviewInput } from '../contracts/regulationVersions';
import { REGULATION_SCOPE_CHANNEL, type RegulationScopeInput } from '../contracts/regulationScope';
import { contextBridge, ipcRenderer as electronIpcRenderer } from 'electron';
import type { ElectronAPI, IPCResult } from '../contracts/electronApi';
import { TRAINING_C3_IPC_CHANNELS } from '../contracts/trainingC3';
import type { ArticleAssessmentMethod, ArticleAssessmentValue } from '../contracts/ipc';
import { DOCUMENT_IPC_CHANNELS } from '../contracts/documents';
import { RISK_CANDIDATE_IPC_CHANNELS, type AdoptRiskCandidateInput } from '../contracts/riskCandidates';
import {
  RISK_FOLLOWUP_IPC_CHANNELS, type AdoptRiskFollowupCandidateInput, type GenerateRiskFollowupCandidatesInput,
} from '../contracts/riskFollowup';

type CompanySession = { companyId: string | null; revision: number };
type SessionMetadata = CompanySession & { __session: true };

let sessionContext: CompanySession = { companyId: null, revision: 0 };
let sessionLoaded = false;
let sessionLoadPromise: Promise<any> | null = null;

function updateSessionFromResult(result: any): any {
  if (result?.success && result.data && typeof result.data.revision === 'number'
      && (typeof result.data.companyId === 'string' || result.data.companyId === null)) {
    sessionContext = {
      companyId: result.data.companyId,
      revision: result.data.revision,
    };
  }
  return result;
}

const rawInvoke = electronIpcRenderer.invoke.bind(electronIpcRenderer);
const sessionControlChannels = new Set([
  'import-data',
  'switch-company',
  'create-company',
  'recover-company',
  'delete-company',
  'update-company-data-path',
  'restore-backup-as-company',
]);

async function invokeWithSession(channel: string, ...args: any[]): Promise<any> {
  if (channel === 'get-company-session') {
    const result = updateSessionFromResult(await rawInvoke(channel));
    sessionLoaded = true;
    return result;
  }

  // Initial renderer calls can happen before startup code explicitly asks for
  // the session. Bootstrap once so a valid active company is not mistaken for
  // the null/0 compatibility context.
  if (!sessionLoaded) {
    sessionLoadPromise ||= rawInvoke('get-company-session').then(result => {
      sessionLoaded = true;
      return updateSessionFromResult(result);
    });
    await sessionLoadPromise;
  }

  const metadata: SessionMetadata = { __session: true, ...sessionContext };
  const result = await rawInvoke(channel, ...args, metadata);
  // A company mutation publishes the new revision only after the DB/config
  // transition is complete. Refresh it before the renderer receives success.
  if (result?.success && sessionControlChannels.has(channel)) {
    await rawInvoke('get-company-session').then(result => {
      sessionLoaded = true;
      return updateSessionFromResult(result);
    });
  }
  return result;
}

// Keep the existing API body source-compatible while making every invoke use
// one fencing path. Non-invoke methods (on/removeListener) remain untouched.
const ipcRenderer = new Proxy(electronIpcRenderer, {
  get(target, property, receiver) {
    if (property === 'invoke') return invokeWithSession;
    return Reflect.get(target, property, receiver);
  },
});

const electronAPI: ElectronAPI = {
  getRiskCompanyProfile: () => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.getRiskCompanyProfile),
  listInspectionExecutions: () => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.listInspectionExecutions),
  listRemediations: () => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.listRemediations),
  listRemediationOrderSummaries: () => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.listRemediationOrderSummaries),
  saveRiskCompanyProfile: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.saveRiskCompanyProfile, input),
  recordInspection: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.recordInspection, input),
  createRemediation: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.createRemediation, input),
  getRemediation: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.getRemediation, input),
  transitionRemediation: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.transitionRemediation, input),
  addRemediationEvidence: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.addRemediationEvidence, input),
  removeRemediationEvidence: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.removeRemediationEvidence, input),
  readRemediationEvidence: (input) => ipcRenderer.invoke(REMEDIATION_IPC_CHANNELS.readRemediationEvidence, input),
  getCompanySession: () => ipcRenderer.invoke('get-company-session'),
  onCompanySessionChanged: (listener: (session: CompanySession) => void) => {
    const wrapped = (_event: unknown, session: CompanySession) => {
      if (!session || typeof session.revision !== 'number') return;
      sessionContext = { companyId: session.companyId ?? null, revision: session.revision };
      listener(sessionContext);
    };
    electronIpcRenderer.on('company-session-changed', wrapped);
    return () => {
      // removeListener 返回 ipcRenderer 自身。清理函数只在 preload 内执行，避免通过桥接返回该对象。
      electronIpcRenderer.removeListener('company-session-changed', wrapped);
    };
  },
  // 法规文件
  getRegulationFiles: () => ipcRenderer.invoke('get-regulation-files'),
  addRegulationFile: (file: any, articles: any[]) => ipcRenderer.invoke('add-regulation-file', file, articles),
  deleteRegulationFile: (id: string) => ipcRenderer.invoke('delete-regulation-file', id),
  batchDeleteFiles: (ids: string[]) => ipcRenderer.invoke('batch-delete-files', ids),
  updateRegulationFile: (update: RegulationFileMetadataUpdate) => ipcRenderer.invoke('update-regulation-file', update),

  // 条款
  getArticles: (regulationFileId: string) => ipcRenderer.invoke('get-articles', regulationFileId),
  updateArticleStatus: (articleId: string, isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod, confidence?: number) =>
    ipcRenderer.invoke('update-article-status', articleId, isCompliant, method, confidence),
  updateArticleNote: (articleId: string, notes: string) => ipcRenderer.invoke('update-article-note', articleId, notes),
  updateArticleNonCompliance: (articleId: string, detail: any) => ipcRenderer.invoke('update-article-non-compliance', articleId, detail),
  updateArticleReasoning: (articleId: string, reasoning: any) => ipcRenderer.invoke('update-article-reasoning', articleId, reasoning),
  updateArticleContent: (articleId: string, content: string) => ipcRenderer.invoke('update-article-content', articleId, content),
  deleteArticle: (articleId: string) => ipcRenderer.invoke('delete-article', articleId),
  addArticle: (article: any) => ipcRenderer.invoke('add-article', article),
  batchUpdateArticleStatus: (articleIds: string[], isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod) => ipcRenderer.invoke('batch-update-article-status', articleIds, isCompliant, method),
  batchUpdateArticles: (updates: any[]) => ipcRenderer.invoke('batch-update-articles', updates),

  // 推理日志
  saveReasoningLog: (log: any) => ipcRenderer.invoke('save-reasoning-log', log),
  getReasoningLogs: (articleId?: string) => ipcRenderer.invoke('get-reasoning-logs', articleId),
  updateReasoningLogAction: (logId: string, action: string, overrideValue?: boolean, overrideReason?: string) =>
    ipcRenderer.invoke('update-reasoning-log-action', logId, action, overrideValue, overrideReason),

  // 报告
  generateReport: (type, regulationFileId, fileIds, scope) => ipcRenderer.invoke('generate-report', type, regulationFileId, fileIds, scope),
  previewRegulationScope: asOf => ipcRenderer.invoke(REGULATION_SCOPE_CHANNEL, asOf),
  getReports: (type?: string) => ipcRenderer.invoke('get-reports', type),
  deleteReport: (id: string) => ipcRenderer.invoke('delete-report', id),
  exportReport: (reportId: string, filePath: string) => ipcRenderer.invoke('export-report', reportId, filePath),

  // 设置
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings: any) => ipcRenderer.invoke('save-settings', settings),
  testApiConnection: (settings: any) => ipcRenderer.invoke('test-api-connection', settings),
  callApiReasoning: (settings: any, prompt: string) => ipcRenderer.invoke('call-api-reasoning', settings, prompt),

  // 文件系统
  showOpenDialog: (options: any) => ipcRenderer.invoke('show-open-dialog', options),
  showSaveDialog: (options: any) => ipcRenderer.invoke('show-save-dialog', options),
  readFile: (filePath: string) => ipcRenderer.invoke('read-file', filePath),
  writeFile: (filePath: string, content: string) => ipcRenderer.invoke('write-file', filePath, content),

  // 数据导入导出
  exportData: () => ipcRenderer.invoke('export-data'),
  importData: (filePath: string) => ipcRenderer.invoke('import-data', filePath),
  restoreBackupAsCompany: (filePath: string) => ipcRenderer.invoke('restore-backup-as-company', filePath),
  beginDocumentImport: (input: { fileName: string; bytes: Uint8Array }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.beginDocumentImport, input),
  recognizeOcrPage: (input: OcrPageInput) => ipcRenderer.invoke(OCR_CHANNELS.recognizePage, input),
  cancelOcrPage: (id: string) => ipcRenderer.invoke(OCR_CHANNELS.cancelPage, id),
  getDocumentImports: () => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.getDocumentImports),
  getDocumentImport: (id: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.getDocumentImport, id),
  getDocumentOriginal: (ref: { kind: 'job' | 'regulation'; id: string }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.getDocumentOriginal, ref),
  updateDocumentImportProgress: (input: { id: string; attempt: number; progress: number; stage?: string }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.updateDocumentImportProgress, input),
  saveDocumentCheckpoint: (input: { id: string; attempt: number; stage: string; value: unknown; completed: boolean }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.saveDocumentCheckpoint, input),
  saveDocumentDraft: (input: { id: string; attempt: number; draft: unknown }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.saveDocumentDraft, input),
  failDocumentImport: (input: { id: string; attempt: number; error: string }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.failDocumentImport, input),
  cancelDocumentImport: (id: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.cancelDocumentImport, id),
  retryDocumentImport: (id: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.retryDocumentImport, id),
  commitDocumentImport: (input: { id: string; attempt: number; draft?: unknown }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.commitDocumentImport, input),
  searchArticles: (query: string, options?: SearchArticlesOptions) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.searchArticles, { query, options }),
  getRegulationVersionOverview: () => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.overview),
  linkRegulationVersions: (input: LinkRegulationVersionsInput) => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.link, input),
  updateRegulationVersionMetadata: (input: UpdateRegulationVersionMetadataInput) => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.metadata, input),
  getRegulationVersionComparison: (comparisonId: string) => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.comparison, comparisonId),
  getRegulationVersionChange: (changeId: string) => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.change, changeId),
  setRegulationVersionReview: (input: SetRegulationVersionReviewInput) => ipcRenderer.invoke(REGULATION_VERSION_CHANNELS.review, input),
  addArticleEvidence: (input: { articleId: string; fileName: string; bytes: Uint8Array; note?: string; mimeType?: string }) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.addArticleEvidence, input),
  listArticleEvidence: (articleId: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.listArticleEvidence, { articleId }),
  readArticleEvidence: (id: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.readArticleEvidence, id),
  deleteArticleEvidence: (id: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.deleteArticleEvidence, id),
  adoptReasoningSuggestion: (logId: string) => ipcRenderer.invoke(DOCUMENT_IPC_CHANNELS.adoptReasoningSuggestion, { logId }),
  exportArticlesExcel: (regulationFileId: string) => ipcRenderer.invoke('export-articles-excel', regulationFileId),
  exportInventoryExcel: () => ipcRenderer.invoke('export-inventory-excel'),
  exportFileClausesExcel: () => ipcRenderer.invoke('export-file-clauses-excel'),
  importExcelTemplate: (filePaths: string[]) => ipcRenderer.invoke('import-excel-template', filePaths),
  downloadImportTemplate: () => ipcRenderer.invoke('download-import-template'),

  // 语义模型
  computeSimilarity: (text1: string, text2: string) => ipcRenderer.invoke('compute-similarity', text1, text2),
  computeBatchSimilarity: (target: string, candidates: string[]) => ipcRenderer.invoke('compute-batch-similarity', target, candidates),
  getModelStatus: () => ipcRenderer.invoke('get-model-status'),

  // Vault 同步
  syncToVault: (regulationFileId: string) => ipcRenderer.invoke('sync-to-vault', regulationFileId),
  setVaultPath: (path: string) => ipcRenderer.invoke('set-vault-path', path),
  getVaultPath: () => ipcRenderer.invoke('get-vault-path'),

  // 对话框
  showMessageBox: (options: any) => ipcRenderer.invoke('show-message-box', options),

  // 公司管理
  needsSetup: () => ipcRenderer.invoke('needs-setup'),
  getCompanyConfig: () => ipcRenderer.invoke('get-company-config'),
  getActiveCompany: () => ipcRenderer.invoke('get-active-company'),
  createCompany: (info: any) => ipcRenderer.invoke('create-company', info),
  switchCompany: (id: string) => ipcRenderer.invoke('switch-company', id),
  deleteCompany: (id: string) => ipcRenderer.invoke('delete-company', id),
  updateCompanyDataPath: (id: string, newBasePath: string) => ipcRenderer.invoke('update-company-data-path', id, newBasePath),
  getStartupState: () => ipcRenderer.invoke('get-startup-state'),
  scanCompanyData: (scanPath?: string) => ipcRenderer.invoke('scan-company-data', scanPath),
  recoverCompany: (dataPath: string) => ipcRenderer.invoke('recover-company', dataPath),
  validateCompanyData: (dirPath: string) => ipcRenderer.invoke('validate-company-data', dirPath),

  // 分类管理
  getCategories: () => ipcRenderer.invoke('get-categories'),
  updateFileCategory: (fileId: string, categoryId: string) => ipcRenderer.invoke('update-file-category', fileId, categoryId),

  // ==================== 危险作业许可管理 ====================

  // 作业申请
  getWorkPermits: (filters?: any) => ipcRenderer.invoke('get-work-permits', filters),
  getWorkPermitById: (id: string) => ipcRenderer.invoke('get-work-permit-by-id', id),
  createWorkPermit: (permit: any) => ipcRenderer.invoke('create-work-permit', permit),
  updateWorkPermit: (id: string, updates: import('../contracts/workPermits').WorkPermitUpdate) => ipcRenderer.invoke('update-work-permit', id, updates),
  deleteWorkPermit: (id: string) => ipcRenderer.invoke('delete-work-permit', id),
  transitionWorkPermitLifecycle: (input: import('../contracts/workPermits').WorkPermitLifecycleInput) => ipcRenderer.invoke('transition-work-permit-lifecycle', input),
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  submitWorkPermit: (id: string): Promise<IPCResult<never>> => ipcRenderer.invoke('submit-work-permit', id),
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  approveWorkPermit: (id: string, comments?: string): Promise<IPCResult<never>> => ipcRenderer.invoke('approve-work-permit', id, comments),
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  rejectWorkPermit: (id: string, comments: string): Promise<IPCResult<never>> => ipcRenderer.invoke('reject-work-permit', id, comments),

  // 作业类型
  getWorkTypes: () => ipcRenderer.invoke('get-work-types'),
  createWorkType: (type: any) => ipcRenderer.invoke('create-work-type', type),
  updateWorkType: (id: string, updates: any) => ipcRenderer.invoke('update-work-type', id, updates),
  deleteWorkType: (id: string) => ipcRenderer.invoke('delete-work-type', id),

  // 作业人员
  addWorkPermitPersonnel: (permitId: string, personnel: any) => ipcRenderer.invoke('add-work-permit-personnel', permitId, personnel),
  updateWorkPermitPersonnel: (id: string, updates: any) => ipcRenderer.invoke('update-work-permit-personnel', id, updates),
  deleteWorkPermitPersonnel: (id: string) => ipcRenderer.invoke('delete-work-permit-personnel', id),
  importPersonnelExcel: (permitId: string, filePath: string) => ipcRenderer.invoke('import-personnel-excel', permitId, filePath),
  exportPersonnelExcel: (permitId: string) => ipcRenderer.invoke('export-personnel-excel', permitId),

  // 人员资质
  addPersonnelCertificate: (personnelId: string, certificate: any) => ipcRenderer.invoke('add-personnel-certificate', personnelId, certificate),
  updatePersonnelCertificate: (id: string, updates: any) => ipcRenderer.invoke('update-personnel-certificate', id, updates),
  deletePersonnelCertificate: (id: string) => ipcRenderer.invoke('delete-personnel-certificate', id),
  validateCertificates: (permitId: string) => ipcRenderer.invoke('validate-certificates', permitId),

  // AI 分析
  triggerAiAnalysis: (permitId: string) => ipcRenderer.invoke('trigger-ai-analysis', permitId),
  getAiAnalysisReport: (reportId: string) => ipcRenderer.invoke('get-ai-analysis-report', reportId),
  getWeatherData: (location: string, date: number) => ipcRenderer.invoke('get-weather-data', location, date),
  getWeatherForecast: (location: string, days?: number) => ipcRenderer.invoke('get-weather-forecast', location, days),

  // 工厂区域
  getFactoryZones: () => ipcRenderer.invoke('get-factory-zones'),
  createFactoryZone: (zone: any) => ipcRenderer.invoke('create-factory-zone', zone),
  updateFactoryZone: (id: string, updates: any) => ipcRenderer.invoke('update-factory-zone', id, updates),
  deleteFactoryZone: (id: string) => ipcRenderer.invoke('delete-factory-zone', id),
  importFactoryMap: (filePath: string) => ipcRenderer.invoke('import-factory-map', filePath),
  importFactoryMapCAD: (filePath: string, baseZoneId?: string) => ipcRenderer.invoke('import-factory-map-cad', filePath, baseZoneId),
  importFactoryMapImage: (annotationJson: string, baseZoneId?: string) => ipcRenderer.invoke('import-factory-map-image', annotationJson, baseZoneId),
  exportFactoryMap: (filePath: string) => ipcRenderer.invoke('export-factory-map', filePath),
  importFactoryMapJson: (filePath: string) => ipcRenderer.invoke('import-factory-map-json', filePath),

  // 设备管理
  getEquipmentAssets: (filters?: any) => ipcRenderer.invoke('get-equipment-assets', filters),
  createEquipmentAsset: (asset: any) => ipcRenderer.invoke('create-equipment-asset', asset),
  updateEquipmentAsset: (id: string, updates: any) => ipcRenderer.invoke('update-equipment-asset', id, updates),
  deleteEquipmentAsset: (id: string) => ipcRenderer.invoke('delete-equipment-asset', id),
  exportEquipmentData: (filePath: string, format: 'json' | 'csv' | 'xlsx') => ipcRenderer.invoke('export-equipment-data', filePath, format),
  importEquipmentData: (filePath: string) => ipcRenderer.invoke('import-equipment-data', filePath),
  syncEquipmentExternal: (config: any) => ipcRenderer.invoke('sync-equipment-external', config),

  // 安全培训管理
  getTrainingJobs: () => ipcRenderer.invoke('get-training-jobs'),
  getTrainingJob: (id: string) => ipcRenderer.invoke('get-training-job', id),
  createTrainingJob: (job) => ipcRenderer.invoke('create-training-job', job),
  updateTrainingJob: (id, updates) => ipcRenderer.invoke('update-training-job', id, updates),
  collectTrainingSources: (id, scope) => ipcRenderer.invoke(TRAINING_C3_IPC_CHANNELS.collectTrainingSources, id, scope),
  saveTrainingChapter: (id, input) => ipcRenderer.invoke(TRAINING_C3_IPC_CHANNELS.saveTrainingChapter, id, input),
  exportTrainingPackage: (id, input) => ipcRenderer.invoke(TRAINING_C3_IPC_CHANNELS.exportTrainingPackage, id, input),
  deleteTrainingJob: (id: string) => ipcRenderer.invoke('delete-training-job', id),
  callAiTraining: (prompt: string, systemPrompt?: string) => ipcRenderer.invoke('call-ai-training', prompt, systemPrompt),

  // 双重预防机制
  dpGetActivities: (companyId: string) => ipcRenderer.invoke('dp-get-activities', companyId),
  dpSaveActivities: (activities: any[]) => ipcRenderer.invoke('dp-save-activities', activities),
  dpDeleteActivity: (id: number) => ipcRenderer.invoke('dp-delete-activity', id),
  dpGetRiskItems: (activityId: number) => ipcRenderer.invoke('dp-get-risk-items', activityId),
  dpSaveRiskItems: (items: any[]) => ipcRenderer.invoke('dp-save-risk-items', items),
  dpDeleteRiskItem: (id: number) => ipcRenderer.invoke('dp-delete-risk-item', id),
  dpUpdateRiskItem: (id: number, updates: any) => ipcRenderer.invoke('dp-update-risk-item', id, updates),
  dpGetControlMeasures: (riskItemId: number) => ipcRenderer.invoke('dp-get-control-measures', riskItemId),
  dpSaveControlMeasures: (measures: any[]) => ipcRenderer.invoke('dp-save-control-measures', measures),
  dpDeleteControlMeasure: (id: number) => ipcRenderer.invoke('dp-delete-control-measure', id),
  dpGetInspectionItems: (riskItemId: number) => ipcRenderer.invoke('dp-get-inspection-items', riskItemId),
  dpSaveInspectionItems: (items: any[]) => ipcRenderer.invoke('dp-save-inspection-items', items),
  dpDeleteInspectionItem: (id: number) => ipcRenderer.invoke('dp-delete-inspection-item', id),
  dpExportRiskExcel: (companyId: string) => ipcRenderer.invoke('dp-export-risk-excel', companyId),
  dpExportInspectionExcel: (companyId: string) => ipcRenderer.invoke('dp-export-inspection-excel', companyId),
  dpExportPdfReport: (companyId: string) => ipcRenderer.invoke('dp-export-pdf-report', companyId),
  generateRiskCandidates: (activityId: number, scope?: RegulationScopeInput) => ipcRenderer.invoke(RISK_CANDIDATE_IPC_CHANNELS.generate, activityId, scope),
  adoptRiskCandidate: (input: AdoptRiskCandidateInput) => ipcRenderer.invoke(RISK_CANDIDATE_IPC_CHANNELS.adopt, input),
  generateRiskFollowupCandidates: (input: GenerateRiskFollowupCandidatesInput) =>
    ipcRenderer.invoke(RISK_FOLLOWUP_IPC_CHANNELS.generate, input),
  adoptRiskFollowupCandidate: (input: AdoptRiskFollowupCandidateInput) =>
    ipcRenderer.invoke(RISK_FOLLOWUP_IPC_CHANNELS.adopt, input),
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
