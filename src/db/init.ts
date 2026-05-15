import { getDB, setDBPath } from './database';

// [MODIFY] Accept dataPath to initialize DB in the company's data directory
export function initDatabase(dataPath: string) {
  setDBPath(dataPath);
  const db = getDB();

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
      not_applicable_count INTEGER DEFAULT 0,
      unjudged_count INTEGER DEFAULT 0,
      auto_judged_count INTEGER DEFAULT 0,
      manual_judged_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
    CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
    CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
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
}
