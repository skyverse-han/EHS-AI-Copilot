/** Runtime IPC contracts live in this strict module.  Zod is intentionally
 * imported here (rather than from renderer stores) so every future boundary
 * can validate the same shape. */
import { z } from 'zod';

export const companySessionSchema = z.object({
  companyId: z.string().nullable(),
  revision: z.number().int().nonnegative(),
});

export const sessionMetadataSchema = companySessionSchema.extend({
  __session: z.literal(true),
});

export const ipcResultSchema = <T extends z.ZodTypeAny>(data: T) => z.union([
  z.object({ success: z.literal(true), data }),
  z.object({
    success: z.literal(false),
    error: z.string(),
    code: z.string().optional(),
    details: z.unknown().optional(),
  }),
]);

export type ArticleAssessmentValue = boolean | null | 'not_applicable';
export type ArticleAssessmentMethod = 'manual' | 'auto';

const articleIdSchema = z.string().trim().min(1).max(256);
const articleAssessmentValueSchema: z.ZodType<ArticleAssessmentValue> = z.union([
  z.boolean(),
  z.null(),
  z.literal('not_applicable'),
]);
const articleAssessmentMethodSchema: z.ZodType<ArticleAssessmentMethod> = z.enum(['manual', 'auto']);

/** Runtime argument contracts shared by main IPC validation and renderer-facing types. */
export const updateArticleStatusArgsSchema = z.tuple([
  articleIdSchema,
  articleAssessmentValueSchema,
  articleAssessmentMethodSchema,
  z.number().finite().min(0).max(100).optional(),
]);

export const batchUpdateArticleStatusArgsSchema = z.tuple([
  z.array(articleIdSchema).max(5_000),
  articleAssessmentValueSchema,
  articleAssessmentMethodSchema,
]);

export type CompanySessionContract = z.infer<typeof companySessionSchema>;
export type SessionMetadataContract = z.infer<typeof sessionMetadataSchema>;
