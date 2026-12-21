use std::fmt;

/// String codes already used by the desktop app. Messages stay in Simplified Chinese.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    InvalidParams,
    ConfirmationRequired,
    FileNotFound,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidParams => "INVALID_PARAMS",
            Self::ConfirmationRequired => "CONFIRMATION_REQUIRED",
            Self::FileNotFound => "FILE_NOT_FOUND",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegulationError {
    pub code: ErrorCode,
    pub message: String,
}

impl RegulationError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::InvalidParams,
            message: message.into(),
        }
    }

    pub fn confirmation(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::ConfirmationRequired,
            message: message.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::FileNotFound,
            message: message.into(),
        }
    }
}

impl fmt::Display for RegulationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RegulationError {}

impl From<rusqlite::Error> for RegulationError {
    fn from(err: rusqlite::Error) -> Self {
        Self::invalid(format!("法规数据库操作失败：{err}"))
    }
}

pub(crate) fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}
