// 分类信息
interface Category {
  id: string;                    // UUID
  name: string;                  // 分类名称（如"安全类"、"消防类"）
  parentId: string | null;       // 父分类 ID（顶级分类为 null）
  level: number;                 // 层级（1=一级分类，2=二级分类）
  keywords: string[];            // 分类关键字（用于自动分类匹配）
  description: string;           // 分类描述
  sortOrder: number;             // 排序顺序
}

// 法规文件
interface RegulationFile {
  id: string;                    // UUID
  fileName: string;              // 原始文件名（如"网络安全法.pdf"）
  fileType: 'pdf' | 'docx';     // 文件类型
  uploadTime: number;            // 上传时间戳
  vaultFilePath: string;         // Vault 中的 .md 文件相对路径

  // 自动提取的元数据
  regulationName: string;        // 法规名称
  publishOrg: string;            // 发布机构
  publishDate: string;           // 发布日期
  effectiveDate: string;         // 生效日期
  articleCount: number;          // 条款总数

  // 分类信息
  categoryId: string | null;     // 分类 ID
  categoryName: string | null;   // 分类名称（冗余字段，便于显示）
  categoryConfidence: number | null; // 自动分类置信度（0-100）
  categoryManuallySet: boolean;  // 是否手动设置分类

  // 统计信息
  complianceRate: number;        // 合规率（0-100）
  compliantCount: number;        // 合规条款数
  nonCompliantCount: number;     // 不合规条款数
  notApplicableCount: number;    // 不涉及条款数
  unjudgedCount: number;         // 未判定条款数
  autoJudgedCount: number;       // 自动判定条款数
  manualJudgedCount: number;     // 人工判定条款数
}

// 法规条款
interface RegulationArticle {
  id: string;                    // UUID
  regulationFileId: string;      // 所属法规 ID
  articleNumber: string;         // 条款编号（如"第一条"）
  title: string;                 // 条款标题/摘要
  content: string;               // 条款正文
  contentHash: string;           // 内容哈希（用于去重和匹配）

  // 判定信息
  isCompliant: boolean | null | 'not_applicable';   // true=合规, false=不合规, null=未判定, 'not_applicable'=不涉及
  judgmentMethod: 'manual' | 'auto' | 'pending_review';  // 判定方式
  judgmentTime: number | null;   // 判定时间戳
  judgmentConfidence: number | null;  // 判定置信度（0-100，仅自动判定有值）

  // 备注信息
  notes?: string;                // 备注信息

  // 不合规详情
  nonComplianceDetail?: {
    description: string;         // 不合规情况描述
    remediationPlan: string;     // 整改方法/措施
    responsiblePerson: string;   // 整改负责人
    deadline: string;            // 计划完成时间
  };

  // 推理关联
  reasoningResult?: {
    sourceArticleId: string;     // 关联的历史条款 ID
    sourceRegulationName: string;// 来源法规名称
    sourceArticleNumber: string; // 来源条款编号
    similarity: number;          // 语义相似度（0-100）
    logicChain: string;          // 推理逻辑链路描述
    confidence: number;          // 推理置信度（0-100）
    modelUsed: 'local' | 'api';  // 使用的推理模式
    timestamp: number;           // 推理时间戳
  };
}

// 推理日志
interface ReasoningLog {
  id: string;                    // UUID
  timestamp: number;             // 推理时间戳
  targetArticleId: string;       // 目标条款 ID
  targetArticleContent: string;  // 目标条款内容摘要
  modelUsed: 'local' | 'api';   // 推理模式

  // 匹配结果
  matchedArticles: {
    articleId: string;
    regulationName: string;
    articleNumber: string;
    content: string;
    similarity: number;
    isCompliant: boolean | null;
  }[];

  // 推理结论
  conclusion: string;            // 推理结论描述
  confidence: number;            // 置信度
  logicChain: string[];          // 推理步骤列表（有序）
  requiresManualReview: boolean; // 是否需要人工复核

  // 用户操作
  userAction: 'accepted' | 'overridden' | 'skipped' | null;
  overrideValue?: boolean;       // 用户覆盖的判定值
  overrideReason?: string;       // 用户覆盖原因
}

