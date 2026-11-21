import { z } from 'zod';
import { sourceAnchorSchema, type SourceAnchor } from './documents';

export const GROUNDED_PROMPT_VERSION = 'grounded-compliance-v1';
export const GROUNDED_MODEL_OUTPUT_SCHEMA_VERSION = 1;

export const groundedConclusionSchema = z.union([z.boolean(), z.null()]);

export const groundedModelResponseSchema = z.object({
  candidateConclusion: groundedConclusionSchema,
  citationArticleIds: z.array(z.string().min(1).max(256)).max(10),
  evidenceIds: z.array(z.string().uuid()).max(10),
  logicChain: z.array(z.string().min(1).max(4000)).max(30),
  missingInformation: z.array(z.string().min(1).max(2000)).max(30),
  recommendedActions: z.array(z.string().min(1).max(2000)).max(30),
}).strict();

export const groundedCitationSchema = z.object({
  articleId: z.string().min(1).max(256),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  regulationName: z.string().max(1000),
  articleNumber: z.string().max(512),
  title: z.string().max(1000).nullable(),
  content: z.string().max(250_000),
  assessmentStatus: z.enum(['compliant', 'non_compliant']),
  textScore: z.number().finite().min(0).max(100),
  sourceAnchor: sourceAnchorSchema.optional(),
}).strict();

export const groundedEvidenceSchema = z.object({
  id: z.string().uuid(),
  articleId: z.string().min(1).max(256),
  fileName: z.string().min(1).max(512),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  byteSize: z.number().int().nonnegative().max(100 * 1024 * 1024),
  mimeType: z.string().max(255).nullable(),
  note: z.string().max(4000),
  noteSource: z.literal('manual-attachment-note'),
  createdAt: z.number().int().nonnegative(),
}).strict();

export const groundedTargetSnapshotSchema = z.object({
  articleId: z.string().min(1).max(256),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  content: z.string().max(250_000),
}).strict();

export const groundedUserAdoptionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('accepted'),
    conclusion: z.boolean(),
    adoptedAt: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    action: z.enum(['overridden', 'skipped']),
    overrideValue: z.boolean().nullable(),
    overrideReason: z.string().nullable(),
    updatedAt: z.number().int().nonnegative(),
  }).strict(),
]);

export const groundedProvenanceSchema = z.object({
  version: z.literal(1),
  promptVersion: z.string().min(1).max(100),
  modelId: z.string().min(1).max(200),
  modelUsed: z.enum(['local', 'api']),
  companyId: z.string().min(1).max(256).optional(),
  target: groundedTargetSnapshotSchema,
  citations: z.array(groundedCitationSchema).max(10),
  evidence: z.array(groundedEvidenceSchema).max(10),
  suggestion: z.object({
    conclusion: groundedConclusionSchema,
    missingInformation: z.array(z.string().max(2000)).max(30),
    recommendedActions: z.array(z.string().max(2000)).max(30),
  }).strict(),
  generatedAt: z.number().int().nonnegative(),
  userAdoption: groundedUserAdoptionSchema.optional(),
  inputScope: z.object({
    candidateArticleIds: z.array(z.string().min(1).max(256)).max(10),
    evidenceIds: z.array(z.string().uuid()).max(10),
    externalProvider: z.boolean(),
  }).strict(),
}).strict();

export const groundedReasoningResultSchema = z.object({
  logId: z.string().uuid(),
  conclusion: groundedConclusionSchema,
  textRetrievalScore: z.number().finite().min(0).max(100),
  logicChain: z.array(z.string().max(4000)).max(30),
  missingInformation: z.array(z.string().max(2000)).max(30),
  recommendedActions: z.array(z.string().max(2000)).max(30),
  citations: z.array(groundedCitationSchema).max(10),
  evidence: z.array(groundedEvidenceSchema).max(10),
  requiresManualReview: z.literal(true),
  modelUsed: z.enum(['local', 'api']),
  modelId: z.string().min(1).max(200),
  generatedAt: z.number().int().nonnegative(),
  userAction: z.enum(['accepted', 'overridden', 'skipped']).nullable(),
}).strict();

export interface GroundingReportEvidence {
  id: string;
  articleId: string;
  regulationFileId: string;
  regulationName: string;
  articleNumber: string;
  sourceAnchor?: SourceAnchor;
  fileName: string;
  sha256: string;
  byteSize: number;
  note: string;
  createdAt: number;
}

export interface GroundingReportCitation {
  articleId: string;
  contentHash: string;
  regulationName: string;
  articleNumber: string;
  sourceAnchor?: SourceAnchor;
}

export interface GroundingReportSuggestion {
  logId: string;
  targetArticleId: string;
  targetRegulationName: string;
  targetArticleNumber: string;
  conclusion: boolean | null;
  citations: GroundingReportCitation[];
  evidenceIds: string[];
  missingInformation: string[];
  recommendedActions: string[];
  modelId: string;
  modelUsed: 'local' | 'api';
  generatedAt: number;
  userAction: 'accepted' | 'overridden' | 'skipped' | null;
}

export interface GroundingReportContext {
  evidence: GroundingReportEvidence[];
  suggestions: GroundingReportSuggestion[];
  omittedSuggestionCount?: number;
}

export type GroundedModelResponse = z.infer<typeof groundedModelResponseSchema>;
export type GroundedCitation = z.infer<typeof groundedCitationSchema>;
export type GroundedEvidence = z.infer<typeof groundedEvidenceSchema>;
export type GroundedProvenance = z.infer<typeof groundedProvenanceSchema>;
export type GroundedReasoningResult = z.infer<typeof groundedReasoningResultSchema>;
