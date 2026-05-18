// IPC 通道名称常量
export const IPC_CHANNELS = {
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
} as const;

// IPC 结果包装类型
export interface IPCResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

// 设置项类型
export interface AppSettings {
  vaultPath: string;
  apiKey: string;
  apiProvider: 'anthropic' | 'openai';
  apiEnabled: boolean;
  autoReasoning: boolean;
  confidenceThreshold: number;
  modelPath: string;
}
