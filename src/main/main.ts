import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import crypto from 'crypto';

import { initDatabase, seedCompanyProfile } from '../db/init';
import { closeDB, getDB, isDBReady, getDBPath } from '../db/database';
import * as regFiles from '../db/regulationFiles';
import * as articles from '../db/articles';
import * as reasoningLogs from '../db/reasoningLogs';
import * as reports from '../db/reports';
import * as settings from '../db/settings';
import * as workPermits from '../db/workPermits';
import * as safetyTraining from '../db/safetyTraining';
import { TRAINING_C3_IPC_CHANNELS, type CreateTrainingJobInput, type ExportTrainingPackageInput, type UpdateTrainingJobInput } from '../contracts/trainingC3';
import { registerTrainingC3Ipc } from './trainingC3Ipc';
import { registerRegulationVersionIpc } from './regulationVersionIpc';
import { registerCompanyIpc } from './companyIpc';
import { regulationScopeSnapshotSchema, type RegulationScopeInput } from '../contracts/regulationScope';
import { OCR_CHANNELS, OCR_MAX_IMAGE_BYTES, type OcrPageInput } from '../contracts/ocr';
import { recognizeOcrPage, cancelOcrPage, disposeOcrWorker } from './ocrService';
import { generateTrainingPackage } from './trainingExport';
import { initModel, getModelStatus, computeSimilarity, computeBatchSimilarity } from './modelService';
import { syncVaultImmediate, scheduleVaultSync, flushVaultSync, cancelVaultSync } from './vaultSync';
import { RegulationFile, RegulationFileMetadataUpdate, RegulationArticle, ReasoningLog, DiscoveredCompany, StartupState } from '../types';
import { readConfig, writeConfig, getActiveCompany, getActiveCompanyDataPath, scanForCompanyData, recoverCompany, writeCompanyMetadata } from './configManager';
import { validateDatabaseIntegrity } from '../db/database';
import { generateExcelBuffer, generateInventoryExcel, generateFileWithClausesExcel, generateAllFilesWithClausesExcel } from './excelExporter';
import { importExcelTemplate, generateImportTemplateBuffer } from './excelImporter';
import { importPersonnelExcel, generatePersonnelExcel } from './personnelExcel';
import { generateRiskExcel, generateInspectionExcel } from './riskExcel';
import { generateRiskPdf } from './riskPdf';
import { wrapIpcHandler, AppError, ErrorCode, getCurrentIpcAbortSignal, getCurrentIpcRequestId, assertCurrentIpcTransitionRequest, assertCurrentIpcBusinessRequest } from './ipcWrapper';
import { pingProvider, callReasoning } from './apiClient';
import { getWeatherAnalysis, getWeatherForecast } from '../services/weatherService';
import { companySessionGate, SESSION_CONTROL_CHANNELS } from './sessionGate';
import { validateSecureFilePath, validateSecurePath, PathSecurityError } from '../utils/pathSecurity';
import { createBackupArchive, inspectBackupArchive, restoreBackupArchive } from './backupService';
import { parseCADFile, convertCADToZones, parseImageAnnotation, convertImageAnnotationToZones, exportFactoryMap, importFactoryMap } from '../services/factoryMapService';
import { syncEquipmentFromExternalSystem, fetchEquipmentFromExternalSystem, exportEquipmentData } from '../services/equipmentService';
import { recoverInterruptedDocumentImports } from './documentService';
import { registerDocumentIpc } from './documentIpc';
import { registerRemediationIpc } from './remediationIpc';
import { registerRiskCandidateIpc } from './riskCandidateIpc';
import { registerRiskFollowupIpc } from './riskFollowupIpc';
import { buildComplianceExportSnapshot, buildComplianceReportSnapshot } from './reportService';
import { getVaultReportRelativePath } from './vaultPaths';
import type { ArticleAssessmentMethod, ArticleAssessmentValue } from '../contracts/ipc';

/**
 * Test/E2E isolation must happen before electron-log, configManager or any
 * other module asks Electron for userData.  Only a child directory of the
 * operating system temp directory is accepted, so a test cannot redirect the
 * app to a real profile by accident.
 */
function configureTestUserDataIsolation(): void {
  if (process.env.COMPLIANCE_VAULT_TEST_MODE !== '1') return;
  const requested = process.env.COMPLIANCE_VAULT_TEST_USER_DATA;
  if (!requested || requested.includes('\0') || requested.split(/[\\/]+/).includes('..')) {
    throw new Error('COMPLIANCE_VAULT_TEST_USER_DATA 必须是 temp 目录下的绝对路径');
  }
  const tempRoot = path.resolve(app.getPath('temp'));
  let candidate: string;
  try {
    candidate = validateSecurePath(requested, {
      allowRelativePath: false,
      allowedBasePath: tempRoot,
      rejectSymlinkEscape: true,
    });
  } catch {
    throw new Error('COMPLIANCE_VAULT_TEST_USER_DATA 必须位于 Electron temp 目录内部');
  }
  const relative = path.relative(tempRoot, candidate);
  if (candidate === tempRoot || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('COMPLIANCE_VAULT_TEST_USER_DATA 必须位于 Electron temp 目录内部');
  }
  app.setPath('userData', candidate);
}

configureTestUserDataIsolation();

// Guard: check if DB is ready before handling DB-dependent IPC
function guardDB(): boolean {
  try {
    return isDBReady();
  } catch {
    return false;
  }
}

function isSettingEnabled(value: unknown): boolean {
  if (value === false || value === 0 || value === null || value === undefined) return false;
  if (typeof value === 'string') return !['false', '0', 'off', 'no', 'disabled', ''].includes(value.trim().toLowerCase());
  return Boolean(value);
}

function assertActiveCompanyId(companyId: unknown): asserts companyId is string {
  const activeId = companySessionGate.getSession().companyId;
  if (typeof companyId !== 'string' || !companyId.trim() || companyId !== activeId) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '企业 ID 与当前会话不一致');
  }
}

// ===== 路径安全验证 =====
const ALLOWED_DIRS: string[] = [];
const EXPLICITLY_SELECTED_PATHS = new Set<string>();

function getAllowedDirs(): string[] {
  const configured = [
    app.getPath('userData'),
    app.getPath('documents'),
    app.getPath('temp'),
    getActiveCompany()?.dataPath,
  ].filter(Boolean) as string[];
  for (const dir of configured) {
    const resolved = path.resolve(dir);
    if (!ALLOWED_DIRS.includes(resolved)) ALLOWED_DIRS.push(resolved);
  }
  return [...ALLOWED_DIRS];
}

function isPathAllowed(filePath: string): boolean {
  try {
    const resolved = validateSecurePath(filePath, { allowedBasePaths: getAllowedDirs() });
    return !!resolved;
  } catch {
    return false;
  }
}

function isPathInVault(filePath: string): boolean {
  const vaultPath = settings.getSetting('vaultPath');
  if (!vaultPath) return false;
  try {
    return !!validateSecurePath(filePath, { allowedBasePath: vaultPath });
  } catch {
    return false;
  }
}

function validateFilePath(filePath: string): void {
  const resolved = path.resolve(filePath);
  const explicitlySelected = EXPLICITLY_SELECTED_PATHS.has(resolved);
  // 首次向导可在活动数据库建立前恢复 ZIP；基础目录、临时目录、文档目录和原生对话框明确选择的路径仍需通过校验。
  // 只有当前公司数据库就绪后，才从数据库读取已配置的 Vault 路径。
  const configuredVault = guardDB() ? settings.getSetting('vaultPath') : null;
  try {
    validateSecureFilePath(filePath, {
      allowedBasePaths: [...getAllowedDirs(), configuredVault || ''].filter(Boolean),
      allowExplicitSelection: explicitlySelected,
      explicitlySelectedPaths: explicitlySelected ? [resolved] : [],
      rejectSymlinkEscape: true,
    });
  } catch (error: any) {
    if (error instanceof PathSecurityError) {
      throw new AppError(error.code === 'PATH_OUTSIDE_ALLOWED'
        ? ErrorCode.PERMISSION_DENIED
        : ErrorCode.INVALID_PATH, error.message, { path: filePath });
    }
    throw error;
  }
}

log.transports.file.level = 'info';
log.transports.file.resolvePathFn = () => path.join(app.getPath('userData'), 'logs', 'main.log');
fs.ensureDirSync(path.join(app.getPath('userData'), 'logs'));

// [MODIFY] Company-aware DB initialization (deferred to app.whenReady)
let startupState: StartupState = { type: 'loading' };

function initializeCompanyDatabase(company: {
  id: string;
  name: string;
  industry?: string;
  contactPerson?: string;
  contactEmail?: string;
  createdAt?: number;
  dataPath: string;
}): void {
  initDatabase(company.dataPath);
  seedCompanyProfile({
    id: company.id,
    name: company.name,
    industry: company.industry || '',
    scale: null,
    contactPerson: company.contactPerson || '',
    contactEmail: company.contactEmail || '',
    createdAt: company.createdAt || undefined,
  });
  recoverInterruptedDocumentImports();
  safetyTraining.recoverTrainingJobs();
  writeCompanyMetadata(company.dataPath, {
    id: company.id,
    name: company.name,
    industry: company.industry || '',
    createdAt: company.createdAt || Date.now(),
  });
}

function publishCompanySession(): void {
  const session = companySessionGate.getSession();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('company-session-changed', session);
  }
}

