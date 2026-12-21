//! 法规版本关联、元数据、差异、逐条复核，以及按基准日判断适用范围。
//!
//! 规则与 `src/db/regulationVersions.ts`、`src/db/regulationScope.ts` 一致。
//! 本 crate 不画界面，也不打开企业库；调用方传入已经打开的 schema 13 连接。

#![forbid(unsafe_code)]

mod date;
mod error;
mod model;
mod schema;
mod scope;
mod text;
mod versions;

pub use date::{is_regulation_scope_date, local_calendar_day};
pub use error::{ErrorCode, RegulationError};
pub use model::{ChangeKind, Disposition, LegalStatus, ReviewStatus};
pub use schema::migrate_regulation_versions;
pub use scope::{
    preview_regulation_scope, preview_regulation_scope_on, regulation_scope_needs_reason,
    resolve_regulation_scope, resolve_regulation_scope_on, RegulationScopeEntry,
    RegulationScopeInput, RegulationScopePreview, RegulationScopeSnapshot,
};
pub use versions::{
    get_regulation_version_change, get_regulation_version_comparison,
    get_regulation_version_metadata, get_regulation_version_overview, link_regulation_versions,
    set_regulation_version_review, update_regulation_version_metadata, LinkRegulationVersionsInput,
    RegulationVersionArticle, RegulationVersionChange, RegulationVersionChangeDetail,
    RegulationVersionComparison, RegulationVersionComparisonDetail, RegulationVersionFile,
    RegulationVersionImpact, RegulationVersionMetadata, RegulationVersionOverview,
    SetRegulationVersionReviewInput, UpdateRegulationVersionMetadataInput,
};

#[cfg(test)]
mod tests;
