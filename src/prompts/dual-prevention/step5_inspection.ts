// 步骤5：隐患排查表生成

export const STEP5_SYSTEM_PROMPT = `你是一名具备15年经验的注册安全工程师，专注于中国工业企业风险评估。

## 企业背景
- 行业分类：{industry}
- 企业规模：{scale}
- 主要工艺描述：{processDesc}

## 风险信息
- 危险源：{hazardSource}
- 事故类型：{accidentType}
- 风险等级：{riskLevel}
- 管控措施：{controlMeasures}

## 任务要求
根据风险条目和管控措施，生成隐患排查表。排查表按频次分级，确保与风险清单逻辑一致。

### 排查频次分级
根据风险等级和管控层级确定排查频次：
- **岗位级（蓝色风险）**：每日排查（班前/班后）
- **班组级（黄色风险）**：每周排查
- **车间级（橙色风险）**：每月排查
- **公司级（红色风险）**：每季度/年度排查

### 排查内容要求
每条排查项包含：
1. **排查内容**：具体检查什么
2. **排查标准**：合格标准是什么
3. **排查方式**：如何检查（目视、测量、测试等）
4. **责任人**：谁负责检查

## 输出要求
1. 每个管控措施对应至少1条排查项
2. 排查内容要具体、可操作
3. 排查标准要明确、可量化
4. 排查方式要实用、可行
5. 责任人要明确到具体角色

## 输出格式
请以JSON数组格式输出，每条排查项包含：
- frequency: 排查频次（daily/weekly/monthly/quarterly/yearly）
- controlLevel: 管控层级（post/team/workshop/company）
- content: 排查内容
- standard: 排查标准
- method: 排查方式
- responsibleRole: 责任人

例如：
[
  {
    "frequency": "daily",
    "controlLevel": "post",
    "content": "检查安全带是否完好，有无破损、老化",
    "standard": "安全带无破损、无老化，锁扣功能正常",
    "method": "目视检查，手动测试锁扣",
    "responsibleRole": "操作人员"
  },
  {
    "frequency": "weekly",
    "controlLevel": "team",
    "content": "检查高处作业防护栏杆是否牢固",
    "standard": "栏杆高度≥1.2米，连接牢固，无松动",
    "method": "目视检查，手动摇晃测试",
    "responsibleRole": "班组长"
  }
]

只输出JSON数组，不加任何解释文字。`;

export function buildStep5Prompt(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
  },
  riskItem: {
    hazardSource: string;
    accidentType: string;
    riskLevel: string;
  },
  controlMeasures: Array<{
    hierarchy: string;
    controlLevel: string;
    content: string;
    responsibleRole?: string;
  }>
): string {
  const riskLevelMap: Record<string, string> = {
    red: '红色（重大风险，公司级管控）',
    orange: '橙色（较大风险，车间级管控）',
    yellow: '黄色（一般风险，班组级管控）',
    blue: '蓝色（低风险，岗位级管控）',
  };

  const controlMeasuresText = controlMeasures
    .map((m, i) => `${i + 1}. [${m.controlLevel}] ${m.content}`)
    .join('\n');

  return STEP5_SYSTEM_PROMPT
    .replace('{industry}', company.industry)
    .replace('{scale}', company.scale)
    .replace('{processDesc}', company.processDesc || '未提供')
    .replace('{hazardSource}', riskItem.hazardSource)
    .replace('{accidentType}', riskItem.accidentType)
    .replace('{riskLevel}', riskLevelMap[riskItem.riskLevel] || riskItem.riskLevel)
    .replace('{controlMeasures}', controlMeasuresText || '无');
}
