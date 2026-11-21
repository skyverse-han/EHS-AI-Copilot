export { DOCUMENT_IPC_CHANNELS } from '../contracts/documents';

// IPC 通道名称常量
export const IPC_CHANNELS = {
  GET_COMPANY_SESSION: 'get-company-session',
  RESTORE_BACKUP_AS_COMPANY: 'restore-backup-as-company',
  // 法规文件
  GET_REGULATION_FILES: 'get-regulation-files',
  ADD_REGULATION_FILE: 'add-regulation-file',
  UPDATE_REGULATION_FILE: 'update-regulation-file',
  DELETE_REGULATION_FILE: 'delete-regulation-file',
  BATCH_DELETE_FILES: 'batch-delete-files',

  // 条款
  GET_ARTICLES: 'get-articles',
  UPDATE_ARTICLE_STATUS: 'update-article-status',
  UPDATE_ARTICLE_NOTE: 'update-article-note',
  UPDATE_ARTICLE_NON_COMPLIANCE: 'update-article-non-compliance',
  BATCH_UPDATE_ARTICLES: 'batch-update-articles',

  // 推理日志
  SAVE_REASONING_LOG: 'save-reasoning-log',
  GET_REASONING_LOGS: 'get-reasoning-logs',
  UPDATE_REASONING_LOG_ACTION: 'update-reasoning-log-action',

  // 报告
  GENERATE_REPORT: 'generate-report',
  GET_REPORTS: 'get-reports',
  DELETE_REPORT: 'delete-report',
  EXPORT_REPORT: 'export-report',

  // 设置
  GET_SETTINGS: 'get-settings',
  SAVE_SETTINGS: 'save-settings',
  TEST_API_CONNECTION: 'test-api-connection',
  CALL_API_REASONING: 'call-api-reasoning',

  // 文件系统
  SHOW_OPEN_DIALOG: 'show-open-dialog',
  SHOW_SAVE_DIALOG: 'show-save-dialog',
  READ_FILE: 'read-file',
  WRITE_FILE: 'write-file',

  // 数据导入导出
  EXPORT_DATA: 'export-data',
  IMPORT_DATA: 'import-data',
  EXPORT_ARTICLES_EXCEL: 'export-articles-excel',
  EXPORT_INVENTORY_EXCEL: 'export-inventory-excel',
  EXPORT_FILE_CLAUSES_EXCEL: 'export-file-clauses-excel',
  IMPORT_EXCEL_TEMPLATE: 'import-excel-template',
  DOWNLOAD_IMPORT_TEMPLATE: 'download-import-template',

  // 语义模型
  COMPUTE_SIMILARITY: 'compute-similarity',
  COMPUTE_BATCH_SIMILARITY: 'compute-batch-similarity',
  GET_MODEL_STATUS: 'get-model-status',

  // Vault 同步
  SYNC_TO_VAULT: 'sync-to-vault',
  SET_VAULT_PATH: 'set-vault-path',
  GET_VAULT_PATH: 'get-vault-path',

  // 分类管理
  GET_CATEGORIES: 'get-categories',
  UPDATE_FILE_CATEGORY: 'update-file-category',

  // 公司管理（启动恢复）
  GET_STARTUP_STATE: 'get-startup-state',
  SCAN_COMPANY_DATA: 'scan-company-data',
  RECOVER_COMPANY: 'recover-company',
  VALIDATE_COMPANY_DATA: 'validate-company-data',

  // 危险作业许可管理
  GET_WORK_PERMITS: 'get-work-permits',
  GET_WORK_PERMIT_BY_ID: 'get-work-permit-by-id',
  CREATE_WORK_PERMIT: 'create-work-permit',
  UPDATE_WORK_PERMIT: 'update-work-permit',
  DELETE_WORK_PERMIT: 'delete-work-permit',
  TRANSITION_WORK_PERMIT_LIFECYCLE: 'transition-work-permit-lifecycle',
  SUBMIT_WORK_PERMIT: 'submit-work-permit',
  APPROVE_WORK_PERMIT: 'approve-work-permit',
  REJECT_WORK_PERMIT: 'reject-work-permit',

  // 作业类型
  GET_WORK_TYPES: 'get-work-types',
  CREATE_WORK_TYPE: 'create-work-type',
  UPDATE_WORK_TYPE: 'update-work-type',
  DELETE_WORK_TYPE: 'delete-work-type',

  // 作业人员
  ADD_WORK_PERMIT_PERSONNEL: 'add-work-permit-personnel',
  UPDATE_WORK_PERMIT_PERSONNEL: 'update-work-permit-personnel',
  DELETE_WORK_PERMIT_PERSONNEL: 'delete-work-permit-personnel',
  IMPORT_PERSONNEL_EXCEL: 'import-personnel-excel',
  EXPORT_PERSONNEL_EXCEL: 'export-personnel-excel',

  // 人员资质
  ADD_PERSONNEL_CERTIFICATE: 'add-personnel-certificate',
  UPDATE_PERSONNEL_CERTIFICATE: 'update-personnel-certificate',
  DELETE_PERSONNEL_CERTIFICATE: 'delete-personnel-certificate',
  VALIDATE_CERTIFICATES: 'validate-certificates',

  // AI 分析
  TRIGGER_AI_ANALYSIS: 'trigger-ai-analysis',
  GET_AI_ANALYSIS_REPORT: 'get-ai-analysis-report',
  GET_WEATHER_DATA: 'get-weather-data',

  // 工厂区域
  GET_FACTORY_ZONES: 'get-factory-zones',
  CREATE_FACTORY_ZONE: 'create-factory-zone',
  UPDATE_FACTORY_ZONE: 'update-factory-zone',
  DELETE_FACTORY_ZONE: 'delete-factory-zone',
  IMPORT_FACTORY_MAP: 'import-factory-map',

  // 设备管理
  GET_EQUIPMENT_ASSETS: 'get-equipment-assets',
  CREATE_EQUIPMENT_ASSET: 'create-equipment-asset',
  UPDATE_EQUIPMENT_ASSET: 'update-equipment-asset',
  DELETE_EQUIPMENT_ASSET: 'delete-equipment-asset',

  // 安全培训管理
  GET_TRAINING_JOBS: 'get-training-jobs',
  GET_TRAINING_JOB: 'get-training-job',
  CREATE_TRAINING_JOB: 'create-training-job',
  UPDATE_TRAINING_JOB: 'update-training-job',
  DELETE_TRAINING_JOB: 'delete-training-job',
  CALL_AI_TRAINING: 'call-ai-training',

  // 双重预防机制
  DP_GET_ACTIVITIES: 'dp-get-activities',
  DP_SAVE_ACTIVITIES: 'dp-save-activities',
  DP_DELETE_ACTIVITY: 'dp-delete-activity',
  DP_GET_RISK_ITEMS: 'dp-get-risk-items',
  DP_SAVE_RISK_ITEMS: 'dp-save-risk-items',
  DP_DELETE_RISK_ITEM: 'dp-delete-risk-item',
  DP_UPDATE_RISK_ITEM: 'dp-update-risk-item',
  DP_GET_CONTROL_MEASURES: 'dp-get-control-measures',
  DP_SAVE_CONTROL_MEASURES: 'dp-save-control-measures',
  DP_DELETE_CONTROL_MEASURE: 'dp-delete-control-measure',
  DP_GET_INSPECTION_ITEMS: 'dp-get-inspection-items',
  DP_SAVE_INSPECTION_ITEMS: 'dp-save-inspection-items',
  DP_DELETE_INSPECTION_ITEM: 'dp-delete-inspection-item',
  DP_EXPORT_RISK_EXCEL: 'dp-export-risk-excel',
  DP_EXPORT_INSPECTION_EXCEL: 'dp-export-inspection-excel',
  DP_EXPORT_PDF_REPORT: 'dp-export-pdf-report',
} as const;

// IPC 结果包装类型
export interface IPCResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  details?: unknown;
}

// API 连通性测试结果
export interface ApiTestResult {
  success: boolean;
  latencyMs: number;
  httpStatus: number;
  statusText: string;
  error?: string;
}

// API 服务商标识
export type ApiProviderId = 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'qwen' | 'glm' | 'kimi' | 'minimax' | 'mimo' | 'custom';

// 设置项类型
export interface AppSettings {
  vaultPath: string;
  apiKey: string;
  apiTokenPlan: string;
  apiProvider: ApiProviderId;
  apiAuthMethod: 'api_key' | 'token_plan';
  apiModel: string;
  apiBaseUrl: string;
  apiEnabled: boolean;
  autoReasoning: boolean;
  confidenceThreshold: number;
  modelPath: string;
  // OpenWeatherMap API Key
  openWeatherMapApiKey?: string;
}
