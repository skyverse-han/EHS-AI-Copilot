import Database from 'better-sqlite3';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDB, getDB } from './database';
import { CURRENT_SCHEMA_VERSION, initDatabase, seedCompanyProfile } from './init';
import {
  batchInsertArticles,
  batchUpdateArticleStatus,
  getAllJudgedArticles,
  getArticlesByRegulationId,
  updateArticleStatus,
  insertArticle,
} from './articles';
import {
  deleteRegulationFile,
  getRegulationFileById,
  insertRegulationFile,
  updateRegulationFile,
  updateRegulationStats,
} from './regulationFiles';
import {
  getAllReasoningLogs,
  getReasoningLogById,
  getReasoningLogsByArticle,
  insertReasoningLog,
  saveReasoningLog,
  updateReasoningLogAction,
} from './reasoningLogs';
import { searchArticles } from './search';

function makeFile(id: string, name: string) {
  return {
    id,
    fileName: `${name}.pdf`,
    fileType: 'pdf' as const,
    uploadTime: Date.now(),
    vaultFilePath: `${name}.md`,
    regulationName: name,
    publishOrg: '测试机关',
    publishDate: '2026-01-01',
    effectiveDate: '2026-02-01',
    articleCount: 0,
    categoryId: null,
    categoryName: null,
    categoryConfidence: null,
    categoryManuallySet: false,
    complianceRate: 0,
    compliantCount: 0,
    nonCompliantCount: 0,
    notApplicableCount: 0,
    unjudgedCount: 0,
    autoJudgedCount: 0,
    manualJudgedCount: 0,
  };
}

function makeArticle(id: string, fileId: string, content: string, status: any = null, title = '安全要求') {
  return {
    id,
    regulationFileId: fileId,
    articleNumber: `第${id}条`,
    title,
    content,
    contentHash: id,
    isCompliant: status,
    judgmentMethod: 'pending_review' as const,
    judgmentTime: null,
    judgmentConfidence: null,
  };
}

