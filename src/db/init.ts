import { migrateWorkPermitLifecycle } from './workPermitMigration';
import { migrateRiskCandidateAdoptions } from './riskCandidateMigration';
import { migrateRiskFollowupAdoptions } from './riskFollowupMigration';
import { migrateRegulationVersions } from './regulationVersionMigration';
import { migrateRemediation } from './remediation';
import { getDB, getDBPath, setDBPath } from './database';
import crypto from 'crypto';
import fs from 'fs-extra';
import path from 'path';

export const CURRENT_SCHEMA_VERSION = 13;

const MIGRATIONS: Record<number, (db: any) => void> = {
  13: migrateRegulationVersions,
  12: (db) => {
    if (!tableExists(db, 'st_training_jobs')) MIGRATIONS[4](db);
    ensureColumn(db, 'st_training_jobs', 'source_snapshot', 'TEXT');
    ensureColumn(db, 'st_training_jobs', 'outline_revision', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(db, 'st_training_jobs', 'chapter_checkpoints', 'TEXT');
  },
  11: migrateRiskFollowupAdoptions,
  10: migrateRiskCandidateAdoptions,
  9: (db) => {
    // 某些旧库具备核心表和版本号，但从未初始化过许可模块。
    if (!tableExists(db, 'work_permits')) MIGRATIONS[3](db);
    migrateWorkPermitLifecycle(db);
  },
  1: (db) => {
    migrateRegulationFilesTable(db);
  },
  2: (db) => {
    migrateRegulationFilesForXlsx(db);
  },
  3: (db) => {
    // 危险作业许可管理模块表
    db.exec(`
      -- 危险作业类型表
      CREATE TABLE IF NOT EXISTS work_types (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL CHECK(category IN ('standard', 'custom')),
        description TEXT,
        risk_level INTEGER DEFAULT 1 CHECK(risk_level BETWEEN 1 AND 5),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- 危险作业申请表
      CREATE TABLE IF NOT EXISTS work_permits (
        id TEXT PRIMARY KEY,
        permit_number TEXT NOT NULL UNIQUE,
        work_type_id TEXT NOT NULL,
        work_type_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'submitted', 'ai_analyzing', 'ai_completed', 'approved', 'rejected', 'cancelled')),

        -- 作业基本信息
        work_location TEXT NOT NULL,
        work_start_time INTEGER NOT NULL,
        work_end_time INTEGER NOT NULL,
        work_content TEXT NOT NULL,
        work_area_description TEXT,

        -- 申请人信息
        applicant_name TEXT NOT NULL,
        applicant_department TEXT,
        applicant_phone TEXT,
        application_time INTEGER NOT NULL,

        -- AI 分析结果
        ai_analysis_id TEXT,
        ai_analysis_time INTEGER,
        ai_analysis_result TEXT,
        ai_report_id TEXT,

        -- 审核信息
        reviewer_name TEXT,
        review_time INTEGER,
        review_comments TEXT,
        review_status TEXT CHECK(review_status IN ('approved', 'rejected')),

        -- 元数据
        company_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,

        FOREIGN KEY (work_type_id) REFERENCES work_types(id)
      );

      -- 作业人员表
      CREATE TABLE IF NOT EXISTS work_permit_personnel (
        id TEXT PRIMARY KEY,
        work_permit_id TEXT NOT NULL,
        name TEXT NOT NULL,
        employee_id TEXT,
        phone TEXT,
        role TEXT CHECK(role IN ('负责人', '监护人', '作业人员')),
        created_at INTEGER NOT NULL,

        FOREIGN KEY (work_permit_id) REFERENCES work_permits(id) ON DELETE CASCADE
      );

      -- 人员资质证书表
      CREATE TABLE IF NOT EXISTS personnel_certificates (
        id TEXT PRIMARY KEY,
        personnel_id TEXT NOT NULL,
        certificate_type TEXT NOT NULL,
        certificate_number TEXT,
        issue_date INTEGER,
        expiry_date INTEGER,
        issuing_authority TEXT,
        is_valid INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,

        FOREIGN KEY (personnel_id) REFERENCES work_permit_personnel(id) ON DELETE CASCADE
      );

      -- AI 分析报告表
      CREATE TABLE IF NOT EXISTS ai_analysis_reports (
        id TEXT PRIMARY KEY,
        work_permit_id TEXT NOT NULL,
        report_type TEXT NOT NULL CHECK(report_type IN ('gsa', 'risk_assessment', 'compliance_check')),

        -- 分析内容
        weather_analysis TEXT,
        cross_work_analysis TEXT,
        personnel_analysis TEXT,
        equipment_analysis TEXT,
        overall_risk_score REAL,
        risk_level TEXT CHECK(risk_level IN ('low', 'medium', 'high', 'critical')),

        -- 报告内容
        report_content TEXT,
        recommendations TEXT,

        -- 元数据
        ai_model_used TEXT,
        analysis_duration INTEGER,
        created_at INTEGER NOT NULL,

        FOREIGN KEY (work_permit_id) REFERENCES work_permits(id) ON DELETE CASCADE
      );

      -- 工厂区域表
      CREATE TABLE IF NOT EXISTS factory_zones (
        id TEXT PRIMARY KEY,
        zone_name TEXT NOT NULL,
        zone_type TEXT,
        parent_zone_id TEXT,
        boundary_data TEXT,
        risk_level INTEGER DEFAULT 1,
        description TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,

        FOREIGN KEY (parent_zone_id) REFERENCES factory_zones(id)
      );

      -- 设备台账表
      CREATE TABLE IF NOT EXISTS equipment_assets (
        id TEXT PRIMARY KEY,
        equipment_name TEXT NOT NULL,
        equipment_code TEXT UNIQUE,
        equipment_type TEXT,
        location_zone_id TEXT,
        status TEXT DEFAULT 'normal' CHECK(status IN ('normal', 'maintenance', 'out_of_service')),
        last_maintenance_date INTEGER,
        next_maintenance_date INTEGER,
        description TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,

        FOREIGN KEY (location_zone_id) REFERENCES factory_zones(id)
      );

      -- 创建索引
      CREATE INDEX IF NOT EXISTS idx_work_permits_status ON work_permits(status);
      CREATE INDEX IF NOT EXISTS idx_work_permits_type ON work_permits(work_type_id);
      CREATE INDEX IF NOT EXISTS idx_work_permits_time ON work_permits(work_start_time, work_end_time);
      CREATE INDEX IF NOT EXISTS idx_work_permits_company ON work_permits(company_id);
      CREATE INDEX IF NOT EXISTS idx_work_permit_personnel_permit ON work_permit_personnel(work_permit_id);
      CREATE INDEX IF NOT EXISTS idx_personnel_certificates_personnel ON personnel_certificates(personnel_id);
      CREATE INDEX IF NOT EXISTS idx_ai_reports_permit ON ai_analysis_reports(work_permit_id);
      CREATE INDEX IF NOT EXISTS idx_factory_zones_parent ON factory_zones(parent_zone_id);
      CREATE INDEX IF NOT EXISTS idx_equipment_zone ON equipment_assets(location_zone_id);
    `);

    // 插入八大标准作业类型
    const standardTypes = [
      { id: 'wt-hot-work', name: '动火作业', risk_level: 4, description: '在禁火区进行焊接、切割等可能产生火焰、火花或高温的作业' },
      { id: 'wt-confined-space', name: '受限空间作业', risk_level: 5, description: '进入塔、罐、槽、管道、地下室等受限空间进行的作业' },
      { id: 'wt-blind-plate', name: '盲板抽堵作业', risk_level: 3, description: '在设备管道上抽堵盲板的作业' },
      { id: 'wt-height-work', name: '高处作业', risk_level: 4, description: '在坠落高度基准面2米及以上有可能坠落的高处进行的作业' },
      { id: 'wt-lifting', name: '吊装作业', risk_level: 4, description: '利用各种吊装机具将设备、工件、器具等吊起的作业' },
      { id: 'wt-temp-power', name: '临时用电作业', risk_level: 3, description: '在正式运行的电源上接拆临时电源的作业' },
      { id: 'wt-excavation', name: '动土作业', risk_level: 3, description: '在厂区地面进行挖掘、打桩等作业' },
      { id: 'wt-road-closure', name: '断路作业', risk_level: 2, description: '在厂区交通道路上进行施工影响正常交通的作业' },
    ];

    const insertType = db.prepare(`
      INSERT OR IGNORE INTO work_types (id, name, category, description, risk_level, created_at, updated_at)
      VALUES (?, ?, 'standard', ?, ?, ?, ?)
    `);

    const now = Date.now();
    for (const type of standardTypes) {
      insertType.run(type.id, type.name, type.description, type.risk_level, now, now);
    }
  },
  4: (db) => {
    // 安全培训管理模块表
    db.exec(`
      CREATE TABLE IF NOT EXISTS st_training_jobs (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        input TEXT NOT NULL,
        source_risk_item_id INTEGER,
        stage INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        error_message TEXT,
        stage1_output TEXT,
        stage2_output TEXT,
        stage3_output TEXT,
        stage4_output TEXT,
        stage5_outputs TEXT,
        user_edits TEXT,
        token_usage TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_st_jobs_created ON st_training_jobs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_st_jobs_source ON st_training_jobs(source_risk_item_id) WHERE source_risk_item_id IS NOT NULL;
    `);
  },
  5: (db) => {
    ensureCompaniesTable(db);
    // 双重预防机制模块表
    db.exec(`
      -- 作业活动清单
      CREATE TABLE IF NOT EXISTS dp_activities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        activity_type TEXT NOT NULL CHECK(activity_type IN ('regular', 'unusual', 'emergency')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('draft', 'confirmed')),
        source TEXT NOT NULL DEFAULT 'ai' CHECK(source IN ('ai', 'manual')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_dp_activities_company ON dp_activities(company_id);
      CREATE INDEX IF NOT EXISTS idx_dp_activities_type ON dp_activities(activity_type);

      -- 风险条目
      CREATE TABLE IF NOT EXISTS dp_risk_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        activity_id INTEGER NOT NULL,
        company_id INTEGER NOT NULL,
        hazard_source TEXT NOT NULL,
        hazard_category TEXT NOT NULL CHECK(hazard_category IN ('energy', 'material', 'behavior', 'environment')),
        accident_type TEXT NOT NULL,
        eval_method TEXT NOT NULL DEFAULT 'lec' CHECK(eval_method IN ('lec', 'matrix')),
        -- LEC 参数
        lec_l REAL,
        lec_e REAL,
        lec_c REAL,
        lec_d REAL,
        -- 矩阵评级
        matrix_likelihood TEXT,
        matrix_severity TEXT,
        matrix_level TEXT,
        -- 统一等级
        risk_level TEXT NOT NULL CHECK(risk_level IN ('red', 'orange', 'yellow', 'blue')),
        legal_basis TEXT,
        ai_adjusted INTEGER NOT NULL DEFAULT 0,
        adjust_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (activity_id) REFERENCES dp_activities(id) ON DELETE CASCADE,
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_dp_risk_items_activity ON dp_risk_items(activity_id);
      CREATE INDEX IF NOT EXISTS idx_dp_risk_items_company ON dp_risk_items(company_id);
      CREATE INDEX IF NOT EXISTS idx_dp_risk_items_level ON dp_risk_items(risk_level);

      -- 管控措施
      CREATE TABLE IF NOT EXISTS dp_control_measures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        risk_item_id INTEGER NOT NULL,
        hierarchy TEXT NOT NULL CHECK(hierarchy IN ('eliminate', 'substitute', 'engineering', 'administrative', 'ppe')),
        control_level TEXT NOT NULL CHECK(control_level IN ('company', 'workshop', 'team', 'post')),
        content TEXT NOT NULL,
        responsible_role TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_dp_control_measures_risk ON dp_control_measures(risk_item_id);
      CREATE INDEX IF NOT EXISTS idx_dp_control_measures_level ON dp_control_measures(control_level);

      -- 排查项
      CREATE TABLE IF NOT EXISTS dp_inspection_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        risk_item_id INTEGER NOT NULL,
        company_id INTEGER NOT NULL,
        frequency TEXT NOT NULL CHECK(frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
        control_level TEXT NOT NULL CHECK(control_level IN ('post', 'team', 'workshop', 'company')),
        content TEXT NOT NULL,
        standard TEXT NOT NULL,
        method TEXT,
        responsible_role TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE,
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_risk ON dp_inspection_items(risk_item_id);
      CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_freq ON dp_inspection_items(frequency);
      CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_level ON dp_inspection_items(control_level);
    `);
  },
  6: (db) => {
    ensureCompaniesTable(db);
    migrateAssessmentStatus(db);
    migrateReasoningLogs(db);
    recordLegacyCompanyAnomalies(db);
  },
  8: (db) => { migrateRemediation(db); },
  7: (db) => {
    migrateDocumentPersistence(db);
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

function tableExists(db: any, tableName: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
}

function needsRegulationFilesRebuild(db: any): boolean {
  if (!tableExists(db, 'regulation_files')) return false;
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'regulation_files'").get() as any;
  return !String(row?.sql || '').toLowerCase().includes("'xlsx'");
}

function indexExists(db: any, indexName: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(indexName);
}

/**
 * SQLite cannot alter a CHECK constraint in place.  Rename the parent while
 * legacy_alter_table is enabled so existing child FKs continue to reference
 * the new table name, then copy rows by column name inside the caller's
 * transaction.  This avoids dropping regulation_files while article/report
 * rows still point at it.
 */
function migrateRegulationFilesForXlsx(db: any): void {
  if (!tableExists(db, 'regulation_files')) return;
  const sqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'regulation_files'").get() as any;
  if (String(sqlRow?.sql || '').toLowerCase().includes("'xlsx'")) {
    return;
  }

  const legacyName = `regulation_files_legacy_${Date.now()}`;
  db.pragma('legacy_alter_table = ON');
  try {
    // Index names remain attached to the renamed table and would otherwise
    // collide with the indexes created for the replacement table.
    for (const index of [
      'idx_reg_files_upload_time',
      'idx_reg_files_name',
      'idx_reg_files_compliance',
      'idx_reg_files_category',
    ]) {
      if (indexExists(db, index)) db.exec(`DROP INDEX "${index}"`);
    }

    db.prepare(`ALTER TABLE regulation_files RENAME TO "${legacyName}"`).run();
    db.exec(`
      CREATE TABLE regulation_files (
        id TEXT PRIMARY KEY,
        file_name TEXT NOT NULL,
        file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx', 'xlsx')),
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
    `);

    const columns = db.prepare(`PRAGMA table_info("${legacyName}")`).all() as any[];
    const names = new Set(columns.map(c => c.name));
    const source = (name: string, fallback: string) => names.has(name) ? `"${name}"` : fallback;
    db.prepare(`
      INSERT INTO regulation_files (
        id, file_name, file_type, upload_time, vault_file_path,
        regulation_name, publish_org, publish_date, effective_date,
        article_count, category_id, category_confidence, category_manually_set,
        compliance_rate, compliant_count, non_compliant_count,
        not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
      )
      SELECT ${source('id', 'NULL')}, ${source('file_name', "''")}, ${source('file_type', "'pdf'")},
        ${source('upload_time', '0')}, ${source('vault_file_path', 'NULL')},
        ${source('regulation_name', "''")}, ${source('publish_org', 'NULL')},
        ${source('publish_date', 'NULL')}, ${source('effective_date', 'NULL')},
        ${source('article_count', '0')}, ${source('category_id', 'NULL')},
        ${source('category_confidence', 'NULL')}, ${source('category_manually_set', '0')},
        ${source('compliance_rate', '0')}, ${source('compliant_count', '0')},
        ${source('non_compliant_count', '0')}, ${source('not_applicable_count', '0')},
        ${source('unjudged_count', '0')}, ${source('auto_judged_count', '0')},
        ${source('manual_judged_count', '0')}
      FROM "${legacyName}"
    `).run();
    db.exec(`DROP TABLE "${legacyName}"`);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
      CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
      CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
      CREATE INDEX IF NOT EXISTS idx_reg_files_category ON regulation_files(category_id);
    `);
  } finally {
    db.pragma('legacy_alter_table = OFF');
  }
}

export interface CompanyProfile {
  id: string;
  name: string;
  industry?: string | null;
  scale?: string | null;
  contactPerson?: string | null;
  contactEmail?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  metadata?: Record<string, unknown> | null;
}

function needsCompaniesTextRebuild(db: any): boolean {
  if (!tableExists(db, 'companies')) return false;
  const columns = db.prepare('PRAGMA table_info(companies)').all() as any[];
  const id = columns.find(column => column.name === 'id');
  return !id || String(id.type || '').trim().toUpperCase() !== 'TEXT';
}

function rebuildCompaniesTableAsText(db: any): void {
  const foreignKeysEnabled = db.pragma('foreign_keys', { simple: true });
  if (foreignKeysEnabled) {
    throw new Error('companies TEXT 重建需要在外键关闭后执行');
  }
  const legacyName = `companies_legacy_${Date.now()}`;
  const rows = db.prepare('SELECT * FROM companies').all() as any[];
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec('DROP INDEX IF EXISTS idx_companies_name');
    db.prepare(`ALTER TABLE companies RENAME TO "${legacyName}"`).run();
    db.exec(`
      CREATE TABLE companies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        industry TEXT,
        scale TEXT,
        contact_person TEXT,
        contact_email TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_companies_name ON companies(name);
    `);
    const columns = new Set((db.prepare(`PRAGMA table_info("${legacyName}")`).all() as any[]).map(column => column.name));
    const known = new Set(['id', 'name', 'industry', 'scale', 'contact_person', 'contact_email', 'metadata', 'created_at', 'updated_at']);
    const insert = db.prepare(`
      INSERT INTO companies (
        id, name, industry, scale, contact_person, contact_email, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of rows) {
      if (row.id === null || row.id === undefined) throw new Error('companies 旧行缺少 id，拒绝丢弃');
      const extra: Record<string, unknown> = {};
      for (const name of columns) {
        if (!known.has(name)) extra[name] = row[name];
      }
      if (row.metadata !== null && row.metadata !== undefined && Object.keys(extra).length > 0) {
        extra.legacyMetadata = row.metadata;
      }
      const metadata = Object.keys(extra).length > 0 ? JSON.stringify(extra) : row.metadata ?? null;
      const now = Date.now();
      insert.run(
        String(row.id), row.name ?? `历史企业 ${String(row.id)}`,
        columns.has('industry') ? row.industry ?? null : null,
        columns.has('scale') ? row.scale ?? null : null,
        columns.has('contact_person') ? row.contact_person ?? null : null,
        columns.has('contact_email') ? row.contact_email ?? null : null,
        metadata,
        columns.has('created_at') ? row.created_at ?? now : now,
        columns.has('updated_at') ? row.updated_at ?? now : now,
      );
    }
    db.exec(`DROP TABLE "${legacyName}"`);
  } finally {
    db.pragma('legacy_alter_table = OFF');
  }
}

function ensureCompaniesTable(db: any): void {
  if (needsCompaniesTextRebuild(db)) rebuildCompaniesTableAsText(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      industry TEXT,
      scale TEXT,
      contact_person TEXT,
      contact_email TEXT,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_companies_name ON companies(name);
  `);
}

/** Write the active company supplied by main/configManager into this DB. */
export function seedCompanyProfile(company: CompanyProfile): void {
  if (!company || typeof company.id !== 'string' || !company.id.trim()) {
    throw new Error('企业资料缺少有效 id');
  }
  if (typeof company.name !== 'string' || !company.name.trim()) {
    throw new Error('企业资料缺少有效 name');
  }
  const db = getDB();
  const transaction = db.transaction(() => {
    ensureCompaniesTable(db);
    const now = Date.now();
    db.prepare(`
      INSERT INTO companies (
        id, name, industry, scale, contact_person, contact_email,
        metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        industry = excluded.industry,
        scale = excluded.scale,
        contact_person = excluded.contact_person,
        contact_email = excluded.contact_email,
        metadata = excluded.metadata,
        updated_at = excluded.updated_at
    `).run(
      company.id,
      company.name,
      company.industry || null,
      company.scale || null,
      company.contactPerson || null,
      company.contactEmail || null,
      company.metadata ? JSON.stringify(company.metadata) : null,
      company.createdAt || now,
      company.updatedAt || now,
    );
    resolveLegacyCompanyOwnership(db, company.id);
    const violations = db.pragma('foreign_key_check') as any[];
    if (violations.length > 0) {
      throw new Error(`企业资料绑定后外键检查失败: ${violations.length} 条引用异常`);
    }
  });
  transaction();
}

function migrateAssessmentStatus(db: any): void {
  if (!tableExists(db, 'articles')) return;
  const columns = db.prepare('PRAGMA table_info(articles)').all() as any[];
  if (!columns.some(c => c.name === 'assessment_status')) {
    db.exec(`ALTER TABLE articles ADD COLUMN assessment_status TEXT`);
  }

  // The old implementation used judgment_method=not_applicable and NULL
  // is_compliant.  Restore that state before normalising the source column.
  db.exec(`
    UPDATE articles SET assessment_status = CASE
      WHEN judgment_method = 'not_applicable' THEN 'not_applicable'
      WHEN is_compliant = 1 THEN 'compliant'
      WHEN is_compliant = 0 THEN 'non_compliant'
      ELSE 'unassessed'
    END
    WHERE assessment_status IS NULL
       OR assessment_status NOT IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable')
  `);

  // judgment_method describes how a judgement was made.  Keep only the
  // supported sources in new rows; not_applicable remains represented by the
  // independent assessment_status value.
  db.exec(`
    UPDATE articles
    SET judgment_method = 'pending_review'
    WHERE judgment_method = 'not_applicable'
       OR judgment_method NOT IN ('manual', 'auto', 'pending_review')
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_articles_assessment_status ON articles(assessment_status);
  `);

  // Keep the legacy projection consistent for callers that still select it.
  db.exec(`
    UPDATE articles SET is_compliant = CASE assessment_status
      WHEN 'compliant' THEN 1
      WHEN 'non_compliant' THEN 0
      ELSE NULL
    END
  `);
}

function migrateReasoningLogs(db: any): void {
  if (!tableExists(db, 'reasoning_logs')) return;
  const columns = db.prepare('PRAGMA table_info(reasoning_logs)').all() as any[];
  const target = columns.find(c => c.name === 'target_article_id');
  if (!target || target.notnull !== 1) return;

  const legacyName = `reasoning_logs_legacy_${Date.now()}`;
  for (const index of ['idx_reasoning_timestamp', 'idx_reasoning_target', 'idx_reasoning_model']) {
    if (indexExists(db, index)) db.exec(`DROP INDEX "${index}"`);
  }
  db.pragma('legacy_alter_table = ON');
  try {
    db.prepare(`ALTER TABLE reasoning_logs RENAME TO "${legacyName}"`).run();
    db.exec(`
      CREATE TABLE reasoning_logs (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        target_article_id TEXT,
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
    `);
    db.exec(`
      INSERT INTO reasoning_logs (
        id, timestamp, target_article_id, target_article_content, model_used,
        matched_articles, conclusion, confidence, logic_chain,
        requires_manual_review, user_action, override_value, override_reason
      )
      SELECT id, timestamp, target_article_id, target_article_content, model_used,
        matched_articles, conclusion, confidence, logic_chain,
        requires_manual_review, user_action, override_value, override_reason
      FROM "${legacyName}"
    `);
    db.exec(`DROP TABLE "${legacyName}"`);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
      CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);
    `);
  } finally {
    db.pragma('legacy_alter_table = OFF');
  }
}

function recordLegacyCompanyAnomalies(db: any): void {
  ensureCompaniesTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_data_diagnostics (
      id TEXT PRIMARY KEY,
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      legacy_company_id TEXT NOT NULL,
      issue TEXT NOT NULL,
      resolved_company_id TEXT,
      detected_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_company_diagnostics_company
      ON company_data_diagnostics(legacy_company_id);
  `);

  ensureColumn(db, 'company_data_diagnostics', 'resolved_company_id', 'TEXT');
  const sources = [
    { table: 'dp_activities', row: 'id' },
    { table: 'dp_risk_items', row: 'id' },
    { table: 'dp_inspection_items', row: 'id' },
  ];
  const insertCompany = db.prepare(`
    INSERT OR IGNORE INTO companies
      (id, name, metadata, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insert = db.prepare(`
    INSERT OR IGNORE INTO company_data_diagnostics
      (id, table_name, row_id, legacy_company_id, issue, resolved_company_id, detected_at)
    VALUES (?, ?, ?, ?, ?, NULL, ?)
  `);
  const now = Date.now();
  for (const source of sources) {
    if (!tableExists(db, source.table)) continue;
    const rows = db.prepare(`
      SELECT src."${source.row}" AS row_id, CAST(src.company_id AS TEXT) AS company_id
      FROM "${source.table}" AS src WHERE src.company_id IS NOT NULL
    `).all() as any[];
    for (const row of rows) {
      const companyId = String(row.company_id);
      const existing = db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId);
      if (!existing) {
        // Keep the old foreign-key value addressable until the active company
        // profile is known.  This placeholder carries no inferred ownership.
        insertCompany.run(
          companyId,
          `待确认的历史企业 (${companyId})`,
          JSON.stringify({ legacyPlaceholder: true }),
          now,
          now,
        );
      }
      if (!existing || /^\d+$/.test(companyId)) {
        const key = `${source.table}:${row.row_id}:${companyId}`;
        insert.run(
          crypto.createHash('sha256').update(key).digest('hex'),
          source.table,
          String(row.row_id),
          companyId,
          'legacy company_id awaits active profile ownership resolution',
          now,
        );
      }
    }
  }
}

function resolveLegacyCompanyOwnership(db: any, activeCompanyId: string): void {
  const sources = [
    { table: 'dp_activities' },
    { table: 'dp_risk_items' },
    { table: 'dp_inspection_items' },
  ];
  const owners = new Set<string>();
  for (const source of sources) {
    if (!tableExists(db, source.table)) continue;
    const rows = db.prepare(`
      SELECT DISTINCT CAST(company_id AS TEXT) AS company_id
      FROM "${source.table}" WHERE company_id IS NOT NULL
    `).all() as any[];
    for (const row of rows) owners.add(String(row.company_id));
  }
  if (owners.size === 0) return;
  if (owners.size === 1 && owners.has(activeCompanyId)) {
    if (tableExists(db, 'company_data_diagnostics')) {
      db.prepare(`
        UPDATE company_data_diagnostics SET resolved_company_id = ?,
          issue = 'company_id matched the active TEXT company profile'
        WHERE legacy_company_id = ? AND resolved_company_id IS NULL
      `).run(activeCompanyId, activeCompanyId);
    }
    return;
  }
  if (owners.size !== 1) {
    throw new Error(`旧风险数据包含多个企业归属 (${[...owners].join(', ')}), 无法安全绑定到当前企业 ${activeCompanyId}`);
  }
  const [legacyId] = [...owners];
  if (!/^\d+$/.test(legacyId)) {
    throw new Error(`旧风险数据企业 ID ${legacyId} 与当前企业 ${activeCompanyId} 不匹配，无法推断归属`);
  }
  for (const source of sources) {
    if (!tableExists(db, source.table)) continue;
    db.prepare(`UPDATE "${source.table}" SET company_id = ? WHERE CAST(company_id AS TEXT) = ?`)
      .run(activeCompanyId, legacyId);
  }
  if (tableExists(db, 'company_data_diagnostics')) {
    db.prepare(`
      UPDATE company_data_diagnostics SET resolved_company_id = ?,
        issue = 'single legacy numeric owner mapped using the isolated company database and active profile'
      WHERE legacy_company_id = ? AND resolved_company_id IS NULL
    `).run(activeCompanyId, legacyId);
  }
}

function ensureColumn(db: any, tableName: string, columnName: string, declaration: string): void {
  if (!tableExists(db, tableName)) return;
  const columns = db.prepare(`PRAGMA table_info("${tableName}")`).all() as any[];
  if (!columns.some(column => column.name === columnName)) {
    db.exec(`ALTER TABLE "${tableName}" ADD COLUMN "${columnName}" ${declaration}`);
  }
}

/** Durable document inbox, immutable original references, and audit provenance. */
function migrateDocumentPersistence(db: any): void {
  ensureCompaniesTable(db);
  ensureColumn(db, 'regulation_files', 'source_url', 'TEXT');
  ensureColumn(db, 'articles', 'source_anchor', 'TEXT');
  ensureColumn(db, 'reasoning_logs', 'provenance_json', 'TEXT');
  ensureColumn(db, 'company_data_diagnostics', 'resolved_company_id', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS document_import_jobs (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
      source_hash TEXT NOT NULL,
      storage_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'parsing', 'needs_review', 'committing', 'completed', 'failed', 'cancelled', 'interrupted')),
      progress REAL NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 1),
      stage TEXT,
      attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
      error TEXT,
      regulation_file_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(company_id, source_hash),
      UNIQUE(company_id, storage_name),
      FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_document_jobs_company_status
      ON document_import_jobs(company_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_document_jobs_source_hash
      ON document_import_jobs(company_id, source_hash);
    CREATE INDEX IF NOT EXISTS idx_document_jobs_regulation
      ON document_import_jobs(company_id, regulation_file_id);

    CREATE TABLE IF NOT EXISTS document_import_drafts (
      job_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      draft_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (job_id) REFERENCES document_import_jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_document_drafts_company
      ON document_import_drafts(company_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS document_import_checkpoints (
      job_id TEXT NOT NULL,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      value_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
      attempt INTEGER NOT NULL CHECK(attempt > 0),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(job_id, stage),
      FOREIGN KEY (job_id) REFERENCES document_import_jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_document_checkpoints_company
      ON document_import_checkpoints(company_id, job_id);

    CREATE TABLE IF NOT EXISTS article_evidence (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      article_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      storage_name TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
      mime_type TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE(company_id, storage_name),
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_article_evidence_article
      ON article_evidence(company_id, article_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_article_evidence_hash
      ON article_evidence(company_id, sha256);
  `);
}

function createLatestCoreTables(db: any): void {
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

    CREATE TABLE IF NOT EXISTS regulation_files (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx', 'xlsx')),
      upload_time INTEGER NOT NULL,
      vault_file_path TEXT,
      regulation_name TEXT NOT NULL,
      publish_org TEXT,
      publish_date TEXT,
      effective_date TEXT,
      source_url TEXT,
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

    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      regulation_file_id TEXT NOT NULL,
      article_number TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      content_hash TEXT,
      is_compliant INTEGER,
      source_anchor TEXT,
      assessment_status TEXT NOT NULL DEFAULT 'unassessed'
        CHECK(assessment_status IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable')),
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
    CREATE INDEX IF NOT EXISTS idx_articles_assessment_status ON articles(assessment_status);
    CREATE INDEX IF NOT EXISTS idx_articles_method ON articles(judgment_method);
    CREATE INDEX IF NOT EXISTS idx_articles_hash ON articles(content_hash);
    CREATE INDEX IF NOT EXISTS idx_articles_file_assessment ON articles(regulation_file_id, assessment_status, judgment_method);

    CREATE TABLE IF NOT EXISTS reasoning_logs (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      target_article_id TEXT,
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
      provenance_json TEXT,
      FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
    CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);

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
  ensureCompaniesTable(db);
}

function createMigrationBackup(db: any): void {
  const dbPath = path.join(getDBPath(), 'compliance-vault.db');
  if (!fs.existsSync(dbPath)) return;
  const backupPath = `${dbPath}.backup`;
  const tempPath = `${backupPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    // VACUUM INTO asks SQLite to materialise a consistent snapshot, including
    // all committed WAL content.  Copying the main file directly is unsafe.
    const sqlPath = tempPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${sqlPath}'`);
    fs.moveSync(tempPath, backupPath, { overwrite: true });
  } finally {
    if (fs.existsSync(tempPath)) fs.removeSync(tempPath);
  }
}

function hasPersistentTables(db: any): boolean {
  return !!db.prepare(`
    SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'settings'
    LIMIT 1
  `).get();
}

/** 同步初始化企业数据库；迁移前备份，所有结构变更在同一事务内完成。 */
export function initDatabase(dataPath: string): void {
  setDBPath(dataPath);
  const db = getDB();

  // 在任何结构变更前校验版本，拒绝无效版本、未来版本和缺失核心表的库。
  const hasSettings = tableExists(db, 'settings');
  const versionRow = hasSettings
    ? db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any
    : undefined;
  const rawVersion = versionRow?.value;
  const currentVersion = rawVersion === undefined || rawVersion === null || rawVersion === ''
    ? 0
    : Number(rawVersion);
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
    throw new Error(`数据库 schema_version 无效: ${String(rawVersion)}`);
  }
  if (currentVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(`数据库 schema_version=${currentVersion} 高于当前支持版本 ${CURRENT_SCHEMA_VERSION}，拒绝降级`);
  }

  const hasCore = tableExists(db, 'regulation_files') || tableExists(db, 'articles');
  if (!hasCore && currentVersion !== 0) {
    throw new Error(`数据库 schema_version=${currentVersion} 但缺少核心表，拒绝继续迁移`);
  }

  const regulationRebuildNeeded = hasCore && needsRegulationFilesRebuild(db);
  const companiesRebuildNeeded = needsCompaniesTextRebuild(db);
  const needsMigration = currentVersion < CURRENT_SCHEMA_VERSION
    || regulationRebuildNeeded
    || companiesRebuildNeeded;
  if (needsMigration && hasPersistentTables(db)) {
    createMigrationBackup(db);
  }

  // v2/v9 重建父表时暂时关闭外键，避免级联删除子表数据；提交前检查并在结束后恢复。
  const temporarilyDisableForeignKeys = regulationRebuildNeeded || companiesRebuildNeeded || currentVersion < 9;
  if (temporarilyDisableForeignKeys) db.pragma('foreign_keys = OFF');

  const migrate = db.transaction(() => {
    // 当前版本仅做幂等修复，不备份、不切换外键，也不重写版本标记。
    if (!needsMigration && hasCore) {
      createLatestCoreTables(db);
      MIGRATIONS[6](db);
      MIGRATIONS[7](db);
      MIGRATIONS[8](db);
      migrateRiskFollowupAdoptions(db);
      MIGRATIONS[12](db);
      MIGRATIONS[13](db);
      seedDefaultCategories(db);
      return;
    }

    // 新建和迁移路径在事务内创建 settings，失败时一起回滚。
    db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
    if (!hasCore) {
      // 新库直接创建最新核心结构，再依次执行 v3 及之后的迁移。
      createLatestCoreTables(db);
      for (let version = 3; version <= CURRENT_SCHEMA_VERSION; version++) {
        MIGRATIONS[version]?.(db);
      }
    } else {
      // 旧库或结构过时的库先补修 v2 父表，再执行尚未应用的迁移。
      if (regulationRebuildNeeded && currentVersion >= 2) {
        MIGRATIONS[2](db);
      }
      for (let version = currentVersion + 1; version <= CURRENT_SCHEMA_VERSION; version += 1) {
        if (MIGRATIONS[version]) MIGRATIONS[version](db);
      }
      // 兼容早期缺少表或列的库，按原顺序补齐核心结构及 v6/v7/v8。
      createLatestCoreTables(db);
      MIGRATIONS[6](db);
      MIGRATIONS[7](db);
      MIGRATIONS[8](db);
    }
    seedDefaultCategories(db);
    const violations = db.pragma('foreign_key_check') as any[];
    if (violations.length > 0) {
      throw new Error(`外键完整性检查失败: ${violations.length} 条引用异常`);
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)")
      .run(String(CURRENT_SCHEMA_VERSION));
  });

  try {
    migrate();
  } catch (error: any) {
    // 事务已回滚，保留迁移前备份供恢复诊断。
    throw new Error(`数据库迁移失败，已回滚: ${error?.message || String(error)}`);
  } finally {
    if (temporarilyDisableForeignKeys) db.pragma('foreign_keys = ON');
  }
}