function findValidCompaniesOrFallback(companies: { dataPath: string; name: string; id: string; industry: string; createdAt: number }[]): StartupState {
  const validCompanies = companies.filter(c => {
    if (!fs.existsSync(c.dataPath)) return false;
    return validateDatabaseIntegrity(c.dataPath).valid;
  });
  if (validCompanies.length > 0) {
    const discovered: DiscoveredCompany[] = validCompanies.map(c => ({
      dataPath: c.dataPath,
      companyName: c.name,
      companyId: c.id,
      industry: c.industry,
      createdAt: c.createdAt,
      schemaVersion: 0,
      source: 'config' as const,
    }));
    return { type: 'company_selection', companies: discovered };
  }
  const scanned = scanForCompanyData();
  return scanned.length > 0
    ? { type: 'config_recovery', companies: scanned }
    : { type: 'first_time' };
}

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 360,
    minHeight: 360,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  // 阻止渲染进程导航到外部 URL
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  // 阻止打开新窗口
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const isolatedTestMode = process.env.COMPLIANCE_VAULT_TEST_MODE === '1';
  if (app.isPackaged || isolatedTestMode) {
    mainWindow.loadFile(path.join(__dirname, 'index.html'));
  } else {
    const devServer = new URL(process.env.VITE_DEV_SERVER_URL || 'http://localhost:3000');
    if (!['http:', 'https:'].includes(devServer.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(devServer.hostname)) {
      throw new Error('开发服务器必须使用本机回环地址');
    }
    mainWindow.loadURL(devServer.href);
  }

  if (!app.isPackaged && !isolatedTestMode) {
    mainWindow.webContents.openDevTools();
  }
}

