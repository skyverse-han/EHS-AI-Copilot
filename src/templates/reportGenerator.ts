import { RegulationFile, RegulationArticle, EnterpriseInfo } from '../types';
import { calculateComplianceStats, getAssessmentStatus } from '../domain/compliance';
import type { GroundingReportContext } from '../contracts/grounding';

// 转义 Markdown 特殊字符，防止注入（仅转义管道符和尖括号，保留中文标点和emoji）
function escapeMarkdown(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function anchorText(anchor?: RegulationArticle['sourceAnchor']): string {
  if (!anchor) return '来源位置未记录';
  if (anchor.kind === 'pdf') return `PDF 第 ${anchor.pageStart}${anchor.pageEnd !== anchor.pageStart ? `-${anchor.pageEnd}` : ''} 页`;
  return `DOCX 第 ${anchor.paragraphStart}${anchor.paragraphEnd !== anchor.paragraphStart ? `-${anchor.paragraphEnd}` : ''} 段`;
}

function renderGroundingAppendix(context: GroundingReportContext | undefined, articles: RegulationArticle[]): string {
  const byId = new Map(articles.map(article => [article.id, article]));
  let text = '\n## 附录：来源、附件与AI建议追溯\n\n';
  text += '本附录记录法规条款和附件的来源标识。AI输出是候选建议，只有已标记为人工采纳的记录才进入最终评价；附件正文未由本报告生成流程读取。文本检索相关度用于来源查找，不代表合规概率。\n\n';
  text += '### 条款来源\n\n';
  for (const article of articles) {
    text += `- ${escapeMarkdown(article.articleNumber)}（ID: ${article.id}；${anchorText(article.sourceAnchor)}）\n`;
  }
  const evidence = context?.evidence || [];
  text += '\n### 证据附件\n\n';
  if (!evidence.length) text += '没有已登记的证据附件。\n';
  for (const item of evidence) {
    text += `- ${escapeMarkdown(item.regulationName)} ${escapeMarkdown(item.articleNumber)}（条款 ID: ${item.articleId}；Evidence ID: ${item.id}）— ${escapeMarkdown(item.fileName)}；SHA-256: ${item.sha256}；备注：${escapeMarkdown(item.note.replace(/\s+/g, ' ').trim() || '未填写')}\n`;
  }
  const suggestions = context?.suggestions || [];
  text += '\n### AI建议记录\n\n';
  if (!suggestions.length) text += '没有可读取的结构化AI建议记录。\n';
  for (const suggestion of suggestions) {
    const target = byId.get(suggestion.targetArticleId);
    const action = suggestion.userAction === 'accepted' ? '人工已采纳'
      : suggestion.userAction === 'overridden' ? '人工已覆盖'
        : suggestion.userAction === 'skipped' ? '人工已跳过' : '未处理，待人工复核';
    const conclusion = suggestion.conclusion === true ? '建议合规'
      : suggestion.conclusion === false ? '建议不合规' : '无结论';
    text += `- ${escapeMarkdown(suggestion.targetRegulationName)} ${escapeMarkdown(suggestion.targetArticleNumber)}（目标 ID: ${suggestion.targetArticleId}；日志 ID: ${suggestion.logId}）— ${conclusion}，${action}；模式 ${suggestion.modelUsed}/${escapeMarkdown(suggestion.modelId)}。\n`;
    if (suggestion.citations.length) text += `  - 引用：${suggestion.citations.map(c => `${escapeMarkdown(c.regulationName)} ${escapeMarkdown(c.articleNumber)}（ID: ${c.articleId}；SHA-256: ${c.contentHash}；${c.sourceAnchor ? anchorText(c.sourceAnchor as RegulationArticle['sourceAnchor']) : '来源位置未记录'}）`).join('；')}\n`;
    if (suggestion.evidenceIds.length) text += `  - 证据 ID：${suggestion.evidenceIds.join('、')}\n`;
    if (suggestion.missingInformation.length) text += `  - 缺失信息：${suggestion.missingInformation.map(item => escapeMarkdown(item.replace(/\s+/g, ' '))).join('；')}\n`;
    if (suggestion.recommendedActions.length) text += `  - 建议措施：${suggestion.recommendedActions.map(item => escapeMarkdown(item.replace(/\s+/g, ' '))).join('；')}\n`;
    if (target && getAssessmentStatus(target) === 'unassessed' && suggestion.userAction === null) text += '  - 当前最终评价仍为未判定。\n';
  }
  if (context?.omittedSuggestionCount) text += `\n另有 ${context.omittedSuggestionCount} 条较早的结构化建议未纳入本次报告。\n`;
  return text + '\n';
}

type ReportRemediations = Readonly<Record<string, ReadonlyArray<{ id: string; title: string; status: string }>>>;

// 报告结论只描述当前纳入条款的评价记录，不从比例推断风险等级。
function reportSummary(articles: RegulationArticle[]) {
  const stats = calculateComplianceStats(articles);
  const rate = stats.applicable ? `${stats.complianceRate.toFixed(1)}%` : 'N/A';
  const assessed = stats.total - stats.unjudged;
  const coverage = stats.total ? `${(assessed / stats.total * 100).toFixed(1)}%` : 'N/A';
  const conclusion = !stats.total ? '暂无条款数据，无法形成合规结论'
    : stats.notApplicable === stats.total ? '全部条款均不适用，无适用条款可评价'
    : stats.unjudged === stats.total ? '全部条款未判定，尚不能形成合规结论'
    : stats.nonCompliant ? `已确认 ${stats.nonCompliant} 项不合规，需跟进整改${stats.unjudged ? `；另有 ${stats.unjudged} 项未判定，需完成评价` : ''}`
    : stats.unjudged ? `尚有 ${stats.unjudged} 项未判定，需完成评价${stats.compliant ? '；已评价的适用条款记录为合规' : '；尚无适用条款的已完成评价'}`
    : '本次纳入且适用的条款评价记录均为合规';
  const metrics = `合规率：${rate}（合规 ${stats.compliant} 项 / 适用口径 ${stats.applicable} 项，分母包含未判定条款）；评价覆盖率：${coverage}（已评价 ${assessed} 项 / 总条款 ${stats.total} 项，已评价包含不涉及条款）。`;
  const actions = !stats.total ? '核对所选法规及其条款。'
    : stats.notApplicable === stats.total ? '可回查各条款不涉及的判定依据。'
    : [stats.nonCompliant > 0 && '跟进已确认不合规条款的整改和复查。',
      stats.unjudged > 0 && '为未判定条款补充资料并完成人工评价。'].filter(Boolean).join('');
  return { stats, rate, conclusion, metrics, actions };
}

function remediationText(articleId: string, remediations?: ReportRemediations): string {
  const orders = remediations?.[articleId] || [];
  const labels: Record<string, string> = { open: '待整改', in_progress: '整改中', pending_review: '待复查', closed: '已关闭' };
  return orders.length ? orders.map(order => `整改工单 ${escapeMarkdown(order.id)}：${escapeMarkdown(order.title)}（状态：${escapeMarkdown(labels[order.status] || order.status)}）`).join('；') : '待跟进：尚无关联整改工单';
}

// 生成单法规合规报告（专项合规性评价报告）
export function generateSingleRegulationReport(
  regulation: RegulationFile,
  articles: RegulationArticle[],
  enterpriseInfo: EnterpriseInfo,
  groundingContext?: GroundingReportContext,
  remediations?: ReportRemediations,
): string {
  const summary = reportSummary(articles);
  const stats = summary.stats;
  const nonCompliantArticles = articles.filter(a => getAssessmentStatus(a) === 'non_compliant');
  const unjudgedArticles = articles.filter(a => getAssessmentStatus(a) === 'unassessed');
  const applicableCount = stats.applicable;
  const dateStr = new Date().toLocaleDateString('zh-CN');
  const timeStr = new Date().toLocaleString('zh-CN');

  let markdown = `---
id: "${regulation.id}"
type: "single"
generatedTime: ${Date.now()}
---

# 关于《${escapeMarkdown(regulation.regulationName)}》的专项合规性评价报告

## 一、评价基本信息

| 项目 | 内容 |
|------|------|
| 评价对象 | ${escapeMarkdown(enterpriseInfo.name)}（${escapeMarkdown(enterpriseInfo.industry || '综合')}行业） |
| 报告生成日 | ${dateStr} |
| 评价法规 | ${escapeMarkdown(regulation.regulationName)} |
| 发布机构 | ${escapeMarkdown(regulation.publishOrg || '未标注')} |
| 生效日期 | ${escapeMarkdown(regulation.effectiveDate || '未标注')} |
| 评价目的 | 针对该法规进行逐条合规性比对，识别合规差距，制定整改计划 |
| 评价方法 | 法规条款人工对照；AI仅提供带来源的候选建议，最终状态由人工确认 |

## 二、法规核心义务拆解

本次评价共涉及 **${articles.length}** 项条款，拆解如下：

| 序号 | 关键法律条款及要求摘要 | 核心合规义务描述 | 合规判定 |
|------|----------------------|----------------|---------|
`;

  articles.forEach((article, idx) => {
    const state = getAssessmentStatus(article);
    const statusText = state === 'compliant' ? '合规'
      : state === 'non_compliant' ? '不合规'
        : state === 'not_applicable' ? '不涉及' : '未判定';
    const obligationDesc = article.title
      ? `${escapeMarkdown(article.articleNumber)}：${escapeMarkdown(article.title)}`
      : escapeMarkdown(article.articleNumber);
    const contentSummary = escapeMarkdown(article.content.slice(0, 80)) + (article.content.length > 80 ? '…' : '');
    markdown += `| ${idx + 1}（ID ${article.id}） | ${obligationDesc} | ${contentSummary} | ${statusText} |
`;
  });

  markdown += `
## 三、企业现状取证与匹配度分析

以下汇总条款的评价记录与依据。

| 义务序号 | 条款编号 | 判定结果 | 判定方式 | 判定依据/差距分析 |
|---------|---------|---------|---------|-----------------|
`;

  articles.forEach((article, idx) => {
    const state = getAssessmentStatus(article);
    const statusText = state === 'compliant' ? '符合'
      : state === 'non_compliant' ? '不符合'
        : state === 'not_applicable' ? '不涉及' : '待判定';
    const methodText = state === 'unassessed' ? '待判定'
      : state === 'not_applicable' ? '不涉及'
        : article.judgmentMethod === 'auto' ? '自动判定' : '人工判定';
    const basisText = state === 'non_compliant'
      ? escapeMarkdown(article.nonComplianceDetail?.description || '存在合规差距，详见整改清单')
      : article.reasoningResult
        ? `历史条款文本检索相关度 ${article.reasoningResult.similarity}%，不代表合规概率`
        : state === 'compliant' ? '评价记录为符合'
        : state === 'not_applicable' ? '评价记录为不涉及'
        : '尚未完成判定';
    markdown += `| 义务${idx + 1} | ${escapeMarkdown(article.articleNumber)}（ID ${article.id}） | ${statusText} | ${methodText} | ${basisText} |
`;
  });

  // 统计概览
  markdown += `
**匹配度统计：**
- 合规：${stats.compliant} 项；不合规：${stats.nonCompliant} 项；不涉及：${stats.notApplicable} 项；未判定：${stats.unjudged} 项。
- 自动判定：${stats.autoJudged} 项；人工判定：${stats.manualJudged} 项
- 综合合规率：**${summary.rate}**
- ${summary.metrics}

## 四、专项违规事件与监管反馈

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `当前评价记录有 **${nonCompliantArticles.length}** 项不合规条款（不等同于已核实的违规事件），具体如下：

`;
    nonCompliantArticles.forEach((article, idx) => {
      markdown += `${idx + 1}. **${escapeMarkdown(article.articleNumber)}**${article.title ? `（${escapeMarkdown(article.title)}）` : ''}
   - 不合规情况：${escapeMarkdown(article.nonComplianceDetail?.description || '未填写具体不合规情况')}
   - 风险等级：${article.nonComplianceDetail?.description ? '需评估' : '待确认'}

`;
    });
    markdown += `**监管反馈记录：** 请根据实际情况补充历史监管通知、指导意见、处罚或约谈记录。

`;
  } else {
    markdown += `当前记录中没有已确认的不合规条款；本报告不据此判定是否发生违规事件。

`;
  }

  markdown += `## 五、整改闭环清单

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `针对"不符合"的差距项制定整改计划如下：

| 对应义务序号 | 整改事项简述 | 具体整改措施与交付物 | 责任人角色/岗位 | 计划完成时限 | 验收标准与方式 |
|------------|------------|-------------------|---------------|------------|--------------|
`;
    nonCompliantArticles.forEach((article, idx) => {
      const articleIdx = articles.indexOf(article) + 1;
      const detail = article.nonComplianceDetail;
      markdown += `| 义务${articleIdx} | ${escapeMarkdown(detail?.description || article.articleNumber + '合规整改')}；${remediationText(article.id, remediations)} | ${escapeMarkdown(detail?.remediationPlan || '待制定具体整改措施')} | ${escapeMarkdown(detail?.responsiblePerson || '待指定')} | ${escapeMarkdown(detail?.deadline || '待确定')} | 待根据实际整改要求确定 |
`;
    });
  } else {
    markdown += `${summary.conclusion}。整改需求以已确认的问题及后续评价为准。

`;
  }

  markdown += `
## 六、体系融合与长效机制建议

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `**制度融合：**
- 建议将本法规的合规要求融入企业现行管理制度体系，修订涉及不合规条款的相关制度文件
- 建立法规更新跟踪机制，确保制度文件随法规修订及时更新

**流程优化：**
- 在相关业务流程中增加合规审核节点，确保关键合规要求有审批把关
- 对涉及不合规条款的业务环节增加强制校验和自动预警功能

**技术保障：**
- 通过信息化系统固化合规要求，减少人为疏忽导致的合规风险
- 利用AI辅助合规监测工具，实现法规变更的自动识别与风险预警

**能力建设：**
- 对涉及不合规条款的责任部门开展专项合规培训
- 建立定期合规考核机制，将合规要求纳入岗位绩效评估

`;
  } else {
    markdown += `${summary.conclusion}。建议：
- 持续加强合规意识培训，定期开展合规自查
- 建立法规更新跟踪机制，及时响应法规变化
- 定期开展合规演练，提升应急处置能力

`;
  }

  markdown += `## 七、评价结论与签批

### 评价结论

本次针对《${escapeMarkdown(regulation.regulationName)}》的专项合规性评价，覆盖 **${articles.length}** 项条款，其中适用条款 **${applicableCount}** 项。

**总体结论：${summary.conclusion}**

${summary.metrics}

${summary.actions}

### 签批栏

| 角色 | 签名 | 日期 |
|------|------|------|
| 评价人 | | ${dateStr} |
| 业务确认人 | | |
| 批准人 | | |

---

*本报告由 ComplianceVault 合规管理系统自动生成*
*报告生成时间：${timeStr}*
`;

  if (unjudgedArticles.length) markdown += `\n## 待评价清单\n\n${unjudgedArticles.map(article => `- ${escapeMarkdown(article.articleNumber)}（ID ${article.id}）：补充资料并完成人工评价`).join('\n')}\n`;
  return markdown + renderGroundingAppendix(groundingContext, articles);
}

