import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { insertArticle } from './articles';
import { closeDB, getDB } from './database';
import { initDatabase } from './init';
import { insertRegulationFile } from './regulationFiles';
import type { RegulationArticle, RegulationFile } from '../types';

/**
 * 与 src/main/main.ts 中 get-regulation-files 处理器相同的聚合 SQL。
 * 只读 regulation_file_id、assessment_status、judgment_method，覆盖索引可避免回表读正文。
 */
const REGULATION_FILE_STATS_SQL = `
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
`;

function makeFile(id: string): RegulationFile {
  return {
    id,
    fileName: '统计法规.pdf',
    fileType: 'pdf',
    uploadTime: 1_700_000_000_000,
    vaultFilePath: '统计法规.md',
    regulationName: '统计法规',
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

function makeArticle(
  id: string,
  fileId: string,
  isCompliant: RegulationArticle['isCompliant'],
  judgmentMethod: RegulationArticle['judgmentMethod'],
): RegulationArticle {
  return {
    id,
    regulationFileId: fileId,
    articleNumber: id,
    title: '条款',
    content: `条款正文 ${id}`,
    contentHash: id,
    isCompliant,
    judgmentMethod,
    judgmentTime: null,
    judgmentConfidence: null,
  };
}

describe('条款统计覆盖索引', () => {
  let dataPath = '';

  afterEach(() => {
    closeDB();
    if (dataPath) fs.removeSync(dataPath);
    dataPath = '';
  });

  it('首次初始化即建立索引，聚合结果与手工计数一致', () => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'compliance-vault-article-stats-'));
    initDatabase(dataPath);

    const index = getDB().prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_articles_file_assessment'`,
    ).get() as { name: string; sql: string } | undefined;
    expect(index?.name).toBe('idx_articles_file_assessment');
    expect(index?.sql?.replace(/\s+/g, ' ')).toContain(
      'articles(regulation_file_id, assessment_status, judgment_method)',
    );

    const fileId = 'file-stats';
    insertRegulationFile(makeFile(fileId));
    // 手工计数依据（不读正文）：
    // 合规：auto、manual、pending_review → 3
    // 不合规：auto、manual → 2
    // 未评价：pending_review → 1
    // 不涉及：auto、manual → 2
    // auto：合规 auto、不合规 auto、不涉及 auto → 3（未评价不计入）
    // manual：合规 manual、不合规 manual、不涉及 manual → 3（pending_review 不计入）
    // 适用 = 8 - 不涉及 2 = 6；合规率 = 3 / 6 * 100 = 50
    const samples: Array<[string, RegulationArticle['isCompliant'], RegulationArticle['judgmentMethod']]> = [
      ['compliant-auto', true, 'auto'],
      ['compliant-manual', true, 'manual'],
      ['compliant-pending', true, 'pending_review'],
      ['non-compliant-auto', false, 'auto'],
      ['non-compliant-manual', false, 'manual'],
      ['unassessed', null, 'pending_review'],
      ['not-applicable-auto', 'not_applicable', 'auto'],
      ['not-applicable-manual', 'not_applicable', 'manual'],
    ];
    for (const [id, isCompliant, judgmentMethod] of samples) {
      insertArticle(makeArticle(id, fileId, isCompliant, judgmentMethod));
    }

    const rows = getDB().prepare(REGULATION_FILE_STATS_SQL).all() as Array<{
      id: string;
      article_count: number;
      compliant_count: number;
      non_compliant_count: number;
      unjudged_count: number;
      not_applicable_count: number;
      auto_judged_count: number;
      manual_judged_count: number;
      compliance_rate: number;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: fileId,
      article_count: 8,
      compliant_count: 3,
      non_compliant_count: 2,
      unjudged_count: 1,
      not_applicable_count: 2,
      auto_judged_count: 3,
      manual_judged_count: 3,
      compliance_rate: 50,
    });
  });
});