app.whenReady().then(async () => {
  companySessionGate.initialize(null);
  registerDocumentIpc();
  registerRemediationIpc();
  registerRiskCandidateIpc();
  registerRiskFollowupIpc();
  registerTrainingC3Ipc();
  registerRegulationVersionIpc();
  registerCompanyIpc({
    getStartupState: () => startupState,
    setStartupState: state => { startupState = state; },
    initializeCompanyDatabase,
    publishCompanySession,
  });
  try {
    const companyConfig = readConfig();
    if (companyConfig.companies.length > 0 && companyConfig.activeCompanyId) {
      const activePath = getActiveCompanyDataPath();
      if (activePath && fs.existsSync(activePath)) {
        const integrity = validateDatabaseIntegrity(activePath);
        if (integrity.valid) {
          const activeCompany = companyConfig.companies.find(c => c.id === companyConfig.activeCompanyId);
          if (activeCompany) initializeCompanyDatabase(activeCompany);
          else initDatabase(activePath);
          companySessionGate.initialize(activeCompany?.id || companyConfig.activeCompanyId || null, 1);
          startupState = { type: 'ready' };
          log.info(`数据库已初始化: ${activePath}`);
        } else {
          log.warn(`活跃公司数据库损坏: ${activePath} - ${integrity.error}`);
          startupState = findValidCompaniesOrFallback(companyConfig.companies);
        }
      } else {
        startupState = findValidCompaniesOrFallback(companyConfig.companies);
      }
    } else if (companyConfig.companies.length > 0) {
      startupState = findValidCompaniesOrFallback(companyConfig.companies);
    } else {
      const scanned = scanForCompanyData();
      startupState = scanned.length > 0
        ? { type: 'config_recovery', companies: scanned }
        : { type: 'first_time' };
    }
  } catch (err) {
    try { closeDB(); } catch {}
    log.error('公司配置读取失败，尝试扫描:', err);
    try {
      const scanned = scanForCompanyData();
      startupState = scanned.length > 0
        ? { type: 'config_recovery', companies: scanned }
        : { type: 'first_time' };
    } catch {
      startupState = { type: 'first_time' };
    }
  }

  createWindow();
  publishCompanySession();
  await initModel();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let closingWindowGroup = false;
let shutdownReady = false;
app.on('window-all-closed', () => {
  if (process.platform === 'darwin') {
    void flushVaultSync().catch(error => log.error('关闭窗口前 Vault 同步失败，队列将保留重试:', error));
    return;
  }
  app.quit();
});

app.on('before-quit', event => {
  // Electron's quit event is synchronous, so hold it while admitted IPC and
  // queued Vault writes drain. A failed flush leaves the old DB and queue in
  // place and reopens a window for an explicit retry.
  if (shutdownReady) return;
  event.preventDefault();
  if (closingWindowGroup) return;
  closingWindowGroup = true;
  void (async () => {
    let release: (() => void) | undefined;
    try {
      release = await companySessionGate.beginExclusive();
      disposeOcrWorker();
      await flushVaultSync();
      cancelVaultSync();
      closeDB();
      shutdownReady = true;
    } catch (error) {
      log.error('退出前请求未能排空:', error);
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    } finally {
      release?.();
      closingWindowGroup = false;
    }
    if (shutdownReady) app.quit();
  })();
});

// ===== 法规文件 IPC =====
ipcMain.handle('get-regulation-files', wrapIpcHandler('get-regulation-files', () => {
  if (!guardDB()) return [];
  const db = getDB();
  const rows: any[] = db.prepare(`
    SELECT rf.id, rf.file_name, rf.file_type, rf.upload_time, rf.vault_file_path,
      rf.regulation_name, rf.publish_org, rf.publish_date, rf.effective_date,
      rf.category_id, rf.category_confidence, rf.category_manually_set,
      c.name as category_name,
      COALESCE(stats.total, 0) as article_count,
      COALESCE(stats.compliant, 0) as compliant_count,
      COALESCE(stats.non_compliant, 0) as non_compliant_count,
      COALESCE(stats.unjudged, 0) as unjudged_count,
      COALESCE(stats.not_applicable, 0) as not_applicable_count,
      COALESCE(stats.auto_judged, 0) as auto_judged_count,
      COALESCE(stats.manual_judged, 0) as manual_judged_count,
      CASE WHEN COALESCE(stats.applicable, 0) > 0
        THEN CAST(stats.compliant AS REAL) / stats.applicable * 100
        ELSE 0
      END as compliance_rate
    FROM regulation_files rf
    LEFT JOIN categories c ON rf.category_id = c.id
    LEFT JOIN (
      SELECT regulation_file_id,
        COUNT(*) as total,
        SUM(CASE WHEN assessment_status = 'compliant' THEN 1 ELSE 0 END) as compliant,
        SUM(CASE WHEN assessment_status = 'non_compliant' THEN 1 ELSE 0 END) as non_compliant,
        SUM(CASE WHEN assessment_status = 'unassessed' THEN 1 ELSE 0 END) as unjudged,
        SUM(CASE WHEN assessment_status = 'not_applicable' THEN 1 ELSE 0 END) as not_applicable,
        SUM(CASE WHEN assessment_status != 'unassessed' AND judgment_method = 'auto' THEN 1 ELSE 0 END) as auto_judged,
        SUM(CASE WHEN assessment_status != 'unassessed' AND judgment_method = 'manual' THEN 1 ELSE 0 END) as manual_judged,
        SUM(CASE WHEN assessment_status != 'not_applicable' THEN 1 ELSE 0 END) as applicable
      FROM articles GROUP BY regulation_file_id
    ) stats ON rf.id = stats.regulation_file_id
    ORDER BY rf.upload_time DESC
  `).all();

  return rows.map(r => ({
    id: r.id,
    fileName: r.file_name,
    fileType: r.file_type,
    uploadTime: r.upload_time,
    vaultFilePath: r.vault_file_path,
    regulationName: r.regulation_name,
    publishOrg: r.publish_org,
    publishDate: r.publish_date,
    effectiveDate: r.effective_date,
    articleCount: r.article_count,
    categoryId: r.category_id || null,
    categoryName: r.category_name || null,
    categoryConfidence: r.category_confidence || null,
    categoryManuallySet: r.category_manually_set === 1,
    complianceRate: r.compliance_rate,
    compliantCount: r.compliant_count,
    nonCompliantCount: r.non_compliant_count,
    notApplicableCount: r.not_applicable_count,
    unjudgedCount: r.unjudged_count,
    autoJudgedCount: r.auto_judged_count,
    manualJudgedCount: r.manual_judged_count,
  }));
}));

ipcMain.handle('add-regulation-file', wrapIpcHandler('add-regulation-file', (_, file: RegulationFile, arts: RegulationArticle[]) => {
  regFiles.insertRegulationFile(file);
  articles.batchInsertArticles(arts);
  scheduleVaultSync(file.id);
}));

ipcMain.handle('delete-regulation-file', wrapIpcHandler('delete-regulation-file', (_, id: string) => {
  regFiles.deleteRegulationFile(id);
}));

ipcMain.handle('update-regulation-file', wrapIpcHandler('update-regulation-file', (_, update: RegulationFileMetadataUpdate) => {
  regFiles.updateRegulationFile(update);
}));

// ===== 条款 IPC =====
ipcMain.handle('get-articles', wrapIpcHandler('get-articles', (_, regulationFileId: string) => {
  if (!guardDB()) return [];
  return articles.getArticlesByRegulationId(regulationFileId);
}));

ipcMain.handle('update-article-status', wrapIpcHandler('update-article-status', (_, articleId: string, isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod, confidence?: number) => {
  articles.updateArticleStatus(articleId, isCompliant, method, confidence);
  const article = articles.getArticleById(articleId);
  if (article) scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('update-article-note', wrapIpcHandler('update-article-note', (_, articleId: string, notes: string) => {
  articles.updateArticleNote(articleId, notes);
  const article = articles.getArticleById(articleId);
  if (article) scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('update-article-non-compliance', wrapIpcHandler('update-article-non-compliance', (_, articleId: string, detail: any) => {
  articles.updateArticleNonCompliance(articleId, detail);
  const article = articles.getArticleById(articleId);
  if (article) scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('update-article-reasoning', wrapIpcHandler('update-article-reasoning', (_, articleId: string, reasoning: any) => {
  const db = getDB();
  const requestedSourceId = reasoning?.sourceArticleId;
  if (requestedSourceId !== undefined && requestedSourceId !== null && typeof requestedSourceId !== 'string') {
    throw new AppError(ErrorCode.INVALID_PARAMS, '推理来源条款 ID 无效');
  }
  if (typeof requestedSourceId === 'string' && requestedSourceId.trim()) {
    const source = db.prepare(`
      SELECT a.id, a.article_number, rf.regulation_name
      FROM articles a
      JOIN regulation_files rf ON rf.id = a.regulation_file_id
      WHERE a.id = ?
    `).get(String(requestedSourceId)) as { id: string; article_number: string; regulation_name: string } | undefined;
    if (!source) throw new AppError(ErrorCode.INVALID_PARAMS, '推理来源条款不属于当前企业数据库');
    reasoning = {
      ...reasoning,
      sourceArticleId: source.id,
      sourceArticleNumber: source.article_number,
      sourceRegulationName: source.regulation_name,
    };
  } else {
    reasoning = {
      ...reasoning,
      sourceArticleId: '',
      sourceArticleNumber: '',
      sourceRegulationName: '',
    };
  }
  articles.updateArticleReasoning(articleId, reasoning);
  const article = articles.getArticleById(articleId);
  if (article) scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('update-article-content', wrapIpcHandler('update-article-content', (_, articleId: string, content: string) => {
  const db = getDB();
  db.prepare('UPDATE articles SET content = ? WHERE id = ?').run(content, articleId);
  const article = articles.getArticleById(articleId);
  if (article) scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('delete-article', wrapIpcHandler('delete-article', (_, articleId: string) => {
  const db = getDB();
  const article = articles.getArticleById(articleId);
  db.prepare('DELETE FROM articles WHERE id = ?').run(articleId);
  if (article) {
    regFiles.updateRegulationStats(article.regulationFileId);
    scheduleVaultSync(article.regulationFileId);
  }
}));

ipcMain.handle('add-article', wrapIpcHandler('add-article', (_, article: RegulationArticle) => {
  articles.insertArticle(article);
  regFiles.updateRegulationStats(article.regulationFileId);
  scheduleVaultSync(article.regulationFileId);
}));

ipcMain.handle('batch-update-article-status', wrapIpcHandler('batch-update-article-status', (_, articleIds: string[], isCompliant: ArticleAssessmentValue, method: ArticleAssessmentMethod) => {
  const db = getDB();
  const uniqueArticleIds = [...new Set(articleIds)];
  const findFile = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?');
  const regulationFileIds = new Set<string>();
  for (const articleId of uniqueArticleIds) {
    const row = findFile.get(articleId) as { regulation_file_id: string } | undefined;
    if (row?.regulation_file_id) regulationFileIds.add(row.regulation_file_id);
  }

  articles.batchUpdateArticleStatus(uniqueArticleIds, isCompliant, method);
  for (const regulationFileId of regulationFileIds) scheduleVaultSync(regulationFileId);
}));

ipcMain.handle('batch-update-articles', wrapIpcHandler('batch-update-articles', (_, updates: any[]) => {
  const db = getDB();
  const findArticle = db.prepare('SELECT regulation_file_id, judgment_confidence FROM articles WHERE id = ?');
  const regulationFileIds = new Set<string>();
  const normalizedUpdates = updates.map(update => {
    const articleId = update?.articleId || update?.id;
    const current = typeof articleId === 'string'
      ? findArticle.get(articleId) as { regulation_file_id: string; judgment_confidence: number | null } | undefined
      : undefined;
    if (current?.regulation_file_id) regulationFileIds.add(current.regulation_file_id);

    const judgmentMethod = update?.judgmentMethod || 'manual';
    const isCompliant: ArticleAssessmentValue = update?.isCompliant === null
      ? null
      : update?.isCompliant === 'not_applicable'
        ? 'not_applicable'
        : update?.isCompliant === true;

    return {
      id: articleId,
      articleId,
      isCompliant,
      method: judgmentMethod,
      judgmentMethod,
      confidence: update?.confidence ?? update?.judgmentConfidence ?? current?.judgment_confidence ?? null,
      notes: update?.notes || null,
      nonComplianceDetail: {
        description: update?.nonComplianceDetail?.description || null,
        remediationPlan: update?.nonComplianceDetail?.remediationPlan || null,
        responsiblePerson: update?.nonComplianceDetail?.responsiblePerson || null,
        deadline: update?.nonComplianceDetail?.deadline || null,
      },
    };
  });

  articles.batchUpdateArticles(normalizedUpdates);
  for (const regulationFileId of regulationFileIds) scheduleVaultSync(regulationFileId);
}));

// ===== 推理日志 IPC =====
ipcMain.handle('save-reasoning-log', wrapIpcHandler('save-reasoning-log', (_, logEntry: ReasoningLog) => {
  const matched = Array.isArray((logEntry as any)?.matchedArticles) ? (logEntry as any).matchedArticles : [];
  const db = getDB();
  const findArticle = db.prepare('SELECT id FROM articles WHERE id = ?');
  if (!findArticle.get(logEntry.targetArticleId)) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '推理日志目标条款不属于当前企业数据库');
  }
  for (const match of matched) {
    if (!match || match.articleId === '') throw new AppError(ErrorCode.INVALID_PARAMS, '推理日志包含空条款引用');
    if (match.articleId !== undefined && match.articleId !== null) {
      const id = String(match.articleId);
      if (!findArticle.get(id)) throw new AppError(ErrorCode.INVALID_PARAMS, `推理日志引用了当前企业中不存在的条款: ${id}`);
    }
  }
  const companyId = companySessionGate.getSession().companyId;
  const provenance = (logEntry as any)?.provenance;
  const evidenceIds = provenance?.evidenceIds;
  if (evidenceIds !== undefined) {
    if (!Array.isArray(evidenceIds) || evidenceIds.length > 500 || evidenceIds.some((id: unknown) => typeof id !== 'string' || !id.trim())) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '推理日志证据 ID 列表无效');
    }
    const findEvidence = db.prepare('SELECT id FROM article_evidence WHERE id = ? AND company_id = ?');
    for (const id of evidenceIds as string[]) {
      if (!findEvidence.get(id, companyId)) throw new AppError(ErrorCode.INVALID_PARAMS, `推理日志引用了当前企业中不存在的证据: ${id}`);
    }
  }
  if (provenance?.evidence !== undefined) {
    if (!Array.isArray(provenance.evidence) || provenance.evidence.length > 500) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '推理日志证据来源列表无效');
    }
    const findEvidence = db.prepare('SELECT id, article_id FROM article_evidence WHERE id = ? AND company_id = ?');
    for (const evidence of provenance.evidence) {
      if (!evidence || typeof evidence.id !== 'string' || !evidence.id.trim()
          || typeof evidence.articleId !== 'string' || evidence.articleId !== logEntry.targetArticleId) {
        throw new AppError(ErrorCode.INVALID_PARAMS, '推理日志证据必须属于当前目标条款');
      }
      const existing = findEvidence.get(evidence.id, companyId) as { id: string; article_id: string } | undefined;
      if (!existing || existing.article_id !== logEntry.targetArticleId) {
        throw new AppError(ErrorCode.INVALID_PARAMS, `推理日志引用了当前目标条款中不存在的证据: ${evidence.id}`);
      }
    }
  }
  reasoningLogs.saveReasoningLog(logEntry);
}));

ipcMain.handle('get-reasoning-logs', wrapIpcHandler('get-reasoning-logs', (_, articleId?: string) => {
  if (articleId !== undefined) {
    if (typeof articleId !== 'string' || !articleId.trim() || articleId !== articleId.trim()) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '目标条款 ID 无效');
    }
    if (!getDB().prepare('SELECT id FROM articles WHERE id = ?').get(articleId)) {
      throw new AppError(ErrorCode.FILE_NOT_FOUND, '目标条款不存在于当前企业');
    }
    return reasoningLogs.getReasoningLogsByArticle(articleId);
  }
  return reasoningLogs.getAllReasoningLogs();
}));

ipcMain.handle('update-reasoning-log-action', wrapIpcHandler('update-reasoning-log-action', (_, logId: string, action: string, overrideValue?: boolean, overrideReason?: string) => {
  reasoningLogs.updateReasoningLogAction(logId, action as any, overrideValue, overrideReason);
}));

// ===== 报告 IPC =====
ipcMain.handle('generate-report', wrapIpcHandler('generate-report', async (_, type: string, regulationFileId?: string, fileIds?: string[], regulationScope?: RegulationScopeInput) => {
  if (type !== 'single' && type !== 'enterprise') {
    throw new AppError(ErrorCode.INVALID_PARAMS, '报告类型无效');
  }
  const reportType: 'single' | 'enterprise' = type;
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  if (type === 'single' && !regulationFileId) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '单法规报告缺少法规文件 ID');
  }
  if (fileIds !== undefined && (!Array.isArray(fileIds) || fileIds.some(id => typeof id !== 'string' || !id.trim()))) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '法规文件范围无效');
  }

  const company = getDB().prepare('SELECT name, industry, scale, contact_person, contact_email FROM companies WHERE id = ?')
    .get(companyId) as Record<string, string | null> | undefined;
  const enterpriseInfo = {
    name: settings.getSetting('enterpriseName') || company?.name || '未命名企业',
    industry: settings.getSetting('enterpriseIndustry') || company?.industry || '未知',
    scale: settings.getSetting('enterpriseScale') || company?.scale || '未知',
    contactPerson: settings.getSetting('enterpriseContact') || company?.contact_person || '',
    contactEmail: settings.getSetting('enterpriseEmail') || company?.contact_email || '',
  };
  const snapshot = buildComplianceReportSnapshot({
    companyId,
    type: reportType,
    ...(regulationFileId ? { regulationFileId } : {}),
    ...(fileIds ? { fileIds } : {}),
    regulationScope,
    enterpriseInfo,
  });

    const report = {
      id: `report-${Date.now()}-${crypto.randomUUID()}`,
      regulation_file_id: regulationFileId || null,
      generated_time: Date.now(),
      type: reportType,
      title: snapshot.title,
      content: snapshot.content,
    };

    reports.insertReport(report);
    const persistedReport = reports.getReportById(report.id);
    if (!persistedReport) throw new AppError(ErrorCode.DB_NOT_READY, '报告未能写入当前企业数据库');

    const vaultPath = settings.getSetting('vaultPath');
    if (vaultPath) {
      const relativePath = getVaultReportRelativePath(persistedReport.id, companyId);
      const outputPath = path.join(vaultPath, ...relativePath.split('/'));
      await fs.ensureDir(path.dirname(outputPath));
      await fs.writeFile(outputPath, persistedReport.content, 'utf-8');
    }

    return persistedReport;
  }));

ipcMain.handle('get-reports', wrapIpcHandler('get-reports', (_, type?: string) => {
  return reports.getReportsByType(type as any);
}));

ipcMain.handle('delete-report', wrapIpcHandler('delete-report', (_, id: string) => {
  reports.deleteReport(id);
}));

ipcMain.handle('batch-delete-files', wrapIpcHandler('batch-delete-files', (_, ids: string[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  regFiles.deleteRegulationFilesByIds(ids);
}));

ipcMain.handle('export-report', wrapIpcHandler('export-report', async (_, reportId: string, filePath: string) => {
  validateFilePath(filePath);
  const report = reports.getReportById(reportId);
  if (!report) throw new AppError(ErrorCode.FILE_NOT_FOUND, '报告不存在');
  await fs.writeFile(filePath, report.content, 'utf-8');
}));

// ===== 设置 IPC =====
ipcMain.handle('get-settings', wrapIpcHandler('get-settings', () => {
  if (!guardDB()) return {};
  return settings.getSettings();
}));

ipcMain.handle('save-settings', wrapIpcHandler('save-settings', (_, partial: any) => {
  settings.saveSettings(partial);
}));

ipcMain.handle('test-api-connection', wrapIpcHandler('test-api-connection', async (_, settingsObj: any) => {
  return await pingProvider(settingsObj, getCurrentIpcAbortSignal());
}));

ipcMain.handle('call-api-reasoning', wrapIpcHandler('call-api-reasoning', async (_, settingsObj: any, prompt: string) => {
  return await callReasoning(settingsObj, prompt, getCurrentIpcAbortSignal());
}));

// ===== 本地扫描页识别 =====
function validateOcrRequestId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '扫描页识别请求无效');
  }
}

ipcMain.handle(OCR_CHANNELS.recognizePage, wrapIpcHandler(OCR_CHANNELS.recognizePage, (_, input: OcrPageInput) => {
  validateOcrRequestId(input?.id);
  const image = input.image;
  if (!ArrayBuffer.isView(image) || Object.prototype.toString.call(image) !== '[object Uint8Array]'
    || image.byteLength < 24 || image.byteLength > OCR_MAX_IMAGE_BYTES) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '扫描页图像大小无效');
  }
  return recognizeOcrPage(input.id, image, getCurrentIpcAbortSignal());
}));

ipcMain.handle(OCR_CHANNELS.cancelPage, wrapIpcHandler(OCR_CHANNELS.cancelPage, (_, id: string) => {
  validateOcrRequestId(id);
  cancelOcrPage(id);
}));

// ===== 文件系统 IPC =====
ipcMain.handle('show-open-dialog', wrapIpcHandler('show-open-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, options);
  if (!result.canceled) {
    for (const selected of result.filePaths || []) EXPLICITLY_SELECTED_PATHS.add(path.resolve(selected));
  }
  return result;
}));

