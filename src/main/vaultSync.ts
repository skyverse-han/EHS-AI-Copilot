import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import { getDB } from '../db/database';
import { getSetting } from '../db/settings';

function debounce(fn: (...args: any[]) => void, ms: number) {
  let timer: NodeJS.Timeout | null = null;
  const debounced = (...args: any[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  debounced.cancel = () => { if (timer) clearTimeout(timer); };
  return debounced;
}

function generateRegulationMarkdown(file: any, articles: any[]): string {
  let md = `---
id: "${file.id}"
fileName: "${file.file_name}"
fileType: "${file.file_type}"
uploadTime: ${file.upload_time}
regulationName: "${file.regulation_name}"
publishOrg: "${file.publish_org || ''}"
publishDate: "${file.publish_date || ''}"
effectiveDate: "${file.effective_date || ''}"
---

# ${file.regulation_name}

> 发布机构：${file.publish_org || '未知'} | 发布日期：${file.publish_date || '未知'} | 生效日期：${file.effective_date || '未知'}

---

`;

  for (const article of articles) {
    const status = article.is_compliant === 1 ? '✅ 合规' : article.is_compliant === 0 ? '❌ 不合规' : '⏳ 未判定';
    const method = article.judgment_method === 'auto' ? '自动判定' : article.judgment_method === 'manual' ? '人工判定' : '待确认';

    md += `## ${article.article_number} — ${status}

${article.content}

**判定方式**：${method}`;

    if (article.judgment_confidence) {
      md += `  **置信度**：${article.judgment_confidence}%`;
    }
    md += '\n';

    if (article.notes) {
      md += `**备注**：${article.notes}\n`;
    }

    if (article.is_compliant === 0 && article.non_compliance_description) {
      md += `\n**不合规情况**：${article.non_compliance_description}
**整改措施**：${article.non_compliance_remediation_plan || '未填写'}
**负责人**：${article.non_compliance_responsible_person || '未指定'}
**完成时间**：${article.non_compliance_deadline || '未设置'}
`;
    }

    md += '\n---\n\n';
  }

  return md;
}

function generateAssessmentMarkdown(file: any, articles: any[]): string {
  const compliantCount = articles.filter(a => a.is_compliant === 1).length;
  const nonCompliantCount = articles.filter(a => a.is_compliant === 0).length;
  const unjudgedCount = articles.filter(a => a.is_compliant === null).length;
  const applicableCount = articles.length - articles.filter(a => a.judgment_method === 'not_applicable').length;
  const complianceRate = applicableCount > 0 ? (compliantCount / applicableCount) * 100 : 0;

  let md = `---
id: "${file.id}"
regulationFileId: "${file.id}"
regulationName: "${file.regulation_name}"
assessmentTime: ${Date.now()}
complianceRate: ${complianceRate.toFixed(1)}
totalArticles: ${articles.length}
compliantCount: ${compliantCount}
nonCompliantCount: ${nonCompliantCount}
unjudgedCount: ${unjudgedCount}
---

# 合规评价记录：${file.regulation_name}

> 合规率：${complianceRate.toFixed(1)}% | 总条款：${articles.length} | 合规：${compliantCount} | 不合规：${nonCompliantCount} | 待判定：${unjudgedCount}

---

`;

  for (const article of articles) {
    const status = article.is_compliant === 1 ? '✅ 合规' : article.is_compliant === 0 ? '❌ 不合规' : '⏳ 待人工复核';
    const method = article.judgment_method === 'auto' ? '自动判定' : article.judgment_method === 'manual' ? '人工判定' : '待确认';

    md += `## ${status} — ${article.article_number}

**判定方式**：${method}  **判定时间**：${article.judgment_time ? new Date(article.judgment_time).toISOString() : '未判定'}
`;

    if (article.reasoning_source_article_id) {
      md += `**推理依据**：匹配到《${article.reasoning_source_regulation_name}》${article.reasoning_source_article_number}（相似度 ${article.reasoning_similarity}%）
`;
    }

    if (article.is_compliant === 0) {
      md += `**不合规情况**：${article.non_compliance_description || '未填写'}
**整改措施**：${article.non_compliance_remediation_plan || '未填写'}
**负责人**：${article.non_compliance_responsible_person || '未指定'}  **完成时间**：${article.non_compliance_deadline || '未设置'}
`;
    }

    md += '\n---\n\n';
  }

  return md;
}

export async function syncRegulationToVault(regulationFileId: string): Promise<void> {
  const vaultPath = getSetting('vaultPath');
  if (!vaultPath) return;

  try {
    const db = getDB();
    const file: any = db.prepare('SELECT * FROM regulation_files WHERE id = ?').get(regulationFileId);
    if (!file) return;

    const articles: any[] = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ? ORDER BY rowid').all(regulationFileId);

    const regDir = path.join(vaultPath, 'regulations');
    const assessDir = path.join(vaultPath, 'assessments');
    await fs.ensureDir(regDir);
    await fs.ensureDir(assessDir);

    const safeName = file.regulation_name.replace(/[<>:"/\\|?*]/g, '_');

    const regMd = generateRegulationMarkdown(file, articles);
    await fs.writeFile(path.join(regDir, `${safeName}.md`), regMd, 'utf-8');

    const assessMd = generateAssessmentMarkdown(file, articles);
    await fs.writeFile(path.join(assessDir, `${safeName}-评价.md`), assessMd, 'utf-8');

    log.info(`Vault 同步完成: ${file.regulation_name}`);
  } catch (error) {
    log.error('Vault 同步失败:', error);
  }
}

const debouncedSync = debounce(syncRegulationToVault, 2000);

export function scheduleVaultSync(regulationFileId: string) {
  debouncedSync(regulationFileId);
}

export async function syncVaultImmediate(regulationFileId: string) {
  debouncedSync.cancel();
  await syncRegulationToVault(regulationFileId);
}
