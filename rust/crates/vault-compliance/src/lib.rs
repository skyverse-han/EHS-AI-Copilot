//! 法规合规核心。
//!
//! 只包含四态、条款、全文检索、关键词相关度和推理日志。
//! 关键词分数表示文本重合。离线推理不产生合规结论。嵌入保持不可用。
//! 企业库由 `vault-db` 打开。这个 crate 不另建一套表。

mod articles;
mod classifier;
mod compliance;
mod db;
mod embedding;
mod error;
mod evidence;
mod keyword_ranking;
mod reasoning;
mod reasoning_generate;
mod reasoning_logs;
mod regulation_files;
mod search;
mod types;

#[cfg(test)]
mod behavior_tests;

pub use articles::{
    batch_insert_articles, batch_update_article_status, batch_update_articles, get_all_judged_articles,
    get_article_by_id, get_articles_by_regulation_id, insert_article, update_article_content,
    update_article_non_compliance, update_article_note, update_article_reasoning, update_article_status,
};
pub use compliance::{
    assessment_status_to_legacy_value, calculate_compliance_stats, get_assessment_status,
    is_compliant_from_status, map_is_compliant_from_db, AssessmentStatus, ComplianceArticleLike,
    ComplianceStats, IsCompliant, LegacyCompliant,
};
pub use classifier::{
    classify_regulation, load_classification_categories, ClassificationCategory, ClassificationResult,
};
pub use db::{init_database, CompanyProfile, VaultDb, CURRENT_SCHEMA_VERSION};
pub use embedding::{
    default_model_path, EmbeddingCapability, EmbeddingModel, ModelStatus, EMBEDDING_UNAVAILABLE_REASON,
};
pub use error::{ComplianceError, Result};
pub use evidence::{
    add_article_evidence, delete_article_evidence, list_article_evidence, ArticleEvidence,
    NewArticleEvidence,
};
pub use keyword_ranking::{extract_terms, rank_by_keyword, KeywordRankedArticle};
pub use reasoning::{ReasoningEngine, ReasoningResult, SourceReference};
pub use reasoning_generate::{
    generate_reasoning_suggestion, GenerateReasoningInput, GeneratedReasoning,
    GROUNDED_PROMPT_VERSION,
};
pub use reasoning_logs::{
    adopt_reasoning_suggestion, get_all_reasoning_logs, get_reasoning_log_by_id,
    get_reasoning_logs_by_article, insert_reasoning_log, save_reasoning_log,
    skip_reasoning_suggestion, update_reasoning_log_action,
};
pub use regulation_files::{
    delete_regulation_file, delete_regulation_files, insert_regulation_file, update_regulation_file,
    update_regulation_stats, RegulationFile, RegulationMetadataUpdate,
};
pub use search::{
    parse_search_articles_options, rebuild_article_search_index, refresh_article_search_index,
    refresh_search_index_for_regulation, remove_articles_from_search_index, search_articles,
    SearchArticleResult, SearchArticlesOptions, SearchArticlesPage,
};
pub use types::{
    ArticleReasoning, ArticleStatusUpdate, JudgmentMethod, MatchedArticle, NonComplianceDetail,
    ReasoningLog, RegulationArticle,
};