ipcMain.handle('show-save-dialog', wrapIpcHandler('show-save-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showSaveDialog(mainWindow, options);
  if (!result.canceled && result.filePath) EXPLICITLY_SELECTED_PATHS.add(path.resolve(result.filePath));
  return result;
}));

ipcMain.handle('read-file', wrapIpcHandler('read-file', async (_, filePath: string) => {
  validateFilePath(filePath);
  return await fs.readFile(filePath, 'utf-8');
}));

ipcMain.handle('write-file', wrapIpcHandler('write-file', async (_, filePath: string, content: string) => {
  validateFilePath(filePath);
  await fs.ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, content, 'utf-8');
}));

// ===== 语义模型 IPC =====
ipcMain.handle('compute-similarity', wrapIpcHandler('compute-similarity', async (_, text1: string, text2: string) => {
  return await computeSimilarity(text1, text2);
}));

ipcMain.handle('compute-batch-similarity', wrapIpcHandler('compute-batch-similarity', async (_, target: string, candidates: string[]) => {
  return await computeBatchSimilarity(target, candidates);
}));

ipcMain.handle('get-model-status', wrapIpcHandler('get-model-status', () => {
  return getModelStatus();
}));

// ===== Vault 同步 IPC =====
ipcMain.handle('sync-to-vault', wrapIpcHandler('sync-to-vault', async (_, regulationFileId: string) => {
  await syncVaultImmediate(regulationFileId);
}));

ipcMain.handle('set-vault-path', wrapIpcHandler('set-vault-path', (_, vaultPath: string) => {
  if (!isPathAllowed(vaultPath)) {
    throw new AppError(ErrorCode.PERMISSION_DENIED, 'Vault 路径必须在允许的目录内（用户数据目录或文档目录）');
  }
  const normalized = path.normalize(vaultPath);
  if (normalized.includes('..')) {
    throw new AppError(ErrorCode.PERMISSION_DENIED, 'Vault 路径包含非法字符');
  }
  settings.saveSettings({ vaultPath });
  fs.ensureDirSync(vaultPath);
}));

ipcMain.handle('get-vault-path', wrapIpcHandler('get-vault-path', () => {
  return settings.getSetting('vaultPath') || '';
}));

// ===== 数据导入导出 IPC =====
ipcMain.handle('export-data', wrapIpcHandler('export-data', async () => {
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出数据',
    defaultPath: `compliance-vault-backup-${Date.now()}.zip`,
    filters: [{ name: 'ZIP 文件', extensions: ['zip'] }],
  });
  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');

  assertCurrentIpcBusinessRequest();
  const release = await companySessionGate.beginExclusive(getCurrentIpcRequestId());
  try {
    await flushVaultSync();
    validateFilePath(result.filePath);
    await createBackupArchive(result.filePath, getActiveCompany()?.id || null);
    return result.filePath;
  } finally {
    release();
  }
}));

ipcMain.handle('export-articles-excel', wrapIpcHandler('export-articles-excel', async (_, regulationFileId: string) => {
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  const regulationFile = regFiles.getRegulationFileById(regulationFileId);
  if (!regulationFile) throw new AppError(ErrorCode.FILE_NOT_FOUND, '法规文件不存在');

  const safeName = (regulationFile.regulationName || '条款').replace(/[<>:"/\\|?*]/g, '_');
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const defaultName = `${safeName}_条款导出_${dateStr}.xlsx`;

  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出条款 Excel',
    defaultPath: defaultName,
    filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
  });

  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');

  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  const snapshot = buildComplianceExportSnapshot({ companyId, fileIds: [regulationFileId] });
  const snapshotFile = snapshot.files.find(file => file.id === regulationFileId);
  if (!snapshotFile) throw new AppError(ErrorCode.FILE_NOT_FOUND, '法规文件不存在');
  const snapshotArticles = snapshot.articlesByFileId[regulationFileId] || [];
  const buffer = await generateExcelBuffer(snapshotFile, snapshotArticles, {
    ...snapshot.context,
    articles: snapshot.articles,
  });
  await fs.writeFile(result.filePath, buffer);
  return result.filePath;
}));

ipcMain.handle('import-data', wrapIpcHandler('import-data', async (_, filePath: string) => {
  validateFilePath(filePath);
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');

  // Validate before asking the user, so the confirmation names a concrete
  // verified package and target. The restore function verifies again under
  // the exclusive window to avoid a TOCTOU replacement.
  const inspection = await inspectBackupArchive(filePath);
  const target = getDBPath();
  if (!target) throw new AppError(ErrorCode.DB_NOT_READY, '当前企业数据目录未就绪');
  const active = getActiveCompany();
  const backupCompanyId = inspection.manifest.companyId || inspection.companyMetadata?.companyId || null;
  if (!active || !backupCompanyId || backupCompanyId !== active.id) {
    throw new AppError(ErrorCode.RESTORE_CONFLICT, '备份公司 ID 与当前公司不一致。请使用“从备份恢复为企业”迁移到新机器，不能覆盖其他企业。');
  }
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '确认恢复企业备份',
    message: `将覆盖当前企业「${active.name}」的数据`,
    detail: `目标：${target}\n公司 ID：${active.id}\n将替换数据库以及 originals、evidence、vault 目录。当前数据建议先导出备份。`,
    buttons: ['覆盖恢复', '取消'],
    defaultId: 1,
    cancelId: 1,
  });
  if (confirmation.response !== 0) throw new AppError(ErrorCode.USER_CANCELED, '用户取消恢复');

  assertCurrentIpcBusinessRequest();
  const previousStartupState = startupState;
  const release = await companySessionGate.beginExclusive(getCurrentIpcRequestId());
  let restored = false;
  try {
    await flushVaultSync();
    cancelVaultSync();
    closeDB();
    await restoreBackupArchive(filePath, target, {
      expectedCompanyId: active?.id || null,
      targetCompany: active,
      validateRestored: () => initializeCompanyDatabase(active),
      onRollback: () => closeDB(),
    });
    startupState = { type: 'ready' };
    restored = true;
    return target;
  } catch (error) {
    startupState = previousStartupState;
    try { initializeCompanyDatabase(active); } catch (reopenError) { log.error('恢复失败后重新打开原企业数据库失败:', reopenError); }
    throw error;
  } finally {
    if (restored) {
      release(active.id);
      publishCompanySession();
    } else {
      release();
    }
  }
}));

