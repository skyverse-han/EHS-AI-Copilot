pub trait LogSink: Send + Sync {
    fn info(&self, message: &str);
    fn warn(&self, message: &str);
}

pub struct SilentLog;

impl LogSink for SilentLog {
    fn info(&self, _message: &str) {}
    fn warn(&self, _message: &str) {}
}

/// 把已经去掉完整密钥的一行交给 `log` 门面。
pub struct LogCrateSink;

impl LogSink for LogCrateSink {
    fn info(&self, message: &str) {
        log::info!("{message}");
    }
    fn warn(&self, message: &str) {
        log::warn!("{message}");
    }
}
