use std::sync::Mutex;

use vault_ai::{EmbeddingModel, LogSink, EMBEDDING_UNAVAILABLE_REASON, MODEL_UNAVAILABLE};

#[derive(Default)]
struct CaptureLog {
    warnings: Mutex<Vec<String>>,
}

impl LogSink for CaptureLog {
    fn info(&self, _message: &str) {}
    fn warn(&self, message: &str) {
        self.warnings.lock().unwrap().push(message.to_string());
    }
}

#[test]
fn existing_onnx_file_is_not_a_ready_embedding_model() {
    let path = std::env::temp_dir().join(format!("vault-ai-model-{}.onnx", std::process::id()));
    std::fs::write(&path, b"not a tokenizer").unwrap();
    let log = CaptureLog::default();
    let model = EmbeddingModel::init(&path, &log);
    assert!(!model.ready());
    let status = model.status();
    assert!(!status.ready);
    assert!(!status.embedding_available);
    assert!(status.reason.contains("tokenizer"));
    assert_eq!(status.reason, EMBEDDING_UNAVAILABLE_REASON);
    assert!(!log.warnings.lock().unwrap().is_empty());
    let _ = std::fs::remove_file(&path);
}

#[test]
fn missing_file_still_returns_model_unavailable() {
    let path = std::env::temp_dir().join(format!("vault-ai-missing-{}.onnx", std::process::id()));
    let log = CaptureLog::default();
    let model = EmbeddingModel::init(&path, &log);
    assert!(model.status().reason.contains("模型文件未找到"));
    assert!(model.status().reason.contains("tokenizer"));
    let embedding = model.get_embedding("消防安全").unwrap_err();
    let similarity = model
        .compute_similarity("消防安全", "防火检查")
        .unwrap_err();
    let batch = model
        .compute_batch_similarity("消防安全", &["防火检查"])
        .unwrap_err();
    assert_eq!(embedding.code, MODEL_UNAVAILABLE);
    assert_eq!(similarity.code, MODEL_UNAVAILABLE);
    assert_eq!(batch.code, MODEL_UNAVAILABLE);
}
