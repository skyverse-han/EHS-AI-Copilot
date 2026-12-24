use std::path::PathBuf;

use crate::log_sink::LogSink;

pub const MODEL_UNAVAILABLE: &str = "MODEL_UNAVAILABLE";

pub const EMBEDDING_UNAVAILABLE_REASON: &str =
    "本地向量推理不可用：当前项目没有经过验证的配套 tokenizer、模型输入映射和 pooling 实现；已改用离线关键词检索。";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelStatus {
    pub ready: bool,
    pub error: String,
    pub path: String,
    pub embedding_available: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for ModelError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ModelError {}

/// 本地向量始终不可用。有模型文件也不代表可以做嵌入。
#[derive(Debug, Clone)]
pub struct EmbeddingModel {
    path: PathBuf,
    error: String,
}

impl EmbeddingModel {
    pub fn init(model_path: impl Into<PathBuf>, log: &dyn LogSink) -> Self {
        let path = model_path.into();
        let error = match std::fs::metadata(&path) {
            Ok(_) => EMBEDDING_UNAVAILABLE_REASON.to_string(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                format!(
                    "模型文件未找到: {}。{EMBEDDING_UNAVAILABLE_REASON}",
                    path.display()
                )
            }
            Err(error) => {
                format!("模型状态检查失败: {error}。{EMBEDDING_UNAVAILABLE_REASON}")
            }
        };
        log.warn(&error);
        Self { path, error }
    }

    pub fn ready(&self) -> bool {
        false
    }

    pub fn status(&self) -> ModelStatus {
        ModelStatus {
            ready: false,
            error: self.error.clone(),
            path: self.path.display().to_string(),
            embedding_available: false,
            reason: self.error.clone(),
        }
    }

    pub fn get_embedding(&self, _text: &str) -> Result<Vec<f32>, ModelError> {
        Err(self.unavailable())
    }

    pub fn compute_similarity(&self, _left: &str, _right: &str) -> Result<f32, ModelError> {
        Err(self.unavailable())
    }

    pub fn compute_batch_similarity(
        &self,
        _target: &str,
        _candidates: &[&str],
    ) -> Result<Vec<f32>, ModelError> {
        Err(self.unavailable())
    }

    fn unavailable(&self) -> ModelError {
        ModelError {
            code: MODEL_UNAVAILABLE,
            message: self.error.clone(),
        }
    }
}
