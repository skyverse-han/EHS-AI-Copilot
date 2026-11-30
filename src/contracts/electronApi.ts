import type { SearchArticlesOptions } from './documents';
import type * as Remediation from './remediation';
import type { OcrPageInput } from './ocr';
import type * as Versions from './regulationVersions';
import type { RegulationScopeInput, RegulationScopePreview } from './regulationScope';
import type { RegulationFileMetadataUpdate, Stage2Output, TrainingJob } from '../types';
import type { CreateTrainingJobInput, ExportTrainingPackageInput, SaveTrainingChapterInput, UpdateTrainingJobInput } from './trainingC3';
import type { AdoptRiskCandidateInput, AdoptRiskCandidateResult, GenerateRiskCandidatesResult } from './riskCandidates';
import type {
  AdoptRiskFollowupCandidateInput, AdoptRiskFollowupCandidateResult,
  GenerateRiskFollowupCandidatesInput, GenerateRiskFollowupCandidatesResult,
} from './riskFollowup';
import type {
  ArticleEvidence,
  ArticleEvidenceRead,
  AdoptReasoningSuggestionResult,
  BeginDocumentImportInput,
  CommitDocumentImportInput,
  DocumentCommitResult,
  DocumentArticleSearchPage,
  DocumentOriginal,
  DocumentOriginalRef,
  ImportJob,
  SaveDocumentCheckpointInput,
  SaveDocumentDraftInput,
  UpdateDocumentImportProgressInput,
} from './documents';
import type { ArticleAssessmentMethod, ArticleAssessmentValue } from './ipc';
import type { WorkPermit, WorkPermitLifecycleInput, WorkPermitQualification, WorkPermitUpdate } from './workPermits';

export interface CompanySession {
  companyId: string | null;
  revision: number;
}

export type IPCResult<T = any> =
  | { success: true; data: T; error?: never; code?: never; details?: never }
  | { success: false; data?: never; error: string; code?: string; details?: unknown };

/** Pure renderer DTO kept here so the strict IPC contract does not pull in the
 * legacy application-wide types module and its runtime-adjacent dependencies. */
export interface ReasoningLogDTO {
  id: string;
  timestamp: number;
  targetArticleId: string;
  targetArticleContent: string;
  modelUsed: 'local' | 'api';
  matchedArticles: Array<{
    articleId: string;
    regulationName: string;
    articleNumber: string;
    content: string;
    similarity: number;
    isCompliant: boolean | null;
  }>;
  conclusion: string;
  confidence: number;
  logicChain: string[];
  requiresManualReview: boolean;
  userAction: 'accepted' | 'overridden' | 'skipped' | null;
  overrideValue?: boolean;
  overrideReason?: string;
  provenance?: Record<string, unknown>;
}

/** The single renderer-facing type for the contextBridge API. */
export interface ElectronAPI {
  recognizeOcrPage(input: OcrPageInput): Promise<IPCResult<string>>;
  cancelOcrPage(id: string): Promise<IPCResult<void>>;
  getRegulationVersionOverview(): Promise<IPCResult<Versions.RegulationVersionOverview>>;
  linkRegulationVersions(input: Versions.LinkRegulationVersionsInput): Promise<IPCResult<Versions.RegulationVersionComparison>>;
  updateRegulationVersionMetadata(input: Versions.UpdateRegulationVersionMetadataInput): Promise<IPCResult<Versions.RegulationVersionMetadata>>;
  getRegulationVersionComparison(comparisonId: string): Promise<IPCResult<Versions.RegulationVersionComparisonDetail>>;
  getRegulationVersionChange(changeId: string): Promise<IPCResult<Versions.RegulationVersionChangeDetail>>;
  setRegulationVersionReview(input: Versions.SetRegulationVersionReviewInput): Promise<IPCResult<Versions.RegulationVersionChange>>;
  getRiskCompanyProfile(): Promise<IPCResult<Remediation.RiskCompanyProfile>>;
  saveRiskCompanyProfile(profile: Remediation.RiskCompanyProfile): Promise<IPCResult<Remediation.RiskCompanyProfile>>;
  recordInspection(input: Remediation.RecordInspectionInput): Promise<IPCResult<Remediation.InspectionExecution>>;
  listInspectionExecutions(): Promise<IPCResult<Remediation.InspectionExecution[]>>;
  createRemediation(input: Remediation.CreateRemediationInput): Promise<IPCResult<Remediation.RemediationOrder>>;
  listRemediations(): Promise<IPCResult<Remediation.RemediationOrder[]>>;
  listRemediationOrderSummaries(): Promise<IPCResult<Remediation.RemediationOrderSummary[]>>;
  getRemediation(id: string): Promise<IPCResult<Remediation.RemediationOrder>>;
  transitionRemediation(input: Remediation.TransitionRemediationInput): Promise<IPCResult<Remediation.RemediationOrder>>;
  addRemediationEvidence(input: Remediation.AddRemediationEvidenceInput): Promise<IPCResult<Remediation.RemediationOrder>>;
  removeRemediationEvidence(input: Remediation.RemoveRemediationEvidenceInput): Promise<IPCResult<Remediation.RemediationOrder>>;
  readRemediationEvidence(id: string): Promise<IPCResult<Remediation.RemediationEvidenceRead>>;
  getCompanySession(): Promise<IPCResult<CompanySession>>;
  onCompanySessionChanged(listener: (session: CompanySession) => void): () => void;

