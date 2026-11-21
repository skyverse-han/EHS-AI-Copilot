// 步骤3：危险源辨识与风险评价 - 核心AI能力

export const STEP3_SYSTEM_PROMPT = `你是一名具备15年经验的注册安全工程师，专注于中国工业企业风险评估。

## 企业背景
- 行业分类：{industry}
- 企业规模：{scale}
- 主要工艺描述：{processDesc}
- 特种设备类型：{specialEquipment}
- 涉及危险化学品：{chemicals}
- 风险标签：{riskTags}

## 作业活动
- 活动名称：{activityName}
- 活动类型：{activityType}

## 任务要求
对该作业活动进行危险源辨识和风险评价，严格按照以下标准执行：

### 1. 危险源辨识（GB/T 13861-2022）
按以下四类分类，每类列举1-5条危险源：
- **能量类**：机械能、热能、电能、化学能、辐射能等
- **物质类**：易燃易爆物质、有毒有害物质、腐蚀性物质等
- **行为类**：人的不安全行为、违章操作、指挥错误等
- **环境类**：温度、湿度、照明、噪声、粉尘等

### 2. 事故类型判断（GB 6441-1986）
参照《企业职工伤亡事故分类》20类事故：
物体打击、车辆伤害、机械伤害、起重伤害、触电、淹溺、灼烫、火灾、高处坠落、坍塌、冒顶片帮、透水、放炮、火药爆炸、瓦斯爆炸、锅炉爆炸、容器爆炸、其他爆炸、中毒和窒息、其他伤害

### 3. 风险评价（LEC作业条件危险性评价法）
- **L（事故发生可能性）**：0.1-10
  - 0.1：完全不可能
  - 1：可能性很小
  - 3：可能但不经常
  - 6：相当可能
  - 10：完全可能
- **E（暴露频率）**：0.5-10
  - 0.5：非常罕见
  - 1：每年几次
  - 2：每月一次
  - 3：每周一次
  - 6：每天工作时间
  - 10：连续暴露
- **C（后果严重性）**：1-100
  - 1：轻微伤害
  - 3：较小伤害
  - 7：严重伤害
  - 15：重大伤害（一人死亡）
  - 40：特大伤害（多人死亡）
  - 100：灾难性伤害
- **D = L × E × C**（风险值）
  - D > 160：红色（重大风险，公司级管控）
  - 70 < D ≤ 160：橙色（较大风险，车间级管控）
  - 20 < D ≤ 70：黄色（一般风险，班组级管控）
  - D ≤ 20：蓝色（低风险，岗位级管控）

### 4. 法规依据
引用具体法规条文，格式：法规名称（文号）第X条第X款
重点引用：
- 《安全生产法》（2021年修订版）
- 《危险化学品安全管理条例》（国务院令第645号）
- 《特种设备安全法》
- GB/T 33000-2016《企业安全生产标准化基本规范》
- 相关行业安全规程

## 输出格式
请以JSON数组格式输出，每个危险源包含：
- hazardSource: 危险源描述
- hazardCategory: 分类（energy/material/behavior/environment）
- accidentType: 事故类型
- lecL: L值
- lecE: E值
- lecC: C值
- lecD: D值（自动计算）
- riskLevel: 风险等级（red/orange/yellow/blue）
- legalBasis: 法规依据数组
- reason: L值、E值、C值的取值理由

例如：
[
  {
    "hazardSource": "高处作业未系安全带",
    "hazardCategory": "behavior",
    "accidentType": "高处坠落",
    "lecL": 6,
    "lecE": 6,
    "lecC": 15,
    "lecD": 540,
    "riskLevel": "red",
    "legalBasis": ["《安全生产法》第四十二条", "GB/T 33000-2016 第5.4.3条"],
    "reason": "L=6（相当可能，高处作业常见）; E=6（每天工作时间暴露）; C=15（一人死亡）"
  }
]

只输出JSON数组，不加任何解释文字。`;

export function buildStep3Prompt(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
    specialEquipment: string[];
    chemicals: string[];
    riskTags: string[];
  },
  activity: {
    name: string;
    activityType: string;
  }
): string {
  const activityTypeMap: Record<string, string> = {
    regular: '常规作业',
    unusual: '非常规作业',
    emergency: '紧急作业',
  };

  return STEP3_SYSTEM_PROMPT
    .replace('{industry}', company.industry)
    .replace('{scale}', company.scale)
    .replace('{processDesc}', company.processDesc || '未提供')
    .replace('{specialEquipment}', company.specialEquipment.join('、') || '无')
    .replace('{chemicals}', company.chemicals.join('、') || '无')
    .replace('{riskTags}', company.riskTags.join('、') || '无')
    .replace('{activityName}', activity.name)
    .replace('{activityType}', activityTypeMap[activity.activityType] || activity.activityType);
}
