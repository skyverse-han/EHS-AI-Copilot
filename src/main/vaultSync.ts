import path from 'path';
import fs from 'fs-extra';
import log from 'electron-log';
import { getDB, getDBPath } from '../db/database';
import { getSetting } from '../db/settings';
import { getVaultArtifactRelativePaths } from './vaultPaths';

function debounce(fn: (...args: any[]) => void, ms: number) {
  let timer: NodeJS.Timeout | null = null;
  const debounced = (...args: any[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  debounced.cancel = () => { if (timer) clearTimeout(timer); };
  return debounced;
}

function escapeMarkdown(text: string): string {
  if (!text) return '';
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function generateRegulationMarkdown(file: any, articles: any[]): string {
  let md = `---
id: "${file.id}"
fileName: "${escapeMarkdown(file.file_name)}"
fileType: "${file.file_type}"
uploadTime: ${file.upload_time}
regulationName: "${escapeMarkdown(file.regulation_name)}"
publishOrg: "${escapeMarkdown(file.publish_org || '')}"
publishDate: "${file.publish_date || ''}"
effectiveDate: "${file.effective_date || ''}"
---

# ${escapeMarkdown(file.regulation_name)}

> 发布机构：${escapeMarkdown(file.publish_org || '未知')} | 发布日期：${file.publish_date || '未知'} | 生效日期：${file.effective_date || '未知'}

---

`;

  for (const article of articles) {
    const status = article.is_compliant === 1 ? '合规' : article.is_compliant === 0 ? '不合规' : '未判定';
    const method = article.judgment_method === 'auto' ? '自动判定' : article.judgment_method === 'manual' ? '人工判定' : '待确认';

    md += `## ${escapeMarkdown(article.article_number)} - ${status}

${escapeMarkdown(article.content)}

**判定方式**：${method}`;

    if (article.judgment_confidence) {
      md += `  **置信度**：${article.judgment_confidence}%`;
    }
    md += '\n';

    if (article.notes) {
      md += `**备注**：${escapeMarkdown(article.notes)}\n`;
    }

    if (article.is_compliant === 0 && article.non_compliance_description) {
      md += `\n**不合规情况**：${escapeMarkdown(article.non_compliance_description)}
**整改措施**：${escapeMarkdown(article.non_compliance_remediation_plan || '未填写')}
**负责人**：${escapeMarkdown(article.non_compliance_responsible_person || '未指定')}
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
regulationName: "${escapeMarkdown(file.regulation_name)}"
assessmentTime: ${Date.now()}
complianceRate: ${complianceRate.toFixed(1)}
totalArticles: ${articles.length}
compliantCount: ${compliantCount}
nonCompliantCount: ${nonCompliantCount}
unjudgedCount: ${unjudgedCount}
---

# 合规评价记录：${escapeMarkdown(file.regulation_name)}

> 合规率：${complianceRate.toFixed(1)}% | 总条款：${articles.length} | 合规：${compliantCount} | 不合规：${nonCompliantCount} | 待判定：${unjudgedCount}

---

`;

  for (const article of articles) {
    const status = article.is_compliant === 1 ? '合规' : article.is_compliant === 0 ? '不合规' : '待人工复核';
    const method = article.judgment_method === 'auto' ? '自动判定' : article.judgment_method === 'manual' ? '人工判定' : '待确认';

    md += `## ${status} - ${escapeMarkdown(article.article_number)}

**判定方式**：${method}  **判定时间**：${article.judgment_time ? new Date(article.judgment_time).toISOString() : '未判定'}
`;

    if (article.reasoning_source_article_id) {
      md += `**推理依据**：匹配到《${escapeMarkdown(article.reasoning_source_regulation_name)}》${escapeMarkdown(article.reasoning_source_article_number)}（相似度 ${article.reasoning_similarity}%）
`;
    }

    if (article.is_compliant === 0) {
      md += `**不合规情况**：${escapeMarkdown(article.non_compliance_description || '未填写')}
**整改措施**：${escapeMarkdown(article.non_compliance_remediation_plan || '未填写')}
**负责人**：${escapeMarkdown(article.non_compliance_responsible_person || '未指定')}  **完成时间**：${article.non_compliance_deadline || '未设置'}
`;
    }

    md += '\n---\n\n';
  }

  return md;
}

export interface VaultSyncContext {
  /** Captured at scheduling time so a later company switch cannot read the new DB. */
  dataPath?: string;
  vaultPath?: string;
  companyId?: string | null;
}

export async function syncRegulationToVault(regulationFileId: string, context: VaultSyncContext = {}): Promise<void> {
  const vaultPath = context.vaultPath || getSetting('vaultPath');
  if (!vaultPath) return;

  // 验证 vault 路径不包含遍历
  const normalizedVault = path.normalize(vaultPath);
  if (normalizedVault.includes('..')) {
    log.error('Vault 路径包含非法字符');
    return;
  }

  let ownedDb: any = null;
  try {
    // Normal calls run against the active connection. A queued task that
    // survives a company transition opens the captured database read-only and
    // therefore cannot accidentally write the new company's Vault.
    let db: any = getDB();
    if (context.dataPath && path.resolve(context.dataPath) !== path.resolve(getDBPath())) {
      const Database = require('better-sqlite3');
      ownedDb = new Database(path.join(context.dataPath, 'compliance-vault.db'), { readonly: true });
      db = ownedDb;
    }
    const file: any = db.prepare('SELECT * FROM regulation_files WHERE id = ?').get(regulationFileId);
    if (!file) {
      ownedDb?.close();
      return;
    }

    const articles: any[] = db.prepare('SELECT * FROM articles WHERE regulation_file_id = ? ORDER BY rowid').all(regulationFileId);

    const regDir = path.join(vaultPath, 'regulations');
    const assessDir = path.join(vaultPath, 'assessments');
    await fs.ensureDir(regDir);
    await fs.ensureDir(assessDir);

    const companyId = context.companyId ?? getCompanyId(db);
    const artifactPaths = getVaultArtifactRelativePaths(file.regulation_name, String(file.id), companyId);
    const regMd = generateRegulationMarkdown(file, articles);
    await fs.writeFile(path.join(vaultPath, ...artifactPaths.regulation.split('/')), regMd, 'utf-8');

    const assessMd = generateAssessmentMarkdown(file, articles);
    await fs.writeFile(path.join(vaultPath, ...artifactPaths.assessment.split('/')), assessMd, 'utf-8');

    log.info(`Vault 同步完成: ${file.regulation_name}`);
  } catch (error) {
    log.error('Vault 同步失败:', error);
    throw error;
  } finally {
    try { ownedDb?.close(); } catch {}
  }
}

interface PendingSync {
  key: string;
  regulationFileId: string;
  context: VaultSyncContext;
  timer: NodeJS.Timeout;
}

const pending = new Map<string, PendingSync>();
const active = new Set<Promise<void>>();
let flushPromise: Promise<void> | null = null;

function getCompanyId(db: any): string | null {
  try {
    const row = db.prepare('SELECT id FROM companies ORDER BY updated_at DESC LIMIT 1').get() as { id?: unknown } | undefined;
    return typeof row?.id === 'string' && row.id.trim()
      ? row.id
      : null;
  } catch {
    return null;
  }
}

function captureContext(): VaultSyncContext {
  const dataPath = getDBPath();
  const db = getDB();
  return {
    dataPath: dataPath || undefined,
    vaultPath: getSetting('vaultPath') || undefined,
    companyId: getCompanyId(db),
  };
}

function syncKey(regulationFileId: string, context: VaultSyncContext): string {
  return `${context.companyId || ''}\0${path.resolve(context.dataPath || '')}\0${path.resolve(context.vaultPath || '')}\0${regulationFileId}`;
}

function runPending(item: PendingSync): void {
  if (pending.get(item.key) === item) pending.delete(item.key);
  let task: Promise<void>;
  task = syncRegulationToVault(item.regulationFileId, item.context)
    .catch(error => {
      log.error('Vault 队列同步失败，稍后重试:', error);
      if (!pending.has(item.key)) {
        let retry: PendingSync;
        const timer = setTimeout(() => runPending(retry), 2_000);
        retry = { ...item, timer };
        pending.set(item.key, retry);
      }
      throw error;
    })
    .finally(() => active.delete(task));
  active.add(task);
}

export function scheduleVaultSync(regulationFileId: string): void {
  const context = captureContext();
  if (!context.dataPath || !context.vaultPath) return;
  const key = syncKey(regulationFileId, context);
  const previous = pending.get(key);
  if (previous) clearTimeout(previous.timer);
  let item: PendingSync;
  const timer = setTimeout(() => runPending(item), 2000);
  item = { key, regulationFileId, context, timer };
  pending.set(key, item);
}

/** Run all queued files before closing/switching a company. */
export async function flushVaultSync(): Promise<void> {
  if (flushPromise) return flushPromise;
  flushPromise = (async () => {
    // Drain until both collections remain empty after every async write. A
    // mutation can schedule the same file again while an earlier sync runs.
    while (pending.size > 0 || active.size > 0) {
      const items = [...pending.values()];
      for (const item of items) {
        clearTimeout(item.timer);
        runPending(item);
      }
      const writes = [...active];
      if (writes.length > 0) {
        const results = await Promise.allSettled(writes);
        const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
    }
  })().finally(() => {
    flushPromise = null;
  });
  return flushPromise;
}

/** Cancel timers without dropping already-running writes. */
export function cancelVaultSync(): void {
  for (const item of pending.values()) clearTimeout(item.timer);
  pending.clear();
}

export async function syncVaultImmediate(regulationFileId: string): Promise<void> {
  const context = captureContext();
  const key = syncKey(regulationFileId, context);
  const item = pending.get(key);
  if (item) {
    clearTimeout(item.timer);
    pending.delete(key);
  }
  await syncRegulationToVault(regulationFileId, context);
}