  beginDocumentImport(input: BeginDocumentImportInput): Promise<IPCResult<ImportJob>>;
  getDocumentImports(): Promise<IPCResult<ImportJob[]>>;
  getDocumentImport(id: string): Promise<IPCResult<ImportJob>>;
  getDocumentOriginal(ref: DocumentOriginalRef): Promise<IPCResult<DocumentOriginal>>;
  updateDocumentImportProgress(input: UpdateDocumentImportProgressInput): Promise<IPCResult<ImportJob>>;
  saveDocumentCheckpoint(input: SaveDocumentCheckpointInput): Promise<IPCResult<ImportJob>>;
  saveDocumentDraft(input: SaveDocumentDraftInput): Promise<IPCResult<ImportJob>>;
  failDocumentImport(input: { id: string; attempt: number; error: string }): Promise<IPCResult<ImportJob>>;
  cancelDocumentImport(id: string): Promise<IPCResult<ImportJob>>;
  retryDocumentImport(id: string): Promise<IPCResult<ImportJob>>;
  commitDocumentImport(input: CommitDocumentImportInput): Promise<IPCResult<DocumentCommitResult>>;
  searchArticles(query: string, options?: SearchArticlesOptions): Promise<IPCResult<DocumentArticleSearchPage>>;
  addArticleEvidence(input: { articleId: string; fileName: string; bytes: Uint8Array; note?: string; mimeType?: string }): Promise<IPCResult<ArticleEvidence>>;
  listArticleEvidence(articleId: string): Promise<IPCResult<ArticleEvidence[]>>;
  readArticleEvidence(id: string): Promise<IPCResult<ArticleEvidenceRead>>;
  deleteArticleEvidence(id: string): Promise<IPCResult<void>>;
  adoptReasoningSuggestion(logId: string): Promise<IPCResult<AdoptReasoningSuggestionResult>>;

