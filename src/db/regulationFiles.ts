import { getDB } from './database';
import { RegulationFile } from '../types';
import { calculateComplianceStats } from '../domain/compliance';
import { removeArticlesFromSearchIndex, refreshSearchIndexForRegulation } from './search';

function rowToFile(row: any): RegulationFile {
  return {
    id: row.id,
    fileName: row.file_name,
    fileType: row.file_type,
    uploadTime: row.upload_time,
    vaultFilePath: row.vault_file_path,
    regulationName: row.regulation_name,
    publishOrg: row.publish_org,
    publishDate: row.publish_date,
    effectiveDate: row.effective_date,
    sourceUrl: row.source_url ?? null,
    articleCount: row.article_count,
    categoryId: row.category_id || null,
    categoryName: row.category_name || null,
    categoryConfidence: row.category_confidence || null,
    categoryManuallySet: row.category_manually_set === 1,
    complianceRate: row.compliance_rate,
    compliantCount: row.compliant_count,
    nonCompliantCount: row.non_compliant_count,
    notApplicableCount: row.not_applicable_count || 0,
    unjudgedCount: row.unjudged_count,
    autoJudgedCount: row.auto_judged_count,
    manualJudgedCount: row.manual_judged_count,
  };
}

export function getAllRegulationFiles(): RegulationFile[] {
  const db = getDB();
  const rows = db.prepare(`
    SELECT rf.*, c.name as category_name
    FROM regulation_files rf
    LEFT JOIN categories c ON rf.category_id = c.id
    ORDER BY rf.upload_time DESC
  `).all();
  return rows.map(rowToFile);
}

export function getRegulationFileById(id: string): RegulationFile | null {
  const db = getDB();
  const row = db.prepare(`
    SELECT rf.*, c.name as category_name
    FROM regulation_files rf
    LEFT JOIN categories c ON rf.category_id = c.id
    WHERE rf.id = ?
  `).get(id);
  return row ? rowToFile(row) : null;
}

export function insertRegulationFile(file: RegulationFile): void {
  const db = getDB();
  db.prepare(`
    INSERT INTO regulation_files (
      id, file_name, file_type, upload_time, vault_file_path,
      regulation_name, publish_org, publish_date, effective_date, source_url,
      article_count, category_id, category_confidence, category_manually_set,
      compliance_rate, compliant_count, non_compliant_count,
      not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    file.id, file.fileName, file.fileType, file.uploadTime, file.vaultFilePath,
    file.regulationName, file.publishOrg, file.publishDate, file.effectiveDate, file.sourceUrl || null,
    file.articleCount, file.categoryId, file.categoryConfidence, file.categoryManuallySet ? 1 : 0,
    file.complianceRate, file.compliantCount, file.nonCompliantCount,
    file.notApplicableCount || 0, file.unjudgedCount, file.autoJudgedCount, file.manualJudgedCount
  );
}

export function updateRegulationFile(file: RegulationFile): void {
  const db = getDB();
  db.prepare(`
    UPDATE regulation_files SET
      regulation_name = ?, publish_org = ?, publish_date = ?, effective_date = ?, source_url = ?,
      article_count = ?, category_id = ?, category_confidence = ?, category_manually_set = ?,
      compliance_rate = ?, compliant_count = ?, non_compliant_count = ?,
      not_applicable_count = ?, unjudged_count = ?, auto_judged_count = ?, manual_judged_count = ?
    WHERE id = ?
  `).run(
    file.regulationName, file.publishOrg, file.publishDate, file.effectiveDate, file.sourceUrl || null,
    file.articleCount, file.categoryId, file.categoryConfidence, file.categoryManuallySet ? 1 : 0,
    file.complianceRate, file.compliantCount, file.nonCompliantCount,
    file.notApplicableCount || 0, file.unjudgedCount, file.autoJudgedCount, file.manualJudgedCount,
    file.id
  );
  refreshSearchIndexForRegulation(file.id);
}

function assertNotVersionMember(id: string): void {
  if (getDB().prepare('SELECT 1 FROM regulation_version_members WHERE file_id = ?').get(id)) {
    throw Object.assign(new Error('该法规已纳入版本历史，不能删除。'), { code: 'INVALID_PARAMS' });
  }
}

export function deleteRegulationFile(id: string): void {
  const db = getDB();
  const transaction = db.transaction(() => {
    assertNotVersionMember(id);
    db.prepare(`
      UPDATE document_import_jobs SET status = 'needs_review', progress = 1,
        stage = NULL, error = '法规已删除，请复核文档后重新确认入库',
        regulation_file_id = NULL, attempt = attempt + 1, updated_at = ?
      WHERE regulation_file_id = ? AND status = 'completed'
    `).run(Date.now(), id);
    removeArticlesFromSearchIndex(id);
    db.prepare('DELETE FROM regulation_files WHERE id = ?').run(id);
  });
  transaction();
}

export function deleteRegulationFilesByIds(ids: string[]): void {
  const db = getDB();
  const stmt = db.prepare('DELETE FROM regulation_files WHERE id = ?');
  const txn = db.transaction((ids: string[]) => {
    for (const id of ids) assertNotVersionMember(id);
    for (const id of ids) {
      db.prepare(`
        UPDATE document_import_jobs SET status = 'needs_review', progress = 1,
          stage = NULL, error = '法规已删除，请复核文档后重新确认入库',
          regulation_file_id = NULL, attempt = attempt + 1, updated_at = ?
        WHERE regulation_file_id = ? AND status = 'completed'
      `).run(Date.now(), id);
      removeArticlesFromSearchIndex(id);
      stmt.run(id);
    }
  });
  txn(ids);
}

export function updateRegulationStats(regulationFileId: string): void {
  const db = getDB();
  const rows = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ? ORDER BY rowid').all(regulationFileId) as any[];
  const stats = calculateComplianceStats(rows);

  db.prepare(`
    UPDATE regulation_files SET
      article_count = ?, compliant_count = ?, non_compliant_count = ?,
      not_applicable_count = ?, unjudged_count = ?, auto_judged_count = ?,
      manual_judged_count = ?, compliance_rate = ?
    WHERE id = ?
  `).run(
    stats.total, stats.compliant, stats.nonCompliant,
    stats.notApplicable, stats.unjudged, stats.autoJudged,
    stats.manualJudged, stats.complianceRate, regulationFileId
  );
}

export function updateRegulationSearchIndex(regulationFileId: string): void {
  refreshSearchIndexForRegulation(regulationFileId);
}

export function updateFileCategory(fileId: string, categoryId: string): void {
  const db = getDB();
  db.prepare(`
    UPDATE regulation_files SET
      category_id = ?,
      category_manually_set = 1
    WHERE id = ?
  `).run(categoryId, fileId);
}

export function getCategories(): any[] {
  const db = getDB();
  return db.prepare('SELECT * FROM categories ORDER BY level ASC, sort_order ASC').all();
}
