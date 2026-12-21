//! 报告、Excel、Vault Markdown 与备份 ZIP。
//! 评价计数只看条款的四态结论；AI 建议要等人工采纳写入结论后才进入统计。

pub mod backup;
pub mod compliance;
pub mod db;
pub mod excel;
pub mod path_security;
pub mod report;
pub mod types;
pub mod util;
pub mod vault;
mod zip_io;

pub use db::CURRENT_SCHEMA_VERSION;