ipcMain.handle('restore-backup-as-company', wrapIpcHandler('restore-backup-as-company', async (_, archivePath: string) => {
  validateFilePath(archivePath);
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  const inspection = await inspectBackupArchive(archivePath);
  const backupCompanyId = inspection.manifest.companyId || inspection.companyMetadata?.companyId;
  const metadata = inspection.companyMetadata;
  if (!backupCompanyId || !metadata || metadata.companyId !== backupCompanyId) {
    throw new AppError(ErrorCode.BACKUP_INVALID, '备份缺少可验证的公司 ID 和元数据，不能作为新企业恢复');
  }
  if (readConfig().companies.some(company => company.id === backupCompanyId)) {
    throw new AppError(ErrorCode.RESTORE_CONFLICT, `公司 ID ${backupCompanyId} 已登记。请切换到该公司并使用同 ID 覆盖恢复。`);
  }

  const parent = await dialog.showOpenDialog(mainWindow, {
    title: '选择新企业数据的保存位置',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (parent.canceled || !parent.filePaths?.[0]) throw new AppError(ErrorCode.USER_CANCELED, '用户取消恢复');
  let basePath: string;
  try {
    basePath = validateSecurePath(parent.filePaths[0], { allowRelativePath: false });
    const selectedDirectory = fs.lstatSync(basePath);
    if (!selectedDirectory.isDirectory() || selectedDirectory.isSymbolicLink()) {
      throw new AppError(ErrorCode.INVALID_PATH, '恢复目标必须是普通目录');
    }
    basePath = fs.realpathSync.native(basePath);
  } catch (error: any) {
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.INVALID_PATH, '恢复目标目录无效');
  }
  const folderSuffix = crypto.createHash('sha256').update(backupCompanyId).digest('hex').slice(0, 12);
  const target = path.join(basePath, `ComplianceVault-${folderSuffix}`);
  if (fs.existsSync(target)) throw new AppError(ErrorCode.RESTORE_CONFLICT, `恢复目标已存在：${target}`);

  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '确认从备份恢复为企业',
    message: `将恢复企业「${metadata.companyName}」`,
    detail: `企业 ID：${metadata.companyId}\n新数据目录：${target}\n当前已登记的企业数据不会被覆盖。`,
    buttons: ['恢复为新企业', '取消'],
    defaultId: 1,
    cancelId: 1,
  });
  if (confirmation.response !== 0) throw new AppError(ErrorCode.USER_CANCELED, '用户取消恢复');

  assertCurrentIpcTransitionRequest();
  const previousConfig = readConfig();
  const previousCompany = getActiveCompany();
  const previousStartupState = startupState;
  return companySessionGate.transition(backupCompanyId, async () => {
    await flushVaultSync();
    cancelVaultSync();
    closeDB();
    try {
      await restoreBackupArchive(archivePath, target, {
        expectedCompanyId: backupCompanyId,
        targetCompany: {
          id: metadata.companyId,
          name: metadata.companyName,
          industry: metadata.industry,
          createdAt: metadata.createdAt,
        },
        validateRestored: () => initializeCompanyDatabase({
          id: metadata.companyId,
          name: metadata.companyName,
          industry: metadata.industry,
          dataPath: target,
          createdAt: metadata.createdAt,
        }),
        onRollback: () => closeDB(),
      });
      const company = recoverCompany(target);
      initializeCompanyDatabase(company);
      startupState = { type: 'ready' };
      return company;
    } catch (error) {
      try { writeConfig(previousConfig); } catch (configError) { log.error('恢复新企业失败，回滚公司配置失败:', configError); }
      try { if (previousCompany) initializeCompanyDatabase(previousCompany); else closeDB(); }
      catch (reopenError) { log.error('恢复新企业失败后重新打开原数据库失败:', reopenError); }
      startupState = previousStartupState;
      throw error;
    }
  }).then(company => {
    publishCompanySession();
    return company;
  });
}));

// ===== 对话框 IPC =====
ipcMain.handle('show-message-box', wrapIpcHandler('show-message-box', (_, options: any) => {
  if (!mainWindow) return { response: 0 };
  return dialog.showMessageBox(mainWindow, options);
}));

// ===== Excel 导出 IPC =====
ipcMain.handle('export-inventory-excel', wrapIpcHandler('export-inventory-excel', async () => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  const snapshot = buildComplianceExportSnapshot({ companyId });
  if (snapshot.files.length === 0) throw new AppError(ErrorCode.INVALID_PARAMS, '没有可导出的法规文件');

  const buffer = await generateInventoryExcel(snapshot.files, {
    ...snapshot.context,
    articles: snapshot.articles,
  });

  const result = await dialog.showSaveDialog(mainWindow!, {
    title: '导出法规清单',
    defaultPath: `法规清单_${new Date().toISOString().slice(0, 10)}.xlsx`,
    filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
  });

  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  await fs.writeFile(result.filePath, buffer);
  return result.filePath;
}));

ipcMain.handle('export-file-clauses-excel', wrapIpcHandler('export-file-clauses-excel', async () => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  const snapshot = buildComplianceExportSnapshot({ companyId });
  if (snapshot.files.length === 0) throw new AppError(ErrorCode.INVALID_PARAMS, '没有可导出的法规文件');

  const data = snapshot.files.map(file => ({
    file,
    articles: snapshot.articlesByFileId[file.id] || [],
  }));

  const buffer = await generateAllFilesWithClausesExcel(data, {
    ...snapshot.context,
    articles: snapshot.articles,
  });

  const dateStr = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: '导出全部法规条款',
    defaultPath: `全部法规条款_${dateStr}.xlsx`,
    filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
  });

  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  await fs.writeFile(result.filePath, buffer);
  return result.filePath;
}));

// ===== 分类管理 IPC =====
ipcMain.handle('get-categories', wrapIpcHandler('get-categories', () => {
  if (!guardDB()) return [];
  const categories = regFiles.getCategories();
  return categories.map((c: any) => ({
    id: c.id,
    name: c.name,
    parentId: c.parent_id || null,
    level: c.level,
    keywords: typeof c.keywords === 'string' ? JSON.parse(c.keywords) : c.keywords,
    description: c.description,
    sortOrder: c.sort_order,
  }));
}));

ipcMain.handle('update-file-category', wrapIpcHandler('update-file-category', (_, fileId: string, categoryId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  regFiles.updateFileCategory(fileId, categoryId);
}));

// ===== Excel 导入 IPC =====
ipcMain.handle('import-excel-template', wrapIpcHandler('import-excel-template', async (_, filePaths: string[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  // 校验所有文件路径，防止路径遍历
  for (const fp of filePaths) {
    validateFilePath(fp);
  }
  return await importExcelTemplate(filePaths);
}));

ipcMain.handle('download-import-template', wrapIpcHandler('download-import-template', async () => {
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  const buffer = await generateImportTemplateBuffer();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '保存导入模板',
    defaultPath: '法规数据导入模板.xlsx',
    filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
  });
  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  await fs.writeFile(result.filePath, buffer);
  return result.filePath;
}));

// ==================== 危险作业许可管理 IPC ====================

function requirePermitCompany(): string {
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.INVALID_PARAMS, '请先选择企业');
  return companyId;
}
ipcMain.handle('transition-work-permit-lifecycle', wrapIpcHandler('transition-work-permit-lifecycle', (_, input: import('../contracts/workPermits').WorkPermitLifecycleInput) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.transitionWorkPermitLifecycle(input, requirePermitCompany());
}));
// 作业申请
ipcMain.handle('get-work-permits', wrapIpcHandler('get-work-permits', (_, filters?: any) => {
  if (!guardDB()) return [];
  return workPermits.getWorkPermits({ ...filters, companyId: requirePermitCompany() });
}));

ipcMain.handle('get-work-permit-by-id', wrapIpcHandler('get-work-permit-by-id', (_, id: string) => {
  if (!guardDB()) return null;
  return workPermits.getWorkPermitById(id, requirePermitCompany());
}));

ipcMain.handle('create-work-permit', wrapIpcHandler('create-work-permit', (_, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertActiveCompanyId(data?.companyId);
  return workPermits.createWorkPermit(data);
}));

ipcMain.handle('update-work-permit', wrapIpcHandler('update-work-permit', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updateWorkPermit(id, updates, requirePermitCompany());
}));

ipcMain.handle('delete-work-permit', wrapIpcHandler('delete-work-permit', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deleteWorkPermit(id, requirePermitCompany());
}));

// 旧通道仅兼容返回拒绝；新调用使用 transition-work-permit-lifecycle。
function rejectLegacyWorkPermit(): never {
  throw new Error('请使用带操作人、说明和版本号的新许可流程');
}

ipcMain.handle('submit-work-permit', wrapIpcHandler('submit-work-permit', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return rejectLegacyWorkPermit();
}));

ipcMain.handle('approve-work-permit', wrapIpcHandler('approve-work-permit', (_, id: string, comments?: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return rejectLegacyWorkPermit();
}));

ipcMain.handle('reject-work-permit', wrapIpcHandler('reject-work-permit', (_, id: string, comments: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return rejectLegacyWorkPermit();
}));

// 作业类型
ipcMain.handle('get-work-types', wrapIpcHandler('get-work-types', () => {
  if (!guardDB()) return [];
  return workPermits.getWorkTypes();
}));

ipcMain.handle('create-work-type', wrapIpcHandler('create-work-type', (_, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.createWorkType(data);
}));

ipcMain.handle('update-work-type', wrapIpcHandler('update-work-type', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updateWorkType(id, updates);
}));

ipcMain.handle('delete-work-type', wrapIpcHandler('delete-work-type', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deleteWorkType(id);
}));

// 作业人员
ipcMain.handle('add-work-permit-personnel', wrapIpcHandler('add-work-permit-personnel', (_, permitId: string, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.addPersonnel(permitId, data, requirePermitCompany());
}));

ipcMain.handle('update-work-permit-personnel', wrapIpcHandler('update-work-permit-personnel', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updatePersonnel(id, updates, requirePermitCompany());
}));

ipcMain.handle('delete-work-permit-personnel', wrapIpcHandler('delete-work-permit-personnel', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deletePersonnel(id, requirePermitCompany());
}));

