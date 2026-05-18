import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  // 法规文件
  getRegulationFiles: () => ipcRenderer.invoke('get-regulation-files'),
  addRegulationFile: (file: any, articles: any[]) => ipcRenderer.invoke('add-regulation-file', file, articles),
  deleteRegulationFile: (id: string) => ipcRenderer.invoke('delete-regulation-file', id),
  batchDeleteFiles: (ids: string[]) => ipcRenderer.invoke('batch-delete-files', ids),
  updateRegulationFile: (file: any) => ipcRenderer.invoke('update-regulation-file', file),

  // 条款
  getArticles: (regulationFileId: string) => ipcRenderer.invoke('get-articles', regulationFileId),
  updateArticleStatus: (articleId: string, isCompliant: boolean | null, method: string, confidence?: number) =>
    ipcRenderer.invoke('update-article-status', articleId, isCompliant, method, confidence),
  updateArticleNote: (articleId: string, notes: string) => ipcRenderer.invoke('update-article-note', articleId, notes),
  updateArticleNonCompliance: (articleId: string, detail: any) => ipcRenderer.invoke('update-article-non-compliance', articleId, detail),
  updateArticleReasoning: (articleId: string, reasoning: any) => ipcRenderer.invoke('update-article-reasoning', articleId, reasoning),
  updateArticleContent: (articleId: string, content: string) => ipcRenderer.invoke('update-article-content', articleId, content),
  deleteArticle: (articleId: string) => ipcRenderer.invoke('delete-article', articleId),
  addArticle: (article: any) => ipcRenderer.invoke('add-article', article),
  batchUpdateArticleStatus: (articleIds: string[], isCompliant: boolean | null, method: string) => ipcRenderer.invoke('batch-update-article-status', articleIds, isCompliant, method),
  batchUpdateArticles: (updates: any[]) => ipcRenderer.invoke('batch-update-articles', updates),

  // 推理日志
  saveReasoningLog: (log: any) => ipcRenderer.invoke('save-reasoning-log', log),
  getReasoningLogs: (articleId?: string) => ipcRenderer.invoke('get-reasoning-logs', articleId),
  updateReasoningLogAction: (logId: string, action: string, overrideValue?: boolean, overrideReason?: string) =>
    ipcRenderer.invoke('update-reasoning-log-action', logId, action, overrideValue, overrideReason),

  // 报告
  generateReport: (type: string, regulationFileId?: string, fileIds?: string[]) => ipcRenderer.invoke('generate-report', type, regulationFileId, fileIds),
  getReports: (type?: string) => ipcRenderer.invoke('get-reports', type),
  deleteReport: (id: string) => ipcRenderer.invoke('delete-report', id),
  exportReport: (reportId: string, filePath: string) => ipcRenderer.invoke('export-report', reportId, filePath),

  // 设置
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings: any) => ipcRenderer.invoke('save-settings', settings),

  // 文件系统
  showOpenDialog: (options: any) => ipcRenderer.invoke('show-open-dialog', options),
  showSaveDialog: (options: any) => ipcRenderer.invoke('show-save-dialog', options),
  readFile: (filePath: string) => ipcRenderer.invoke('read-file', filePath),
  writeFile: (filePath: string, content: string) => ipcRenderer.invoke('write-file', filePath, content),

  // 数据导入导出
  exportData: () => ipcRenderer.invoke('export-data'),
  importData: (filePath: string) => ipcRenderer.invoke('import-data', filePath),
  exportArticlesExcel: (regulationFileId: string) => ipcRenderer.invoke('export-articles-excel', regulationFileId),
  exportInventoryExcel: () => ipcRenderer.invoke('export-inventory-excel'),
  exportFileClausesExcel: (regulationFileId: string) => ipcRenderer.invoke('export-file-clauses-excel', regulationFileId),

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
});
