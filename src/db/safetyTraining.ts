import { getDB } from './database';
import { searchArticles } from './search';
import { resolveRegulationScope } from './regulationScope';
import { regulationScopeSnapshotSchema, type RegulationScopeInput } from '../contracts/regulationScope';
import type { RemediationOrder } from '../contracts/remediation';
import type { SaveTrainingChapterInput, UpdateTrainingJobInput } from '../contracts/trainingC3';
import type { Stage2Output, TrainingJob, TrainingJobInput, TrainingSource, TrainingSourceSnapshot } from '../types';
import crypto from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const jobIdSchema = z.string().trim().min(1).max(256);
const revisionSchema = z.number().int().nonnegative();
const riskIdSchema = z.number().int().positive();
const trainingInputSchema = z.object({
  topic: z.string().trim().min(1).max(10_000),
  audience: z.enum(['new_employee', 'operator', 'manager']),
  duration: z.union([z.literal(30), z.literal(60), z.literal(120), z.literal(240)]),
  industry: z.string().trim().max(10_000).optional(),
  emphasis: z.string().trim().max(10_000).optional(),
  audienceCount: z.number().int().positive().optional(),
});
const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('risk'), id: riskIdSchema }),
  z.object({ kind: z.literal('remediation'), id: jobIdSchema }),
]);
const textSchema = z.string().trim().min(1);
const stringListSchema = z.array(z.string());
const chapterSchema = z.object({
  slides: z.array(z.object({
    title: textSchema,
    bullets: z.array(textSchema).min(1),
    speakerNote: z.string(),
    visualDescription: z.string(),
  })).min(1),
  interaction: stringListSchema,
  keyMessage: textSchema,
});

function invalid(message: string): never {
  throw Object.assign(new Error(message), { code: 'INVALID_PARAMS' });
}

function parse<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success) invalid(message);
  return result.data;
}

function mapTrainingJobRow(row: any): TrainingJob {
  return {
    id: row.id,
    createdAt: row.created_at,  // INTEGER epoch ms
    updatedAt: row.updated_at,
    input: JSON.parse(row.input),
    sourceRiskItemId: row.source_risk_item_id || undefined,
    sourceSnapshot: row.source_snapshot ? JSON.parse(row.source_snapshot) : undefined,
    outlineRevision: row.outline_revision,
    chapterCheckpoints: row.chapter_checkpoints ? JSON.parse(row.chapter_checkpoints) : undefined,
    stage: row.stage,
    status: row.status,
    errorMessage: row.error_message || undefined,
    stage1Output: row.stage1_output ? JSON.parse(row.stage1_output) : undefined,
    stage2Output: row.stage2_output ? JSON.parse(row.stage2_output) : undefined,
    stage3Output: row.stage3_output ? JSON.parse(row.stage3_output) : undefined,
    stage4Output: row.stage4_output ? JSON.parse(row.stage4_output) : undefined,
    stage5Outputs: row.stage5_outputs ? JSON.parse(row.stage5_outputs) : undefined,
    userEdits: row.user_edits ? JSON.parse(row.user_edits) : undefined,
    tokenUsage: row.token_usage ? JSON.parse(row.token_usage) : undefined,
  };
}

// ==================== 数据库操作 ====================

/** 获取所有培训任务（按创建时间倒序） */
export function getTrainingJobs(): TrainingJob[] {
  const db = getDB();
  const rows = db.prepare(
    'SELECT * FROM st_training_jobs ORDER BY created_at DESC'
  ).all();
  return rows.map(mapTrainingJobRow);
}

/** 获取单个培训任务 */
export function getTrainingJob(id: string): TrainingJob | null {
  const db = getDB();
  const row = db.prepare('SELECT * FROM st_training_jobs WHERE id = ?')
    .get(parse(jobIdSchema, id, '培训任务编号无效'));
  return row ? mapTrainingJobRow(row) : null;
}

function requireTrainingJob(id: string): TrainingJob {
  const job = getTrainingJob(id);
  if (!job) throw Object.assign(new Error('培训任务不存在'), { code: 'FILE_NOT_FOUND' });
  return job;
}

function readSourceSnapshot(source: TrainingSource, companyId?: string | null): TrainingSourceSnapshot {
  if (!companyId) invalid('请先选择当前企业');
  const db = getDB();
  if (source.kind === 'risk') {
    const row = db.prepare(`
      SELECT r.hazard_source AS title, a.name AS activity, r.accident_type AS accident
      FROM dp_risk_items r
      JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
      WHERE r.id = ? AND r.company_id = ? AND a.status = 'confirmed'
    `).get(source.id, companyId) as { title: string; activity: string; accident: string } | undefined;
    if (!row) invalid('培训来源必须是当前企业已确认作业活动中的风险条目');
    return { ...source, title: row.title, description: `作业活动：${row.activity}；事故类型：${row.accident}` };
  }
  const row = db.prepare('SELECT payload FROM remediation_orders WHERE id = ? AND company_id = ?')
    .get(source.id, companyId) as { payload: string } | undefined;
  if (!row) invalid('培训来源必须是当前企业已保存的整改工单');
  const { title, description } = JSON.parse(row.payload) as RemediationOrder;
  return { ...source, title, description };
}