// 导出文件均通过原生保存对话框选择路径。同目录临时文件写完后才替换，
// 避免取消、写盘失败或切换企业时覆盖原文件。
async function saveCompanyExport(
  defaultPath: string,
  generate: () => Promise<Buffer>,
  format: 'xlsx' | 'pdf' | 'zip' = 'xlsx',
  signal?: AbortSignal,
  beforeCommit?: () => void,
): Promise<string> {
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  signal?.throwIfAborted();
  const name = format === 'pdf' ? 'PDF' : format === 'zip' ? 'ZIP' : 'Excel';
  const result = await dialog.showSaveDialog(mainWindow, {
    title: `保存 ${name} 文件`,
    defaultPath,
    filters: [{ name: `${name} 文件`, extensions: [format] }],
  });
  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  signal?.throwIfAborted();
  assertCurrentIpcBusinessRequest();

  const extension = `.${format}`;
  const selected = path.extname(result.filePath) ? result.filePath : `${result.filePath}${extension}`;
  if (path.extname(selected).toLowerCase() !== extension) {
    throw new AppError(ErrorCode.INVALID_PARAMS, `请将文件保存为 ${extension}`);
  }
  let output: string;
  try {
    output = validateSecureFilePath(selected, {
      allowRelativePath: false,
      allowedBasePaths: getAllowedDirs(),
      allowExplicitSelection: true,
      explicitlySelectedPaths: [path.resolve(selected)],
      rejectSymlinkEscape: true,
    });
  } catch (error) {
    if (error instanceof PathSecurityError) throw new AppError(ErrorCode.INVALID_PATH, error.message);
    throw error;
  }
  const existing = await fs.lstat(output).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (existing && !existing.isFile()) throw new AppError(ErrorCode.INVALID_PATH, '保存目标必须是普通文件');

  const bytes = await generate();
  signal?.throwIfAborted();
  assertCurrentIpcBusinessRequest();
  const temporary = path.join(path.dirname(output), `.cv-${format === 'xlsx' ? 'c2a' : format}-${crypto.randomUUID()}.tmp`);
  const handle = await fs.promises.open(temporary, 'wx');
  try {
    await handle.writeFile(bytes);
    await handle.close();
    signal?.throwIfAborted();
    assertCurrentIpcBusinessRequest();
    beforeCommit?.();
    await fs.rename(temporary, output);
    return output;
  } finally {
    await handle.close().catch(() => undefined);
    await fs.unlink(temporary).catch(error => {
      if (error?.code !== 'ENOENT') log.warn('清理导出临时文件失败', error);
    });
  }
}

ipcMain.handle('import-personnel-excel', wrapIpcHandler('import-personnel-excel', async (_, permitId: string, filePath: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (typeof permitId !== 'string' || !permitId.trim() || typeof filePath !== 'string' || !filePath.trim()) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '作业申请 ID 和人员 Excel 路径不能为空');
  }
  validateFilePath(filePath);
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  return importPersonnelExcel(companyId, permitId, filePath, assertCurrentIpcBusinessRequest);
}));

ipcMain.handle('export-personnel-excel', wrapIpcHandler('export-personnel-excel', async (_, permitId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (typeof permitId !== 'string' || !permitId.trim()) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '作业申请 ID 不能为空');
  }
  const companyId = companySessionGate.getSession().companyId;
  if (!companyId) throw new AppError(ErrorCode.DB_NOT_READY, '当前没有活动企业');
  workPermits.getPersonnelExcelSnapshot(companyId, permitId);
  return saveCompanyExport('作业人员与资质.xlsx', () => generatePersonnelExcel(companyId, permitId));
}));

// 人员资质
ipcMain.handle('add-personnel-certificate', wrapIpcHandler('add-personnel-certificate', (_, personnelId: string, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.addCertificate(personnelId, data, requirePermitCompany());
}));

ipcMain.handle('update-personnel-certificate', wrapIpcHandler('update-personnel-certificate', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updateCertificate(id, updates, requirePermitCompany());
}));

ipcMain.handle('delete-personnel-certificate', wrapIpcHandler('delete-personnel-certificate', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deleteCertificate(id, requirePermitCompany());
}));

ipcMain.handle('validate-certificates', wrapIpcHandler('validate-certificates', (_, permitId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.validateCertificates(permitId, requirePermitCompany());
}));

ipcMain.handle('trigger-ai-analysis', wrapIpcHandler('trigger-ai-analysis', async (_, permitId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (typeof permitId !== 'string' || !permitId.trim()) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '作业申请 ID 不能为空');
  }
  throw new AppError(ErrorCode.FEATURE_UNAVAILABLE, '危险作业 AI 分析功能尚未实现');
}));

// AI 分析报告
ipcMain.handle('get-ai-analysis-report', wrapIpcHandler('get-ai-analysis-report', (_, reportId: string) => {
  if (!guardDB()) return null;
  return workPermits.getAIAnalysisReport(reportId, requirePermitCompany());
}));

// 工厂区域
ipcMain.handle('get-factory-zones', wrapIpcHandler('get-factory-zones', () => {
  if (!guardDB()) return [];
  return workPermits.getFactoryZones();
}));

ipcMain.handle('create-factory-zone', wrapIpcHandler('create-factory-zone', (_, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.createFactoryZone(data);
}));

ipcMain.handle('update-factory-zone', wrapIpcHandler('update-factory-zone', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updateFactoryZone(id, updates);
}));

ipcMain.handle('delete-factory-zone', wrapIpcHandler('delete-factory-zone', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deleteFactoryZone(id);
}));

ipcMain.handle('import-factory-map', wrapIpcHandler('import-factory-map', async (_, filePath: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '工厂地图文件路径不能为空');
  }
  validateFilePath(filePath);
  throw new AppError(ErrorCode.FEATURE_UNAVAILABLE, '通用工厂地图导入功能尚未实现，请使用 CAD/JSON 导入');
}));

// 工厂地图导入导出
ipcMain.handle('import-factory-map-cad', wrapIpcHandler('import-factory-map-cad', async (_, filePath: string, baseZoneId?: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  validateFilePath(filePath);
  const cadResult = await parseCADFile(filePath);
  const zones = convertCADToZones(cadResult, baseZoneId);

  // 批量创建区域
  const createdZones = [];
  for (const zone of zones) {
    const created = workPermits.createFactoryZone(zone);
    createdZones.push(created);
  }

  return createdZones;
}));

ipcMain.handle('import-factory-map-image', wrapIpcHandler('import-factory-map-image', async (_, annotationJson: string, baseZoneId?: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  const annotation = parseImageAnnotation(annotationJson);
  const zones = convertImageAnnotationToZones(annotation, baseZoneId);

  // 批量创建区域
  const createdZones = [];
  for (const zone of zones) {
    const created = workPermits.createFactoryZone(zone);
    createdZones.push(created);
  }

  return createdZones;
}));

ipcMain.handle('export-factory-map', wrapIpcHandler('export-factory-map', async (_, filePath: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  validateFilePath(filePath);
  const zones = workPermits.getFactoryZones();
  await exportFactoryMap(zones, filePath);

  return filePath;
}));

ipcMain.handle('import-factory-map-json', wrapIpcHandler('import-factory-map-json', async (_, filePath: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  validateFilePath(filePath);

  validateFilePath(filePath);
  const mapData = await importFactoryMap(filePath);

  // 批量创建区域
  const createdZones = [];
  for (const zone of mapData.zones) {
    const created = workPermits.createFactoryZone({
      zoneName: zone.zoneName,
      zoneType: zone.zoneType,
      parentZoneId: zone.parentZoneId,
      boundaryData: zone.boundaryData,
      riskLevel: zone.riskLevel,
      description: zone.description,
    });
    createdZones.push(created);
  }

  return createdZones;
}));

// 设备管理
ipcMain.handle('get-equipment-assets', wrapIpcHandler('get-equipment-assets', (_, filters?: any) => {
  if (!guardDB()) return [];
  return workPermits.getEquipmentAssets(filters);
}));

ipcMain.handle('create-equipment-asset', wrapIpcHandler('create-equipment-asset', (_, data: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.createEquipmentAsset(data);
}));

ipcMain.handle('update-equipment-asset', wrapIpcHandler('update-equipment-asset', (_, id: string, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return workPermits.updateEquipmentAsset(id, updates);
}));

ipcMain.handle('delete-equipment-asset', wrapIpcHandler('delete-equipment-asset', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  workPermits.deleteEquipmentAsset(id);
}));

// 设备数据导入导出
ipcMain.handle('export-equipment-data', wrapIpcHandler('export-equipment-data', async (_, filePath: string, format: 'json' | 'csv' | 'xlsx') => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  validateFilePath(filePath);
  const equipment = workPermits.getEquipmentAssets();
  await exportEquipmentData(equipment, filePath, format);

  return filePath;
}));

ipcMain.handle('import-equipment-data', wrapIpcHandler('import-equipment-data', async (_, filePath: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  validateFilePath(filePath);

  validateFilePath(filePath);
  const ext = path.extname(filePath).toLowerCase();

  if (!['.json', '.csv', '.xlsx', '.xls'].includes(ext)) {
    throw new AppError(ErrorCode.INVALID_PARAMS, `不支持的文件格式: ${ext}`);
  }
  const externalEquipment = await fetchEquipmentFromExternalSystem({
    id: 'file-import', name: '设备文件导入', type: 'file', filePath, enabled: true,
  });

  // 批量导入
  const imported = [];
  for (const item of externalEquipment) {
    try {
      const created = workPermits.createEquipmentAsset({
        equipmentName: item.name,
        equipmentCode: item.code,
        equipmentType: item.type,
        status: item.status === 'maintenance' ? 'maintenance' : item.status === 'out_of_service' ? 'out_of_service' : 'normal',
        lastMaintenanceDate: item.lastMaintenance,
        nextMaintenanceDate: item.nextMaintenance,
        description: `从文件导入 - ${JSON.stringify(item.metadata)}`,
      });
      imported.push(created);
    } catch (error: any) {
      console.error(`导入设备 ${item.name} 失败:`, error);
    }
  }

  return imported;
}));

