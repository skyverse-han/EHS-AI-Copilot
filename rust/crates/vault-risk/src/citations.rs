use serde_json::json;

use crate::db::Data;
use crate::hashutil::canonical_hash;
use crate::types::{char_index, slice_chars, Article, CitationSnapshot, RiskCandidateCitation};

pub const MAX_CITATIONS: usize = 6;

const TERMS: &[&str] = &[
    "动火",
    "焊接",
    "切割",
    "受限空间",
    "有限空间",
    "吊装",
    "起重",
    "高处",
    "检修",
    "清洗",
    "临时用电",
    "电气",
    "电池",
    "带电",
    "装卸",
    "叉车",
    "运输",
    "粉尘",
    "化学品",
    "锅炉",
    "储罐",
    "压力容器",
    "消防",
    "泄漏",
    "爆炸",
    "机械",
    "喷涂",
    "应急",
];

pub fn article_fingerprint(article: &Article) -> serde_json::Value {
    json!({
        "id": article.id,
        "regulation_file_id": article.regulation_file_id,
        "article_number": article.article_number,
        "title": article.title,
        "content": article.content,
        "content_hash": article.content_hash,
        "regulation_name": article.regulation_name,
        "is_compliant": article.is_compliant,
        "assessment_status": article.assessment_status,
    })
}

pub fn activity_fingerprint(activity: &crate::types::Activity) -> serde_json::Value {
    json!({
        "id": activity.id,
        "company_id": activity.company_id,
        "name": activity.name,
        "activity_type": activity.activity_type,
        "status": activity.status,
        "sort_order": activity.sort_order,
        "source": activity.source,
        "created_at": activity.created_at,
        "updated_at": activity.updated_at,
    })
}

pub fn find_citations(
    data: &Data,
    name: &str,
    regulation_file_ids: Option<&[String]>,
) -> Vec<CitationSnapshot> {
    let trimmed = slice_chars(name.trim(), 0, 160);
    let mut queries = vec![trimmed];
    for term in TERMS
        .iter()
        .copied()
        .filter(|term| name.contains(term))
        .take(4)
    {
        queries.push(term.to_string());
    }
    let mut seen = Vec::new();
    let mut citations = Vec::new();
    for query in queries.into_iter().filter(|query| !query.is_empty()) {
        let mut hits = Vec::new();
        for article in &data.articles {
            if let Some(file_ids) = regulation_file_ids {
                if !file_ids.iter().any(|id| id == &article.regulation_file_id) {
                    continue;
                }
            }
            if article.content.contains(&query) {
                hits.push(article);
            }
        }
        hits.sort_by(|left, right| left.id.cmp(&right.id));
        hits.truncate(MAX_CITATIONS);
        for article in hits {
            if seen.iter().any(|id: &String| id == &article.id) || article.content.trim().is_empty()
            {
                continue;
            }
            let offset = char_index(&article.content, &query)
                .unwrap_or(0)
                .saturating_sub(80);
            let excerpt = slice_chars(&article.content, offset, offset + 280);
            citations.push(CitationSnapshot {
                citation: RiskCandidateCitation {
                    article_id: article.id.clone(),
                    regulation_name: slice_chars(&article.regulation_name, 0, 160),
                    article_number: slice_chars(&article.article_number, 0, 80),
                    excerpt,
                },
                hash: canonical_hash(&article_fingerprint(article)),
            });
            seen.push(article.id.clone());
            if citations.len() == MAX_CITATIONS {
                return citations;
            }
        }
    }
    citations
}
