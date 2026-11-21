/**
 * Compliance state is deliberately independent from the way a judgement was
 * produced.  The database stores this value in assessment_status while the
 * legacy is_compliant column remains a compatibility projection.
 */
export type AssessmentStatus =
  | 'unassessed'
  | 'compliant'
  | 'non_compliant'
  | 'not_applicable';

export interface ComplianceArticleLike {
  assessmentStatus?: AssessmentStatus | string | null;
  assessment_status?: AssessmentStatus | string | null;
  isCompliant?: boolean | null | 'not_applicable';
  is_compliant?: number | boolean | null;
  judgmentMethod?: string | null;
  judgment_method?: string | null;
}

export interface ComplianceStats {
  total: number;
  applicable: number;
  compliant: number;
  nonCompliant: number;
  notApplicable: number;
  unjudged: number;
  autoJudged: number;
  manualJudged: number;
  complianceRate: number;
}

const VALID_STATUSES = new Set<AssessmentStatus>([
  'unassessed',
  'compliant',
  'non_compliant',
  'not_applicable',
]);

/** Resolve the authoritative state while accepting rows from old callers. */
export function getAssessmentStatus(article: ComplianceArticleLike): AssessmentStatus {
  const explicit = article.assessmentStatus || article.assessment_status;
  if (typeof explicit === 'string' && VALID_STATUSES.has(explicit as AssessmentStatus)) {
    return explicit as AssessmentStatus;
  }

  const method = article.judgmentMethod || article.judgment_method;
  if (method === 'not_applicable' || article.isCompliant === 'not_applicable') {
    return 'not_applicable';
  }
  if (article.isCompliant === true || article.is_compliant === true || article.is_compliant === 1) {
    return 'compliant';
  }
  if (article.isCompliant === false || article.is_compliant === false || article.is_compliant === 0) {
    return 'non_compliant';
  }
  return 'unassessed';
}

/** Convert the business state to the nullable legacy numeric projection. */
export function assessmentStatusToLegacyValue(status: AssessmentStatus): number | null {
  if (status === 'compliant') return 1;
  if (status === 'non_compliant') return 0;
  return null;
}

/** Calculate all compliance counters from one consistent state mapping. */
export function calculateComplianceStats(articles: ComplianceArticleLike[]): ComplianceStats {
  const stats: ComplianceStats = {
    total: articles.length,
    applicable: 0,
    compliant: 0,
    nonCompliant: 0,
    notApplicable: 0,
    unjudged: 0,
    autoJudged: 0,
    manualJudged: 0,
    complianceRate: 0,
  };

  for (const article of articles) {
    const status = getAssessmentStatus(article);
    if (status === 'compliant') {
      stats.compliant += 1;
      stats.applicable += 1;
    } else if (status === 'non_compliant') {
      stats.nonCompliant += 1;
      stats.applicable += 1;
    } else if (status === 'not_applicable') {
      stats.notApplicable += 1;
    } else {
      stats.unjudged += 1;
      stats.applicable += 1;
    }

    // A source label alone is not a completed judgement.  Older rows may
    // carry manual/auto while the four-state assessment is still unassessed.
    if (status !== 'unassessed') {
      const method = article.judgmentMethod || article.judgment_method;
      if (method === 'auto') stats.autoJudged += 1;
      if (method === 'manual') stats.manualJudged += 1;
    }
  }

  stats.complianceRate = stats.applicable > 0
    ? (stats.compliant / stats.applicable) * 100
    : 0;
  return stats;
}
