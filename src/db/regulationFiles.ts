import { getDB } from './database';
import { RegulationFile } from '../types';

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
      regulation_name, publish_org, publish_date, effective_date,
      article_count, category_id, category_confidence, category_manually_set,
      compliance_rate, compliant_count, non_compliant_count,
      not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    file.id, file.fileName, file.fileType, file.uploadTime, file.vaultFilePath,
    file.regulationName, file.publishOrg, file.publishDate, file.effectiveDate,
    file.articleCount, file.categoryId, file.categoryConfidence, file.categoryManuallySet ? 1 : 0,
    file.complianceRate, file.compliantCount, file.nonCompliantCount,
    file.notApplicableCount || 0, file.unjudgedCount, file.autoJudgedCount, file.manualJudgedCount
  );
}

export function updateRegulationFile(file: RegulationFile): void {
  const db = getDB();
  db.prepare(`
    UPDATE regulation_files SET
      regulation_name = ?, publish_org = ?, publish_date = ?, effective_date = ?,
      article_count = ?, category_id = ?, category_confidence = ?, category_manually_set = ?,
      compliance_rate = ?, compliant_count = ?, non_compliant_count = ?,
      not_applicable_count = ?, unjudged_count = ?, auto_judged_count = ?, manual_judged_count = ?
    WHERE id = ?
  `).run(
    file.regulationName, file.publishOrg, file.publishDate, file.effectiveDate,
    file.articleCount, file.categoryId, file.categoryConfidence, file.categoryManuallySet ? 1 : 0,
    file.complianceRate, file.compliantCount, file.nonCompliantCount,
    file.notApplicableCount || 0, file.unjudgedCount, file.autoJudgedCount, file.manualJudgedCount,
    file.id
  );
}

export function deleteRegulationFile(id: string): void {
  const db = getDB();
  db.prepare('DELETE FROM regulation_files WHERE id = ?').run(id);
}

export function deleteRegulationFilesByIds(ids: string[]): void {
  const db = getDB();
  const stmt = db.prepare('DELETE FROM regulation_files WHERE id = ?');
  const txn = db.transaction((ids: string[]) => {
    for (const id of ids) stmt.run(id);
  });
  txn(ids);
}

export function updateRegulationStats(regulationFileId: string): void {
  const db = getDB();
  const stats: any = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN is_compliant = 1 THEN 1 ELSE 0 END) as compliant,
      SUM(CASE WHEN is_compliant = 0 THEN 1 ELSE 0 END) as non_compliant,
      SUM(CASE WHEN is_compliant IS NULL AND judgment_method != 'not_applicable' THEN 1 ELSE 0 END) as unjudged,
      SUM(CASE WHEN judgment_method = 'not_applicable' THEN 1 ELSE 0 END) as not_applicable,
      SUM(CASE WHEN judgment_method = 'auto' THEN 1 ELSE 0 END) as auto_judged,
      SUM(CASE WHEN judgment_method = 'manual' THEN 1 ELSE 0 END) as manual_judged
    FROM articles WHERE regulation_file_id = ?
  `).get(regulationFileId);

  const applicableCount = stats.total - (stats.not_applicable || 0);
  const complianceRate = applicableCount > 0 ? ((stats.compliant || 0) / applicableCount) * 100 : 0;

  db.prepare(`
    UPDATE regulation_files SET
      article_count = ?, compliant_count = ?, non_compliant_count = ?,
      not_applicable_count = ?, unjudged_count = ?, auto_judged_count = ?,
      manual_judged_count = ?, compliance_rate = ?
    WHERE id = ?
  `).run(
    stats.total, stats.compliant || 0, stats.non_compliant || 0,
    stats.not_applicable || 0, stats.unjudged || 0, stats.auto_judged || 0,
    stats.manual_judged || 0, complianceRate, regulationFileId
  );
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