/** 创建培训任务 */
export function createTrainingJob(
  input: TrainingJobInput,
  sourceRiskItemId?: number,
  source?: TrainingSource,
  companyId?: string | null,
): TrainingJob {
  const validatedInput = parse(trainingInputSchema, input, '请填写有效的培训主题、受众、时长和人数');
  const legacyRiskId = parse(riskIdSchema.optional(), sourceRiskItemId, '培训来源风险编号无效');
  const validatedSource = parse(sourceSchema.optional(), source, '培训来源无效');
  if (legacyRiskId !== undefined && validatedSource &&
      (validatedSource.kind !== 'risk' || validatedSource.id !== legacyRiskId)) {
    invalid('培训来源风险编号不一致');
  }
  const requestedSource = validatedSource ?? (legacyRiskId === undefined ? undefined : { kind: 'risk' as const, id: legacyRiskId });
  const db = getDB();
  return db.transaction(() => {
    const snapshot = requestedSource ? readSourceSnapshot(requestedSource, companyId) : undefined;
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(`
      INSERT INTO st_training_jobs (id, created_at, updated_at, input, source_risk_item_id, source_snapshot)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, now, now, JSON.stringify(validatedInput),
      snapshot?.kind === 'risk' ? snapshot.id : null, snapshot ? JSON.stringify(snapshot) : null);
    return requireTrainingJob(id);
  })();
}

const updateSchema = z.object({
  expectedOutlineRevision: revisionSchema.optional(),
  stage: z.number().int().min(1).max(5).optional(),
  status: z.enum(['pending', 'running', 'paused', 'completed', 'failed']).optional(),
  errorMessage: z.string().optional(),
  stage1Output: z.object({
    objectives: stringListSchema,
    knowledgePoints: stringListSchema,
    searchKeywords: stringListSchema,
  }).optional(),
  stage2Output: z.object({
    regulations: z.array(z.object({
      name: z.string(), article: z.string(), summary: z.string(),
      articleId: z.string().optional(), contentHash: z.string().optional(), regulationFileId: z.string().optional(),
    })),
    accidentCases: z.array(z.object({ title: z.string(), summary: z.string(), lesson: z.string() })),
    standards: z.array(z.object({ name: z.string(), keyPoint: z.string() })),
    structureNotes: stringListSchema,
    regulationScope: regulationScopeSnapshotSchema.optional(),
  }).optional(),
  stage3Output: z.object({ outline: z.object({ chapters: z.array(z.object({
    title: textSchema,
    duration: z.number().positive(),
    objectives: stringListSchema,
    keyPoints: stringListSchema,
    interaction: z.string(),
  })).min(1) }) }).optional(),
  stage4Output: z.object({ chapters: z.array(chapterSchema).min(1) }).optional(),
  stage5Outputs: z.object({
    packagePath: z.string().optional(), pptxPath: z.string().optional(), htmlPath: z.string().optional(),
    scriptPath: z.string().optional(), quizPath: z.string().optional(),
  }).optional(),
  userEdits: z.custom<TrainingJob['userEdits']>().optional(),
  tokenUsage: z.custom<TrainingJob['tokenUsage']>().optional(),
});

function assertOutlineRevision(job: TrainingJob, revision: number | undefined) {
  if (revision !== undefined && revision !== job.outlineRevision) {
    invalid('培训大纲已变更，请刷新任务后重试');
  }
}

function updatePersistedJob(job: TrainingJob): TrainingJob {
  const json = (value: unknown) => value == null ? null : JSON.stringify(value);
  getDB().prepare(`
    UPDATE st_training_jobs SET updated_at = ?, stage = ?, status = ?, error_message = ?,
      stage1_output = ?, stage2_output = ?, stage3_output = ?, stage4_output = ?,
      stage5_outputs = ?, user_edits = ?, token_usage = ?, outline_revision = ?, chapter_checkpoints = ?
    WHERE id = ?
  `).run(Date.now(), job.stage, job.status, job.errorMessage || null,
    json(job.stage1Output), json(job.stage2Output), json(job.stage3Output), json(job.stage4Output),
    json(job.stage5Outputs), json(job.userEdits), json(job.tokenUsage), job.outlineRevision, json(job.chapterCheckpoints), job.id);
  return requireTrainingJob(job.id);
}

/** 更新培训任务并清理依赖已变更输出的内容 */
export function updateTrainingJob(id: string, updates: UpdateTrainingJobInput): TrainingJob {
  const { expectedOutlineRevision, ...fields } = parse(updateSchema, updates, '培训任务更新内容无效');
  const changedOutputs = ['stage1Output', 'stage2Output', 'stage3Output'] as const;
  const db = getDB();
  return db.transaction(() => {
    const current = requireTrainingJob(id);
    assertOutlineRevision(current, expectedOutlineRevision);
    const job = { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
    const earliestChange = changedOutputs.findIndex(key =>
      fields[key] !== undefined && !isDeepStrictEqual(fields[key], current[key]));
    if (earliestChange >= 0) {
      for (const output of changedOutputs.slice(earliestChange + 1)) delete job[output];
      delete job.chapterCheckpoints;
      delete job.stage4Output;
      delete job.stage5Outputs;
      delete job.userEdits;
      if (job.tokenUsage) {
        delete job.tokenUsage.total;
        if (earliestChange < 1) delete job.tokenUsage.stage2;
        if (earliestChange < 2) delete job.tokenUsage.stage3;
        delete job.tokenUsage.stage4;
        delete job.tokenUsage.stage5;
      }
      job.outlineRevision = current.outlineRevision + 1;
      job.stage = Math.min(job.stage, earliestChange + 2);
      if (job.status === 'completed') job.status = 'paused';
    } else if (fields.stage4Output && !isDeepStrictEqual(fields.stage4Output, current.stage4Output)) {
      if (current.chapterCheckpoints) invalid('请按章节保存当前大纲的培训内容');
      // 旧调用仍可提交完整章节。更新版本以阻止旧导出快照继续提交。
      job.outlineRevision = current.outlineRevision + 1;
      delete job.stage5Outputs;
      if (job.status === 'completed') job.status = 'paused';
    }
    return updatePersistedJob(job);
  })();
}

export function saveTrainingChapter(id: string, input: SaveTrainingChapterInput): TrainingJob {
  const { index, outlineRevision, content } = parse(z.object({
    index: z.number().int().nonnegative(),
    outlineRevision: revisionSchema,
    content: chapterSchema,
  }), input, '培训章节参数或生成内容无效');
  const db = getDB();
  return db.transaction(() => {
    const job = requireTrainingJob(id);
    assertOutlineRevision(job, outlineRevision);
    const outline = job.stage3Output?.outline.chapters;
    if (!outline?.[index]) invalid('培训章节不在当前大纲中');
    if (job.stage4Output || job.chapterCheckpoints?.[index]) return job;
    job.chapterCheckpoints = { ...job.chapterCheckpoints, [index]: content };
    if (outline.every((_, chapterIndex) => job.chapterCheckpoints[chapterIndex])) {
      job.stage4Output = { chapters: outline.map((_, chapterIndex) => job.chapterCheckpoints[chapterIndex]) };
      job.stage = 5;
      job.status = 'paused';
      delete job.errorMessage;
    }
    return updatePersistedJob(job);
  })();
}

export function collectTrainingSources(id: string, scope?: RegulationScopeInput): Stage2Output {
  const job = requireTrainingJob(id);
  const regulationScope = scope === undefined ? undefined : resolveRegulationScope(scope);
  const regulationFileIds = regulationScope?.files.map(file => file.fileId);
  const topicWords = job.input.topic.split(/[\s、，,。；;：:（）()]+/u);
  const keywords = [...new Set([
    job.input.topic,
    ...topicWords,
    ...(job.stage1Output?.searchKeywords ?? []),
  ].map(value => value.trim()).filter(value => value && value.length <= 120))].slice(0, 12);
  const matches = new Map<string, Stage2Output['regulations'][number]>();
  for (const keyword of keywords) {
    const { items } = searchArticles(keyword, { limit: 6, regulationFileIds });
    for (const { article, regulationName, articleNumber, content } of items) {
      if (!content?.trim() || matches.has(article.id)) continue;
      matches.set(article.id, {
        articleId: article.id,
        regulationFileId: article.regulationFileId,
        name: regulationName,
        article: articleNumber,
        summary: content.slice(0, 400),
        contentHash: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),
      });
      if (matches.size >= 6) break;
    }
    if (matches.size >= 6) break;
  }
  const regulations = [...matches.values()];
  return {
    regulations,
    accidentCases: [],
    standards: [],
    structureNotes: [regulations.length ? `在当前企业法规库中找到 ${regulations.length} 条相关条款。` : '未找到相关的本地法规条款。'],
    ...(regulationScope ? { regulationScope } : {}),
  };
}

export function recoverTrainingJobs(): void {
  getDB().prepare("UPDATE st_training_jobs SET status = 'paused', updated_at = ? WHERE status = 'running'")
    .run(Date.now());
}

/** 删除培训任务 */
export function deleteTrainingJob(id: string): void {
  const db = getDB();
  db.prepare('DELETE FROM st_training_jobs WHERE id = ?').run(id);
}
