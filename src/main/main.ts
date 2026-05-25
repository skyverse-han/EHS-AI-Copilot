import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import crypto from 'crypto';

import { initDatabase } from '../db/init';
import { closeDB, getDB, isDBReady } from '../db/database';
import * as regFiles from '../db/regulationFiles';
import * as articles from '../db/articles';
import * as reasoningLogs from '../db/reasoningLogs';
import * as reports from '../db/reports';
import * as settings from '../db/settings';
import { initModel, getModelStatus, computeSimilarity, computeBatchSimilarity } from './modelService';
import { syncRegulationToVault, scheduleVaultSync } from './vaultSync';
import { RegulationFile, RegulationArticle, ReasoningLog, DiscoveredCompany, StartupState } from '../types';
import { readConfig, createCompany, switchCompany as configSwitchCompany, deleteCompany, updateCompanyDataPath, getActiveCompany, getActiveCompanyDataPath, scanForCompanyData, recoverCompany, validateCompanyData, ensureMetadataFile } from './configManager';
import { validateDatabaseIntegrity } from '../db/database';
import { generateExcelBuffer, generateInventoryExcel, generateFileWithClausesExcel, generateAllFilesWithClausesExcel } from './excelExporter';
import { wrapIpcHandler, AppError, ErrorCode } from './ipcWrapper';

// Guard: check if DB is ready before handling DB-dependent IPC
function guardDB(): boolean {
  try {
    return isDBReady();
  } catch {
    return false;
  }
}

// ===== 路径安全验证 =====
const ALLOWED_DIRS: string[] = [];

function getAllowedDirs(): string[] {
  if (ALLOWED_DIRS.length === 0) {
    ALLOWED_DIRS.push(
      app.getPath('userData'),
      app.getPath('documents'),
      app.getPath('temp'),
    );
  }
  return ALLOWED_DIRS;
}

function isPathAllowed(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  return getAllowedDirs().some(dir => resolved.startsWith(path.resolve(dir)));
}

function isPathInVault(filePath: string): boolean {
  const vaultPath = settings.getSetting('vaultPath');
  if (!vaultPath) return false;
  const resolved = path.resolve(filePath);
  return resolved.startsWith(path.resolve(vaultPath));
}

function validateFilePath(filePath: string): void {
  if (!isPathAllowed(filePath) && !isPathInVault(filePath)) {
    throw new Error(`路径不允许访问: ${filePath}`);
  }
  // 防止路径遍历
  const normalized = path.normalize(filePath);
  if (normalized.includes('..')) {
    throw new Error(`路径包含非法字符: ${filePath}`);
  }
}

log.transports.file.level = 'info';
log.transports.file.resolvePathFn = () => path.join(app.getPath('userData'), 'logs', 'main.log');
fs.ensureDirSync(path.join(app.getPath('userData'), 'logs'));

// [MODIFY] Company-aware DB initialization (deferred to app.whenReady)
let startupState: StartupState = { type: 'loading' };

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
    minWidth: 1024,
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

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, 'index.html'));
  } else {
    mainWindow.loadURL('http://localhost:3000');
  }

  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
}

