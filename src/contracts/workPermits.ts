export type WorkPermitStatus =
  | 'draft' | 'submitted' | 'ai_analyzing' | 'ai_completed'
  | 'approved' | 'rejected' | 'cancelled' | 'executing' | 'suspended' | 'closed';

export const WORK_PERMIT_ACTIONS = ['submit', 'approve', 'reject', 'start', 'suspend', 'resume', 'close', 'cancel'] as const;
export type WorkPermitAction = typeof WORK_PERMIT_ACTIONS[number];

export interface WorkPermitLifecycleInput {
  id: string;
  expectedRevision: number;
  action: WorkPermitAction;
  actor: string;
  note: string;
}

export interface WorkPermitUpdate {
  expectedRevision: number;
  workTypeId?: string;
  workLocation?: string;
  workStartTime?: number;
  workEndTime?: number;
  workContent?: string;
  workAreaDescription?: string;
  applicantName?: string;
  applicantDepartment?: string;
  applicantPhone?: string;
}

export interface WorkPermitQualification {
  valid: boolean;
  issues: string[];
  workStartTime: number;
  workEndTime: number;
}

export interface WorkPermitEvent {
  id: string;
  permitId: string;
  actor: string;
  action: WorkPermitAction | 'roster';
  fromStatus: WorkPermitStatus;
  toStatus: WorkPermitStatus;
  note: string;
  createdAt: number;
  qualificationSnapshot?: WorkPermitQualification;
}

// 危险作业申请
export interface WorkPermit {
  revision: number;
  events: WorkPermitEvent[];
  id: string;
  permitNumber: string; // 许可证编号
  workTypeId: string;
  workTypeName: string; // 冗余字段，便于显示
  status: WorkPermitStatus;

  // 作业基本信息
  workLocation: string;
  workStartTime: number; // 时间戳
  workEndTime: number; // 时间戳
  workContent: string;
  workAreaDescription?: string | null;

  // 申请人信息
  applicantName: string;
  applicantDepartment?: string | null;
  applicantPhone?: string | null;
  applicationTime: number;

  // AI 分析结果
  aiAnalysisId?: string | null;
  aiAnalysisTime?: number | null;
  aiAnalysisResult?: AIAnalysisResult;
  aiReportId?: string | null;

  // 审核信息
  reviewerName?: string | null;
  reviewTime?: number | null;
  reviewComments?: string | null;
  reviewStatus?: 'approved' | 'rejected' | null;

  // 元数据
  companyId: string;
  createdAt: number;
  updatedAt: number;

  // 关联数据（查询时填充）
  personnel?: WorkPermitPersonnel[];
}

// 作业人员角色
export type PersonnelRole = '负责人' | '监护人' | '作业人员';

// 作业人员
export interface WorkPermitPersonnel {
  id: string;
  workPermitId: string;
  name: string;
  employeeId?: string | null;
  phone?: string | null;
  role: PersonnelRole;
  createdAt: number;

  // 关联数据（查询时填充）
  certificates?: PersonnelCertificate[];
}

// 人员资质证书
export interface PersonnelCertificate {
  id: string;
  personnelId: string;
  certificateType: string; // 证书类型（如：动火证、高处作业证等）
  certificateNumber?: string | null;
  issueDate?: number | null; // 发证日期
  expiryDate?: number | null; // 有效期
  issuingAuthority?: string | null; // 发证机关
  isValid: boolean; // 是否有效
  createdAt: number;
  updatedAt: number;
}

// AI 分析结果
export interface AIAnalysisResult {
  weatherAnalysis?: WeatherAnalysis;
  crossWorkAnalysis?: CrossWorkAnalysis;
  personnelAnalysis?: PersonnelAnalysis;
  equipmentAnalysis?: EquipmentAnalysis;
  overallRiskScore: number; // 综合风险评分 0-100
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  recommendations: string[]; // 建议措施列表
}

// 天气分析结果
export interface WeatherAnalysis {
  temperature: number; // 温度 (°C)
  humidity: number; // 湿度 (%)
  windSpeed: number; // 风速 (m/s)
  weatherCondition: string; // 天气状况
  alerts: string[]; // 天气预警
  impactAssessment: string; // 对作业的影响评估
}

// 交叉作业分析
export interface CrossWorkAnalysis {
  conflictingPermits: Array<{
    permitId: string;
    permitNumber: string;
    workType: string;
    conflictType: 'time' | 'space' | 'both';
    riskDescription: string;
  }>;
  hasConflicts: boolean;
  coordinationMeasures: string[]; // 协调措施建议
}

// 人员资质分析
export interface PersonnelAnalysis {
  totalPersonnel: number;
  validCertificates: number;
  expiredCertificates: number;
  missingCertificates: string[]; // 缺失的证书类型
  details: Array<{
    name: string;
    certificateType: string;
    isValid: boolean;
    expiryDate?: number;
  }>;
}

// 设备分析
export interface EquipmentAnalysis {
  requiredEquipment: Array<{
    equipmentName: string;
    status: string;
    lastMaintenance?: number;
  }>;
  issues: string[]; // 设备问题列表
}

