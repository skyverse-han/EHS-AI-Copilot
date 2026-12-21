//! 安全培训作业、按法规范围收集依据、章节修订，以及 PPTX 加题库压缩包。
//! 界面不在这个 crate 里。法规检索和适用范围由 [`TrainingCatalog`] 提供。

mod error;
mod export;
mod jobs;
mod jsutil;
mod prompts;
mod service;
mod sqlite;
mod text;
mod types;
mod validate;

pub use error::{ErrorCode, TrainingError};
pub use export::generate_training_package;
pub use jobs::{
    apply_chapter_save, apply_job_patch, can_run_stage, collect_keywords, collect_training_sources,
    content_hash, next_training_stage, read_source_snapshot, resolve_requested_source, ChapterSave,
    TrainingCatalog,
};
pub use prompts::{
    build_stage1_prompt, build_stage3_prompt, build_stage4_prompt, build_stage5_quiz_prompt,
};
pub use service::{TrainingModel, TrainingService};
pub use sqlite::TrainingDb;
pub use types::*;
pub use validate::{
    chapter_from_json, normalize_export_chapters, normalize_export_outline, parse_training_output,
    stage3_from_json, validate_outline, validate_quiz, validate_stage1,
};
