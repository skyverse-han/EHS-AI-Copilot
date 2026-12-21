use crate::keyword_ranking::rank_by_keyword;
use crate::types::RegulationArticle;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceReference {
    pub regulation_name: String,
    pub article_number: String,
    pub similarity: i64,
}

/// 离线检索结果。`conclusion` 固定为空，分数不构成合规结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReasoningResult {
    pub conclusion: Option<bool>,
    pub confidence: i64,
    pub logic_chain: Vec<String>,
    pub requires_manual_review: bool,
    pub source_reference: Option<SourceReference>,
}

pub struct ReasoningEngine;

impl ReasoningEngine {
    pub fn perform_reasoning(
        &self,
        target: &RegulationArticle,
        historical_articles: &[RegulationArticle],
    ) -> ReasoningResult {
        let ranked = rank_by_keyword(target, historical_articles);
        let Some(matched) = ranked.first() else {
            return ReasoningResult {
                conclusion: None,
                confidence: 0,
                logic_chain: vec![
                    "当前企业数据库中没有可用的已判定相似条款。".to_string(),
                    "离线关键词检索不能单独形成合规结论。".to_string(),
                ],
                requires_manual_review: true,
                source_reference: None,
            };
        };
        let regulation_name = matched
            .article
            .regulation_name
            .as_deref()
            .filter(|name| !name.is_empty())
            .unwrap_or("当前企业法规库");
        ReasoningResult {
            conclusion: None,
            confidence: 0,
            logic_chain: vec![
                format!(
                    "关键词检索找到候选条款 {}，文本相关度为 {}%。",
                    matched.article.article_number, matched.score
                ),
                "该相关度只表示文本重合，不是合规概率；候选条款不能证明本企业已落实要求。"
                    .to_string(),
            ],
            requires_manual_review: true,
            source_reference: Some(SourceReference {
                regulation_name: regulation_name.to_string(),
                article_number: matched.article.article_number.clone(),
                similarity: matched.score,
            }),
        }
    }
}