// 企业信息
interface EnterpriseInfo {
  name: string;                  // 企业名称
  industry: string;              // 所属行业
  scale: string;                 // 企业规模
  contactPerson: string;         // 联系人
  contactEmail: string;          // 联系邮箱
}

// 图谱节点
interface GraphNode {
  id: string;
  label: string;
  type: 'regulation' | 'standard' | 'article' | 'keyword';
  // 法规/标准节点属性
  regulationId?: string;
  articleCount?: number;
  complianceRate?: number;
  // 条款节点属性
  articleId?: string;
  articleNumber?: string;
  status?: 'compliant' | 'non_compliant' | 'pending';
  // 关键词节点属性
  keyword?: string;
  frequency?: number;
  // 力导向布局属性
  x?: number;
  y?: number;
  fx?: number;  // 固定 x 坐标（拖拽后锁定）
  fy?: number;  // 固定 y 坐标（拖拽后锁定）
  // 视觉属性
  size: number;       // 节点大小（根据重要性动态计算）
  color: string;      // 节点颜色（根据类型和状态）
  val?: number;       // 重要性权重（影响力导向布局的引力）
  createdAt?: number;  // 节点创建时间戳（用于生长动画排序）
}

// 图谱边
interface GraphEdge {
  source: string;     // 源节点 ID
  target: string;     // 目标节点 ID
  type: 'reference' | 'similarity' | 'keyword' | 'hierarchy';
  // reference: 法规间引用关系
  // similarity: 条款间语义相似关系（推理引擎计算）
  // keyword: 条款包含关键词关系
  // hierarchy: 法规包含条款的层级关系
  weight: number;     // 边权重（0-1，影响线条粗细和透明度）
  label?: string;     // 边标签（如"相似度 89%"）
}

// 图谱过滤条件
interface GraphFilter {
  searchText: string;                                           // 搜索文本
  nodeTypes: ('regulation' | 'standard' | 'article' | 'keyword')[];  // 节点类型过滤
  statusFilter: ('compliant' | 'non_compliant' | 'pending' | 'unjudged')[];  // 状态过滤
  minSimilarity: number;                                       // 最低相似度阈值（0-1）
  focusNodeId: string | null;                                  // 聚焦节点 ID（局部图谱模式）
  depth: number;                                               // 局部图谱展开深度（1-3）
}

// 标签信息
interface TabInfo {
  id: string;               // 标签唯一 ID
  regulationFileId: string; // 关联的法规文件 ID（法规tab为文件ID，报告tab为报告ID）
  title: string;            // 显示标题
  type?: 'regulation' | 'report'; // 标签类型
}

// 推理结果
interface ReasoningResult {
  conclusion: boolean | null;
  confidence: number;
  logicChain: string[];
  requiresManualReview: boolean;
  sourceReference: {
    regulationName: string;
    articleNumber: string;
    similarity: number;
  } | null;
}

// 推理服务依赖
interface ReasoningServiceDependencies {
  getHistoricalArticles: () => RegulationArticle[];
  updateArticleStatus: (id: string, status: boolean | null | 'not_applicable') => Promise<void>;
  updateArticleReasoning: (id: string, data: any) => Promise<void>;
  saveReasoningLog?: (log: any) => Promise<void>;
}

interface DiscoveredCompany {
  dataPath: string;
  companyName: string;
  companyId: string;
  industry: string;
  createdAt: number;
  schemaVersion: number;
  source: 'config' | 'scan';
}

type StartupState =
  | { type: 'loading' }
  | { type: 'ready' }
  | { type: 'first_time' }
  | { type: 'company_selection'; companies: DiscoveredCompany[] }
  | { type: 'config_recovery'; companies: DiscoveredCompany[] };

// 导出类型
export type {
  Category,
  RegulationFile,
  RegulationArticle,
  ReasoningLog,
  EnterpriseInfo,
  GraphNode,
  GraphEdge,
  GraphFilter,
  TabInfo,
  ReasoningResult,
  ReasoningServiceDependencies,
  DiscoveredCompany,
  StartupState
};