ipcMain.handle('sync-equipment-external', wrapIpcHandler('sync-equipment-external', async (_, config: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  const existingEquipment = workPermits.getEquipmentAssets();

  const result = await syncEquipmentFromExternalSystem(
    config,
    existingEquipment,
    async (data: any) => workPermits.createEquipmentAsset(data),
    async (id: string, updates: any) => workPermits.updateEquipmentAsset(id, updates)
  );

  return result;
}));

// ==================== 天气数据 IPC ====================

ipcMain.handle('get-weather-data', wrapIpcHandler('get-weather-data', async (_, location: string, date: number) => {
  const settingsData = settings.getSetting('openWeatherMapApiKey');
  const apiKey = settingsData || '';

  if (!apiKey) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '未配置 OpenWeatherMap API Key，请在设置中配置');
  }

  try {
    const result = await getWeatherAnalysis(location, date, apiKey, getCurrentIpcAbortSignal());
    return result;
  } catch (error: any) {
    if (getCurrentIpcAbortSignal()?.aborted) throw new AppError(ErrorCode.COMPANY_SWITCH_IN_PROGRESS, '公司正在切换，天气请求已取消');
    throw new AppError(ErrorCode.DATABASE_ERROR, `获取天气数据失败: ${error.message}`);
  }
}));

ipcMain.handle('get-weather-forecast', wrapIpcHandler('get-weather-forecast', async (_, location: string, days?: number) => {
  const settingsData = settings.getSetting('openWeatherMapApiKey');
  const apiKey = settingsData || '';

  if (!apiKey) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '未配置 OpenWeatherMap API Key，请在设置中配置');
  }

  try {
    const result = await getWeatherForecast(location, apiKey, days || 5, getCurrentIpcAbortSignal());
    return result;
  } catch (error: any) {
    if (getCurrentIpcAbortSignal()?.aborted) throw new AppError(ErrorCode.COMPANY_SWITCH_IN_PROGRESS, '公司正在切换，天气请求已取消');
    throw new AppError(ErrorCode.DATABASE_ERROR, `获取天气预报失败: ${error.message}`);
  }
}));

// ===== 安全培训管理 IPC =====

ipcMain.handle('get-training-jobs', wrapIpcHandler('get-training-jobs', () => {
  if (!guardDB()) return [];
  return safetyTraining.getTrainingJobs();
}));

ipcMain.handle('get-training-job', wrapIpcHandler('get-training-job', (_, id: string) => {
  if (!guardDB()) return null;
  return safetyTraining.getTrainingJob(id);
}));

ipcMain.handle('create-training-job', wrapIpcHandler('create-training-job', (_, data: CreateTrainingJobInput) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (!data?.input) throw new AppError(ErrorCode.INVALID_PARAMS, '请填写培训需求');
  return safetyTraining.createTrainingJob(data.input, data.sourceRiskItemId, data.source, companySessionGate.getSession().companyId);
}));

ipcMain.handle('update-training-job', wrapIpcHandler('update-training-job', (_, id: string, updates: UpdateTrainingJobInput) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  return safetyTraining.updateTrainingJob(id, updates);
}));

ipcMain.handle(TRAINING_C3_IPC_CHANNELS.exportTrainingPackage, wrapIpcHandler(TRAINING_C3_IPC_CHANNELS.exportTrainingPackage, async (_, jobId: string, input: ExportTrainingPackageInput) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  if (typeof jobId !== 'string' || !Number.isSafeInteger(input?.outlineRevision) || input.outlineRevision < 0) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '培训任务参数无效');
  }
  const requireReadyJob = () => {
    const job = safetyTraining.getTrainingJob(jobId);
    if (!job) throw new AppError(ErrorCode.FILE_NOT_FOUND, '培训任务不存在');
    if ((job.outlineRevision ?? 0) !== input.outlineRevision) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '培训大纲已变更，请重新生成后导出');
    }
    if (!job.stage3Output || !job.stage4Output || job.stage4Output.chapters.length !== job.stage3Output.outline.chapters.length) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '请先完成全部培训章节');
    }
    return job;
  };
  const job = requireReadyJob();
  const title = job.input.topic.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80).trim() || '培训';
  const packagePath = await saveCompanyExport(`${title}_培训包.zip`,
    () => generateTrainingPackage(requireReadyJob(), input.quiz), 'zip', getCurrentIpcAbortSignal(), requireReadyJob);
  assertCurrentIpcBusinessRequest();
  return safetyTraining.updateTrainingJob(jobId, {
    expectedOutlineRevision: input.outlineRevision,
    stage: 5, status: 'completed', errorMessage: '', stage5Outputs: { packagePath },
  });
}));

ipcMain.handle('delete-training-job', wrapIpcHandler('delete-training-job', (_, id: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  safetyTraining.deleteTrainingJob(id);
}));

ipcMain.handle('call-ai-training', wrapIpcHandler('call-ai-training', async (_, prompt: string, systemPrompt?: string) => {
  if (!isSettingEnabled(settings.getSetting('apiEnabled'))) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'AI 功能未启用，请在设置中配置 API');
  }

  const fullPrompt = systemPrompt
    ? `[System] ${systemPrompt}\n\n[User] ${prompt}`
    : prompt;

  const result = await callReasoning(settings.getSettings(), fullPrompt, getCurrentIpcAbortSignal());
  return result;
}));

// ==================== 双重预防机制 IPC ====================

// 作业活动
ipcMain.handle('dp-get-activities', wrapIpcHandler('dp-get-activities', (_, companyId: string) => {
  if (!guardDB()) return [];
  assertActiveCompanyId(companyId);
  const db = getDB();
  return db.prepare('SELECT * FROM dp_activities WHERE company_id = ? ORDER BY sort_order').all(companyId);
}));

