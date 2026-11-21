import { describe, expect, it } from 'vitest';
import { calculateComplianceStats, getAssessmentStatus } from './compliance';

describe('compliance domain mapping', () => {
  it('uses the four-state assessment as the source of statistics', () => {
    const stats = calculateComplianceStats([
      { assessmentStatus: 'compliant', judgmentMethod: 'manual' },
      { assessmentStatus: 'non_compliant', judgmentMethod: 'auto' },
      { assessmentStatus: 'not_applicable', judgmentMethod: 'pending_review' },
      { assessmentStatus: 'unassessed', judgmentMethod: 'pending_review' },
      { assessmentStatus: 'unassessed', judgmentMethod: 'manual' },
      { assessmentStatus: 'unassessed', judgmentMethod: 'auto' },
    ]);

    expect(stats).toEqual({
      total: 6,
      applicable: 5,
      compliant: 1,
      nonCompliant: 1,
      notApplicable: 1,
      unjudged: 3,
      autoJudged: 1,
      manualJudged: 1,
      complianceRate: 20,
    });
  });

  it('falls back to legacy fields for old rows', () => {
    expect(getAssessmentStatus({ is_compliant: 1 })).toBe('compliant');
    expect(getAssessmentStatus({ is_compliant: 0 })).toBe('non_compliant');
    expect(getAssessmentStatus({ judgment_method: 'not_applicable' })).toBe('not_applicable');
    expect(getAssessmentStatus({ is_compliant: null })).toBe('unassessed');
  });
});