// 生成企业整体合规报告
export function generateEnterpriseReport(
  regulations: RegulationFile[],
  articles: RegulationArticle[],
  enterpriseInfo: EnterpriseInfo,
  groundingContext?: GroundingReportContext,
  remediations?: ReportRemediations,
): string {
  const summary = reportSummary(articles);
  const stats = summary.stats;
  const totalArticles = stats.total;
  const nonCompliantArticles = articles.filter(a => getAssessmentStatus(a) === 'non_compliant');
  const unjudgedArticles = articles.filter(a => getAssessmentStatus(a) === 'unassessed');
  const applicableCount = stats.applicable;
  const dateStr = new Date().toLocaleDateString('zh-CN');
  const timeStr = new Date().toLocaleString('zh-CN');

  // 按分类分组法规
  const categoryMap = new Map<string, RegulationFile[]>();
  const articlesByFile = new Map<string, RegulationArticle[]>();
  for (const article of articles) {
    const list = articlesByFile.get(article.regulationFileId) || [];
    list.push(article);
    articlesByFile.set(article.regulationFileId, list);
  }
  regulations.forEach(reg => {
    const cat = reg.categoryName || '未分类';
    const list = categoryMap.get(cat) || [];
    list.push(reg);
    categoryMap.set(cat, list);
  });

  let markdown = `---
id: "enterprise-${Date.now()}"
type: "enterprise"
generatedTime: ${Date.now()}
---

# 企业整体合规风险与合规性评价报告

## 一、评价综述

**评价目的：** 本次评价汇总${escapeMarkdown(enterpriseInfo.name)}所选法规文件的合规记录，识别合规差距，为持续改进提供依据。

**评价范围：**
- **组织范围：** ${escapeMarkdown(enterpriseInfo.name)}（${escapeMarkdown(enterpriseInfo.industry)}行业）
- **业务领域：** 涵盖已上传的 ${regulations.length} 部法规文件所涉及的全部业务领域
- **评价方法：** 法规条款人工对照；AI仅提供带来源的候选建议，最终状态由人工确认

## 二、适用法律义务识别与更新

**本次评价范围：** 共纳入 **${regulations.length}** 份法规文件，涉及条款 **${totalArticles}** 项。

| 法规名称 | 发布机构 | 生效日期 | 条款数 | 合规率 |
|---------|---------|---------|-------|-------|
`;

  regulations.forEach(reg => {
    const regArticles = articlesByFile.get(reg.id) || [];
    const regSummary = reportSummary(regArticles);
    markdown += `| ${escapeMarkdown(reg.regulationName)} | ${escapeMarkdown(reg.publishOrg || '-')} | ${escapeMarkdown(reg.effectiveDate || '-')} | ${regArticles.length} | ${regSummary.rate} |
`;
  });

  markdown += `
**评价进度：** ${summary.metrics} ${summary.conclusion}。

## 三、分领域合规评价结果

| 业务领域 | 主要适用法规 | 合规状态 | 主要发现/风险描述 | 整改/控制措施 |
|---------|-----------|--------|----------------|------------|
`;

  categoryMap.forEach((regs, category) => {
    const catArticles = regs.flatMap(r => articlesByFile.get(r.id) || []);
    const catSummary = reportSummary(catArticles);
    const status = catSummary.conclusion;
    const mainFindings = catSummary.metrics;
    const measures = catSummary.actions || '—';
    markdown += `| ${escapeMarkdown(category)} | ${regs.map(r => escapeMarkdown(r.regulationName)).join('、')} | ${status} | ${mainFindings} | ${measures} |
`;
  });

  markdown += `
## 四、重点违规事件与监管交互通报

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `**不合规记录：** 当前有 **${nonCompliantArticles.length}** 项不合规条款，不等同于已核实的违规事件。

`;
    nonCompliantArticles.slice(0, 10).forEach((article, idx) => {
      const reg = regulations.find(r => r.id === article.regulationFileId);
      markdown += `${idx + 1}. **${escapeMarkdown(article.articleNumber)}**（${escapeMarkdown(reg?.regulationName || '未知法规')}）
   - 不合规情况：${escapeMarkdown(article.nonComplianceDetail?.description || '未填写')}
   - ${remediationText(article.id, remediations)}
   - 整改措施：${escapeMarkdown(article.nonComplianceDetail?.remediationPlan || '待制定')}
   - 责任人：${escapeMarkdown(article.nonComplianceDetail?.responsiblePerson || '待指定')}
   - 整改期限：${escapeMarkdown(article.nonComplianceDetail?.deadline || '待确定')}
`;
    });
    if (nonCompliantArticles.length > 10) {
      markdown += `\n（仅展示前10项，共 ${nonCompliantArticles.length} 项不合规条款）
`;
    }
  } else {
    markdown += `当前记录中没有已确认的不合规条款；本报告不据此判定是否发生违规事件。
`;
  }

  markdown += `
## 五、改进与提升计划

`;

  if (nonCompliantArticles.length > 0) {
    markdown += `**制度修订：** 针对 ${nonCompliantArticles.length} 项不合规条款，需修订或新建相关管理制度，确保合规要求落地。

**培训与文化：** 建议开展专项合规培训，重点覆盖不合规条款涉及的业务领域。

**整改计划与工单：**

`;
    nonCompliantArticles.forEach(article => {
      markdown += `- ${escapeMarkdown(article.nonComplianceDetail?.deadline || '待定')}：${escapeMarkdown(article.articleNumber)}整改（${escapeMarkdown(article.nonComplianceDetail?.responsiblePerson || '待指定')}）；${remediationText(article.id, remediations)}
`;
    });
  } else {
    markdown += `${summary.conclusion}。
`;
  }
  if (summary.actions) markdown += `\n${summary.actions}\n`;

  markdown += `
## 六、整体结论

本次评价覆盖 **${regulations.length}** 部法规、**${totalArticles}** 项条款，整体合规率为 **${summary.rate}**。

${summary.metrics}

`;

  markdown += `${summary.conclusion}。`;

  markdown += `

## 七、审批与签署

| 角色 | 签名 | 日期 |
|------|------|------|
| 编制人 | | ${dateStr} |
| 合规负责人 | | |
| 企业负责人 | | |

---

*本报告由 ComplianceVault 合规管理系统自动生成*
*生成时间：${timeStr}*
`;

  markdown += `\n## 统计口径\n\n- 合规：${stats.compliant} 项；不合规：${stats.nonCompliant} 项；不涉及：${stats.notApplicable} 项；未判定：${stats.unjudged} 项。\n- 自动判定：${stats.autoJudged} 项；人工判定：${stats.manualJudged} 项（只统计已完成四态评价的条款）。\n- 综合合规率：${summary.rate}。\n- ${summary.metrics}\n`;
  if (unjudgedArticles.length) markdown += `\n## 待评价清单\n\n${unjudgedArticles.map(article => `- ${escapeMarkdown(article.articleNumber)}（ID ${article.id}）：补充资料并完成人工评价`).join('\n')}\n`;
  return markdown + renderGroundingAppendix(groundingContext, articles);
}
