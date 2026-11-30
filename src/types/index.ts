import type { SourceAnchor } from '../contracts/documents';
import type {
  AIAnalysisResult,
  CrossWorkAnalysis,
  EquipmentAnalysis,
  PersonnelAnalysis,
  PersonnelCertificate,
  PersonnelRole,
  WeatherAnalysis,
  WorkPermit,
  WorkPermitPersonnel,
  WorkPermitStatus,
} from '../contracts/workPermits';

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
  fileType: 'pdf' | 'docx' | 'xlsx';     // 文件类型
  uploadTime: number;            // 上传时间戳
  vaultFilePath: string;         // Vault 中的 .md 文件相对路径

  // 自动提取的元数据
  regulationName: string;        // 法规名称
  publishOrg: string;            // 发布机构
  publishDate: string;           // 发布日期
  effectiveDate: string;         // 生效日期
  sourceUrl?: string | null;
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

type RegulationFileMetadataUpdate = Pick<RegulationFile, 'id'>
  & Partial<Pick<RegulationFile, 'regulationName' | 'publishOrg' | 'publishDate' | 'effectiveDate'>>;

// 法规条款
interface RegulationArticle {
  id: string;                    // UUID
  regulationFileId: string;      // 所属法规 ID
  articleNumber: string;         // 条款编号（如"第一条"）
  title: string;                 // 条款标题/摘要
  content: string;               // 条款正文
  contentHash: string;           // 内容哈希（用于去重和匹配）
  sourceAnchor?: SourceAnchor;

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
  provenance?: Record<string, unknown>;
}

// 企业信息
interface EnterpriseInfo {
  name: string;                  // 企业名称
  industry: string;              // 所属行业
  scale: string;                 // 企业规模
  contactPerson: string;         // 联系人
  contactEmail: string;          // 联系邮箱
}

// 标签信息
type TabInfo = { id: string; title: string } & (
  | { type: 'regulation'; regulationFileId: string }
  | { type: 'report'; reportId: string }
);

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
  saveReasoningLog?: (log: any) => Promise<unknown>;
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

// 合规报告
interface ReportItem {
  id: string;
  regulation_file_id: string | null;
  generated_time: number;
  type: 'single' | 'enterprise';
  title: string;
  content: string;
}

// ==================== 危险作业许可管理模块类型 ====================

// 危险作业类型
interface WorkType {
  id: string;
  name: string;
  category: 'standard' | 'custom';
  description?: string;
  riskLevel: number; // 1-5 风险等级
  createdAt: number;
  updatedAt: number;
}

// AI 分析报告
interface AIAnalysisReport {
  id: string;
  workPermitId: string;
  reportType: 'gsa' | 'risk_assessment' | 'compliance_check';

  // 分析内容
  weatherAnalysis?: WeatherAnalysis;
  crossWorkAnalysis?: CrossWorkAnalysis;
  personnelAnalysis?: PersonnelAnalysis;
  equipmentAnalysis?: EquipmentAnalysis;
  overallRiskScore: number;
  riskLevel: string;

  // 报告内容
  reportContent: string; // Markdown 格式的完整报告
  recommendations: string[];

  // 元数据
  aiModelUsed?: string;
  analysisDuration?: number; // 分析耗时（毫秒）
  createdAt: number;
}

