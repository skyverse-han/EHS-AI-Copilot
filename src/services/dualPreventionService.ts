// 双重预防机制模块 AI 服务

import { DualPreventionPrompts } from '../prompts/dual-prevention';

function getAPI() {
  return typeof window !== 'undefined' && (window as any).electronAPI ? (window as any).electronAPI : null;
}

// AI调用结果类型
export interface AIResult {
  success: boolean;
  data?: any;
  error?: string;
  tokens?: number;
}

// 流式输出回调类型
export type StreamCallback = (chunk: string, progress: number) => void;

// 步骤1：生成企业风险标签
export async function generateRiskTags(company: {
  industry: string;
  scale: string;
  processDesc: string;
  specialEquipment: string[];
  chemicals: string[];
}): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const prompt = DualPreventionPrompts.buildStep1Prompt(company);
    const result = await api.callAiTraining(prompt);

    // 解析JSON结果
    const tags = JSON.parse(result);
    if (!Array.isArray(tags)) {
      return { success: false, error: 'AI返回格式错误' };
    }

    return { success: true, data: tags };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 步骤2：生成作业活动清单
export async function generateActivities(company: {
  industry: string;
  scale: string;
  processDesc: string;
  specialEquipment: string[];
  chemicals: string[];
  riskTags: string[];
}): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const prompt = DualPreventionPrompts.buildStep2Prompt(company);
    const result = await api.callAiTraining(prompt);

    // 解析JSON结果
    const activities = JSON.parse(result);
    if (!Array.isArray(activities)) {
      return { success: false, error: 'AI返回格式错误' };
    }

    return { success: true, data: activities };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 步骤3：生成风险条目（支持流式输出）
export async function generateRiskItems(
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
  },
  onChunk?: StreamCallback
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const prompt = DualPreventionPrompts.buildStep3Prompt(company, activity);

    // 如果支持流式输出
    if (onChunk && api.callAiTrainingStream) {
      let fullResult = '';
      const result = await api.callAiTrainingStream(prompt, (chunk: string, progress: number) => {
        fullResult += chunk;
        onChunk(chunk, progress);
      });

      // 解析JSON结果
      const riskItems = JSON.parse(fullResult);
      if (!Array.isArray(riskItems)) {
        return { success: false, error: 'AI返回格式错误' };
      }

      return { success: true, data: riskItems };
    } else {
      // 非流式输出
      const result = await api.callAiTraining(prompt);

      // 解析JSON结果
      const riskItems = JSON.parse(result);
      if (!Array.isArray(riskItems)) {
        return { success: false, error: 'AI返回格式错误' };
      }

      return { success: true, data: riskItems };
    }
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 步骤4：生成管控措施
export async function generateControlMeasures(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
  },
  riskItem: {
    hazardSource: string;
    accidentType: string;
    riskLevel: string;
    lecL?: number;
    lecE?: number;
    lecC?: number;
    lecD?: number;
    legalBasis?: string[];
  }
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const prompt = DualPreventionPrompts.buildStep4Prompt(company, riskItem);
    const result = await api.callAiTraining(prompt);

    // 解析JSON结果
    const measures = JSON.parse(result);
    if (!Array.isArray(measures)) {
      return { success: false, error: 'AI返回格式错误' };
    }

    return { success: true, data: measures };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 步骤5：生成排查项
export async function generateInspectionItems(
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
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const prompt = DualPreventionPrompts.buildStep5Prompt(company, riskItem, controlMeasures);
    const result = await api.callAiTraining(prompt);

    // 解析JSON结果
    const items = JSON.parse(result);
    if (!Array.isArray(items)) {
      return { success: false, error: 'AI返回格式错误' };
    }

    return { success: true, data: items };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 批量生成风险条目（串行处理，避免Rate Limit）
export async function batchGenerateRiskItems(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
    specialEquipment: string[];
    chemicals: string[];
    riskTags: string[];
  },
  activities: Array<{
    id: number;
    name: string;
    activityType: string;
  }>,
  onProgress?: (current: number, total: number) => void
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const allRiskItems = [];

    // 串行处理每个作业活动
    for (let i = 0; i < activities.length; i++) {
      const activity = activities[i];

      // 更新进度
      if (onProgress) {
        onProgress(i + 1, activities.length);
      }

      // 生成风险条目
      const result = await generateRiskItems(company, activity);
      if (!result.success) {
        console.error(`生成作业活动"${activity.name}"的风险条目失败:`, result.error);
        continue;
      }

      // 添加活动ID关联
      const riskItems = result.data.map((item: any) => ({
        ...item,
        activityId: activity.id,
      }));

      allRiskItems.push(...riskItems);

      // 避免Rate Limit，添加延迟
      if (i < activities.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    return { success: true, data: allRiskItems };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 批量生成管控措施
export async function batchGenerateControlMeasures(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
  },
  riskItems: Array<{
    id: number;
    hazardSource: string;
    accidentType: string;
    riskLevel: string;
    lecL?: number;
    lecE?: number;
    lecC?: number;
    lecD?: number;
    legalBasis?: string[];
  }>,
  onProgress?: (current: number, total: number) => void
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const allMeasures = [];

    // 串行处理每个风险条目
    for (let i = 0; i < riskItems.length; i++) {
      const riskItem = riskItems[i];

      // 更新进度
      if (onProgress) {
        onProgress(i + 1, riskItems.length);
      }

      // 生成管控措施
      const result = await generateControlMeasures(company, riskItem);
      if (!result.success) {
        console.error(`生成风险条目"${riskItem.hazardSource}"的管控措施失败:`, result.error);
        continue;
      }

      // 添加风险条目ID关联
      const measures = result.data.map((item: any) => ({
        ...item,
        riskItemId: riskItem.id,
      }));

      allMeasures.push(...measures);

      // 避免Rate Limit，添加延迟
      if (i < riskItems.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    return { success: true, data: allMeasures };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 批量生成排查项
export async function batchGenerateInspectionItems(
  company: {
    industry: string;
    scale: string;
    processDesc: string;
  },
  riskItems: Array<{
    id: number;
    hazardSource: string;
    accidentType: string;
    riskLevel: string;
  }>,
  controlMeasuresMap: Record<number, Array<{
    hierarchy: string;
    controlLevel: string;
    content: string;
    responsibleRole?: string;
  }>>,
  onProgress?: (current: number, total: number) => void
): Promise<AIResult> {
  const api = getAPI();
  if (!api) {
    return { success: false, error: 'API未初始化' };
  }

  try {
    const allItems = [];

    // 串行处理每个风险条目
    for (let i = 0; i < riskItems.length; i++) {
      const riskItem = riskItems[i];

      // 更新进度
      if (onProgress) {
        onProgress(i + 1, riskItems.length);
      }

      // 获取该风险条目的管控措施
      const measures = controlMeasuresMap[riskItem.id] || [];

      // 生成排查项
      const result = await generateInspectionItems(company, riskItem, measures);
      if (!result.success) {
        console.error(`生成风险条目"${riskItem.hazardSource}"的排查项失败:`, result.error);
        continue;
      }

      // 添加风险条目ID关联
      const items = result.data.map((item: any) => ({
        ...item,
        riskItemId: riskItem.id,
        companyId: 0, // 需要在调用时传入
      }));

      allItems.push(...items);

      // 避免Rate Limit，添加延迟
      if (i < riskItems.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    return { success: true, data: allItems };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
