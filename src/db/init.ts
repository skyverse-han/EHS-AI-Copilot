import { getDB, setDBPath } from './database';
import crypto from 'crypto';

const CURRENT_SCHEMA_VERSION = 1;

const MIGRATIONS: Record<number, (db: any) => void> = {
  1: (db) => {
    migrateRegulationFilesTable(db);
  },
};

const DEFAULT_CATEGORIES = [
  {
    id: 'cat-safety',
    name: '安全类',
    parentId: null,
    level: 1,
    keywords: JSON.stringify(['安全生产', '安全管理', '事故', '隐患', '安全检查', '应急预案', '安全培训', '安全责任', '危险化学品', '重大危险源']),
    description: '安全生产相关法规',
    sortOrder: 1,
  },
  {
    id: 'cat-env',
    name: '环保类',
    parentId: null,
    level: 1,
    keywords: JSON.stringify(['环境保护', '污染防治', '排放', '废弃物', '生态环境', '排污', '环境影响', '碳排放', '水污染', '大气污染']),
    description: '环境保护相关法规',
    sortOrder: 2,
  },
  {
    id: 'cat-health',
    name: '职业健康类',
    parentId: null,
    level: 1,
    keywords: JSON.stringify(['职业健康', '职业病', '劳动保护', '职业卫生', '有害因素', '粉尘', '噪声', '高温', '有毒有害', '劳动防护']),
    description: '职业健康相关法规',
    sortOrder: 3,
  },
  {
    id: 'cat-safety-equipment',
    name: '特种设备类',
    parentId: 'cat-safety',
    level: 2,
    keywords: JSON.stringify(['特种设备', '锅炉', '压力容器', '电梯', '起重', '压力管道', '客运索道', '大型游乐设施', '场内机动车']),
    description: '特种设备安全法规',
    sortOrder: 1,
  },
  {
    id: 'cat-safety-fire',
    name: '消防类',
    parentId: 'cat-safety',
    level: 2,
    keywords: JSON.stringify(['消防', '火灾', '灭火', '防火', '消防设施', '消防通道', '消防栓', '自动报警', '消防器材']),
    description: '消防安全法规',
    sortOrder: 2,
  },
];

function seedDefaultCategories(db: any) {
  const existing = db.prepare('SELECT COUNT(*) as count FROM categories').get();
  if (existing.count > 0) return;

  const stmt = db.prepare(`
    INSERT INTO categories (id, name, parent_id, level, keywords, description, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const cat of DEFAULT_CATEGORIES) {
    stmt.run(cat.id, cat.name, cat.parentId, cat.level, cat.keywords, cat.description, cat.sortOrder);
  }
}

function migrateRegulationFilesTable(db: any) {
  const columns = db.prepare('PRAGMA table_info(regulation_files)').all();
  const hasCategoryId = columns.some((c: any) => c.name === 'category_id');

  if (!hasCategoryId) {
    db.exec(`
      ALTER TABLE regulation_files ADD COLUMN category_id TEXT;
      ALTER TABLE regulation_files ADD COLUMN category_confidence REAL;
      ALTER TABLE regulation_files ADD COLUMN category_manually_set INTEGER DEFAULT 0;
    `);
  }
}

// [MODIFY] Accept dataPath to initialize DB in the company's data directory
export function initDatabase(dataPath: string) {
  setDBPath(dataPath);
  const db = getDB();

  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT,
      level INTEGER NOT NULL DEFAULT 1,
      keywords TEXT,
      description TEXT,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
    CREATE INDEX IF NOT EXISTS idx_categories_level ON categories(level);
  `);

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
      category_id TEXT,
      category_confidence REAL,
      category_manually_set INTEGER DEFAULT 0,
      compliance_rate REAL DEFAULT 0,
      compliant_count INTEGER DEFAULT 0,
      non_compliant_count INTEGER DEFAULT 0,
      not_applicable_count INTEGER DEFAULT 0,
      unjudged_count INTEGER DEFAULT 0,
      auto_judged_count INTEGER DEFAULT 0,
      manual_judged_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
    CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
    CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
    CREATE INDEX IF NOT EXISTS idx_reg_files_category ON regulation_files(category_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT NOT NULL,
      article_number TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      content_hash TEXT,
      is_compliant INTEGER,
      judgment_method TEXT CHECK(judgment_method IN ('manual', 'auto', 'pending_review')),
      judgment_time INTEGER,
      judgment_confidence REAL,
      notes TEXT,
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

  db.exec(`
    CREATE TABLE IF NOT EXISTS reasoning_logs (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      target_article_id TEXT NOT NULL,
      target_article_content TEXT,
      model_used TEXT NOT NULL,
      matched_articles TEXT,
      conclusion TEXT,
      confidence REAL,
      logic_chain TEXT,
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

  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT,
      generated_time INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('single', 'enterprise')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_reg_id ON reports(regulation_file_id);
    CREATE INDEX IF NOT EXISTS idx_reports_time ON reports(generated_time);
    CREATE INDEX IF NOT EXISTS idx_reports_type ON reports(type);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  seedDefaultCategories(db);

  const existingVersion = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any;
  const currentVersion = existingVersion ? parseInt(existingVersion.value, 10) : 0;

  if (currentVersion < CURRENT_SCHEMA_VERSION) {
    for (let v = currentVersion + 1; v <= CURRENT_SCHEMA_VERSION; v++) {
      if (MIGRATIONS[v]) {
        MIGRATIONS[v](db);
      }
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)")
      .run(String(CURRENT_SCHEMA_VERSION));
  }
}