describe('database data foundation', () => {
  let dataPath = '';

  beforeEach(() => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-db-'));
    initDatabase(dataPath);
  });

  it('只持久化法规编辑字段并同步搜索，不回写旧评价统计或已删除文件', () => {
    const file = { ...makeFile('metadata-file', '旧法规标题'), sourceUrl: 'https://example.test/source' };
    insertRegulationFile(file);
    insertArticle(makeArticle('meta-article', file.id, '合成检修条款'));
    updateArticleStatus('meta-article', true, 'manual');
    const before = getRegulationFileById(file.id)!;
    expect(before).toMatchObject({ articleCount: 1, complianceRate: 100, compliantCount: 1, manualJudgedCount: 1 });

    const oldSnapshot = { ...file, regulationName: '新法规标题', sourceUrl: null };
    updateRegulationFile(oldSnapshot);
    expect(getRegulationFileById(file.id)).toEqual({ ...before, regulationName: '新法规标题' });
    expect(searchArticles('新法规标题').items.map(item => item.article.id)).toEqual(['meta-article']);
    expect(searchArticles('旧法规标题').total).toBe(0);

    deleteRegulationFile(file.id);
    expect(() => updateRegulationFile({ id: file.id, regulationName: '晚到的标题' })).toThrow(
      expect.objectContaining({ code: 'FILE_NOT_FOUND' }),
    );
    expect(getRegulationFileById(file.id)).toBeNull();
  });

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  it('repairs a current v13 schema and preserves persisted rows across repeated opens', () => {
    seedCompanyProfile({ id: 'company-repeat', name: '重复打开测试企业' });
    insertRegulationFile(makeFile('file-repeat', '重复打开法规'));
    insertArticle(makeArticle('article-repeat', 'file-repeat', '持久化条款内容'));
    const db = getDB();
    db.prepare(`INSERT INTO categories (id, name, parent_id, level) VALUES (?, ?, ?, ?)`).run(
      'category-repeat', '自定义分类', null, 1,
    );
    db.prepare('UPDATE regulation_files SET category_id = ? WHERE id = ?').run('category-repeat', 'file-repeat');

    const snapshot = () => {
      const current = getDB();
      return {
        schema: current.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all(),
        companies: current.prepare('SELECT * FROM companies ORDER BY id').all(),
        files: current.prepare('SELECT * FROM regulation_files ORDER BY id').all(),
        articles: current.prepare('SELECT * FROM articles ORDER BY id').all(),
        categories: current.prepare('SELECT * FROM categories ORDER BY id').all(),
        settings: current.prepare('SELECT * FROM settings ORDER BY key').all(),
      };
    };
    const original = snapshot();
    expect(db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get())
      .toEqual({ value: '13' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM article_evidence').get()).toEqual({ count: 0 });
    db.exec('DROP TABLE article_evidence');
    closeDB();

    initDatabase(dataPath);
    expect(snapshot()).toEqual(original);
    expect(getDB().pragma('foreign_keys', { simple: true })).toBe(1);
    expect(getDB().pragma('foreign_key_check')).toEqual([]);
    expect(fs.existsSync(path.join(dataPath, 'compliance-vault.db.backup'))).toBe(false);
    const repairedSchemaVersion = getDB().pragma('schema_version', { simple: true });
    closeDB();

    initDatabase(dataPath);
    expect(snapshot()).toEqual(original);
    expect(getDB().pragma('schema_version', { simple: true })).toBe(repairedSchemaVersion);
    expect(getDB().pragma('foreign_keys', { simple: true })).toBe(1);
    expect(getDB().pragma('foreign_key_check')).toEqual([]);
    expect(fs.existsSync(path.join(dataPath, 'compliance-vault.db.backup'))).toBe(false);
  });

  it('persists all four states, stats and search across a restart', () => {
    seedCompanyProfile({ id: 'company-test', name: '测试企业', industry: '制造业' });
    const first = makeFile('file-1', '安全生产法');
    const second = makeFile('file-2', '环境保护法');
    insertRegulationFile(first);
    insertRegulationFile(second);

    batchInsertArticles([
      makeArticle('a-1', first.id, '生产经营单位应当建立安全生产责任制。'),
      makeArticle('a-2', first.id, '应急预案和消防设施应当定期检查。'),
      makeArticle('a-3', second.id, '排放污染物应当符合国家标准。', null, '排放要求'),
    ]);
    updateArticleStatus('a-1', true, 'manual');
    updateArticleStatus('a-2', false, 'auto');
    updateArticleStatus('a-3', 'not_applicable', 'manual');
    batchInsertArticles([
      makeArticle('a-4', first.id, '批量待判定一', null, '批量一'),
      makeArticle('a-5', first.id, '批量待判定二', null, '批量二'),
    ]);
    expect(batchUpdateArticleStatus(['a-4', 'a-5'], false, 'auto')).toBe(2);
    updateRegulationStats(first.id);
    updateRegulationStats(second.id);

    const stats = getDB().prepare(`
      SELECT article_count, compliant_count, non_compliant_count,
        not_applicable_count, unjudged_count, compliance_rate
      FROM regulation_files WHERE id = ?
    `).get(first.id) as any;
    expect(stats).toMatchObject({
      article_count: 4,
      compliant_count: 1,
      non_compliant_count: 3,
      not_applicable_count: 0,
      unjudged_count: 0,
      compliance_rate: 25,
    });

    const notApplicable = getDB().prepare(`
      SELECT assessment_status, is_compliant, judgment_method, judgment_time
      FROM articles WHERE id = ?
    `).get('a-3') as any;
    expect(notApplicable).toMatchObject({
      assessment_status: 'not_applicable', is_compliant: null, judgment_method: 'manual',
    });
    expect(notApplicable.judgment_time).toBeGreaterThan(0);
    expect(getDB().prepare('PRAGMA table_info(companies)').all().find((column: any) => column.name === 'id'))
      .toMatchObject({ type: 'TEXT', pk: 1 });
    expect(getDB().prepare('SELECT id, name FROM companies WHERE id = ?').get('company-test'))
      .toEqual({ id: 'company-test', name: '测试企业' });

    const cjk = searchArticles('安全');
    expect(cjk.total).toBe(4);
    expect(cjk.items).not.toBe(cjk);
    expect(cjk.items.map(item => item.regulationName)).toContain('安全生产法');
    expect(searchArticles('环境保护法').items.map(item => item.article.id)).toEqual(['a-3']);
    expect(searchArticles('安全', { regulationFileId: second.id }).total).toBe(0);
    expect(searchArticles('安全', { limit: 1 }).hasMore).toBe(true);

    const history = getAllJudgedArticles();
    expect(history).toHaveLength(5);
    expect(history.find(article => article.id === 'a-3')).toMatchObject({
      id: 'a-3', regulationName: '环境保护法',
    });

    closeDB();
    initDatabase(dataPath);
    expect(getArticlesByRegulationId(first.id).map(article => article.isCompliant)).toEqual([true, false, false, false]);
    expect(getArticlesByRegulationId(second.id)[0].isCompliant).toBe('not_applicable');
  });

  it('keeps cross-regulation short-word search current after article edits and deletion', () => {
    const first = makeFile('search-file-1', '甲法规');
    const second = makeFile('search-file-2', '乙法规');
    insertRegulationFile(first);
    insertRegulationFile(second);
    insertArticle(makeArticle('fire-1', first.id, '消防设施应当保持完好。', null, '设施管理'));
    insertArticle(makeArticle('fire-2', second.id, '消防通道不得占用。', null, '通道管理'));

    expect(searchArticles('消防').items.map(item => item.regulationName).sort()).toEqual(['乙法规', '甲法规']);
    getDB().prepare('UPDATE articles SET content = ? WHERE id = ?').run('应急设施应当保持完好。', 'fire-2');
    expect(searchArticles('消防').total).toBe(1);
    getDB().prepare('DELETE FROM articles WHERE id = ?').run('fire-1');
    expect(searchArticles('消防').total).toBe(0);
  });

  it('keeps reasoning audit rows when an article is deleted and removes search rows', () => {
    const file = makeFile('file-delete', '删除测试法规');
    insertRegulationFile(file);
    insertArticle(makeArticle('delete-me', file.id, '待删除的安全条款'));
    insertReasoningLog({
      id: 'log-delete',
      timestamp: Date.now(),
      targetArticleId: 'delete-me',
      targetArticleContent: '待删除的安全条款',
      modelUsed: 'local',
      matchedArticles: [],
      conclusion: '待复核',
      confidence: 0.5,
      logicChain: [],
      requiresManualReview: true,
      userAction: null,
    });
    expect(searchArticles('待删除').total).toBe(1);
    getDB().prepare('DELETE FROM articles WHERE id = ?').run('delete-me');
    expect(searchArticles('待删除').total).toBe(0);
    const log = getAllReasoningLogs().find(item => item.id === 'log-delete') as any;
    expect(log).toBeTruthy();
    expect(log.targetArticleId).toBeNull();
  });

  it('persists provenance for null conclusions and records explicit user adoption', () => {
    const file = makeFile('file-provenance', '依据记录法规');
    insertRegulationFile(file);
    insertArticle(makeArticle('target-provenance', file.id, '目标条款内容'));
    insertArticle(makeArticle('source-provenance', file.id, '历史来源条款'));
    const log: any = {
      id: 'log-provenance',
      timestamp: Date.now(),
      targetArticleId: 'target-provenance',
      targetArticleContent: '目标条款内容',
      modelUsed: 'local',
      matchedArticles: [{
        articleId: 'source-provenance', regulationName: file.regulationName,
        articleNumber: '第一条', content: '历史来源条款', similarity: 0.8, isCompliant: true,
      }],
      conclusion: null,
      confidence: 0,
      logicChain: [],
      requiresManualReview: true,
      userAction: null,
      provenance: {
        references: [{ articleId: 'source-provenance', contentHash: 'source-hash' }],
        evidence: [{ id: 'evidence-1', sha256: 'evidence-hash' }],
        targetSnapshot: { articleId: 'target-provenance', contentHash: 'target-hash' },
        model: 'local', promptVersion: 'test-prompt-v1', generatedAt: 42,
        missingInformation: ['缺少现场记录'],
      },
    };
    saveReasoningLog(log);
    expect(getReasoningLogById(log.id)).toMatchObject({ conclusion: null, provenance: log.provenance });
    expect(getReasoningLogsByArticle('target-provenance').map(entry => entry.id)).toContain(log.id);
    expect(getAllReasoningLogs().map(entry => entry.id)).toContain(log.id);

    saveReasoningLog({ ...log, provenance: { ...log.provenance, retry: 2 } });
    updateReasoningLogAction(log.id, 'skipped');
    const updated = getReasoningLogById(log.id) as any;
    expect(updated.provenance.retry).toBe(2);
    expect(updated.provenance.userAdoption).toMatchObject({ action: 'skipped', overrideValue: null });
    expect(() => saveReasoningLog({ ...log, id: 'log-empty-source', matchedArticles: [{ ...log.matchedArticles[0], articleId: '' }] }))
      .toThrow(/不能使用空条款 ID/);
  });

  it('does not count legacy unassessed rows as auto or manual judgements', () => {
    const file = makeFile('stats-file', '评价统计法规');
    insertRegulationFile(file);
    insertArticle(makeArticle('legacy-pending-manual', file.id, '旧待评价人工来源'));
    insertArticle(makeArticle('legacy-pending-auto', file.id, '旧待评价自动来源'));
    getDB().prepare(`
      UPDATE articles SET judgment_method = ?, assessment_status = 'unassessed', is_compliant = NULL
      WHERE id = ?
    `).run('manual', 'legacy-pending-manual');
    getDB().prepare(`
      UPDATE articles SET judgment_method = ?, assessment_status = 'unassessed', is_compliant = NULL
      WHERE id = ?
    `).run('auto', 'legacy-pending-auto');

    insertArticle(makeArticle('judged-manual', file.id, '已判定人工'));
    updateArticleStatus('judged-manual', true, 'manual');
    insertArticle(makeArticle('judged-auto', file.id, '已判定自动'));
    updateArticleStatus('judged-auto', false, 'auto');
    insertArticle(makeArticle('judged-not-applicable', file.id, '人工不涉及'));
    updateArticleStatus('judged-not-applicable', 'not_applicable', 'manual');
    updateRegulationStats(file.id);

    const stats = getDB().prepare(`
      SELECT article_count, compliant_count, non_compliant_count,
        not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
      FROM regulation_files WHERE id = ?
    `).get(file.id);
    expect(stats).toEqual({
      article_count: 5,
      compliant_count: 1,
      non_compliant_count: 1,
      not_applicable_count: 1,
      unjudged_count: 2,
      auto_judged_count: 1,
      manual_judged_count: 2,
    });
  });
});

describe('legacy schema migrations', () => {
  let dataPath = '';

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
  });

  function createLegacyV5(withBrokenLog = false, legacyCompanyIds: number[] = []): void {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-legacy-'));
    const legacy = new Database(path.join(dataPath, 'compliance-vault.db'));
    legacy.pragma('foreign_keys = ON');
    legacy.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO settings(key, value) VALUES ('schema_version', '5');
      CREATE TABLE regulation_files (
        id TEXT PRIMARY KEY, file_name TEXT NOT NULL,
        file_type TEXT NOT NULL, upload_time INTEGER NOT NULL,
        vault_file_path TEXT, regulation_name TEXT NOT NULL,
        publish_org TEXT, publish_date TEXT, effective_date TEXT,
        article_count INTEGER DEFAULT 0, category_id TEXT,
        category_confidence REAL, category_manually_set INTEGER DEFAULT 0,
        compliance_rate REAL DEFAULT 0, compliant_count INTEGER DEFAULT 0,
        non_compliant_count INTEGER DEFAULT 0, not_applicable_count INTEGER DEFAULT 0,
        unjudged_count INTEGER DEFAULT 0, auto_judged_count INTEGER DEFAULT 0,
        manual_judged_count INTEGER DEFAULT 0
      );
      CREATE TABLE articles (
        id TEXT PRIMARY KEY, regulation_file_id TEXT NOT NULL,
        article_number TEXT NOT NULL, title TEXT, content TEXT NOT NULL,
        content_hash TEXT, is_compliant INTEGER,
        judgment_method TEXT, judgment_time INTEGER, judgment_confidence REAL,
        notes TEXT, non_compliance_description TEXT,
        non_compliance_remediation_plan TEXT, non_compliance_responsible_person TEXT,
        non_compliance_deadline TEXT, reasoning_source_article_id TEXT,
        reasoning_source_regulation_name TEXT, reasoning_source_article_number TEXT,
        reasoning_similarity REAL, reasoning_logic_chain TEXT,
        reasoning_confidence REAL, reasoning_model_used TEXT, reasoning_timestamp INTEGER,
        FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
      );
      ${withBrokenLog
        ? `CREATE TABLE reasoning_logs (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, target_article_id TEXT NOT NULL, model_used TEXT NOT NULL);`
        : `CREATE TABLE reasoning_logs (
            id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, target_article_id TEXT NOT NULL,
            target_article_content TEXT, model_used TEXT NOT NULL, matched_articles TEXT,
            conclusion TEXT, confidence REAL, logic_chain TEXT, requires_manual_review INTEGER,
            user_action TEXT, override_value INTEGER, override_reason TEXT,
            FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
          );`}
      CREATE TABLE reports (
        id TEXT PRIMARY KEY, regulation_file_id TEXT, generated_time INTEGER NOT NULL,
        type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
        FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
      );
      CREATE TABLE dp_activities (
        id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, name TEXT NOT NULL,
        activity_type TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'confirmed', source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
      CREATE TABLE dp_risk_items (
        id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL, company_id INTEGER NOT NULL,
        hazard_source TEXT NOT NULL, hazard_category TEXT NOT NULL, accident_type TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        FOREIGN KEY (activity_id) REFERENCES dp_activities(id) ON DELETE CASCADE,
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
      CREATE TABLE dp_inspection_items (
        id INTEGER PRIMARY KEY, risk_item_id INTEGER NOT NULL, company_id INTEGER NOT NULL,
        frequency TEXT NOT NULL, control_level TEXT NOT NULL, content TEXT NOT NULL, standard TEXT NOT NULL,
        FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE,
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );
    `);
    if (!withBrokenLog) {
      legacy.prepare(`INSERT INTO regulation_files
        (id,file_name,file_type,upload_time,regulation_name) VALUES (?,?,?,?,?)`)
        .run('legacy-file', 'legacy.pdf', 'pdf', Date.now(), '旧法规');
      legacy.prepare(`INSERT INTO articles
        (id,regulation_file_id,article_number,title,content,is_compliant,judgment_method)
        VALUES (?,?,?,?,?,?,?)`)
        .run('legacy-article', 'legacy-file', '第一条', '旧条款', '旧安全要求', null, 'not_applicable');
      legacy.prepare(`INSERT INTO reasoning_logs
        (id,timestamp,target_article_id,target_article_content,model_used)
        VALUES (?,?,?,?,?)`).run('legacy-log', Date.now(), 'legacy-article', '旧安全要求', 'local');
      legacy.prepare(`INSERT INTO reports
        (id,regulation_file_id,generated_time,type,title,content)
        VALUES (?,?,?,?,?,?)`).run('legacy-report', 'legacy-file', Date.now(), 'single', '旧报告', '保留');
    }
    legacy.pragma('foreign_keys = OFF');
    legacyCompanyIds.forEach((companyId, index) => {
      const activityId = 100 + index;
      const riskId = 200 + index;
      const inspectionId = 300 + index;
      legacy.prepare(`INSERT INTO dp_activities (id, company_id, name, activity_type) VALUES (?, ?, ?, 'regular')`)
        .run(activityId, companyId, `旧活动${companyId}`);
      legacy.prepare(`INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type, risk_level) VALUES (?, ?, ?, ?, 'energy', 'fire', 'red')`)
        .run(riskId, activityId, companyId, `旧危险源${companyId}`);
      legacy.prepare(`INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard) VALUES (?, ?, ?, 'daily', 'post', ?, '旧标准')`)
        .run(inspectionId, riskId, companyId, `旧排查项${companyId}`);
    });
    legacy.close();
  }

  it('migrates v5 data without losing parent, child, report or audit rows', () => {
    createLegacyV5();
    initDatabase(dataPath);
    const db = getDB();
    expect(db.prepare("SELECT value FROM settings WHERE key='schema_version'").get()).toEqual({ value: String(CURRENT_SCHEMA_VERSION) });
    expect(db.prepare('SELECT assessment_status, judgment_method FROM articles').get()).toEqual({
      assessment_status: 'not_applicable', judgment_method: 'pending_review',
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM reports').get()).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM reasoning_logs').get()).toEqual({ count: 1 });
    expect(db.prepare('PRAGMA table_info(reasoning_logs)').all().map((column: any) => column.name))
      .toContain('provenance_json');
    db.prepare('DELETE FROM articles WHERE id = ?').run('legacy-article');
    expect(db.prepare('SELECT target_article_id FROM reasoning_logs').get()).toEqual({ target_article_id: null });
    expect(db.prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
    expect(fs.existsSync(path.join(dataPath, 'compliance-vault.db.backup'))).toBe(true);
  });

  it('rebuilds a v1 regulation parent without dropping child rows', () => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-v1-'));
    const legacy = new Database(path.join(dataPath, 'compliance-vault.db'));
    legacy.pragma('foreign_keys = ON');
    legacy.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO settings(key, value) VALUES ('schema_version', '1');
      CREATE TABLE regulation_files (
        id TEXT PRIMARY KEY, file_name TEXT NOT NULL,
        file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
        upload_time INTEGER NOT NULL, vault_file_path TEXT,
        regulation_name TEXT NOT NULL, publish_org TEXT,
        publish_date TEXT, effective_date TEXT, article_count INTEGER DEFAULT 0,
        compliance_rate REAL DEFAULT 0, compliant_count INTEGER DEFAULT 0,
        non_compliant_count INTEGER DEFAULT 0, not_applicable_count INTEGER DEFAULT 0,
        unjudged_count INTEGER DEFAULT 0, auto_judged_count INTEGER DEFAULT 0,
        manual_judged_count INTEGER DEFAULT 0
      );
      CREATE TABLE articles (
        id TEXT PRIMARY KEY, regulation_file_id TEXT NOT NULL,
        article_number TEXT NOT NULL, title TEXT, content TEXT NOT NULL,
        content_hash TEXT, is_compliant INTEGER, judgment_method TEXT,
        FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
      );
      CREATE TABLE reports (
        id TEXT PRIMARY KEY, regulation_file_id TEXT, generated_time INTEGER NOT NULL,
        type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
        FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
      );
      INSERT INTO regulation_files(id,file_name,file_type,upload_time,regulation_name)
        VALUES ('v1-file','v1.pdf','pdf',1,'v1法规');
      INSERT INTO articles(id,regulation_file_id,article_number,content)
        VALUES ('v1-article','v1-file','第一条','v1内容');
      INSERT INTO reports(id,regulation_file_id,generated_time,type,title,content)
        VALUES ('v1-report','v1-file',1,'single','v1报告','保留');
    `);
    legacy.close();

    initDatabase(dataPath);
    const db = getDB();
    expect(db.prepare('SELECT COUNT(*) AS count FROM regulation_files').get()).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM reports').get()).toEqual({ count: 1 });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('rolls back a failed migration and refuses a future schema', () => {
    createLegacyV5(true);
    expect(() => initDatabase(dataPath)).toThrow(/迁移失败/);
    closeDB();
    const failed = new Database(path.join(dataPath, 'compliance-vault.db'), { readonly: true });
    expect(failed.prepare("SELECT value FROM settings WHERE key='schema_version'").get()).toEqual({ value: '5' });
    failed.close();
    expect(fs.existsSync(path.join(dataPath, 'compliance-vault.db.backup'))).toBe(true);

    const futurePath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-future-'));
    const future = new Database(path.join(futurePath, 'compliance-vault.db'));
    future.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); INSERT INTO settings VALUES ('schema_version','99');`);
    future.close();
    expect(() => initDatabase(futurePath)).toThrow(/拒绝降级/);
    closeDB();
    fs.removeSync(futurePath);
  });

  it('maps one legacy numeric risk owner to the configured TEXT company without losing rows', () => {
    createLegacyV5(false, [7]);
    initDatabase(dataPath);
    expect(getDB().pragma('foreign_key_check')).toEqual([]);
    seedCompanyProfile({ id: 'company-uuid-7', name: '当前企业' });
    const db = getDB();
    expect(db.prepare('SELECT id, name FROM companies WHERE id = ?').get('company-uuid-7'))
      .toEqual({ id: 'company-uuid-7', name: '当前企业' });
    for (const table of ['dp_activities', 'dp_risk_items', 'dp_inspection_items']) {
      expect(db.prepare(`SELECT company_id FROM ${table}`).all()).toEqual([{ company_id: 'company-uuid-7' }]);
    }
    expect(db.prepare('SELECT resolved_company_id FROM company_data_diagnostics WHERE legacy_company_id = ?').all('7'))
      .toHaveLength(3);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('refuses ambiguous legacy company owners and rolls back profile binding', () => {
    createLegacyV5(false, [7, 8]);
    initDatabase(dataPath);
    const db = getDB();
    expect(() => seedCompanyProfile({ id: 'company-uuid-ambiguous', name: '不能猜测' }))
      .toThrow(/多个企业归属/);
    expect(db.prepare('SELECT id FROM companies WHERE id = ?').get('company-uuid-ambiguous')).toBeUndefined();
    expect(db.prepare('SELECT DISTINCT CAST(company_id AS TEXT) AS company_id FROM dp_activities ORDER BY company_id').all())
      .toEqual([{ company_id: '7' }, { company_id: '8' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});


