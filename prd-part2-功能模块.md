# ComplianceVault 开发需求文档 v4.0 — Part 2：功能模块

> 本文档为三份拆分文档之一。完整文档共三部分：
> - Part 1：项目概述、技术栈、数据流、数据模型、数据库设计
> - Part 2（本文）：法规解析、合规评价、报告生成、推理引擎、数据沉淀
> - Part 3：UI/UX 设计规范、开发指引
>
> 跨文档引用说明：
> - 本文依赖 Part 1 的第五章数据模型（RegulationFile、RegulationArticle、ReasoningLog 等）
> - 本文依赖 Part 1 的第七章 SQLite 表结构（regulation_files、articles、reasoning_logs 等）
> - 推理引擎的判定结果通过 Zustand store 传递给 Part 3 的 UI 组件
> - 条款表格的行内状态选择器（Part 3 九.C）调用本文 8.2 的判定逻辑

---

## 八、各功能模块详细需求

### 8.1 模块 1：法规文件智能解析

#### 8.1.1 文件上传与解析

用户上传 PDF/Word 法规文件，系统本地解析并自动提取元数据和条款结构。

**元数据自动提取规则**：

```typescript
interface ExtractedMetadata {
  regulationName: string;    // 优先级：文件首行 > 文件名（去掉扩展名）
  publishOrg: string;        // 正则匹配："（.*人民代表大会常务委员会）"、"（.*国务院）"、"（.*部）"
  publishDate: string;       // 正则匹配："XXXX年XX月XX日"、"XXXX年XX月"、"通过日期：XXXX-XX-XX"
  effectiveDate: string;     // 正则匹配："施行日期"、"生效日期"、"自XXXX年XX月XX日起"
}

function extractMetadata(fullText: string, fileName: string): ExtractedMetadata {
  // 法规名称：取第一行非空文本，或文件名
  const firstLine = fullText.split('\n').find(l => l.trim().length > 0)?.trim() || '';
  const regulationName = firstLine.replace(/^#+\s*/, '') || fileName.replace(/\.(pdf|docx)$/i, '');

  // 发布机构
  const orgPatterns = [
    /（([^）]*人民代表大会常务委员会[^）]*)）/,
    /（([^）]*国务院[^）]*)）/,
    /（([^）]*部[^）]*令[^）]*)）/,
    /（([^）]*部[^）]*)）/,
  ];
  let publishOrg = '';
  for (const p of orgPatterns) {
    const m = fullText.match(p);
    if (m) { publishOrg = m[1]; break; }
  }

  // 发布日期
  const datePatterns = [
    /(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /通过日期[：:]\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let publishDate = '';
  for (const p of datePatterns) {
    const m = fullText.match(p);
    if (m) { publishDate = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`; break; }
  }

  // 生效日期
  const effectivePatterns = [
    /(?:施行|生效)[日期：]*[自从]*\s*(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /(?:施行|生效)[日期：]*\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ];
  let effectiveDate = '';
  for (const p of effectivePatterns) {
    const m = fullText.match(p);
    if (m) { effectiveDate = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`; break; }
  }

  return { regulationName, publishOrg, publishDate, effectiveDate };
}
```

**解析完成后**：自动提取元数据供用户确认/编辑 → 生成 Markdown 存入 `regulations/` → 元数据索引存入 SQLite → 跳转条款列表。

#### 8.1.2 条款自动识别

与 v1.0 相同（正则匹配 + 段落降级），识别结果以 Markdown 格式存储。

---

### 8.2 模块 2：合规评价工作流

#### 8.2.1 逐条合规勾选

与 v1.0 基本一致，新增字段：
- **判定方式标签**：显示"🤖 自动判定"或"👤 人工判定"
- **置信度指示器**：自动判定时显示置信度百分比和颜色条
- **推理依据折叠面板**：点击展开查看推理链路

#### 8.2.2 智能推理面板

自动推理时在条款卡片内显示：

```
┌─ 🤖 智能推理 ──────────────────────────────────────┐
│                                                       │
│  推理模式：本地语义模型（all-MiniLM-L6-v2）          │
│  置信度：92%  ████████████████░░░  (高)              │
│                                                       │
│  📋 推理依据：                                        │
│  ┌───────────────────────────────────────────────┐   │
│  │ Step 1: 语义检索                               │   │
│  │   匹配到《数据安全法》第二十四条（相似度 89%） │   │
│  │   该条款已判定为 ✅ 合规                      │   │
│  │                                                │   │
│  │ Step 2: 逻辑推理                               │   │
│  │   对比分析：                                    │   │
│  │   • 历史条款要求：建立健全全流程数据安全管理制度│   │
│  │   • 本条款要求：制定网络安全事件应急预案        │   │
│  │   • 判断：历史条款要求更全面更严格              │   │
│  │   • 推导：企业已满足更严格要求 → 本条款合规    │   │
│  │                                                │   │
│  │ Step 3: 结论                                   │   │
│  │   ✅ 推荐判定为合规（置信度 92%）              │   │
│  └───────────────────────────────────────────────┘   │
│                                                       │
│  来源条款：《数据安全法》第二十四条                    │
│  [查看原文 →]                                         │
│                                                       │
│  [✅ 采纳此判定]  [✏️ 修改判定]  [⏭️ 跳过，人工处理]  │
└───────────────────────────────────────────────────────┘
```

#### 8.2.3 容错与人工复核

**触发"建议人工复核"的条件**：
- 置信度 < 50%
- 未找到相似度 > 50% 的历史条款
- 条款包含模糊词（"视情况""适当""合理"等）
- 条款涉及行业特例或企业特定场景

**人工复核 UI**：
```
┌─ ⚠️ 建议人工复核 ───────────────────────────────────┐
│                                                       │
│  置信度：38%  ██████░░░░░░░░░░░░  (低)              │
│                                                       │
│  原因：                                               │
│  • 未找到高度相似的历史条款                           │
│  • 条款包含模糊表述"视情况确定"                       │
│  • 需结合企业实际情况判断                             │
│                                                       │
│  系统无法做出可靠判定，请人工复核此条款。             │
│                                                       │
│  [✅ 标记合规]  [❌ 标记不合规]  [⏭️ 稍后处理]       │
└───────────────────────────────────────────────────────┘
```

**一键覆盖**：用户可在任何自动判定结果上点击"覆盖"，选择新判定值，可选填原因，覆盖记录存入推理日志。

---

### 8.3 模块 3：合规报告生成

#### 8.3.1 单法规合规报告

与 v1.0 一致，输出 Markdown 文件存入 `reports/` 目录。

#### 8.3.2 企业整体合规报告（新增）

基于所有已评价法规的累积数据，自动汇总生成企业级整体合规水平报告。

**报告模板结构**：
```markdown
# 企业整体合规水平报告

## 企业信息
| 项目 | 内容 |
|------|------|
| 企业名称 | {企业名称} |
| 所属行业 | {所属行业} |
| 评价法规数 | {法规数量} |
| 报告生成时间 | {生成时间} |

## 合规总览
| 指标 | 数值 |
|------|------|
| 已评价法规总数 | {总数} |
| 平均合规率 | {合规率} |
| 总条款数 | {总条款} |
| 合规条款 | {合规数} |
| 不合规条款 | {不合规数} |
| 待复核条款 | {待复核数} |
| 自动判定占比 | {自动占比} |

## 各法规合规率
| 法规名称 | 合规率 | 合规/总数 | 趋势 |
|---------|--------|----------|------|
| {法规名} | {合规率} | {合规}/{总数} | {趋势} |

## 高频不合规项（Top 5）
1. **{类别}**（出现 {次数} 次）：{描述}
...

## 整改进度
- 已完成整改：{已完成} 项
- 进行中：{进行中} 项
- 未开始：{未开始} 项
- 逾期：{逾期} 项

## 推理引擎统计
| 指标 | 数值 |
|------|------|
| 总推理次数 | {总次数} |
| 采纳率 | {采纳率} |
| 覆盖率 | {覆盖率} |
| 平均置信度 | {平均置信度} |
```

---

### 8.4 模块 4：智能推理引擎

#### 8.4.1 双模式架构

```
┌─────────────────────────────────────────────┐
│            推理引擎（可插拔）                 │
│                                               │
│  ┌─────────────┐    ┌─────────────────────┐  │
│  │ 模式 A：     │    │ 模式 B：             │  │
│  │ 本地模型     │    │ API 模式             │  │
│  │              │    │                      │  │
│  │ ONNX Runtime │    │ Anthropic Claude /   │  │
│  │ Node         │    │ OpenAI GPT           │  │
│  │              │    │                      │  │
│  │ all-MiniLM-  │    │ 用户自购 API Key     │  │
│  │ L6-v2        │    │                      │  │
│  │ (ONNX 格式)  │    │                      │  │
│  │              │    │                      │  │
│  │ 优点：        │    │ 优点：                │  │
│  │ · 完全离线    │    │ · 推理能力更强        │  │
│  │ · 零成本      │    │ · 支持复杂逻辑推理    │  │
│  │ · 隐私安全    │    │ · 支持长文本理解      │  │
│  │ · CPU 原生    │    │                      │  │
│  │              │    │ 缺点：                │  │
│  │ 缺点：        │    │ · 需要网络连接        │  │
│  │ · 模型较小    │    │ · 需要 API 费用       │  │
│  │ · 推理简单    │    │                      │  │
│  └─────────────┘    └─────────────────────┘  │
│                                               │
│  用户可在设置中切换模式，默认使用本地模型       │
└─────────────────────────────────────────────┘
```

#### 8.4.2 模式 A：本地语义模型（ONNX Runtime Node）

**模型选型**：`all-MiniLM-L6-v2`（ONNX 格式）
- 模型大小：约 80MB（随应用安装包内置分发）
- 向量维度：384 维
- 支持语言：中文（multilingual 模型）
- 运行环境：Electron 主进程（onnxruntime-node，CPU 原生执行）

**语义相似度计算**：

```typescript
import * as ort from 'onnxruntime-node';
import path from 'path';
import fs from 'fs-extra';
import { app } from 'electron';

let session: ort.InferenceSession | null = null;

// 模型路径：打包后从 resources 目录加载，开发环境从项目根目录加载
const isPackaged = app.isPackaged;
const MODEL_DIR = isPackaged
  ? path.join(process.resourcesPath, 'models')
  : path.join(app.getAppPath(), 'models');
const MODEL_PATH = path.join(MODEL_DIR, 'all-MiniLM-L6-v2', 'model.onnx');

// 延迟加载模型（首次触发推理时初始化）
async function getSession(): Promise<ort.InferenceSession> {
  if (!session) {
    if (!fs.existsSync(MODEL_PATH)) {
      throw new Error(`模型文件未找到：${MODEL_PATH}，请确认安装包完整性`);
    }
    session = await ort.InferenceSession.create(MODEL_PATH);
  }
  return session;
}

// 计算文本的语义向量
async function getEmbedding(text: string): Promise<number[]> {
  const model = await getSession();
  // 分词（使用简易 tokenizer，实际项目中应使用配套的 tokenizer）
  const { inputIds, attentionMask, tokenTypeIds } = tokenize(text);
  const feeds = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(inputIds.map(BigInt)), [1, inputIds.length]),
    attention_mask: new ort.Tensor('int64', BigInt64Array.from(attentionMask.map(BigInt)), [1, attentionMask.length]),
    token_type_ids: new ort.Tensor('int64', BigInt64Array.from(tokenTypeIds.map(BigInt)), [1, tokenTypeIds.length]),
  };
  const output = await model.run(feeds);
  // 取最后一个隐藏层的均值池化结果
  const lastHidden = output['last_hidden_state'] as ort.Tensor;
  const data = lastHidden.data as Float32Array;
  const dims = lastHidden.dims;
  const hiddenSize = dims[2];
  const seqLen = dims[1];

  // 均值池化 + L2 归一化
  const embedding: number[] = new Array(hiddenSize).fill(0);
  for (let i = 0; i < seqLen; i++) {
    for (let j = 0; j < hiddenSize; j++) {
      embedding[j] += data[i * hiddenSize + j];
    }
  }
  // 归一化
  let norm = 0;
  for (let j = 0; j < hiddenSize; j++) {
    embedding[j] /= seqLen;
    norm += embedding[j] * embedding[j];
  }
  norm = Math.sqrt(norm);
  for (let j = 0; j < hiddenSize; j++) {
    embedding[j] /= norm;
  }
  return embedding;
}

// 计算两个文本的语义相似度
async function computeSimilarity(text1: string, text2: string): Promise<number> {
  const [emb1, emb2] = await Promise.all([
    getEmbedding(text1),
    getEmbedding(text2),
  ]);

  // 余弦相似度（向量已归一化，直接点积即可）
  let dotProduct = 0;
  for (let i = 0; i < emb1.length; i++) {
    dotProduct += emb1[i] * emb2[i];
  }
  return dotProduct;
}

// 查找最相似的历史条款
async function findSimilarArticles(
  targetContent: string,
  historicalArticles: { id: string; content: string; isCompliant: boolean | null; regulationName: string; articleNumber: string }[]
): Promise<SimilarArticle[]> {
  const targetEmbedding = await getEmbedding(targetContent);

  const results = await Promise.all(
    historicalArticles.map(async (article) => {
      const articleEmbedding = await getEmbedding(article.content);
      // 余弦相似度（向量已归一化）
      let dotProduct = 0;
      for (let i = 0; i < targetEmbedding.length; i++) {
        dotProduct += targetEmbedding[i] * articleEmbedding[i];
      }
      const similarity = dotProduct;
      return {
        articleId: article.id,
        regulationName: article.regulationName,
        articleNumber: article.articleNumber,
        content: article.content,
        similarity: similarity,
        isCompliant: article.isCompliant,
      };
    })
  );

  return results
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 5);
}
```

**逻辑推理规则**：

> **v1.0 路演基线**：以下规则引擎为 v1.0 版本的核心推理逻辑，基于情态动词强度、量化阈值和适用范围进行硬性判定。语义模型匹配作为增强层叠加在规则引擎之上。

**规则引擎基线（v1.0 路演展示核心）**：

```typescript
// ============================================================
// 严格度评分接口 — v1.0 规则引擎实现，v2.0+ 可替换为本地模型
// ============================================================
interface StrictnessScorer {
  /**
   * 计算目标条款相对于历史条款的严格度得分
   * @returns 0-100 分，>50 表示目标条款比历史条款更宽松（历史合规→目标也应合规）
   *          <50 表示目标条款比历史条款更严格（需独立判定）
   *          ≈50 表示严格度相当（可直接沿用历史判定）
   */
  score(target: RegulationArticle, source: RegulationArticle): number;
}

// v1.0 规则引擎实现：基于情态动词强度 + 量化阈值 + 适用范围
class RuleBasedStrictnessScorer implements StrictnessScorer {
  score(target: RegulationArticle, source: RegulationArticle): number {
    let score = 50; // 基线分：严格度相当

    // ---- 维度 1：情态动词强度 ----
    // 强制性：必须/应当/应 > 可以/可/建议/鼓励
    const targetModal = this.extractModalStrength(target.content);
    const sourceModal = this.extractModalStrength(source.content);
    score += (sourceModal - targetModal) * 20;
    // 如果历史条款用"必须"（强度3），目标用"可以"（强度1）→ +40分（目标更宽松）

    // ---- 维度 2：量化阈值 ----
    // 提取数值型要求（如"保留6个月""至少2次"）
    const targetQuant = this.extractQuantitativeThreshold(target.content);
    const sourceQuant = this.extractQuantitativeThreshold(source.content);
    if (targetQuant !== null && sourceQuant !== null) {
      // 阈值越低 = 要求越严格
      if (targetQuant > sourceQuant) score += 15; // 目标阈值更高 = 更宽松
      if (targetQuant < sourceQuant) score -= 15; // 目标阈值更低 = 更严格
    }

    // ---- 维度 3：适用范围 ----
    // "所有"/"全部"/"任何" > "部分"/"特定"/"相关"
    const targetScope = this.extractScopeBreadth(target.content);
    const sourceScope = this.extractScopeBreadth(source.content);
    score += (sourceScope - targetScope) * 10;

    return Math.max(0, Math.min(100, score));
  }

  /** 情态动词强度：必须=3, 应当/应=2, 可以/可=1, 建议/鼓励=0 */
  private extractModalStrength(text: string): number {
    if (/必须/.test(text)) return 3;
    if (/应当|应[^当]/.test(text)) return 2;
    if (/可以|可[^以]/.test(text)) return 1;
    if (/建议|鼓励/.test(text)) return 0;
    return 2; // 默认视为"应当"级别
  }

  /** 提取量化阈值（如"保留6个月"→6, "至少2次"→2），无则返回 null */
  private extractQuantitativeThreshold(text: string): number | null {
    const patterns = [
      /(?:至少|不少于|不低于|保留|不少于)\s*(\d+)/,
      /(\d+)\s*(?:个月|天|次|年|项|条)/,
    ];
    for (const p of patterns) {
      const m = text.match(p);
      if (m) return parseInt(m[1]);
    }
    return null;
  }

  /** 适用范围广度：所有/全部/任何=3, 部分/特定/相关=1, 其他=2 */
  private extractScopeBreadth(text: string): number {
    if (/所有|全部|任何|一律/.test(text)) return 3;
    if (/部分|特定|相关|个别/.test(text)) return 1;
    return 2;
  }
}

// ---- 推理主函数（规则引擎 + 语义匹配双引擎） ----

interface ReasoningResult {
  conclusion: boolean | null;       // 推导的判定结果
  confidence: number;               // 置信度（0-100）
  logicChain: string[];             // 推理步骤
  requiresManualReview: boolean;    // 是否需要人工复核
  sourceReference: {                // 来源引用
    regulationName: string;
    articleNumber: string;
    similarity: number;
  } | null;
}

async function performReasoning(
  targetArticle: RegulationArticle,
  historicalArticles: RegulationArticle[]
): Promise<ReasoningResult> {
  // Step 1: 语义检索
  const similar = await findSimilarArticles(targetArticle.content, historicalArticles);

  if (similar.length === 0 || similar[0].similarity < 0.5) {
    return {
      conclusion: null,
      confidence: Math.round(similar[0]?.similarity * 100 || 0),
      logicChain: [
        '未找到语义相似度 > 50% 的历史条款',
        '无法进行自动推理',
      ],
      requiresManualReview: true,
      sourceReference: null,
    };
  }

  const bestMatch = similar[0];

  // Step 2: 检查模糊词
  const vagueWords = ['视情况', '适当', '合理', '可以', '必要时', '根据实际'];
  const hasVagueWords = vagueWords.some(w => targetArticle.content.includes(w));

  if (hasVagueWords && bestMatch.similarity < 0.7) {
    return {
      conclusion: null,
      confidence: Math.round(bestMatch.similarity * 100),
      logicChain: [
        `找到相似条款：${bestMatch.regulationName} ${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`,
        '目标条款包含模糊表述，需结合企业实际情况判断',
        '建议人工复核',
      ],
      requiresManualReview: true,
      sourceReference: {
        regulationName: bestMatch.regulationName,
        articleNumber: bestMatch.articleNumber,
        similarity: Math.round(bestMatch.similarity * 100),
      },
    };
  }

  // Step 3: 逻辑推导
  if (bestMatch.isCompliant === null) {
    return {
      conclusion: null,
      confidence: Math.round(bestMatch.similarity * 100),
      logicChain: [
        `找到相似条款：${bestMatch.regulationName} ${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`,
        '但该历史条款尚未进行合规判定',
        '无法进行推导',
      ],
      requiresManualReview: true,
      sourceReference: {
        regulationName: bestMatch.regulationName,
        articleNumber: bestMatch.articleNumber,
        similarity: Math.round(bestMatch.similarity * 100),
      },
    };
  }

  // Step 4: 生成推理链路
  const logicChain: string[] = [];
  logicChain.push(`语义检索：匹配到《${bestMatch.regulationName}》${bestMatch.articleNumber}（相似度 ${Math.round(bestMatch.similarity * 100)}%）`);
  logicChain.push(`该条款已判定为 ${bestMatch.isCompliant ? '✅ 合规' : '❌ 不合规'}`);
  logicChain.push(`逻辑推导：基于语义相似度 ${Math.round(bestMatch.similarity * 100)}%，且历史条款已有判定结果`);
  logicChain.push(`结论：推荐判定为 ${bestMatch.isCompliant ? '✅ 合规' : '❌ 不合规'}`);

  // 置信度计算：基于相似度 + 历史条款是否有判定
  const confidence = Math.round(bestMatch.similarity * 100);

  return {
    conclusion: bestMatch.isCompliant,
    confidence,
    logicChain,
    requiresManualReview: confidence < 50,
    sourceReference: {
      regulationName: bestMatch.regulationName,
      articleNumber: bestMatch.articleNumber,
      similarity: Math.round(bestMatch.similarity * 100),
    },
  };
}
```

#### 8.4.3 模式 B：API 模式 ⚠️ 默认禁用 / v2.0+ 可选扩展插件

> **⚠️ 重要提示**：API 模式默认禁用。启用将打破本地离线承诺（需联网调用外部 API），仅作为高级用户可选插件提供。详见 [1.2 项目定位](#12-项目定位)。

用户在设置中配置 API Key 并启用后可切换到 API 模式。支持 Anthropic Claude（推荐）和 OpenAI GPT。

**API 调用方式**：

```typescript
// Anthropic Claude API 调用
async function reasonWithAPI(
  targetArticle: RegulationArticle,
  historicalArticles: RegulationArticle[],
  apiKey: string,
  provider: 'anthropic' | 'openai'
): Promise<ReasoningResult> {
  // 构建上下文
  const context = historicalArticles
    .filter(a => a.isCompliant !== null)
    .slice(0, 10)  // 取最近 10 条已判定条款作为上下文
    .map(a => `[${a.isCompliant ? '合规' : '不合规'}] ${a.regulationName} ${a.articleNumber}：${a.content.substring(0, 200)}`)
    .join('\n');

  const prompt = `你是一个法规合规分析专家。请根据以下历史合规判定记录，分析目标条款的合规性。

历史判定记录：
${context}

目标条款：
${targetArticle.articleNumber}：${targetArticle.content}

请分析：
1. 目标条款与哪条历史条款最相似？
2. 基于相似条款的判定结果，目标条款应该判定为什么？
3. 推理逻辑是什么？
4. 置信度是多少（0-100）？
5. 是否需要人工复核？

请以 JSON 格式返回：
{
  "conclusion": true/false/null,
  "confidence": 0-100,
  "logicChain": ["步骤1", "步骤2", ...],
  "requiresManualReview": true/false,
  "sourceReference": {
    "regulationName": "...",
    "articleNumber": "...",
    "similarity": 0-100
  }
}`;

  // 调用 API（以 Anthropic 为例）
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  const data = await response.json();
  const text = data.content[0].text;

  // 解析 JSON 响应
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    return JSON.parse(jsonMatch[0]);
  }

  // 解析失败时降级为人工复核
  return {
    conclusion: null,
    confidence: 0,
    logicChain: ['API 调用失败，无法解析响应'],
    requiresManualReview: true,
    sourceReference: null,
  };
}
```

**API 模式注意事项**：
- API Key 由用户自行提供，系统不内置任何 Key
- API 调用记录存入推理日志
- API 调用失败时自动降级为本地模型
- 用户可设置每月 API 调用预算上限

---

### 8.5 模块 5：数据沉淀与追溯

#### 8.5.1 数据留存范围

每条条款完整入库：条款内容与元数据、合规状态、判定方式（人工/自动/待复核）、判定时间、判定置信度（仅自动判定）、整改说明（仅不合规条款）、关联历史条款引用（法规名称 + 条款编号 + 相似度）、推理日志 ID。

#### 8.5.2 全量追溯

- **条款维度**：查看任意条款的完整判定历史（包括历次修改）
- **法规维度**：查看任意法规的合规评价时间线
- **推理维度**：查看所有推理日志，按时间/模型/置信度筛选
- **企业维度**：查看企业整体合规趋势

#### 8.5.3 数据导入/导出

- **导出**：一键导出整个 Vault 文件夹为 .zip 压缩包
- **导入**：从 .zip 压缩包恢复 Vault
- **迁移**：Vault 文件夹可直接复制到其他设备使用（所有数据为 .md 文件）
