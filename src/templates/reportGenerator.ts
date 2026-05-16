import { RegulationFile, RegulationArticle, EnterpriseInfo } from '../types';

// 转义 Markdown 特殊字符，防止注入
function escapeMarkdown(text: string): string {
  if (!text) return '';
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// 生成单法规合规报告
export function generateSingleRegulationReport(
  regulation: RegulationFile,
  articles: RegulationArticle[],
  enterpriseInfo: EnterpriseInfo
): string {
  const compliantArticles = articles.filter(a => a.isCompliant === true);
  const nonCompliantArticles = articles.filter(a => a.isCompliant === false);
  const unjudgedArticles = articles.filter(a => a.isCompliant === null);
  const autoJudgedArticles = articles.filter(a => a.judgmentMethod === 'auto');
  const manualJudgedArticles = articles.filter(a => a.judgmentMethod === 'manual');

  const complianceRate = (compliantArticles.length / articles.length) * 100;

  let markdown = `---
id: "${regulation.id}"
type: "single"
generatedTime: ${Date.now()}
---

# 合规体检报告

## 基本信息

| 项目 | 内容 |
|------|------|
| 法规名称 | ${escapeMarkdown(regulation.regulationName)} |
| 发布机构 | ${escapeMarkdown(regulation.publishOrg)} |
| 生效日期 | ${escapeMarkdown(regulation.effectiveDate)} |
| 评价企业 | ${escapeMarkdown(enterpriseInfo.name)} |
| 报告生成时间 | ${new Date().toISOString()} |

## 合规总览

| 指标 | 数值 |
|------|------|
| 总条款数 | ${articles.length} |
| ✅ 合规 | ${compliantArticles.length}（${complianceRate.toFixed(1)}%） |
| ❌ 不合规 | ${nonCompliantArticles.length}（${((nonCompliantArticles.length / articles.length) * 100).toFixed(1)}%） |
| ⏳ 未判定 | ${unjudgedArticles.length}（${((unjudgedArticles.length / articles.length) * 100).toFixed(1)}%） |
| 🤖 自动判定 | ${autoJudgedArticles.length}（${((autoJudgedArticles.length / articles.length) * 100).toFixed(1)}%） |
| 👤 人工判定 | ${manualJudgedArticles.length}（${((manualJudgedArticles.length / articles.length) * 100).toFixed(1)}%） |

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `## 不合规项汇总

`;
    nonCompliantArticles.forEach((article, index) => {
      markdown += `### ${index + 1}. ${escapeMarkdown(article.articleNumber)} - ${escapeMarkdown(article.title || '')}

`;
      markdown += `| 项目 | 内容 |
|------|------|
| 不合规情况 | ${escapeMarkdown(article.nonComplianceDetail?.description || '未填写')} |
| 整改措施 | ${escapeMarkdown(article.nonComplianceDetail?.remediationPlan || '未填写')} |
| 负责人 | ${escapeMarkdown(article.nonComplianceDetail?.responsiblePerson || '未填写')} |
| 完成时间 | ${escapeMarkdown(article.nonComplianceDetail?.deadline || '未填写')} |

`;
    });
  }

  markdown += `## 整改时间线

`;
  nonCompliantArticles.forEach((article, index) => {
    markdown += `- [ ] ${escapeMarkdown(article.nonComplianceDetail?.deadline || '未设置')}：${escapeMarkdown(article.articleNumber)}整改（${escapeMarkdown(article.nonComplianceDetail?.responsiblePerson || '未指定')}）
`;
  });

  return markdown;
}

// 生成企业整体合规报告
export function generateEnterpriseReport(
  regulations: RegulationFile[],
  articles: RegulationArticle[],
  enterpriseInfo: EnterpriseInfo
): string {
  const totalArticles = articles.length;
  const compliantArticles = articles.filter(a => a.isCompliant === true);
  const nonCompliantArticles = articles.filter(a => a.isCompliant === false);
  const unjudgedArticles = articles.filter(a => a.isCompliant === null);
  const autoJudgedArticles = articles.filter(a => a.judgmentMethod === 'auto');

  const avgComplianceRate = regulations.reduce((sum, reg) => sum + reg.complianceRate, 0) / regulations.length;

  let markdown = `---
id: "enterprise-${Date.now()}"
type: "enterprise"
generatedTime: ${Date.now()}
---

# 企业整体合规水平报告

## 企业信息
| 项目 | 内容 |
|------|------|
| 企业名称 | ${escapeMarkdown(enterpriseInfo.name)} |
| 所属行业 | ${escapeMarkdown(enterpriseInfo.industry)} |
| 评价法规数 | ${regulations.length} |
| 报告生成时间 | ${new Date().toISOString()} |

## 合规总览
| 指标 | 数值 |
|------|------|
| 已评价法规总数 | ${regulations.length} |
| 平均合规率 | ${avgComplianceRate.toFixed(1)}% |
| 总条款数 | ${totalArticles} |
| 合规条款 | ${compliantArticles.length} |
| 不合规条款 | ${nonCompliantArticles.length} |
| 待复核条款 | ${unjudgedArticles.length} |
| 自动判定占比 | ${((autoJudgedArticles.length / totalArticles) * 100).toFixed(1)}% |

## 各法规合规率
| 法规名称 | 合规率 | 合规/总数 | 趋势 |
|---------|--------|----------|------|
`;

  regulations.forEach(reg => {
    markdown += `| ${escapeMarkdown(reg.regulationName)} | ${reg.complianceRate.toFixed(1)}% | ${reg.compliantCount}/${reg.articleCount} | - |
`;
  });

  // 高频不合规项（模拟数据）
  markdown += `
## 高频不合规项（Top 5）
1. **数据安全管理**（出现 5 次）：未建立健全数据安全管理制度
2. **网络安全防护**（出现 3 次）：未采取必要的网络安全防护措施
3. **个人信息保护**（出现 2 次）：未依法保护个人信息
4. **应急处置**（出现 2 次）：未制定网络安全事件应急预案
5. **合规培训**（出现 1 次）：未开展网络安全合规培训

`;

  // 整改进度（模拟数据）
  markdown += `## 整改进度
- 已完成整改：${Math.floor(nonCompliantArticles.length * 0.3)} 项
- 进行中：${Math.floor(nonCompliantArticles.length * 0.5)} 项
- 未开始：${Math.floor(nonCompliantArticles.length * 0.2)} 项
- 逾期：0 项

`;

  // 推理引擎统计（模拟数据）
  markdown += `## 推理引擎统计
| 指标 | 数值 |
|------|------|
| 总推理次数 | ${articles.length} |
| 采纳率 | 85% |
| 覆盖率 | 90% |
| 平均置信度 | 82% |
`;

  return markdown;
}
