import { z } from 'zod';

export const DOCUMENT_ORIGINAL_MAX_BYTES = 100 * 1024 * 1024;
export const PARSED_DOCUMENT_CHECKPOINT_STAGE = 'parsed-document-v1';

export const DOCUMENT_IPC_CHANNELS = {
  beginDocumentImport: 'document-import:begin',
  getDocumentImports: 'document-import:list',
  getDocumentImport: 'document-import:get',
  getDocumentOriginal: 'document-import:original',
  updateDocumentImportProgress: 'document-import:progress',
  saveDocumentCheckpoint: 'document-import:checkpoint',
  saveDocumentDraft: 'document-import:draft-save',
  failDocumentImport: 'document-import:fail',
  cancelDocumentImport: 'document-import:cancel',
  retryDocumentImport: 'document-import:retry',
  commitDocumentImport: 'document-import:commit',
  searchArticles: 'document-import:search-articles',
  addArticleEvidence: 'article-evidence:add',
  listArticleEvidence: 'article-evidence:list',
  readArticleEvidence: 'article-evidence:read',
  deleteArticleEvidence: 'article-evidence:delete',
  adoptReasoningSuggestion: 'reasoning-suggestion:adopt',
} as const;

export const documentFileTypeSchema = z.enum(['pdf', 'docx']);
export const importJobStatusSchema = z.enum([
  'pending', 'parsing', 'needs_review', 'committing',
  'completed', 'failed', 'cancelled', 'interrupted',
]);

const sourceAnchorBaseSchema = z.object({
  textStart: z.number().int().nonnegative().max(16 * 1024 * 1024).optional(),
  textEnd: z.number().int().nonnegative().max(16 * 1024 * 1024).optional(),
}).strict();

export const sourceAnchorSchema = z.discriminatedUnion('kind', [
  sourceAnchorBaseSchema.extend({
    kind: z.literal('pdf'),
    pageStart: z.number().int().positive().max(1_000_000),
    pageEnd: z.number().int().positive().max(1_000_000),
  }).refine(anchor => anchor.pageEnd >= anchor.pageStart
    && (anchor.textStart === undefined) === (anchor.textEnd === undefined)
    && (anchor.textStart === undefined || anchor.textEnd! >= anchor.textStart),
  'invalid PDF page or extracted-text range'),
  sourceAnchorBaseSchema.extend({
    kind: z.literal('docx'),
    paragraphStart: z.number().int().positive().max(1_000_000),
    paragraphEnd: z.number().int().positive().max(1_000_000),
  }).refine(anchor => anchor.paragraphEnd >= anchor.paragraphStart
    && (anchor.textStart === undefined) === (anchor.textEnd === undefined)
    && (anchor.textStart === undefined || anchor.textEnd! >= anchor.textStart),
  'invalid DOCX paragraph or extracted-text range'),
]);

const parsedTextRangeSchema = z.object({
  textStart: z.number().int().nonnegative().max(16 * 1024 * 1024),
  textEnd: z.number().int().nonnegative().max(16 * 1024 * 1024),
}).strict().refine(range => range.textEnd >= range.textStart, 'invalid extracted-text range');

export const parsedDocumentTextBlockSchema = z.discriminatedUnion('kind', [
  parsedTextRangeSchema.extend({
    kind: z.literal('pdf'),
    page: z.number().int().positive().max(1_000_000),
  }),
  parsedTextRangeSchema.extend({
    kind: z.literal('docx'),
    paragraph: z.number().int().positive().max(1_000_000),
  }),
]);

export const parsedDocumentCheckpointSchema = z.object({
  version: z.literal(1),
  parserVersion: z.string().min(1).max(100),
  normalizedText: z.string().max(16 * 1024 * 1024),
  blocks: z.array(parsedDocumentTextBlockSchema).max(100_000),
  warnings: z.array(z.string().max(1000)).max(100).optional(),
}).strict().superRefine((checkpoint, context) => {
  for (const [index, block] of checkpoint.blocks.entries()) {
    if (block.textEnd > checkpoint.normalizedText.length) {
      context.addIssue({ code: 'custom', path: ['blocks', index, 'textEnd'], message: '文本范围超出 normalizedText' });
    }
  }
  try {
    if (new TextEncoder().encode(JSON.stringify(checkpoint)).byteLength > 16 * 1024 * 1024) {
      context.addIssue({ code: 'custom', message: '解析检查点超过 16 MiB 限制' });
    }
  } catch {
    context.addIssue({ code: 'custom', message: '解析检查点不能序列化' });
  }
});