app.whenReady().then(async () => {
  try {
    const companyConfig = readConfig();
    if (companyConfig.companies.length > 0 && companyConfig.activeCompanyId) {
      const activePath = getActiveCompanyDataPath();
      if (activePath && fs.existsSync(activePath)) {
        const integrity = validateDatabaseIntegrity(activePath);
        if (integrity.valid) {
          initDatabase(activePath);
          const activeCompany = companyConfig.companies.find(c => c.id === companyConfig.activeCompanyId);
          if (activeCompany) ensureMetadataFile(activePath, activeCompany);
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
  await initModel();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  closeDB();
  if (process.platform !== 'darwin') app.quit();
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
        SUM(CASE WHEN is_compliant = 1 THEN 1 ELSE 0 END) as compliant,
        SUM(CASE WHEN is_compliant = 0 THEN 1 ELSE 0 END) as non_compliant,
        SUM(CASE WHEN is_compliant IS NULL AND judgment_method != 'not_applicable' THEN 1 ELSE 0 END) as unjudged,
        SUM(CASE WHEN judgment_method = 'not_applicable' THEN 1 ELSE 0 END) as not_applicable,
        SUM(CASE WHEN judgment_method = 'auto' THEN 1 ELSE 0 END) as auto_judged,
        SUM(CASE WHEN judgment_method = 'manual' THEN 1 ELSE 0 END) as manual_judged,
        SUM(CASE WHEN judgment_method != 'not_applicable' THEN 1 ELSE 0 END) as applicable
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

ipcMain.handle('update-regulation-file', wrapIpcHandler('update-regulation-file', (_, file: RegulationFile) => {
  regFiles.updateRegulationFile(file);
}));

// ===== 条款 IPC =====
ipcMain.handle('get-articles', wrapIpcHandler('get-articles', (_, regulationFileId: string) => {
  if (!guardDB()) return [];
  return articles.getArticlesByRegulationId(regulationFileId);
}));

ipcMain.handle('update-article-status', wrapIpcHandler('update-article-status', (_, articleId: string, isCompliant: boolean | null, method: string, confidence?: number) => {
  articles.updateArticleStatus(articleId, isCompliant, method as 'manual' | 'auto', confidence);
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

ipcMain.handle('batch-update-article-status', wrapIpcHandler('batch-update-article-status', (_, articleIds: string[], isCompliant: boolean | null, method: string) => {
  const db = getDB();
  const now = Date.now();
  let regulationFileId: string | null = null;

  const update = db.prepare(`
    UPDATE articles SET is_compliant = ?, judgment_method = ?, judgment_time = ? WHERE id = ?
  `);

  const transaction = db.transaction(() => {
    for (const id of articleIds) {
      let isCompliantValue: number | null;
      let judgmentMethod: string;
      if (isCompliant === null) {
        isCompliantValue = null;
        judgmentMethod = 'pending_review';
      } else {
        isCompliantValue = isCompliant ? 1 : 0;
        judgmentMethod = method;
      }
      update.run(isCompliantValue, judgmentMethod, now, id);

      if (!regulationFileId) {
        const art: any = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(id);
        if (art) regulationFileId = art.regulation_file_id;
      }
    }
  });

  transaction();

  if (regulationFileId) {
    regFiles.updateRegulationStats(regulationFileId);
    scheduleVaultSync(regulationFileId);
  }
}));

ipcMain.handle('batch-update-articles', wrapIpcHandler('batch-update-articles', (_, updates: any[]) => {
  const db = getDB();
  const now = Date.now();
  let regulationFileId: string | null = null;

  const update = db.prepare(`
    UPDATE articles SET
      is_compliant = ?,
      judgment_method = ?,
      judgment_time = ?,
      notes = ?,
      non_compliance_description = ?,
      non_compliance_remediation_plan = ?,
      non_compliance_responsible_person = ?,
      non_compliance_deadline = ?
    WHERE id = ?
  `);

  const transaction = db.transaction(() => {
    for (const u of updates) {
      const isCompliantValue = u.isCompliant === null ? null : (u.isCompliant === true ? 1 : 0);
      update.run(
        isCompliantValue,
        u.judgmentMethod || 'manual',
        now,
        u.notes || null,
        u.nonComplianceDetail?.description || null,
        u.nonComplianceDetail?.remediationPlan || null,
        u.nonComplianceDetail?.responsiblePerson || null,
        u.nonComplianceDetail?.deadline || null,
        u.id
      );

      if (!regulationFileId) {
        const art: any = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(u.id);
        if (art) regulationFileId = art.regulation_file_id;
      }
    }
  });

  transaction();

  if (regulationFileId) {
    regFiles.updateRegulationStats(regulationFileId);
    scheduleVaultSync(regulationFileId);
  }
}));

// ===== 推理日志 IPC =====
ipcMain.handle('save-reasoning-log', wrapIpcHandler('save-reasoning-log', (_, logEntry: ReasoningLog) => {
  reasoningLogs.insertReasoningLog(logEntry);
}));

ipcMain.handle('get-reasoning-logs', wrapIpcHandler('get-reasoning-logs', (_, articleId?: string) => {
  return articleId
    ? reasoningLogs.getReasoningLogsByArticle(articleId)
    : reasoningLogs.getAllReasoningLogs();
}));

ipcMain.handle('update-reasoning-log-action', wrapIpcHandler('update-reasoning-log-action', (_, logId: string, action: string, overrideValue?: boolean, overrideReason?: string) => {
  reasoningLogs.updateReasoningLogAction(logId, action as any, overrideValue, overrideReason);
}));

// ===== 报告 IPC =====
ipcMain.handle('generate-report', wrapIpcHandler('generate-report', async (_, type: string, regulationFileId?: string, fileIds?: string[]) => {
  const { generateSingleRegulationReport, generateEnterpriseReport } = await import('../templates/reportGenerator');

    const enterpriseInfo = {
      name: settings.getSetting('enterpriseName') || '未命名企业',
      industry: settings.getSetting('enterpriseIndustry') || '未知',
      scale: settings.getSetting('enterpriseScale') || '未知',
      contactPerson: settings.getSetting('enterpriseContact') || '',
      contactEmail: settings.getSetting('enterpriseEmail') || '',
    };

    let content: string;
    let title: string;

    if (type === 'single' && regulationFileId) {
      const file = regFiles.getRegulationFileById(regulationFileId);
      if (!file) throw new AppError(ErrorCode.FILE_NOT_FOUND, '法规文件不存在');
      const arts = articles.getArticlesByRegulationId(regulationFileId);
      content = generateSingleRegulationReport(file, arts, enterpriseInfo);
      title = `合规报告 - ${file.regulationName}`;
    } else {
      const files = fileIds && fileIds.length > 0
        ? fileIds.map(id => regFiles.getRegulationFileById(id)).filter(Boolean) as RegulationFile[]
        : regFiles.getAllRegulationFiles();
      const allArts: RegulationArticle[] = [];
      for (const f of files) {
        allArts.push(...articles.getArticlesByRegulationId(f.id));
      }
      content = generateEnterpriseReport(files, allArts, enterpriseInfo);
      title = fileIds && fileIds.length > 0
        ? `合规报告（${files.length}项法规） - ${new Date().toLocaleDateString()}`
        : `企业整体合规报告 - ${new Date().toLocaleDateString()}`;
    }

    const report = {
      id: `report-${Date.now()}`,
      regulation_file_id: regulationFileId || null,
      generated_time: Date.now(),
      type: type as 'single' | 'enterprise',
      title,
      content,
    };

    reports.insertReport(report);

    const vaultPath = settings.getSetting('vaultPath');
    if (vaultPath) {
      const reportsDir = path.join(vaultPath, 'reports');
      await fs.ensureDir(reportsDir);
      const safeFileName = report.title.replace(/[<>:"/\\|?*. -]/g, '_').replace(/\.\./g, '_');
      await fs.writeFile(path.join(reportsDir, `${safeFileName}.md`), content, 'utf-8');
    }

    return report;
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

// ===== 文件系统 IPC =====
ipcMain.handle('show-open-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  return dialog.showOpenDialog(mainWindow, options);
});

ipcMain.handle('show-save-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  return dialog.showSaveDialog(mainWindow, options);
});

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
  await syncRegulationToVault(regulationFileId);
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

  let archiver: any;
  try { archiver = require('archiver'); } catch { archiver = require('archiver'); }
  const output = fs.createWriteStream(result.filePath);
  const archive = archiver('zip', { zlib: { level: 9 } });

  archive.pipe(output);

  const dbPath = path.join(app.getPath('userData'), 'compliance-vault.db');
  if (fs.existsSync(dbPath)) {
    archive.file(dbPath, { name: 'compliance-vault.db' });
  }

  const vaultPath = settings.getSetting('vaultPath');
  if (vaultPath && fs.existsSync(vaultPath)) {
    archive.directory(vaultPath, 'vault');
  }

  await archive.finalize();
  return result.filePath;
}));

ipcMain.handle('export-articles-excel', wrapIpcHandler('export-articles-excel', async (_, regulationFileId: string) => {
  if (!mainWindow) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');

  const regulationFile = regFiles.getRegulationFileById(regulationFileId);
  if (!regulationFile) throw new AppError(ErrorCode.FILE_NOT_FOUND, '法规文件不存在');

  const articleList = articles.getArticlesByRegulationId(regulationFileId);

  const safeName = (regulationFile.regulationName || '条款').replace(/[<>:"/\\|?*]/g, '_');
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const defaultName = `${safeName}_条款导出_${dateStr}.xlsx`;

  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出条款 Excel',
    defaultPath: defaultName,
    filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
  });

  if (result.canceled || !result.filePath) throw new AppError(ErrorCode.USER_CANCELED, '用户取消');

  const buffer = await generateExcelBuffer(regulationFile, articleList);
  await fs.writeFile(result.filePath, buffer);
  return result.filePath;
}));

ipcMain.handle('import-data', wrapIpcHandler('import-data', async (_, filePath: string) => {
  validateFilePath(filePath);
  let extract: any;
  try { extract = require('extract-zip'); } catch { extract = require('extract-zip'); }
  const tempDir = path.join(app.getPath('temp'), 'cv-import-' + crypto.randomUUID());
  await extract(filePath, { dir: tempDir });

  const importedDb = path.join(tempDir, 'compliance-vault.db');
  if (fs.existsSync(importedDb)) {
    const Database = require('better-sqlite3');
    const tempDb = new Database(importedDb, { readonly: true });
    try {
      const tables = tempDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
      const requiredTables = ['regulation_files', 'articles', 'settings'];
      for (const table of requiredTables) {
        if (!tables.includes(table)) {
          throw new AppError(ErrorCode.INVALID_PARAMS, `导入数据库缺少必需表: ${table}`);
        }
      }
      const triggers = tempDb.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all();
      if (triggers.length > 0) {
        throw new AppError(ErrorCode.INVALID_PARAMS, '导入数据库包含触发器，可能存在安全风险');
      }
    } finally {
      tempDb.close();
    }

    const currentDb = path.join(app.getPath('userData'), 'compliance-vault.db');
    await fs.copy(importedDb, currentDb);
  }

  const vaultDir = path.join(tempDir, 'vault');
  if (fs.existsSync(vaultDir)) {
    const vaultPath = settings.getSetting('vaultPath');
    if (vaultPath) {
      await fs.copy(vaultDir, vaultPath);
    }
  }

  await fs.remove(tempDir);
}));

// ===== 公司管理 IPC =====
ipcMain.handle('needs-setup', wrapIpcHandler('needs-setup', () => {
  return startupState.type !== 'ready';
}));

ipcMain.handle('get-startup-state', wrapIpcHandler('get-startup-state', () => {
  return startupState;
}));

ipcMain.handle('scan-company-data', wrapIpcHandler('scan-company-data', (_, scanPath?: string) => {
  return scanForCompanyData(scanPath);
}));

ipcMain.handle('recover-company', wrapIpcHandler('recover-company', (_, dataPath: string) => {
  const company = recoverCompany(dataPath);
  closeDB();
  initDatabase(company.dataPath);
  startupState = { type: 'ready' };
  return company;
}));

ipcMain.handle('validate-company-data', wrapIpcHandler('validate-company-data', (_, dirPath: string) => {
  return validateCompanyData(dirPath);
}));

ipcMain.handle('get-company-config', wrapIpcHandler('get-company-config', () => {
  return readConfig();
}));

ipcMain.handle('get-active-company', wrapIpcHandler('get-active-company', () => {
  return getActiveCompany();
}));

ipcMain.handle('create-company', wrapIpcHandler('create-company', (_, info: { name: string; industry?: string; contactPerson?: string; contactEmail?: string; basePath?: string }) => {
  const company = createCompany(info);
  if (startupState.type !== 'ready') {
    initDatabase(company.dataPath);
    startupState = { type: 'ready' };
  }
  return company;
}));

ipcMain.handle('switch-company', wrapIpcHandler('switch-company', (_, id: string) => {
  const company = configSwitchCompany(id);
  closeDB();
  initDatabase(company.dataPath);
  return company;
}));

ipcMain.handle('delete-company', wrapIpcHandler('delete-company', (_, id: string) => {
  deleteCompany(id);
  const active = getActiveCompany();
  if (active) {
    closeDB();
    initDatabase(active.dataPath);
    return active;
  } else {
    startupState = { type: 'first_time' };
    closeDB();
    return null;
  }
}));

ipcMain.handle('update-company-data-path', wrapIpcHandler('update-company-data-path', (_, id: string, newBasePath: string) => {
  const company = updateCompanyDataPath(id, newBasePath);
  closeDB();
  initDatabase(company.dataPath);
  return company;
}));

// ===== 对话框 IPC =====
ipcMain.handle('show-message-box', (_, options: any) => {
  if (!mainWindow) return { response: 0 };
  return dialog.showMessageBox(mainWindow, options);
});

// ===== Excel 导出 IPC =====
ipcMain.handle('export-inventory-excel', wrapIpcHandler('export-inventory-excel', async () => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  const files = regFiles.getAllRegulationFiles();
  if (files.length === 0) throw new AppError(ErrorCode.INVALID_PARAMS, '没有可导出的法规文件');

  const buffer = await generateInventoryExcel(files);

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
  const allFiles = regFiles.getAllRegulationFiles();
  if (allFiles.length === 0) throw new AppError(ErrorCode.INVALID_PARAMS, '没有可导出的法规文件');

  const data = allFiles.map(file => ({
    file,
    articles: articles.getArticlesByRegulationId(file.id),
  }));

  const buffer = await generateAllFilesWithClausesExcel(data);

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
    ...c,
    keywords: typeof c.keywords === 'string' ? JSON.parse(c.keywords) : c.keywords,
  }));
}));

ipcMain.handle('update-file-category', wrapIpcHandler('update-file-category', (_, fileId: string, categoryId: string) => {
  if (!guardDB()) throw new AppError(ErrorCode.DB_NOT_READY, '数据库未就绪');
  regFiles.updateFileCategory(fileId, categoryId);
}));
