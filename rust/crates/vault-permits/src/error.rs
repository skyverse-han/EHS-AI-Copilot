use std::fmt;

/// 业务错误沿用现有中文句子。参数形状不对时带上 `INVALID_PARAMS`，不另造数字错误码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermitError {
    pub message: String,
    pub code: Option<&'static str>,
}

impl PermitError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some("INVALID_PARAMS"),
        }
    }

    pub fn feature_unavailable(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some("FEATURE_UNAVAILABLE"),
        }
    }

    pub fn code(&self) -> Option<&'static str> {
        self.code
    }
}

impl fmt::Display for PermitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for PermitError {}