export const draftClauseSchema = z.object({
  id: z.string().uuid(),
  articleNumber: z.string().max(512),
  title: z.string().max(1000).optional(),
  content: z.string().max(250_000),
  sourceAnchor: sourceAnchorSchema.optional(),
}).strict();

export const documentDraftSchema = z.object({
  metadata: z.object({
    regulationName: z.string().min(1).max(1000),
    publishOrg: z.string().max(1000).nullable().optional(),
    publishDate: z.string().max(64).nullable().optional(),
    effectiveDate: z.string().max(64).nullable().optional(),
    sourceUrl: z.string().max(2048).nullable().optional(),
  }).strict(),
  clauses: z.array(draftClauseSchema).max(10_000),
  parserVersion: z.string().min(1).max(100),
  warnings: z.array(z.string().max(1000)).max(100).optional(),
}).strict().superRefine((draft, context) => {
  try {
    if (new TextEncoder().encode(JSON.stringify(draft)).byteLength > 32 * 1024 * 1024) {
      context.addIssue({ code: 'custom', message: '文档草稿超过 32 MiB 限制' });
    }
  } catch {
    context.addIssue({ code: 'custom', message: '文档草稿不能序列化' });
  }
});

export const importJobCheckpointSchema = z.object({
  stage: z.string().min(1).max(160),
  value: z.unknown(),
  completed: z.boolean(),
  attempt: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
}).strict();

export const importJobSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().min(1),
  fileName: z.string().min(1),
  fileType: documentFileTypeSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/i),
  status: importJobStatusSchema,
  progress: z.number().finite().min(0).max(1),
  stage: z.string().nullable().optional(),
  attempt: z.number().int().positive(),
  checkpoints: z.array(importJobCheckpointSchema).max(100).optional(),
  draft: documentDraftSchema.optional(),
  regulationFileId: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict();

export const documentOriginalRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('job'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('regulation'), id: z.string().min(1) }).strict(),
]);

const uint8ArraySchema = z.custom<Uint8Array>(value => ArrayBuffer.isView(value)
  && Object.prototype.toString.call(value) === '[object Uint8Array]');

export const documentOriginalSchema = z.object({
  jobId: z.string().uuid(),
  fileName: z.string(),
  fileType: documentFileTypeSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/i),
  bytes: uint8ArraySchema.refine(bytes => bytes.byteLength <= DOCUMENT_ORIGINAL_MAX_BYTES),
}).strict();

export const articleEvidenceSchema = z.object({
  id: z.string().uuid(),
  articleId: z.string().min(1),
  fileName: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  byteSize: z.number().int().nonnegative(),
  mimeType: z.string().nullable(),
  note: z.string(),
  createdAt: z.number().int().nonnegative(),
}).strict();

const bytesSchema = uint8ArraySchema
  .refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= DOCUMENT_ORIGINAL_MAX_BYTES,
    `bytes must be between 1 and ${DOCUMENT_ORIGINAL_MAX_BYTES} bytes`);

export const beginDocumentImportInputSchema = z.object({
  fileName: z.string().min(1).max(512),
  bytes: bytesSchema,
}).strict();

export const updateDocumentImportProgressInputSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number().int().positive(),
  progress: z.number().finite().min(0).max(1),
  stage: z.string().max(160).optional(),
}).strict();

export const saveDocumentCheckpointInputSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number().int().positive(),
  stage: z.string().min(1).max(160),
  value: z.unknown(),
  completed: z.boolean(),
}).strict();

export const saveDocumentDraftInputSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number().int().positive(),
  draft: documentDraftSchema,
}).strict();

export const failDocumentImportInputSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number().int().positive(),
  error: z.string().min(1).max(4000),
}).strict();

export const commitDocumentImportInputSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number().int().positive(),
  draft: documentDraftSchema.optional(),
}).strict();

export const searchArticlesOptionsSchema = z.object({
  page: z.number().int().positive().optional(),
  limit: z.number().int().positive().max(200).optional(),
  offset: z.number().int().nonnegative().optional(),
  regulationFileId: z.string().min(1).optional(),
  assessedOnly: z.boolean().optional(),
  gravitySnippet: z.literal(120).optional(),
}).strict();

export type SearchArticlesOptions = z.infer<typeof searchArticlesOptionsSchema>;

export const searchArticlesInputSchema = z.object({
  query: z.string().max(500),
  options: searchArticlesOptionsSchema.optional(),
}).strict();

