// 双重预防机制模块 System Prompt 索引

import { STEP1_SYSTEM_PROMPT, buildStep1Prompt } from './step1_company';
import { STEP2_SYSTEM_PROMPT, buildStep2Prompt } from './step2_activities';
import { STEP3_SYSTEM_PROMPT, buildStep3Prompt } from './step3_risk_eval';
import { STEP4_SYSTEM_PROMPT, buildStep4Prompt } from './step4_controls';
import { STEP5_SYSTEM_PROMPT, buildStep5Prompt } from './step5_inspection';

export {
  STEP1_SYSTEM_PROMPT,
  buildStep1Prompt,
  STEP2_SYSTEM_PROMPT,
  buildStep2Prompt,
  STEP3_SYSTEM_PROMPT,
  buildStep3Prompt,
  STEP4_SYSTEM_PROMPT,
  buildStep4Prompt,
  STEP5_SYSTEM_PROMPT,
  buildStep5Prompt,
};

// 导出所有Prompt的构建函数
export const DualPreventionPrompts = {
  buildStep1Prompt,
  buildStep2Prompt,
  buildStep3Prompt,
  buildStep4Prompt,
  buildStep5Prompt,
};
