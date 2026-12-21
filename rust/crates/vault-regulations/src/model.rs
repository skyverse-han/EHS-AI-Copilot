use serde::{Deserialize, Serialize};

/// Legal effect recorded on a version member.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LegalStatus {
    Unknown,
    NotYetEffective,
    InForce,
    Superseded,
    Repealed,
}

impl LegalStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::NotYetEffective => "not_yet_effective",
            Self::InForce => "in_force",
            Self::Superseded => "superseded",
            Self::Repealed => "repealed",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Unknown => "未注明",
            Self::NotYetEffective => "尚未生效",
            Self::InForce => "有效",
            Self::Superseded => "已被替代",
            Self::Repealed => "已废止",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "unknown" => Self::Unknown,
            "not_yet_effective" => Self::NotYetEffective,
            "in_force" => Self::InForce,
            "superseded" => Self::Superseded,
            "repealed" => Self::Repealed,
            _ => return None,
        })
    }
}

/// How a file relates to the chosen as-of date.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Disposition {
    Recommended,
    Excluded,
    NeedsConfirmation,
}

impl Disposition {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Recommended => "recommended",
            Self::Excluded => "excluded",
            Self::NeedsConfirmation => "needs_confirmation",
        }
    }

    /// Phrases the scope dialog shows beside each file.
    pub fn label(self) -> &'static str {
        match self {
            Self::Recommended => "建议纳入",
            Self::Excluded => "建议排除",
            Self::NeedsConfirmation => "待确认",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Added,
    Removed,
    Changed,
    Ambiguous,
}

impl ChangeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Removed => "removed",
            Self::Changed => "changed",
            Self::Ambiguous => "ambiguous",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "added" => Self::Added,
            "removed" => Self::Removed,
            "changed" => Self::Changed,
            "ambiguous" => Self::Ambiguous,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStatus {
    Pending,
    Reviewed,
}

impl ReviewStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Reviewed => "reviewed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "pending" => Self::Pending,
            "reviewed" => Self::Reviewed,
            _ => return None,
        })
    }
}