// 工厂区域
interface FactoryZone {
  id: string;
  zoneName: string;
  zoneType?: string; // 生产区/仓储区/办公区等
  parentZoneId?: string;
  boundaryData?: any; // JSON: 边界坐标数据
  riskLevel: number;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

// 设备台账
interface EquipmentAsset {
  id: string;
  equipmentName: string;
  equipmentCode?: string;
  equipmentType?: string;
  locationZoneId?: string;
  status: 'normal' | 'maintenance' | 'out_of_service';
  lastMaintenanceDate?: number;
  nextMaintenanceDate?: number;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

// ==================== 安全培训管理模块类型 ====================

// 培训受众类型
type TrainingAudience = 'new_employee' | 'operator' | 'manager';

// 培训时长（分钟）
type TrainingDuration = 30 | 60 | 120 | 240;

// 培训任务输入
interface TrainingJobInput {
  topic: string;                    // 培训主题
  audience: TrainingAudience;       // 受众类型
  duration: TrainingDuration;       // 培训时长
  industry?: string;                // 行业/企业类型（可选）
  emphasis?: string;                // 特殊强调内容（可选）
  audienceCount?: number;           // 参与人数（可选）
}

// 培训任务状态
type TrainingJobStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed';

type TrainingSource = { kind: 'risk'; id: number } | { kind: 'remediation'; id: string };
type TrainingSourceSnapshot = TrainingSource & { title: string; description: string };

// 阶段 1 输出：需求解析
interface Stage1Output {
  objectives: string[];             // 学习目标列表
  knowledgePoints: string[];        // 核心知识点
  searchKeywords: string[];         // 搜索关键词
}

// 阶段 2 输出：本地资料
interface Stage2Output {
  regulations: { name: string; article: string; summary: string; articleId?: string; contentHash?: string; regulationFileId?: string }[];
  accidentCases: { title: string; summary: string; lesson: string }[];
  standards: { name: string; keyPoint: string }[];
  structureNotes: string[];
  regulationScope?: import('../contracts/regulationScope').RegulationScopeSnapshot;
}

// 大纲章节
interface OutlineChapter {
  title: string;
  duration: number;                 // 时长（分钟）
  objectives: string[];
  keyPoints: string[];
  interaction: string;              // 互动设计
}

// 阶段 3 输出：大纲生成
interface Stage3Output {
  outline: {
    chapters: OutlineChapter[];
  };
}

// PPT 页面
interface SlideContent {
  title: string;
  bullets: string[];
  speakerNote: string;
  visualDescription: string;
}

// 章节内容
interface ChapterContent {
  slides: SlideContent[];
  interaction: string[];            // 互动问题
  keyMessage: string;               // 核心记忆点
}

// 阶段 4 输出：内容生成
interface Stage4Output {
  chapters: ChapterContent[];
}

// 阶段 5 输出：导出文件路径
interface Stage5Outputs {
  packagePath?: string;
  pptxPath?: string;
  htmlPath?: string;
  scriptPath?: string;
  quizPath?: string;
}

// 用户编辑记录
interface TrainingUserEdits {
  stage3Overrides?: Partial<Stage3Output>;
  stage4Overrides?: { [chapterIndex: number]: Partial<ChapterContent> };
}

// Token 消耗统计
interface TrainingTokenUsage {
  stage1?: number;
  stage2?: number;
  stage3?: number;
  stage4?: number;
  stage5?: number;
  total?: number;
}

// 培训任务主表
interface TrainingJob {
  id: string;
  createdAt: number;
  updatedAt: number;
  input: TrainingJobInput;
  sourceRiskItemId?: number;        // 联动来源风险条目 ID
  sourceSnapshot?: TrainingSourceSnapshot;
  outlineRevision?: number;
  chapterCheckpoints?: Record<number, ChapterContent>;
  stage: number;                    // 当前阶段 1~5
  status: TrainingJobStatus;
  errorMessage?: string;
  stage1Output?: Stage1Output;
  stage2Output?: Stage2Output;
  stage3Output?: Stage3Output;
  stage4Output?: Stage4Output;
  stage5Outputs?: Stage5Outputs;
  userEdits?: TrainingUserEdits;
  tokenUsage?: TrainingTokenUsage;
}

// 导出类型
export type {
  Category,
  RegulationFile,
  RegulationFileMetadataUpdate,
  RegulationArticle,
  ReasoningLog,
  EnterpriseInfo,
  TabInfo,
  ReasoningResult,
  ReasoningServiceDependencies,
  DiscoveredCompany,
  StartupState,
  ReportItem,
  // 危险作业许可模块类型
  WorkType,
  WorkPermitStatus,
  WorkPermit,
  PersonnelRole,
  WorkPermitPersonnel,
  PersonnelCertificate,
  AIAnalysisResult,
  WeatherAnalysis,
  CrossWorkAnalysis,
  PersonnelAnalysis,
  EquipmentAnalysis,
  AIAnalysisReport,
  FactoryZone,
  EquipmentAsset,
  // 安全培训管理模块类型
  TrainingAudience,
  TrainingDuration,
  TrainingJobInput,
  TrainingJobStatus,
  TrainingSource,
  TrainingSourceSnapshot,
  Stage1Output,
  Stage2Output,
  OutlineChapter,
  Stage3Output,
  SlideContent,
  ChapterContent,
  Stage4Output,
  Stage5Outputs,
  TrainingUserEdits,
  TrainingTokenUsage,
  TrainingJob
};