ipcMain.handle('dp-save-activities', wrapIpcHandler('dp-save-activities', (_, activities: any[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();

  const insertStmt = db.prepare(`
    INSERT INTO dp_activities (company_id, name, activity_type, sort_order, status, source)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE dp_activities SET name = ?, activity_type = ?, sort_order = ?, status = ?, source = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  const savedActivities = [];
  for (const activity of activities) {
    assertActiveCompanyId(activity.companyId);
    if (activity.id) {
      updateStmt.run(activity.name, activity.activityType, activity.sortOrder, activity.status, activity.source, activity.id);
      savedActivities.push({ ...activity });
    } else {
      const result = insertStmt.run(activity.companyId, activity.name, activity.activityType, activity.sortOrder, activity.status, activity.source);
      savedActivities.push({ ...activity, id: result.lastInsertRowid });
    }
  }

  return savedActivities;
}));

ipcMain.handle('dp-delete-activity', wrapIpcHandler('dp-delete-activity', (_, id: number) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();
  db.prepare('DELETE FROM dp_activities WHERE id = ?').run(id);
}));

// 风险条目
function withAdoptedRegulationScope(rows: unknown[]) {
  return (rows as Array<Record<string, unknown> & { regulation_scope_json: string | null }>).map(row => {
    const { regulation_scope_json, ...item } = row;
    if (typeof regulation_scope_json !== 'string') return item;
    try {
      const scope = regulationScopeSnapshotSchema.safeParse(JSON.parse(regulation_scope_json));
      return scope.success ? { ...item, regulation_scope: scope.data } : item;
    } catch {
      return item;
    }
  });
}

ipcMain.handle('dp-get-risk-items', wrapIpcHandler('dp-get-risk-items', (_, activityId: number) => {
  if (!guardDB()) return [];
  const companyId = requireRiskCompany();
  return withAdoptedRegulationScope(getDB().prepare(`
    SELECT r.*, CASE WHEN json_valid(x.suggestion_json) THEN json_extract(x.suggestion_json, '$.regulationScope') END AS regulation_scope_json
    FROM dp_risk_items r JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
    LEFT JOIN risk_candidate_adoptions x ON x.company_id = r.company_id AND x.activity_id = r.activity_id AND x.risk_id = r.id
    WHERE a.id = ? AND a.company_id = ? ORDER BY r.id
  `).all(activityId, companyId));
}));

ipcMain.handle('dp-save-risk-items', wrapIpcHandler('dp-save-risk-items', (_, items: any[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();

  const insertStmt = db.prepare(`
    INSERT INTO dp_risk_items (activity_id, company_id, hazard_source, hazard_category, accident_type, eval_method,
      lec_l, lec_e, lec_c, lec_d, matrix_likelihood, matrix_severity, matrix_level, risk_level, legal_basis, ai_adjusted, adjust_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE dp_risk_items SET hazard_source = ?, hazard_category = ?, accident_type = ?, eval_method = ?,
      lec_l = ?, lec_e = ?, lec_c = ?, lec_d = ?, matrix_likelihood = ?, matrix_severity = ?, matrix_level = ?,
      risk_level = ?, legal_basis = ?, ai_adjusted = ?, adjust_reason = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  const savedItems = [];
  for (const item of items) {
    if (!item.id) assertActiveCompanyId(item.companyId);
    if (item.id) {
      updateStmt.run(item.hazardSource, item.hazardCategory, item.accidentType, item.evalMethod,
        item.lecL, item.lecE, item.lecC, item.lecD, item.matrixLikelihood, item.matrixSeverity, item.matrixLevel,
        item.riskLevel, item.legalBasis, item.aiAdjusted, item.adjustReason, item.id);
      savedItems.push({ ...item });
    } else {
      const result = insertStmt.run(item.activityId, item.companyId, item.hazardSource, item.hazardCategory, item.accidentType, item.evalMethod,
        item.lecL, item.lecE, item.lecC, item.lecD, item.matrixLikelihood, item.matrixSeverity, item.matrixLevel,
        item.riskLevel, item.legalBasis, item.aiAdjusted, item.adjustReason);
      savedItems.push({ ...item, id: result.lastInsertRowid });
    }
  }

  return savedItems;
}));

ipcMain.handle('dp-delete-risk-item', wrapIpcHandler('dp-delete-risk-item', (_, id: number) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();
  db.prepare('DELETE FROM dp_risk_items WHERE id = ?').run(id);
}));

ipcMain.handle('dp-update-risk-item', wrapIpcHandler('dp-update-risk-item', (_, id: number, updates: any) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();

  const fields = [];
  const values = [];

  if (updates.hazardSource !== undefined) { fields.push('hazard_source = ?'); values.push(updates.hazardSource); }
  if (updates.hazardCategory !== undefined) { fields.push('hazard_category = ?'); values.push(updates.hazardCategory); }
  if (updates.accidentType !== undefined) { fields.push('accident_type = ?'); values.push(updates.accidentType); }
  if (updates.evalMethod !== undefined) { fields.push('eval_method = ?'); values.push(updates.evalMethod); }
  if (updates.lecL !== undefined) { fields.push('lec_l = ?'); values.push(updates.lecL); }
  if (updates.lecE !== undefined) { fields.push('lec_e = ?'); values.push(updates.lecE); }
  if (updates.lecC !== undefined) { fields.push('lec_c = ?'); values.push(updates.lecC); }
  if (updates.lecD !== undefined) { fields.push('lec_d = ?'); values.push(updates.lecD); }
  if (updates.matrixLikelihood !== undefined) { fields.push('matrix_likelihood = ?'); values.push(updates.matrixLikelihood); }
  if (updates.matrixSeverity !== undefined) { fields.push('matrix_severity = ?'); values.push(updates.matrixSeverity); }
  if (updates.matrixLevel !== undefined) { fields.push('matrix_level = ?'); values.push(updates.matrixLevel); }
  if (updates.riskLevel !== undefined) { fields.push('risk_level = ?'); values.push(updates.riskLevel); }
  if (updates.legalBasis !== undefined) { fields.push('legal_basis = ?'); values.push(updates.legalBasis); }
  if (updates.aiAdjusted !== undefined) { fields.push('ai_adjusted = ?'); values.push(updates.aiAdjusted); }
  if (updates.adjustReason !== undefined) { fields.push('adjust_reason = ?'); values.push(updates.adjustReason); }

  if (fields.length === 0) return;

  fields.push("updated_at = datetime('now')");
  values.push(id);

  db.prepare(`UPDATE dp_risk_items SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}));

function requireRiskCompany(): string {
  const id = companySessionGate.getSession().companyId;
  if (!id) throw new AppError(ErrorCode.DB_NOT_READY, '请先选择企业');
  return id;
}

function assertOwnedRisk(riskItemId: number, companyId: string): void {
  const row = getDB().prepare(`
    SELECT 1 FROM dp_risk_items r JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
    WHERE r.id = ? AND r.company_id = ?
  `).get(riskItemId, companyId);
  if (!row) throw new AppError(ErrorCode.FILE_NOT_FOUND, '风险条目不存在或不属于当前企业');
}

function assertOwnedRiskDetail(
  kind: 'control' | 'inspection', id: number, companyId: string, riskId?: number,
): void {
  const table = kind === 'control' ? 'dp_control_measures' : 'dp_inspection_items';
  const row = getDB().prepare(`
    SELECT d.risk_item_id FROM ${table} d
    JOIN dp_risk_items r ON r.id = d.risk_item_id
    JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
    WHERE d.id = ? AND r.company_id = ? ${kind === 'inspection' ? 'AND d.company_id = r.company_id' : ''}
  `).get(id, companyId) as { risk_item_id: number } | undefined;
  if (!row || (riskId !== undefined && row.risk_item_id !== riskId)) {
    throw new AppError(ErrorCode.FILE_NOT_FOUND, '条目不存在或不属于当前企业和风险');
  }
}

// 管控措施
ipcMain.handle('dp-get-control-measures', wrapIpcHandler('dp-get-control-measures', (_, riskItemId: number) => {
  if (!guardDB()) return [];
  const companyId = requireRiskCompany();
  assertOwnedRisk(riskItemId, companyId);
  return withAdoptedRegulationScope(getDB().prepare(`
    SELECT m.*, CASE WHEN json_valid(x.source_json) THEN json_extract(x.source_json, '$.regulationScope') END AS regulation_scope_json
    FROM dp_control_measures m LEFT JOIN risk_followup_adoptions x
      ON x.company_id = ? AND x.risk_id = m.risk_item_id AND x.kind = 'control' AND x.item_id = m.id
    WHERE m.risk_item_id = ? ORDER BY m.id
  `).all(companyId, riskItemId));
}));

ipcMain.handle('dp-save-control-measures', wrapIpcHandler('dp-save-control-measures', (_, measures: any[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();
  const companyId = requireRiskCompany();

  const insertStmt = db.prepare(`
    INSERT INTO dp_control_measures (risk_item_id, hierarchy, control_level, content, responsible_role)
    VALUES (?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE dp_control_measures SET hierarchy = ?, control_level = ?, content = ?, responsible_role = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  return db.transaction(() => measures.map(measure => {
    assertOwnedRisk(measure.riskItemId, companyId);
    if (measure.id !== undefined) {
      assertOwnedRiskDetail('control', measure.id, companyId, measure.riskItemId);
      updateStmt.run(measure.hierarchy, measure.controlLevel, measure.content, measure.responsibleRole ?? null, measure.id);
      return measure;
    }
    const result = insertStmt.run(measure.riskItemId, measure.hierarchy, measure.controlLevel, measure.content, measure.responsibleRole ?? null);
    return { ...measure, id: Number(result.lastInsertRowid) };
  }))();
}));

ipcMain.handle('dp-delete-control-measure', wrapIpcHandler('dp-delete-control-measure', (_, id: number) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertOwnedRiskDetail('control', id, requireRiskCompany());
  getDB().prepare('DELETE FROM dp_control_measures WHERE id = ?').run(id);
}));

// 排查项
ipcMain.handle('dp-get-inspection-items', wrapIpcHandler('dp-get-inspection-items', (_, riskItemId: number) => {
  if (!guardDB()) return [];
  const companyId = requireRiskCompany();
  assertOwnedRisk(riskItemId, companyId);
  return withAdoptedRegulationScope(getDB().prepare(`
    SELECT i.*, x.control_measure_id AS source_control_measure_id,
      CASE WHEN json_valid(x.source_json) THEN json_extract(x.source_json, '$.controlMeasure.content') END AS source_control_measure_content,
      CASE WHEN json_valid(x.source_json) THEN json_extract(x.source_json, '$.regulationScope') END AS regulation_scope_json
    FROM dp_inspection_items i LEFT JOIN risk_followup_adoptions x
      ON x.company_id = i.company_id AND x.risk_id = i.risk_item_id AND x.kind = 'inspection' AND x.item_id = i.id
    WHERE i.risk_item_id = ? AND i.company_id = ? ORDER BY i.id
  `).all(riskItemId, companyId));
}));

ipcMain.handle('dp-save-inspection-items', wrapIpcHandler('dp-save-inspection-items', (_, items: any[]) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const db = getDB();
  const companyId = requireRiskCompany();

  const insertStmt = db.prepare(`
    INSERT INTO dp_inspection_items (risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE dp_inspection_items SET frequency = ?, control_level = ?, content = ?, standard = ?, method = ?, responsible_role = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  return db.transaction(() => items.map(item => {
    assertActiveCompanyId(item.companyId);
    assertOwnedRisk(item.riskItemId, companyId);
    if (item.id !== undefined) {
      assertOwnedRiskDetail('inspection', item.id, companyId, item.riskItemId);
      updateStmt.run(item.frequency, item.controlLevel, item.content, item.standard, item.method ?? null, item.responsibleRole ?? null, item.id);
      return item;
    }
    const result = insertStmt.run(item.riskItemId, companyId, item.frequency, item.controlLevel, item.content, item.standard, item.method ?? null, item.responsibleRole ?? null);
    return { ...item, id: Number(result.lastInsertRowid) };
  }))();
}));

ipcMain.handle('dp-delete-inspection-item', wrapIpcHandler('dp-delete-inspection-item', (_, id: number) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertOwnedRiskDetail('inspection', id, requireRiskCompany());
  getDB().prepare('DELETE FROM dp_inspection_items WHERE id = ?').run(id);
}));

// 风险清单和排查表按当前企业全库数据生成。
ipcMain.handle('dp-export-risk-excel', wrapIpcHandler('dp-export-risk-excel', async (_, companyId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertActiveCompanyId(companyId);
  return saveCompanyExport('风险清单.xlsx', () => generateRiskExcel(companyId));
}));

ipcMain.handle('dp-export-inspection-excel', wrapIpcHandler('dp-export-inspection-excel', async (_, companyId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertActiveCompanyId(companyId);
  return saveCompanyExport('隐患排查表.xlsx', () => generateInspectionExcel(companyId));
}));

ipcMain.handle('dp-export-pdf-report', wrapIpcHandler('dp-export-pdf-report', async (event, companyId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  assertActiveCompanyId(companyId);
  const closed = new AbortController();
  const onClosed = () => closed.abort(new AppError(ErrorCode.USER_CANCELED, '导出窗口已关闭'));
  const requestSignal = getCurrentIpcAbortSignal();
  const signal = requestSignal ? AbortSignal.any([requestSignal, closed.signal]) : closed.signal;
  event.sender.once('destroyed', onClosed);
  try {
    if (event.sender.isDestroyed()) onClosed();
    return await saveCompanyExport('企业风险报告.pdf', () => generateRiskPdf(companyId, signal), 'pdf', signal);
  } finally {
    event.sender.removeListener('destroyed', onClosed);
  }
}));
