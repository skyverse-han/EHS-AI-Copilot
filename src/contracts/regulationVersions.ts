export const REGULATION_VERSION_CHANNELS = {
  overview: 'get-regulation-version-overview',
  link: 'link-regulation-versions',
  metadata: 'update-regulation-version-metadata',
  comparison: 'get-regulation-version-comparison',
  change: 'get-regulation-version-change',
  review: 'set-regulation-version-review',
} as const;

export const LEGAL_STATUSES = ['unknown', 'not_yet_effective', 'in_force', 'superseded', 'repealed'] as const;
export type RegulationLegalStatus = typeof LEGAL_STATUSES[number];

export const LEGAL_STATUS_LABELS: Record<RegulationLegalStatus, string> = {
  unknown: '未注明', not_yet_effective: '尚未生效', in_force: '有效', superseded: '已被替代', repealed: '已废止',
};

export interface RegulationVersionMetadata {
  seriesId: string;
  sequence: number;
  label: string;
  legalStatus: RegulationLegalStatus;
  expiresOn?: string;
  documentNumber?: string;
  jurisdiction?: string;
  isLatest: boolean;
}

export interface RegulationVersionFile {
  id: string;
  title: string;
  fileName: string;
  publishOrg?: string;
  publishDate?: string;
  effectiveDate?: string;
  sourceUrl?: string;
  version?: RegulationVersionMetadata;
}

export interface LinkRegulationVersionsInput {
  olderFileId: string;
  newerFileId: string;
  olderLabel?: string;
  newerLabel?: string;
}

export interface UpdateRegulationVersionMetadataInput {
  fileId: string;
  label: string;
  legalStatus: RegulationLegalStatus;
  expiresOn?: string;
  documentNumber?: string;
  jurisdiction?: string;
}

export interface RegulationVersionComparison {
  id: string;
  olderFileId: string;
  newerFileId: string;
  unchangedCount: number;
  changeCount: number;
  pendingCount: number;
  createdAt: number;
}

export type RegulationVersionChangeKind = 'added' | 'removed' | 'changed' | 'ambiguous';
export type RegulationVersionReviewStatus = 'pending' | 'reviewed';

export interface RegulationVersionChange {
  id: string;
  articleNumber: string;
  kind: RegulationVersionChangeKind;
  status: RegulationVersionReviewStatus;
  note: string;
  reviewedAt?: number;
  impactCount: number;
}

export interface RegulationVersionArticle {
  articleId: string;
  fileId: string;
  number: string;
  title: string;
  content: string;
  assessmentStatus: string;
}

export interface RegulationVersionImpact {
  kind: 'assessment' | 'reasoning' | 'risk' | 'measure' | 'inspection' | 'training';
  entityId: string;
  title: string;
  articleId: string;
}

export interface RegulationVersionChangeDetail {
  change: RegulationVersionChange;
  before: RegulationVersionArticle[];
  after: RegulationVersionArticle[];
  impacts: RegulationVersionImpact[];
}

export interface SetRegulationVersionReviewInput {
  changeId: string;
  status: RegulationVersionReviewStatus;
  note: string;
}

export interface RegulationVersionOverview {
  files: RegulationVersionFile[];
  comparisons: RegulationVersionComparison[];
}

export interface RegulationVersionComparisonDetail {
  comparison: RegulationVersionComparison;
  changes: RegulationVersionChange[];
}