export const addArticleEvidenceInputSchema = z.object({
  articleId: z.string().min(1),
  fileName: z.string().min(1).max(512),
  bytes: bytesSchema,
  note: z.string().max(4000).optional(),
  mimeType: z.string().max(255).optional(),
}).strict();

export const evidenceIdentitySchema = z.string().uuid();
export const documentIdentitySchema = z.string().uuid();
export const adoptReasoningSuggestionInputSchema = z.object({
  logId: z.string().uuid(),
}).strict();

export interface DocumentArticle {
  id: string;
  regulationFileId: string;
  articleNumber: string;
  title: string;
  content: string;
  contentHash: string;
  sourceAnchor?: SourceAnchor;
  isCompliant: boolean | null | 'not_applicable';
  judgmentMethod: 'manual' | 'auto' | 'pending_review';
  judgmentTime: number | null;
  judgmentConfidence: number | null;
  notes?: string;
  nonComplianceDetail?: {
    description: string;
    remediationPlan: string;
    responsiblePerson: string;
    deadline: string;
  };
  reasoningResult?: {
    sourceArticleId: string;
    sourceRegulationName: string;
    sourceArticleNumber: string;
    similarity: number;
    logicChain: string;
    confidence: number;
    modelUsed: 'local' | 'api';
    timestamp: number;
  };
  regulationName?: string;
}

export interface DocumentRegulationFile {
  id: string;
  fileName: string;
  fileType: 'pdf' | 'docx' | 'xlsx';
  uploadTime: number;
  vaultFilePath: string;
  regulationName: string;
  publishOrg: string;
  publishDate: string;
  effectiveDate: string;
  sourceUrl?: string | null;
  articleCount: number;
  categoryId: string | null;
  categoryName: string | null;
  categoryConfidence: number | null;
  categoryManuallySet: boolean;
  complianceRate: number;
  compliantCount: number;
  nonCompliantCount: number;
  notApplicableCount: number;
  unjudgedCount: number;
  autoJudgedCount: number;
  manualJudgedCount: number;
}

export interface DocumentCommitResult {
  job: ImportJob;
  file: DocumentRegulationFile;
}

export type AdoptReasoningSuggestionResult = DocumentArticle;

export interface ArticleEvidenceRead {
  evidence: ArticleEvidence;
  bytes: Uint8Array;
}

export type DocumentFileType = z.infer<typeof documentFileTypeSchema>;
export type ImportJobStatus = z.infer<typeof importJobStatusSchema>;
export type SourceAnchor = z.infer<typeof sourceAnchorSchema>;
export type ParsedDocumentTextBlock = z.infer<typeof parsedDocumentTextBlockSchema>;
export type ParsedDocumentCheckpoint = z.infer<typeof parsedDocumentCheckpointSchema>;
export type DraftClause = z.infer<typeof draftClauseSchema>;
export type DocumentDraft = z.infer<typeof documentDraftSchema>;
export type ImportJobCheckpoint = z.infer<typeof importJobCheckpointSchema>;
export type ImportJob = z.infer<typeof importJobSchema>;
export type DocumentOriginalRef = z.infer<typeof documentOriginalRefSchema>;
export type DocumentOriginal = z.infer<typeof documentOriginalSchema>;
export type ArticleEvidence = z.infer<typeof articleEvidenceSchema>;
export type BeginDocumentImportInput = z.infer<typeof beginDocumentImportInputSchema>;
export type UpdateDocumentImportProgressInput = z.infer<typeof updateDocumentImportProgressInputSchema>;
export type SaveDocumentCheckpointInput = z.infer<typeof saveDocumentCheckpointInputSchema>;
export type SaveDocumentDraftInput = z.infer<typeof saveDocumentDraftInputSchema>;
export type FailDocumentImportInput = z.infer<typeof failDocumentImportInputSchema>;
export type CommitDocumentImportInput = z.infer<typeof commitDocumentImportInputSchema>;
export type AddArticleEvidenceInput = z.infer<typeof addArticleEvidenceInputSchema>;
export type AdoptReasoningSuggestionInput = z.infer<typeof adoptReasoningSuggestionInputSchema>;

export interface DocumentArticleSearchPage {
  items: Array<{
    article: DocumentArticle;
    regulationName: string;
    regulationFileId: string;
    articleNumber: string;
    title: string | null;
    content: string;
    score?: number;
  }>;
  total: number;
  page: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}
