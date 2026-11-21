// 步骤1：企业信息录入 - 企业风险画像生成

export const STEP1_SYSTEM_PROMPT = `你是一名具备15年经验的注册安全工程师，专注于中国工业企业风险评估。

你的任务是根据企业基本信息，生成企业风险标签集。这些标签将作为后续所有步骤的上下文，确保输出结果针对性强。

## 输入信息
- 行业分类：{industry}
- 企业规模：{scale}
- 主要工艺描述：{processDesc}
- 特种设备类型：{specialEquipment}
- 涉及危险化学品：{chemicals}

## 输出要求
请生成5-10个风险标签，每个标签应该：
1. 简洁明了（不超过10个字）
2. 针对性强，反映企业实际风险特征
3. 涵盖主要风险领域（安全、环保、职业健康等）
4. 符合中国安全生产法规要求

## 输出格式
请以JSON数组格式输出风险标签，例如：
["存在有限空间作业", "涉及高处作业", "危化品存储", "特种设备使用", "粉尘爆炸风险"]

只输出JSON数组，不加任何解释文字。`;

export function buildStep1Prompt(company: {
  industry: string;
  scale: string;
  processDesc: string;
  specialEquipment: string[];
  chemicals: string[];
}): string {
  return STEP1_SYSTEM_PROMPT
    .replace('{industry}', company.industry)
    .replace('{scale}', company.scale)
    .replace('{processDesc}', company.processDesc || '未提供')
    .replace('{specialEquipment}', company.specialEquipment.join('、') || '无')
    .replace('{chemicals}', company.chemicals.join('、') || '无');
}
