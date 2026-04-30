import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';

import { initDatabase } from '../db/init';
import { closeDB } from '../db/database';
import * as regFiles from '../db/regulationFiles';
import * as articles from '../db/articles';
import * as reasoningLogs from '../db/reasoningLogs';
import * as reports from '../db/reports';
import * as settings from '../db/settings';
import { initModel, getModelStatus, computeSimilarity, computeBatchSimilarity } from './modelService';
import { syncRegulationToVault, scheduleVaultSync } from './vaultSync';
import { RegulationFile, RegulationArticle, ReasoningLog } from '../types';

log.transports.file.level = 'info';
log.transports.file.file = path.join(app.getPath('userData'), 'logs', 'main.log');
fs.ensureDirSync(path.join(app.getPath('userData'), 'logs'));

initDatabase();

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  } else {
    mainWindow.loadURL('http://localhost:3000');
  }

  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
}

app.whenReady().then(async () => {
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
ipcMain.handle('get-regulation-files', () => {
  try {
    return { success: true, data: regFiles.getAllRegulationFiles() };
  } catch (error: any) {
    log.error('获取法规文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('add-regulation-file', (_, file: RegulationFile, arts: RegulationArticle[]) => {
  try {
    regFiles.insertRegulationFile(file);
    articles.batchInsertArticles(arts);
    scheduleVaultSync(file.id);
    return { success: true };
  } catch (error: any) {
    log.error('添加法规文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-regulation-file', (_, id: string) => {
  try {
    regFiles.deleteRegulationFile(id);
    return { success: true };
  } catch (error: any) {
    log.error('删除法规文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-regulation-file', (_, file: RegulationFile) => {
  try {
    regFiles.updateRegulationFile(file);
    return { success: true };
  } catch (error: any) {
    log.error('更新法规文件失败:', error);
    return { success: false, error: error.message };
  }
});

// ===== 条款 IPC =====
ipcMain.handle('get-articles', (_, regulationFileId: string) => {
  try {
    return { success: true, data: articles.getArticlesByRegulationId(regulationFileId) };
  } catch (error: any) {
    log.error('获取条款失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-article-status', (_, articleId: string, isCompliant: boolean | null, method: string, confidence?: number) => {
  try {
    articles.updateArticleStatus(articleId, isCompliant, method as 'manual' | 'auto', confidence);
    const article = articles.getArticleById(articleId);
    if (article) scheduleVaultSync(article.regulationFileId);
    return { success: true };
  } catch (error: any) {
    log.error('更新条款状态失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-article-note', (_, articleId: string, notes: string) => {
  try {
    articles.updateArticleNote(articleId, notes);
    const article = articles.getArticleById(articleId);
    if (article) scheduleVaultSync(article.regulationFileId);
    return { success: true };
  } catch (error: any) {
    log.error('更新条款备注失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-article-non-compliance', (_, articleId: string, detail: any) => {
  try {
    articles.updateArticleNonCompliance(articleId, detail);
    const article = articles.getArticleById(articleId);
    if (article) scheduleVaultSync(article.regulationFileId);
    return { success: true };
  } catch (error: any) {
    log.error('更新不合规详情失败:', error);
    return { success: false, error: error.message };
  }
});

// ===== 推理日志 IPC =====
ipcMain.handle('save-reasoning-log', (_, logEntry: ReasoningLog) => {
  try {
    reasoningLogs.insertReasoningLog(logEntry);
    return { success: true };
  } catch (error: any) {
    log.error('保存推理日志失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-reasoning-logs', (_, articleId?: string) => {
  try {
    const logs = articleId
      ? reasoningLogs.getReasoningLogsByArticle(articleId)
      : reasoningLogs.getAllReasoningLogs();
    return { success: true, data: logs };
  } catch (error: any) {
    log.error('获取推理日志失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-reasoning-log-action', (_, logId: string, action: string, overrideValue?: boolean, overrideReason?: string) => {
  try {
    reasoningLogs.updateReasoningLogAction(logId, action as any, overrideValue, overrideReason);
    return { success: true };
  } catch (error: any) {
    log.error('更新推理日志操作失败:', error);
    return { success: false, error: error.message };
  }
});

// ===== 报告 IPC =====
ipcMain.handle('generate-report', async (_, type: string, regulationFileId?: string) => {
  try {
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
      if (!file) return { success: false, error: '法规文件不存在' };
      const arts = articles.getArticlesByRegulationId(regulationFileId);
      content = generateSingleRegulationReport(file, arts, enterpriseInfo);
      title = `合规报告 - ${file.regulationName}`;
    } else {
      const files = regFiles.getAllRegulationFiles();
      const allArts: RegulationArticle[] = [];
      for (const f of files) {
        allArts.push(...articles.getArticlesByRegulationId(f.id));
      }
      content = generateEnterpriseReport(files, allArts, enterpriseInfo);
      title = `企业整体合规报告 - ${new Date().toLocaleDateString()}`;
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
      await fs.writeFile(path.join(reportsDir, `${report.title.replace(/[<>:"/\\|?*]/g, '_')}.md`), content, 'utf-8');
    }

    return { success: true, data: report };
  } catch (error: any) {
    log.error('生成报告失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-reports', (_, type?: string) => {
  try {
    return { success: true, data: reports.getReportsByType(type as any) };
  } catch (error: any) {
    log.error('获取报告失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-report', (_, id: string) => {
  try {
    reports.deleteReport(id);
    return { success: true };
  } catch (error: any) {
    log.error('删除报告失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('export-report', async (_, reportId: string, filePath: string) => {
  try {
    const report = reports.getReportById(reportId);
    if (!report) return { success: false, error: '报告不存在' };
    await fs.writeFile(filePath, report.content, 'utf-8');
    return { success: true };
  } catch (error: any) {
    log.error('导出报告失败:', error);
    return { success: false, error: error.message };
  }
});

// ===== 设置 IPC =====
ipcMain.handle('get-settings', () => {
  try {
    return { success: true, data: settings.getSettings() };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('save-settings', (_, partial: any) => {
  try {
    settings.saveSettings(partial);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

// ===== 文件系统 IPC =====
ipcMain.handle('show-open-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  return dialog.showOpenDialog(mainWindow, options);
});

ipcMain.handle('show-save-dialog', async (_, options: any) => {
  if (!mainWindow) return { canceled: true };
  return dialog.showSaveDialog(mainWindow, options);
});

ipcMain.handle('read-file', async (_, filePath: string) => {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return { success: true, data: content };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('write-file', async (_, filePath: string, content: string) => {
  try {
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, content, 'utf-8');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

// ===== 语义模型 IPC =====
ipcMain.handle('compute-similarity', async (_, text1: string, text2: string) => {
  try {
    const result = await computeSimilarity(text1, text2);
    return { success: true, data: result };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('compute-batch-similarity', async (_, target: string, candidates: string[]) => {
  try {
    const results = await computeBatchSimilarity(target, candidates);
    return { success: true, data: results };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-model-status', () => {
  return { success: true, data: getModelStatus() };
});

// ===== Vault 同步 IPC =====
ipcMain.handle('sync-to-vault', async (_, regulationFileId: string) => {
  try {
    await syncRegulationToVault(regulationFileId);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('set-vault-path', (_, vaultPath: string) => {
  try {
    settings.saveSettings({ vaultPath });
    fs.ensureDirSync(vaultPath);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-vault-path', () => {
  try {
    return { success: true, data: settings.getSetting('vaultPath') || '' };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

// ===== 数据导入导出 IPC =====
ipcMain.handle('export-data', async () => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出数据',
    defaultPath: `compliance-vault-backup-${Date.now()}.zip`,
    filters: [{ name: 'ZIP 文件', extensions: ['zip'] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };

  try {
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
    return { success: true, data: result.filePath };
  } catch (error: any) {
    log.error('导出数据失败:', error);
    return { success: false, error: `导出失败，请安装 archiver 包: ${error.message}` };
  }
});

ipcMain.handle('import-data', async (_, filePath: string) => {
  try {
    let extract: any;
    try { extract = require('extract-zip'); } catch { extract = require('extract-zip'); }
    const tempDir = path.join(app.getPath('temp'), 'cv-import-' + Date.now());
    await extract(filePath, { dir: tempDir });

    const importedDb = path.join(tempDir, 'compliance-vault.db');
    if (fs.existsSync(importedDb)) {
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
    return { success: true };
  } catch (error: any) {
    log.error('导入数据失败:', error);
    return { success: false, error: `导入失败，请安装 extract-zip 包: ${error.message}` };
  }
});
