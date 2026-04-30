import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'path';
import fs from 'fs-extra';
import Database from 'better-sqlite3';
import log from 'electron-log';

// 配置日志
log.transports.file.level = 'info';
log.transports.file.file = path.join(app.getPath('userData'), 'logs', 'main.log');

// 数据库路径
const DB_PATH = path.join(app.getPath('userData'), 'compliance-vault.db');

// 确保日志目录存在
fs.ensureDirSync(path.join(app.getPath('userData'), 'logs'));

// 初始化数据库
function initDB(): Database.Database {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');

  // 创建法规文件表
  db.exec(`
    CREATE TABLE IF NOT EXISTS regulation_files (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
      upload_time INTEGER NOT NULL,
      vault_file_path TEXT,
      regulation_name TEXT NOT NULL,
      publish_org TEXT,
      publish_date TEXT,
      effective_date TEXT,
      article_count INTEGER DEFAULT 0,
      compliance_rate REAL DEFAULT 0,
      compliant_count INTEGER DEFAULT 0,
      non_compliant_count INTEGER DEFAULT 0,
      unjudged_count INTEGER DEFAULT 0,
      auto_judged_count INTEGER DEFAULT 0,
      manual_judged_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
    CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
    CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
  `);

  // 创建条款表
  db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT NOT NULL,
      article_number TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      content_hash TEXT,
      is_compliant INTEGER,  -- 1=合规, 0=不合规, NULL=未判定
      judgment_method TEXT CHECK(judgment_method IN ('manual', 'auto', 'pending_review')),
      judgment_time INTEGER,
      judgment_confidence REAL,
      non_compliance_description TEXT,
      non_compliance_remediation_plan TEXT,
      non_compliance_responsible_person TEXT,
      non_compliance_deadline TEXT,
      reasoning_source_article_id TEXT,
      reasoning_source_regulation_name TEXT,
      reasoning_source_article_number TEXT,
      reasoning_similarity REAL,
      reasoning_logic_chain TEXT,
      reasoning_confidence REAL,
      reasoning_model_used TEXT,
      reasoning_timestamp INTEGER,
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_articles_reg_id ON articles(regulation_file_id);
    CREATE INDEX IF NOT EXISTS idx_articles_compliant ON articles(is_compliant);
    CREATE INDEX IF NOT EXISTS idx_articles_method ON articles(judgment_method);
    CREATE INDEX IF NOT EXISTS idx_articles_hash ON articles(content_hash);
  `);

  // 创建推理日志表
  db.exec(`
    CREATE TABLE IF NOT EXISTS reasoning_logs (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      target_article_id TEXT NOT NULL,
      target_article_content TEXT,
      model_used TEXT NOT NULL,
      matched_articles TEXT,  -- JSON 数组
      conclusion TEXT,
      confidence REAL,
      logic_chain TEXT,  -- JSON 数组
      requires_manual_review INTEGER DEFAULT 0,
      user_action TEXT,
      override_value INTEGER,
      override_reason TEXT,
      FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
    CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);
  `);

  // 创建报告表
  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT,
      generated_time INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('single', 'enterprise')),
      content TEXT NOT NULL,
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_reg_id ON reports(regulation_file_id);
    CREATE INDEX IF NOT EXISTS idx_reports_time ON reports(generated_time);
    CREATE INDEX IF NOT EXISTS idx_reports_type ON reports(type);
  `);

  // 创建设置表
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  return db;
}

// 初始化数据库
const db = initDB();

// 创建主窗口
function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1024,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // 加载应用
  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  } else {
    mainWindow.loadURL('http://localhost:3000');
  }

  // 开发模式下打开调试工具
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
}

// 应用准备就绪
app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// 关闭所有窗口时退出应用
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// IPC 处理
ipcMain.handle('get-regulation-files', () => {
  try {
    const files = db.prepare('SELECT * FROM regulation_files ORDER BY upload_time DESC').all();
    return { success: true, data: files };
  } catch (error) {
    log.error('获取法规文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-articles', (_, regulationFileId: string) => {
  try {
    const articles = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ?').all(regulationFileId);
    return { success: true, data: articles };
  } catch (error) {
    log.error('获取条款失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-article-status', (_, articleId: string, isCompliant: boolean | null, method: 'manual' | 'auto', confidence?: number) => {
  try {
    const now = Date.now();
    db.prepare(`
      UPDATE articles 
      SET is_compliant = ?, judgment_method = ?, judgment_time = ?, judgment_confidence = ? 
      WHERE id = ?
    `).run(isCompliant, method, now, confidence, articleId);
    
    // 更新法规文件的统计信息
    const article = db.prepare('SELECT regulation_file_id FROM articles WHERE id = ?').get(articleId);
    if (article) {
      updateRegulationStats(article.regulation_file_id);
    }
    
    return { success: true };
  } catch (error) {
    log.error('更新条款状态失败:', error);
    return { success: false, error: error.message };
  }
});

// 更新法规统计信息
function updateRegulationStats(regulationFileId: string) {
  try {
    const stats = db.prepare(`
      SELECT 
        COUNT(*) as total, 
        SUM(CASE WHEN is_compliant = 1 THEN 1 ELSE 0 END) as compliant, 
        SUM(CASE WHEN is_compliant = 0 THEN 1 ELSE 0 END) as non_compliant, 
        SUM(CASE WHEN is_compliant IS NULL THEN 1 ELSE 0 END) as unjudged, 
        SUM(CASE WHEN judgment_method = 'auto' THEN 1 ELSE 0 END) as auto_judged, 
        SUM(CASE WHEN judgment_method = 'manual' THEN 1 ELSE 0 END) as manual_judged 
      FROM articles 
      WHERE regulation_file_id = ?
    `).get(regulationFileId);

    const complianceRate = stats.total > 0 ? (stats.compliant / stats.total) * 100 : 0;

    db.prepare(`
      UPDATE regulation_files 
      SET article_count = ?, compliant_count = ?, non_compliant_count = ?, 
          unjudged_count = ?, auto_judged_count = ?, manual_judged_count = ?, 
          compliance_rate = ? 
      WHERE id = ?
    `).run(
      stats.total,
      stats.compliant,
      stats.non_compliant,
      stats.unjudged,
      stats.auto_judged,
      stats.manual_judged,
      complianceRate,
      regulationFileId
    );
  } catch (error) {
    log.error('更新法规统计信息失败:', error);
  }
}
