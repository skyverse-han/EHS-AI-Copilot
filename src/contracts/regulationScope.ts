import { z } from 'zod';
import { LEGAL_STATUSES, type RegulationLegalStatus } from './regulationVersions';
export const REGULATION_SCOPE_CHANNEL = 'preview-regulation-scope';
export interface RegulationScopeInput { asOf: string; fileIds: string[]; revision: string; reason?: string }
export interface RegulationScopeEntry {
  fileId: string; title: string; label?: string; seriesId?: string; effectiveDate?: string;
  expiresOn?: string; publishDate?: string; documentNumber?: string; jurisdiction?: string; legalStatus?: RegulationLegalStatus;
  disposition: 'recommended' | 'excluded' | 'needs_confirmation'; explanation: string;
}
export interface RegulationScopePreview { asOf: string; revision: string; entries: RegulationScopeEntry[] }
export interface RegulationScopeSnapshot { asOf: string; files: RegulationScopeEntry[]; reason?: string }
/** Validate calendar dates without converting account-local days through UTC. */
export function isRegulationScopeDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0); date.setFullYear(year, month - 1, day); date.setHours(12, 0, 0, 0);
  return year > 0 && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}
export const regulationScopeDateSchema = z.string().refine(isRegulationScopeDate, '日期应为有效的 YYYY-MM-DD');
export const regulationScopeEntrySchema = z.object({
  fileId: z.string().min(1), title: z.string(), label: z.string().optional(), seriesId: z.string().optional(),
  effectiveDate: z.string().optional(), expiresOn: z.string().optional(), jurisdiction: z.string().optional(),
  publishDate: z.string().optional(), documentNumber: z.string().optional(),
  legalStatus: z.enum(LEGAL_STATUSES).optional(),
  disposition: z.enum(['recommended', 'excluded', 'needs_confirmation']), explanation: z.string(),
});
export const regulationScopeSnapshotSchema = z.object({
  asOf: regulationScopeDateSchema, files: z.array(regulationScopeEntrySchema), reason: z.string().trim().max(1000).optional(),
});
export const regulationScopeInputSchema = z.object({
  asOf: regulationScopeDateSchema, fileIds: z.array(z.string().min(1)), revision: z.string().min(1), reason: z.string().trim().max(1000).optional(),
});
