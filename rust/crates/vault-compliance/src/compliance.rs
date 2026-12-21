/// 合规四态。统计只看这个状态；`is_compliant` 只是旧列投影。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssessmentStatus {
    Unassessed,
    Compliant,
    NonCompliant,
    NotApplicable,
}

impl AssessmentStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unassessed => "unassessed",
            Self::Compliant => "compliant",
            Self::NonCompliant => "non_compliant",
            Self::NotApplicable => "not_applicable",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "unassessed" => Some(Self::Unassessed),
            "compliant" => Some(Self::Compliant),
            "non_compliant" => Some(Self::NonCompliant),
            "not_applicable" => Some(Self::NotApplicable),
            _ => None,
        }
    }
}

/// 业务层看到的旧判定值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IsCompliant {
    True,
    False,
    Unassessed,
    NotApplicable,
}

/// 调用方可能同时带新字段和旧字段。空字符串视为没写。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LegacyCompliant {
    Bool(bool),
    Int(i64),
    NotApplicable,
    Null,
}

#[derive(Debug, Clone, Default)]
pub struct ComplianceArticleLike {
    pub assessment_status: Option<String>,
    pub is_compliant: Option<LegacyCompliant>,
    pub judgment_method: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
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

fn explicit_status(value: &Option<String>) -> Option<AssessmentStatus> {
    let text = value.as_deref().filter(|item| !item.is_empty())?;
    AssessmentStatus::parse(text)
}

/// 权威状态。显式四态优先，否则回退到旧列。
pub fn get_assessment_status(article: &ComplianceArticleLike) -> AssessmentStatus {
    if let Some(status) = explicit_status(&article.assessment_status) {
        return status;
    }
    let method = article.judgment_method.as_deref();
    if method == Some("not_applicable")
        || matches!(article.is_compliant, Some(LegacyCompliant::NotApplicable))
    {
        return AssessmentStatus::NotApplicable;
    }
    match article.is_compliant {
        Some(LegacyCompliant::Bool(true) | LegacyCompliant::Int(1)) => AssessmentStatus::Compliant,
        Some(LegacyCompliant::Bool(false) | LegacyCompliant::Int(0)) => {
            AssessmentStatus::NonCompliant
        }
        _ => AssessmentStatus::Unassessed,
    }
}

pub fn assessment_status_to_legacy_value(status: AssessmentStatus) -> Option<i64> {
    match status {
        AssessmentStatus::Compliant => Some(1),
        AssessmentStatus::NonCompliant => Some(0),
        AssessmentStatus::Unassessed | AssessmentStatus::NotApplicable => None,
    }
}

pub fn is_compliant_from_status(status: AssessmentStatus) -> IsCompliant {
    match status {
        AssessmentStatus::Compliant => IsCompliant::True,
        AssessmentStatus::NonCompliant => IsCompliant::False,
        AssessmentStatus::NotApplicable => IsCompliant::NotApplicable,
        AssessmentStatus::Unassessed => IsCompliant::Unassessed,
    }
}

/// 与 `mapIsCompliantFromDb` 相同：传入已解析的四态时直接采用。
pub fn map_is_compliant_from_db(
    db_value: Option<i64>,
    judgment_method: Option<&str>,
    assessment_status: Option<&str>,
) -> IsCompliant {
    match assessment_status {
        Some("not_applicable") => return IsCompliant::NotApplicable,
        Some("compliant") => return IsCompliant::True,
        Some("non_compliant") => return IsCompliant::False,
        Some("unassessed") => return IsCompliant::Unassessed,
        _ => {}
    }
    if db_value.is_none() {
        return IsCompliant::Unassessed;
    }
    if db_value == Some(1) {
        return IsCompliant::True;
    }
    if judgment_method == Some("not_applicable") {
        return IsCompliant::NotApplicable;
    }
    IsCompliant::False
}

pub fn calculate_compliance_stats(articles: &[ComplianceArticleLike]) -> ComplianceStats {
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
        // 来源标签本身不是完成的判定。未判定行即使标了 manual/auto 也不计入。
        if status != AssessmentStatus::Unassessed {
            match article.judgment_method.as_deref() {
                Some("auto") => stats.auto_judged += 1,
                Some("manual") => stats.manual_judged += 1,
                _ => {}
            }
        }
    }
    stats.compliance_rate = if stats.applicable > 0 {
        (stats.compliant as f64 / stats.applicable as f64) * 100.0
    } else {
        0.0
    };
    stats
}
