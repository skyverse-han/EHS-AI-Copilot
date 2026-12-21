use crate::types::{AssessmentStatus, LegacyCompliant, RegulationArticle};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ComplianceStats {
    pub total: i64,
    pub applicable: i64,
    pub compliant: i64,
    pub non_compliant: i64,
    pub not_applicable: i64,
    pub unjudged: i64,
    pub auto_judged: i64,
    pub manual_judged: i64,
    pub compliance_rate: f64,
}

pub fn get_assessment_status(article: &RegulationArticle) -> AssessmentStatus {
    if let Some(explicit) = article.assessment_status.as_deref() {
        if let Some(status) = AssessmentStatus::parse(explicit) {
            return status;
        }
    }
    if article.judgment_method.as_deref() == Some("not_applicable")
        || article.is_compliant == LegacyCompliant::NotApplicable
    {
        return AssessmentStatus::NotApplicable;
    }
    match article.is_compliant {
        LegacyCompliant::Yes => AssessmentStatus::Compliant,
        LegacyCompliant::No => AssessmentStatus::NonCompliant,
        LegacyCompliant::NotApplicable | LegacyCompliant::Unset => AssessmentStatus::Unassessed,
    }
}

/// Counters follow stored four-state assessments.
/// A reasoning-log suggestion is not an assessment: only a human acceptance
/// writes `assessment_status` (and forces `judgment_method = manual`).
pub fn calculate_compliance_stats(articles: &[RegulationArticle]) -> ComplianceStats {
    let mut stats = ComplianceStats {
        total: articles.len() as i64,
        applicable: 0,
        compliant: 0,
        non_compliant: 0,
        not_applicable: 0,
        unjudged: 0,
        auto_judged: 0,
        manual_judged: 0,
        compliance_rate: 0.0,
    };
    for article in articles {
        let status = get_assessment_status(article);
        match status {
            AssessmentStatus::Compliant => {
                stats.compliant += 1;
                stats.applicable += 1;
            }
            AssessmentStatus::NonCompliant => {
                stats.non_compliant += 1;
                stats.applicable += 1;
            }
            AssessmentStatus::NotApplicable => stats.not_applicable += 1,
            AssessmentStatus::Unassessed => {
                stats.unjudged += 1;
                stats.applicable += 1;
            }
        }
        if status != AssessmentStatus::Unassessed {
            match article.judgment_method.as_deref() {
                Some("auto") => stats.auto_judged += 1,
                Some("manual") => stats.manual_judged += 1,
                _ => {}
            }
        }
    }
    if stats.applicable > 0 {
        stats.compliance_rate = (stats.compliant as f64 / stats.applicable as f64) * 100.0;
    }
    stats
}

pub fn legacy_value(status: AssessmentStatus) -> Option<i64> {
    match status {
        AssessmentStatus::Compliant => Some(1),
        AssessmentStatus::NonCompliant => Some(0),
        AssessmentStatus::NotApplicable | AssessmentStatus::Unassessed => None,
    }
}

/// Suggestions contribute to the evaluation only after a person accepts them.
/// Unaccepted, skipped, and overridden records stay in the appendix.
pub fn suggestion_counts_in_evaluation(user_action: Option<&str>) -> bool {
    user_action == Some("accepted")
}
