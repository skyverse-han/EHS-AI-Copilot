use std::path::{Path, PathBuf};

use crate::error::{ComplianceError, Result};

pub const EMBEDDING_UNAVAILABLE_REASON: &str =
    "本地向量推理不可用：当前项目没有经过验证的配套 tokenizer、模型输入映射和 pooling 实现；已改用离线关键词检索。";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingCapability {
    pub available: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelStatus {
    pub ready: bool,
    pub error: String,
    pub path: String,
    pub embedding_available: bool,
    pub reason: String,
}

/// 嵌入接口保持不可用。文件在不在都不生成向量。
#[derive(Debug, Clone)]
pub struct EmbeddingModel {
    pub path: PathBuf,
    error: String,
    pub warned: bool,
}

impl EmbeddingModel {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            error: EMBEDDING_UNAVAILABLE_REASON.to_string(),
            warned: false,
        }
    }

    pub fn init(&mut self) -> bool {
        self.error = if self.path.exists() {
            EMBEDDING_UNAVAILABLE_REASON.to_string()
        } else {
            format!(
                "模型文件未找到: {}。{EMBEDDING_UNAVAILABLE_REASON}",
                self.path.display()
            )
        };
        self.warned = true;
        false
    }

    pub fn capability(&self) -> EmbeddingCapability {
        EmbeddingCapability {
            available: false,
            reason: self.reason(),
        }
    }

    pub fn status(&self) -> ModelStatus {
        let reason = self.reason();
        ModelStatus {
            ready: false,
            error: reason.clone(),
            path: self.path.display().to_string(),
            embedding_available: false,
            reason,
        }
    }

    pub fn get_embedding(&self, _text: &str) -> Result<Vec<f32>> {
        Err(self.unavailable())
    }

    pub fn compute_similarity(&self, _left: &str, _right: &str) -> Result<f64> {
        Err(self.unavailable())
    }

    pub fn compute_batch_similarity(&self, _target: &str, _candidates: &[&str]) -> Result<Vec<f64>> {
        Err(self.unavailable())
    }

    fn reason(&self) -> String {
        if self.error.is_empty() {
            EMBEDDING_UNAVAILABLE_REASON.to_string()
        } else {
            self.error.clone()
        }
    }

    fn unavailable(&self) -> ComplianceError {
        ComplianceError::with_code("MODEL_UNAVAILABLE", self.reason())
    }
}

pub fn default_model_path(app_path: &Path) -> PathBuf {
    app_path.join("models").join("all-MiniLM-L6-v2").join("model.onnx")
}