  addArticle: (...args: any[]) => Promise<IPCResult>;
  addPersonnelCertificate: (...args: any[]) => Promise<IPCResult>;
  addRegulationFile: (...args: any[]) => Promise<IPCResult>;
  addWorkPermitPersonnel: (...args: any[]) => Promise<IPCResult>;
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  approveWorkPermit: (id: string, comments?: string) => Promise<IPCResult<never>>;
  batchDeleteFiles: (...args: any[]) => Promise<IPCResult>;
  batchUpdateArticles: (...args: any[]) => Promise<IPCResult>;
  batchUpdateArticleStatus(articleIds: string[], isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod): Promise<IPCResult>;
  callAiTraining: (...args: any[]) => Promise<IPCResult>;
  callApiReasoning: (...args: any[]) => Promise<IPCResult>;
  computeBatchSimilarity: (...args: any[]) => Promise<IPCResult>;
  computeSimilarity: (...args: any[]) => Promise<IPCResult>;
  createCompany: (...args: any[]) => Promise<IPCResult>;
  createEquipmentAsset: (...args: any[]) => Promise<IPCResult>;
  createFactoryZone: (...args: any[]) => Promise<IPCResult>;
  createTrainingJob: (job: CreateTrainingJobInput) => Promise<IPCResult<TrainingJob>>;
  collectTrainingSources: (jobId: string, scope?: RegulationScopeInput) => Promise<IPCResult<Stage2Output>>;
  previewRegulationScope: (asOf: string) => Promise<IPCResult<RegulationScopePreview>>;
  saveTrainingChapter: (jobId: string, input: SaveTrainingChapterInput) => Promise<IPCResult<TrainingJob>>;
  exportTrainingPackage: (jobId: string, input: ExportTrainingPackageInput) => Promise<IPCResult<TrainingJob>>;
  createWorkPermit: (...args: any[]) => Promise<IPCResult>;
  createWorkType: (...args: any[]) => Promise<IPCResult>;
  deleteArticle: (...args: any[]) => Promise<IPCResult>;
  deleteCompany: (...args: any[]) => Promise<IPCResult>;
  deleteEquipmentAsset: (...args: any[]) => Promise<IPCResult>;
  deleteFactoryZone: (...args: any[]) => Promise<IPCResult>;
  deletePersonnelCertificate: (...args: any[]) => Promise<IPCResult>;
  deleteRegulationFile: (...args: any[]) => Promise<IPCResult>;
  deleteReport: (...args: any[]) => Promise<IPCResult>;
  deleteTrainingJob: (...args: any[]) => Promise<IPCResult>;
  deleteWorkPermit: (...args: any[]) => Promise<IPCResult>;
  deleteWorkPermitPersonnel: (...args: any[]) => Promise<IPCResult>;
  deleteWorkType: (...args: any[]) => Promise<IPCResult>;
  downloadImportTemplate: (...args: any[]) => Promise<IPCResult>;
  dpDeleteActivity: (...args: any[]) => Promise<IPCResult>;
  dpDeleteControlMeasure: (...args: any[]) => Promise<IPCResult>;
  dpDeleteInspectionItem: (...args: any[]) => Promise<IPCResult>;
  dpDeleteRiskItem: (...args: any[]) => Promise<IPCResult>;
  dpExportInspectionExcel: (companyId: string) => Promise<IPCResult>;
  dpExportPdfReport: (companyId: string) => Promise<IPCResult>;
  generateRiskCandidates: (activityId: number, scope?: RegulationScopeInput) => Promise<IPCResult<GenerateRiskCandidatesResult>>;
  adoptRiskCandidate: (input: AdoptRiskCandidateInput) => Promise<IPCResult<AdoptRiskCandidateResult>>;
  generateRiskFollowupCandidates: (input: GenerateRiskFollowupCandidatesInput) => Promise<IPCResult<GenerateRiskFollowupCandidatesResult>>;
  adoptRiskFollowupCandidate: (input: AdoptRiskFollowupCandidateInput) => Promise<IPCResult<AdoptRiskFollowupCandidateResult>>;
  dpExportRiskExcel: (companyId: string) => Promise<IPCResult>;
  dpGetActivities: (companyId: string) => Promise<IPCResult>;
  dpGetControlMeasures: (...args: any[]) => Promise<IPCResult>;
  dpGetInspectionItems: (...args: any[]) => Promise<IPCResult>;
  dpGetRiskItems: (...args: any[]) => Promise<IPCResult>;
  dpSaveActivities: (...args: any[]) => Promise<IPCResult>;
  dpSaveControlMeasures: (...args: any[]) => Promise<IPCResult>;
  dpSaveInspectionItems: (...args: any[]) => Promise<IPCResult>;
  dpSaveRiskItems: (...args: any[]) => Promise<IPCResult>;
  dpUpdateRiskItem: (...args: any[]) => Promise<IPCResult>;
  exportArticlesExcel: (...args: any[]) => Promise<IPCResult>;
  exportData: (...args: any[]) => Promise<IPCResult>;
  exportEquipmentData: (...args: any[]) => Promise<IPCResult>;
  exportFactoryMap: (...args: any[]) => Promise<IPCResult>;
  exportFileClausesExcel: (...args: any[]) => Promise<IPCResult>;
  exportInventoryExcel: (...args: any[]) => Promise<IPCResult>;
  exportPersonnelExcel: (...args: any[]) => Promise<IPCResult>;
  exportReport: (...args: any[]) => Promise<IPCResult>;
  generateReport: (type: 'single' | 'enterprise', regulationFileId?: string, fileIds?: string[], scope?: RegulationScopeInput) => Promise<IPCResult>;
  getActiveCompany: (...args: any[]) => Promise<IPCResult>;
  getAiAnalysisReport: (...args: any[]) => Promise<IPCResult>;
  getArticles: (...args: any[]) => Promise<IPCResult>;
  getCategories: (...args: any[]) => Promise<IPCResult>;
  getCompanyConfig: (...args: any[]) => Promise<IPCResult>;
  getEquipmentAssets: (...args: any[]) => Promise<IPCResult>;
  getFactoryZones: (...args: any[]) => Promise<IPCResult>;
  getModelStatus: (...args: any[]) => Promise<IPCResult>;
  getReasoningLogs(articleId?: string): Promise<IPCResult<ReasoningLogDTO[]>>;
  getRegulationFiles: (...args: any[]) => Promise<IPCResult>;
  getReports: (...args: any[]) => Promise<IPCResult>;
  getSettings: (...args: any[]) => Promise<IPCResult>;
  getStartupState: (...args: any[]) => Promise<IPCResult>;
  getTrainingJob: (id: string) => Promise<IPCResult<TrainingJob | null>>;
  getTrainingJobs: () => Promise<IPCResult<TrainingJob[]>>;
  getVaultPath: (...args: any[]) => Promise<IPCResult>;
  getWeatherData: (...args: any[]) => Promise<IPCResult>;
  getWeatherForecast: (...args: any[]) => Promise<IPCResult>;
  getWorkPermitById: (id: string) => Promise<IPCResult<WorkPermit | null>>;
  getWorkPermits: (filters?: { status?: string; startDate?: number; endDate?: number }) => Promise<IPCResult<WorkPermit[]>>;
  getWorkTypes: (...args: any[]) => Promise<IPCResult>;
  importData: (...args: any[]) => Promise<IPCResult>;
  importEquipmentData: (...args: any[]) => Promise<IPCResult>;
  importExcelTemplate: (...args: any[]) => Promise<IPCResult>;
  importFactoryMap: (...args: any[]) => Promise<IPCResult>;
  importFactoryMapCAD: (...args: any[]) => Promise<IPCResult>;
  importFactoryMapImage: (...args: any[]) => Promise<IPCResult>;
  importFactoryMapJson: (...args: any[]) => Promise<IPCResult>;
  importPersonnelExcel: (...args: any[]) => Promise<IPCResult>;
  needsSetup: (...args: any[]) => Promise<IPCResult>;
  readFile: (...args: any[]) => Promise<IPCResult>;
  recoverCompany: (...args: any[]) => Promise<IPCResult>;
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  rejectWorkPermit: (id: string, comments: string) => Promise<IPCResult<never>>;
  restoreBackupAsCompany: (...args: any[]) => Promise<IPCResult>;
  saveReasoningLog: (...args: any[]) => Promise<IPCResult>;
  saveSettings: (...args: any[]) => Promise<IPCResult>;
  scanCompanyData: (...args: any[]) => Promise<IPCResult>;
  setVaultPath: (...args: any[]) => Promise<IPCResult>;
  showMessageBox: (...args: any[]) => Promise<IPCResult<{ response: number; checkboxChecked?: boolean }>>;
  showOpenDialog: (...args: any[]) => Promise<IPCResult<{ canceled: boolean; filePaths: string[] }>>;
  showSaveDialog: (...args: any[]) => Promise<IPCResult<{ canceled: boolean; filePath?: string }>>;
  transitionWorkPermitLifecycle: (input: WorkPermitLifecycleInput) => Promise<IPCResult<WorkPermit>>;
  /** @deprecated 仅兼容返回拒绝；请使用 transitionWorkPermitLifecycle。 */
  submitWorkPermit: (id: string) => Promise<IPCResult<never>>;
  switchCompany: (...args: any[]) => Promise<IPCResult>;
  syncEquipmentExternal: (...args: any[]) => Promise<IPCResult>;
  syncToVault: (...args: any[]) => Promise<IPCResult>;
  testApiConnection: (...args: any[]) => Promise<IPCResult>;
  triggerAiAnalysis: (...args: any[]) => Promise<IPCResult>;
  updateArticleContent: (...args: any[]) => Promise<IPCResult>;
  updateArticleNonCompliance: (...args: any[]) => Promise<IPCResult>;
  updateArticleNote: (...args: any[]) => Promise<IPCResult>;
  updateArticleReasoning: (...args: any[]) => Promise<IPCResult>;
  updateArticleStatus(articleId: string, isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod, confidence?: number): Promise<IPCResult<void>>;
  updateCompanyDataPath: (...args: any[]) => Promise<IPCResult>;
  updateEquipmentAsset: (...args: any[]) => Promise<IPCResult>;
  updateFactoryZone: (...args: any[]) => Promise<IPCResult>;
  updateFileCategory: (...args: any[]) => Promise<IPCResult>;
  updatePersonnelCertificate: (...args: any[]) => Promise<IPCResult>;
  updateReasoningLogAction: (...args: any[]) => Promise<IPCResult>;
  updateRegulationFile: (update: RegulationFileMetadataUpdate) => Promise<IPCResult<void>>;
  updateTrainingJob: (id: string, updates: UpdateTrainingJobInput) => Promise<IPCResult<TrainingJob>>;
  updateWorkPermit: (id: string, updates: WorkPermitUpdate) => Promise<IPCResult<WorkPermit>>;
  updateWorkPermitPersonnel: (...args: any[]) => Promise<IPCResult>;
  updateWorkType: (...args: any[]) => Promise<IPCResult>;
  validateCertificates: (id: string) => Promise<IPCResult<WorkPermitQualification>>;
  validateCompanyData: (...args: any[]) => Promise<IPCResult>;
  writeFile: (...args: any[]) => Promise<IPCResult>;
}
